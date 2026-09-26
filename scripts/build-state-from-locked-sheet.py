#!/usr/bin/env python3
"""
Rebuild seating-state.json from the 'Locked Clusters' tab (guest lists per table).
Creates chain edges within each table, sets cluster names, and marks all as locked.

Usage:
  python3 scripts/build-state-from-locked-sheet.py
  python3 scripts/build-state-from-locked-sheet.py --output public/recovered-state.json
"""

import argparse
import json
import os
import re
import sys
from pathlib import Path

try:
    import gspread
except ImportError:
    print("pip install gspread google-auth")
    sys.exit(1)

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_DIR = SCRIPT_DIR.parent
GUESTS_PATH = PROJECT_DIR / "public" / "guests_data.json"
DEFAULT_OUTPUT = PROJECT_DIR / "public" / "recovered-state.json"
DEFAULT_SHEET_ID = "1cvflrMUi7j2b48Dx6alXVti-fipFkiMD5GGebty5zBw"
DEFAULT_TAB = "Locked Clusters"
DEFAULT_SERVICE_ACCOUNT = PROJECT_DIR.parent / "wedding-app" / "service-account.json"

TITLE_RE = re.compile(r"^Table (.+) of size (\d+)$", re.IGNORECASE)


def node_key(name: str, surname: str) -> str:
    return f"{name.strip().lower()}|{surname.strip().lower()}"


def load_guest_lookups(guests: list[dict]) -> tuple[dict[str, dict], dict[str, dict]]:
    by_full: dict[str, dict] = {}
    by_key: dict[str, dict] = {}
    for g in guests:
        full = f"{g['name']} {g['surname']}".strip().lower()
        key = node_key(g["name"], g["surname"])
        by_full[full] = g
        by_key[key] = g
    return by_full, by_key


def parse_locked_tab(rows: list[list[str]]) -> list[dict]:
    tables: list[dict] = []
    current: dict | None = None
    for row in rows:
        cell = (row[0] if row else "").strip()
        if not cell:
            continue
        m = TITLE_RE.match(cell)
        if m:
            if current:
                tables.append(current)
            current = {"name": m.group(1).strip(), "size": int(m.group(2)), "members": []}
        elif current is not None:
            current["members"].append(cell)
    if current:
        tables.append(current)
    return tables


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--tab", default=DEFAULT_TAB)
    args = parser.parse_args()

    if not GUESTS_PATH.exists():
        print(f"Missing {GUESTS_PATH} — run npm start first.")
        sys.exit(1)

    with open(GUESTS_PATH, encoding="utf-8") as f:
        guests = json.load(f)

    by_full, by_key = load_guest_lookups(guests)

    sheet_id = os.environ.get("GOOGLE_SHEET_ID", DEFAULT_SHEET_ID)
    sa_path = Path(os.environ.get("GOOGLE_SERVICE_ACCOUNT_PATH", str(DEFAULT_SERVICE_ACCOUNT)))
    gc = gspread.service_account(filename=str(sa_path))
    ws = gc.open_by_key(sheet_id).worksheet(args.tab)
    tables = parse_locked_tab(ws.get_all_values())

    edges: list[dict] = []
    edge_set: set[str] = set()
    cluster_names: list[dict] = []
    locked_clusters: list[dict] = []
    missing: list[str] = []

    def add_edge(k1: str, k2: str) -> None:
        a, b = sorted([k1, k2])
        ek = f"{a}|{b}"
        if ek in edge_set:
            return
        edge_set.add(ek)
        edges.append({"source": k1, "target": k2, "initial": False})

    for table in tables:
        keys: list[str] = []
        for full in table["members"]:
            g = by_full.get(full.lower())
            if not g:
                # try split last token as surname
                parts = full.rsplit(" ", 1)
                if len(parts) == 2:
                    g = by_key.get(node_key(parts[0], parts[1]))
            if not g:
                missing.append(full)
                continue
            keys.append(node_key(g["name"], g["surname"]))

        if not keys:
            continue

        anchor = sorted(keys)[0]
        cluster_names.append({"anchor": anchor, "name": table["name"]})
        locked_clusters.append({"anchor": anchor})

        for i in range(len(keys) - 1):
            add_edge(keys[i], keys[i + 1])

    state = {
        "version": 2,
        "edges": edges,
        "clusterNames": cluster_names,
        "lockedClusters": locked_clusters,
        "recoveredFrom": f"{args.tab} tab",
    }

    args.output.parent.mkdir(parents=True, exist_ok=True)
    with open(args.output, "w", encoding="utf-8") as f:
        json.dump(state, f, indent=2, ensure_ascii=False)

    print(f"Wrote {args.output}")
    print(f"  {len(tables)} tables, {len(locked_clusters)} locked, {len(edges)} edges")
    if missing:
        print(f"  Warning: {len(missing)} names not matched in guests_data.json:")
        for n in missing[:10]:
            print(f"    - {n}")
        if len(missing) > 10:
            print(f"    ... and {len(missing) - 10} more")


if __name__ == "__main__":
    main()
