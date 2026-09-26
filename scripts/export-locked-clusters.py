#!/usr/bin/env python3
"""
Reads locked-clusters.json (exported from the UI) and writes a "Locked Clusters"
tab in the wedding Google Sheet:
  - Column A: guest lists (one block per locked cluster)
  - Columns C–G: venue table summary (Have / Needed per table size)

The "Locked Clusters" tab is fully replaced each export.

Usage:
  python3 scripts/export-locked-clusters.py
  python3 scripts/export-locked-clusters.py --input path/to/locked-clusters.json
  python3 scripts/export-locked-clusters.py --tab "My Tab"
  python3 scripts/export-locked-clusters.py --dry-run

Defaults:
  - Sheet ID:        1cvflrMUi7j2b48Dx6alXVti-fipFkiMD5GGebty5zBw
  - Target tab:      Locked Clusters
  - Service account: ../wedding-app/service-account.json (relative to repo root)

Overrides via env vars:
  GOOGLE_SHEET_ID, GOOGLE_SERVICE_ACCOUNT_PATH
"""

import argparse
import json
import os
import sys
from pathlib import Path

try:
    import gspread
except ImportError:
    print("gspread not found. Install it with:\n  pip install gspread google-auth")
    sys.exit(1)

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_DIR = SCRIPT_DIR.parent
DEFAULT_INPUT = PROJECT_DIR / "locked-clusters.json"

DEFAULT_SHEET_ID = "1cvflrMUi7j2b48Dx6alXVti-fipFkiMD5GGebty5zBw"
DEFAULT_TAB = "Locked Clusters"
DEFAULT_SERVICE_ACCOUNT = PROJECT_DIR.parent / "wedding-app" / "service-account.json"

# Venue inventory (must match VENUE_TABLE_INVENTORY in src/main.ts).
VENUE_TABLE_INVENTORY: list[tuple[int, int]] = [
    (12, 16),
    (14, 2),
    (18, 2),
    (24, 4),
]
VENUE_TABLE_SIZES = [size for size, _ in VENUE_TABLE_INVENTORY]

# Column A = guests, B = spacer, C onward = summary table.
SUMMARY_START_COL = 2


def round_up_venue_table_size(cluster_size: int) -> int:
    for size in VENUE_TABLE_SIZES:
        if cluster_size <= size:
            return size
    return VENUE_TABLE_SIZES[-1]


def _member_names(cluster: dict) -> frozenset[str]:
    names: set[str] = set()
    for m in cluster.get("members", []):
        full = (m.get("fullName") or f"{m.get('name', '')} {m.get('surname', '')}").strip()
        if full:
            names.add(full.lower())
    return frozenset(names)


def dedupe_clusters(clusters: list[dict]) -> list[dict]:
    """Drop exact duplicates and merge clusters that share any guest."""
    if not clusters:
        return []

    parent = list(range(len(clusters)))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def union(i: int, j: int) -> None:
        ri, rj = find(i), find(j)
        if ri != rj:
            parent[ri] = rj

    namesets = [_member_names(c) for c in clusters]
    for i in range(len(clusters)):
        for j in range(i + 1, len(clusters)):
            if namesets[i] & namesets[j]:
                union(i, j)

    groups: dict[int, list[int]] = {}
    for i in range(len(clusters)):
        groups.setdefault(find(i), []).append(i)

    merged: list[dict] = []
    for indices in groups.values():
        combined_members: dict[str, dict] = {}
        best_name = ""
        for idx in indices:
            c = clusters[idx]
            if not best_name and c.get("name"):
                best_name = c["name"]
            for m in c.get("members", []):
                full = (m.get("fullName") or f"{m.get('name', '')} {m.get('surname', '')}").strip()
                if full:
                    combined_members[full.lower()] = m
        members = list(combined_members.values())
        size = len(members)
        merged.append({
            "name": best_name or clusters[indices[0]].get("name", "Table"),
            "size": size,
            "assignedTableSize": round_up_venue_table_size(size),
            "members": members,
        })
    return merged


def build_table_summary(clusters: list[dict], payload: dict) -> list[list[str]]:
    """Three rows: Table / Have / Needed across venue sizes."""
    summary = payload.get("tableSummary")
    if summary and summary.get("sizes"):
        sizes = [int(s) for s in summary["sizes"]]
        have = {int(k): int(v) for k, v in summary.get("have", {}).items()}
        needed = {int(k): int(v) for k, v in summary.get("needed", {}).items()}
    else:
        sizes = VENUE_TABLE_SIZES
        have = {size: count for size, count in VENUE_TABLE_INVENTORY}
        needed = {size: 0 for size in sizes}
        for c in clusters:
            size = c.get("size", len(c.get("members", [])))
            assigned = c.get("assignedTableSize") or round_up_venue_table_size(size)
            needed[assigned] = needed.get(assigned, 0) + 1

    header = ["Table Size", *[str(s) for s in sizes]]
    have_row = ["Have", *[str(have.get(s, 0)) for s in sizes]]
    needed_row = ["Needed", *[str(needed.get(s, 0)) for s in sizes]]
    return [header, have_row, needed_row]


