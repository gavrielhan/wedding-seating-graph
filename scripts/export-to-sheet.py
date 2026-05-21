#!/usr/bin/env python3
"""
Reads cluster-assignments.json (exported from the UI) and writes the cluster
names back into the 'Table' column (E) of the 'Tables' tab of the wedding
Google Sheet.

Usage:
  python3 scripts/export-to-sheet.py
  python3 scripts/export-to-sheet.py --assignments path/to/cluster-assignments.json
  python3 scripts/export-to-sheet.py --dry-run

Defaults:
  - Sheet ID:        1cvflrMUi7j2b48Dx6alXVti-fipFkiMD5GGebty5zBw
  - Tab name:        Tables
  - Service account: ../wedding-app/service-account.json (relative to repo root)

Overrides via env vars:
  GOOGLE_SHEET_ID, GOOGLE_SHEET_TAB, GOOGLE_SERVICE_ACCOUNT_PATH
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
DEFAULT_ASSIGNMENTS = PROJECT_DIR / "cluster-assignments.json"

DEFAULT_SHEET_ID = "1cvflrMUi7j2b48Dx6alXVti-fipFkiMD5GGebty5zBw"
DEFAULT_SHEET_TAB = "Tables"
DEFAULT_SERVICE_ACCOUNT = PROJECT_DIR.parent / "wedding-app" / "service-account.json"

TABLE_COL_LETTER = "E"  # 'Table' column


def main():
    parser = argparse.ArgumentParser(description="Write cluster names back to the Google Sheet")
    parser.add_argument("--assignments", type=Path, default=DEFAULT_ASSIGNMENTS,
                        help="Path to cluster-assignments.json")
    parser.add_argument("--dry-run", action="store_true",
                        help="Print what would be written, but don't modify the sheet")
    args = parser.parse_args()

    sheet_id = os.environ.get("GOOGLE_SHEET_ID", DEFAULT_SHEET_ID)
    tab_name = os.environ.get("GOOGLE_SHEET_TAB", DEFAULT_SHEET_TAB)
    sa_path = Path(os.environ.get("GOOGLE_SERVICE_ACCOUNT_PATH", str(DEFAULT_SERVICE_ACCOUNT)))

    if not args.assignments.exists():
        print(f"Error: assignments file not found at {args.assignments}")
        print("Export it from the UI first (Export to Excel button), then place the downloaded "
              "file at the project root or pass --assignments.")
        sys.exit(1)

    if not sa_path.exists():
        print(f"Error: service account file not found at {sa_path}")
        sys.exit(1)

    with open(args.assignments, encoding="utf-8") as f:
        assignments = json.load(f)

    # Two ways to resolve a row: by rowIndex (preferred; survives renaming) or
    # by (name, surname) (legacy fallback for assignment files made before
    # duplicate-name disambiguation).
    by_row: dict[int, str] = {}
    by_name: dict[tuple[str, str], str] = {}
    for entry in assignments:
        cluster = entry.get("cluster", "")
        if not cluster:
            continue
        if entry.get("rowIndex") is not None:
            by_row[int(entry["rowIndex"])] = cluster
        else:
            key = (entry["name"].strip(), entry["surname"].strip())
            by_name[key] = cluster
    print(f"Loaded {len(by_row)} row-keyed + {len(by_name)} name-keyed assignments")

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

    # Collect updates: row_idx is 1-based, header is row 1 -> data starts row 2
    updates = []
    not_found = []
    for row_idx, row in enumerate(rows[1:], start=2):
        padded = row + [""] * (5 - len(row)) if len(row) < 5 else row
        name = padded[0].strip()
        surname = padded[1].strip()
        if not name:
            continue
        cluster = by_row.get(row_idx) or by_name.get((name, surname))
        if cluster:
            updates.append({
                "range": f"{TABLE_COL_LETTER}{row_idx}",
                "values": [[cluster]],
            })
        else:
            not_found.append(f"{name} {surname} (row {row_idx})")

    if args.dry_run:
        print(f"[dry-run] Would update {len(updates)} cells in column {TABLE_COL_LETTER}.")
        for u in updates[:10]:
            print(f"  {u['range']} = {u['values'][0][0]}")
        if len(updates) > 10:
            print(f"  ... and {len(updates) - 10} more")
    else:
        if updates:
            ws.batch_update(updates, value_input_option="USER_ENTERED")
        print(f"Updated {len(updates)} rows in '{tab_name}'")

    if not_found:
        print(f"Warning: {len(not_found)} guests in the sheet had no assignment: "
              f"{', '.join(not_found[:10])}{'...' if len(not_found) > 10 else ''}")


if __name__ == "__main__":
    main()
