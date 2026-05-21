#!/usr/bin/env python3
"""
Reads the 'Tables' tab of the wedding Google Sheet and writes guests_data.json.

Defaults:
  - Sheet ID:            1cvflrMUi7j2b48Dx6alXVti-fipFkiMD5GGebty5zBw
  - Tab name:            Tables
  - Service account:     ../wedding-app/service-account.json (relative to repo root)

Overrides via env vars:
  GOOGLE_SHEET_ID, GOOGLE_SHEET_TAB, GOOGLE_SERVICE_ACCOUNT_PATH
"""

import json
import os
import sys
from collections import Counter, defaultdict
from pathlib import Path

try:
    import gspread
except ImportError:
    print("gspread not found. Install it with:\n  pip install gspread google-auth")
    sys.exit(1)

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_DIR = SCRIPT_DIR.parent
OUTPUT_PATH = PROJECT_DIR / "public" / "guests_data.json"

DEFAULT_SHEET_ID = "1cvflrMUi7j2b48Dx6alXVti-fipFkiMD5GGebty5zBw"
DEFAULT_SHEET_TAB = "Tables"
DEFAULT_SERVICE_ACCOUNT = PROJECT_DIR.parent / "wedding-app" / "service-account.json"


def main():
    sheet_id = os.environ.get("GOOGLE_SHEET_ID", DEFAULT_SHEET_ID)
    tab_name = os.environ.get("GOOGLE_SHEET_TAB", DEFAULT_SHEET_TAB)
    sa_path = Path(os.environ.get("GOOGLE_SERVICE_ACCOUNT_PATH", str(DEFAULT_SERVICE_ACCOUNT)))

    if not sa_path.exists():
        print(f"Error: service account file not found at {sa_path}")
        print("Set GOOGLE_SERVICE_ACCOUNT_PATH or place the file at the default location.")
        sys.exit(1)

    print(f"Auth:   {sa_path}")
    print(f"Sheet:  {sheet_id}  (tab: {tab_name})")

    gc = gspread.service_account(filename=str(sa_path))
    sh = gc.open_by_key(sheet_id)

    try:
        ws = sh.worksheet(tab_name)
    except gspread.WorksheetNotFound:
        available = [w.title for w in sh.worksheets()]
        print(f"Error: tab '{tab_name}' not found. Available: {available}")
        sys.exit(1)

    rows = ws.get_all_values()
    if not rows:
        print("Sheet is empty.")
        sys.exit(1)

    # Skip header row. row_index is the 1-based row number in the sheet.
    guests = []
    for sheet_row, row in enumerate(rows[1:], start=2):
        padded = row + [""] * (5 - len(row)) if len(row) < 5 else row
        name = padded[0].strip()
        if not name:
            continue
        surname = padded[1].strip()
        side = padded[2].strip()
        young = padded[3].strip() or "0"
        table = padded[4].strip()

        guests.append({
            "rowIndex": sheet_row,
            "name": name,
            "surname": surname,
            "side": side,
            "young": young,
            "table": table,
        })

    # Disambiguate duplicate (name, surname) pairs by appending _1, _2, ...
    # The app keys nodes by (name|surname); collisions silently drop edges.
    counts: Counter = Counter()
    for g in guests:
        counts[(g["name"].lower(), g["surname"].lower())] += 1

    seen: defaultdict = defaultdict(int)
    renamed: list[str] = []
    for g in guests:
        key = (g["name"].lower(), g["surname"].lower())
        if counts[key] > 1:
            seen[key] += 1
            suffix = f"_{seen[key]}"
            original = f"{g['name']} {g['surname']}".strip()
            if g["surname"]:
                g["surname"] = f"{g['surname']}{suffix}"
            else:
                g["name"] = f"{g['name']}{suffix}"
            renamed.append(f"{original} -> {g['name']} {g['surname']}".strip())

    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    with open(OUTPUT_PATH, "w", encoding="utf-8") as f:
        json.dump(guests, f, indent=2, ensure_ascii=False)

    print(f"Wrote {len(guests)} guests to {OUTPUT_PATH}")
    if renamed:
        print(f"Disambiguated {len(renamed)} duplicate name(s):")
        for r in renamed:
            print(f"  {r}")


if __name__ == "__main__":
    main()