def build_guest_column(clusters: list[dict]) -> list[list[str]]:
    rows: list[list[str]] = []
    for i, cluster in enumerate(clusters):
        name = cluster.get("name", "Unnamed cluster")
        size = cluster.get("size", len(cluster.get("members", [])))
        rows.append([f"Table {name} of size {size}"])
        for m in cluster.get("members", []):
            full = m.get("fullName") or f"{m.get('name', '')} {m.get('surname', '')}".strip()
            rows.append([full])
        if i < len(clusters) - 1:
            rows.append([""])
    return rows


def merge_columns(
    guest_col: list[list[str]],
    summary_rows: list[list[str]],
) -> list[list[str]]:
    num_cols = SUMMARY_START_COL + max(len(r) for r in summary_rows) if summary_rows else SUMMARY_START_COL + 1
    num_rows = max(len(guest_col), len(summary_rows))
    grid: list[list[str]] = []
    for i in range(num_rows):
        row = [""] * num_cols
        if i < len(guest_col) and guest_col[i]:
            row[0] = guest_col[i][0]
        if i < len(summary_rows):
            for j, val in enumerate(summary_rows[i]):
                row[SUMMARY_START_COL + j] = val
        grid.append(row)
    return grid


def build_rows(payload: dict) -> list[list[str]]:
    clusters = dedupe_clusters(payload.get("clusters", []))
    guest_col = build_guest_column(clusters)
    summary_rows = build_table_summary(clusters, {**payload, "clusters": clusters})
    return merge_columns(guest_col, summary_rows)


def main():
    parser = argparse.ArgumentParser(
        description="Write locked clusters to a dedicated tab in the Google Sheet."
    )
    parser.add_argument("--input", type=Path, default=DEFAULT_INPUT,
                        help="Path to locked-clusters.json (default: ./locked-clusters.json)")
    parser.add_argument("--tab", type=str, default=DEFAULT_TAB,
                        help=f"Target tab name (default: '{DEFAULT_TAB}')")
    parser.add_argument("--dry-run", action="store_true",
                        help="Print what would be written, but don't modify the sheet")
    args = parser.parse_args()

    sheet_id = os.environ.get("GOOGLE_SHEET_ID", DEFAULT_SHEET_ID)
    sa_path = Path(os.environ.get("GOOGLE_SERVICE_ACCOUNT_PATH", str(DEFAULT_SERVICE_ACCOUNT)))

    if not args.input.exists():
        print(f"Error: input file not found at {args.input}")
        print("Export it from the UI first (Export Locked button), then place the "
              "downloaded file at the project root or pass --input.")
        sys.exit(1)

    with open(args.input, encoding="utf-8") as f:
        payload = json.load(f)

    raw_clusters = payload.get("clusters", [])
    if not raw_clusters:
        print("No locked clusters in the input file. Nothing to export.")
        sys.exit(0)

    clusters = dedupe_clusters(raw_clusters)
    if len(clusters) < len(raw_clusters):
        print(f"Deduped {len(raw_clusters)} cluster block(s) -> {len(clusters)} unique table(s).")

    payload = {**payload, "clusters": clusters}
    rows = build_rows(payload)
    total_guests = sum(c.get("size", len(c.get("members", []))) for c in clusters)
    summary = build_table_summary(clusters, payload)
    print(f"Built {len(rows)} rows across {len(clusters)} cluster(s) ({total_guests} guests).")
    print("Venue summary (Needed):", summary[2])

    if args.dry_run:
        print(f"[dry-run] Target tab: '{args.tab}' on sheet {sheet_id}")
        print("[dry-run] Preview (A = guests, C+ = summary):")
        for i, row in enumerate(rows[:25]):
            a = row[0] if row else ""
            summary_part = " | ".join(row[SUMMARY_START_COL:]) if len(row) > SUMMARY_START_COL else ""
            extra = f"  ||  {summary_part}" if summary_part.strip(" |") else ""
            print(f"  {a}{extra}")
        if len(rows) > 25:
            print(f"   ... and {len(rows) - 25} more rows")
        return

    if not sa_path.exists():
        print(f"Error: service account file not found at {sa_path}")
        sys.exit(1)

    print(f"Auth:   {sa_path}")
    print(f"Sheet:  {sheet_id}  (tab: {args.tab})")

    gc = gspread.service_account(filename=str(sa_path))
    sh = gc.open_by_key(sheet_id)

    num_cols = max(len(r) for r in rows) if rows else 1
    try:
        ws = sh.worksheet(args.tab)
        ws.clear()
        ws.resize(rows=max(len(rows), 1), cols=num_cols)
        print(f"Cleared existing tab '{args.tab}'.")
    except gspread.WorksheetNotFound:
        ws = sh.add_worksheet(title=args.tab, rows=max(len(rows), 1), cols=num_cols)
        print(f"Created new tab '{args.tab}'.")

    ws.update(values=rows, range_name="A1", value_input_option="USER_ENTERED")

    # Reset formatting (no bold guest rows from older exports).
    col_letter = chr(ord("A") + num_cols - 1)
    ws.format(f"A:{col_letter}", {
        "textFormat": {"bold": False},
        "backgroundColor": {"red": 1, "green": 1, "blue": 1},
    })

    print(f"Wrote {len(rows)} rows x {num_cols} cols to '{args.tab}'.")


if __name__ == "__main__":
    main()
