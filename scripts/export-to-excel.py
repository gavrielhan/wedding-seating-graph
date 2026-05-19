#!/usr/bin/env python3
"""
Reads cluster-assignments.json (exported from the UI) and writes the cluster
names back to the 'Table' column (E) of the 'Tables' sheet in the Excel file.

Usage:
  python3 scripts/export-to-excel.py                                          # defaults
  python3 scripts/export-to-excel.py --assignments path/to/cluster-assignments.json
  python3 scripts/export-to-excel.py --excel path/to/Guests.xlsx
"""

import argparse
import json
import sys
from pathlib import Path

try:
    import openpyxl
except ImportError:
    print("openpyxl not found. Install it with:\n  pip install openpyxl")
    sys.exit(1)

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_DIR = SCRIPT_DIR.parent
DEFAULT_ASSIGNMENTS = PROJECT_DIR / "cluster-assignments.json"
DEFAULT_EXCEL = PROJECT_DIR.parent / "Guests.xlsx"

SHEET_NAME = "Tables"
TABLE_COL = 5  # Column E


def main():
    parser = argparse.ArgumentParser(description="Write cluster names to Excel")
    parser.add_argument("--assignments", type=Path, default=DEFAULT_ASSIGNMENTS,
                        help="Path to cluster-assignments.json")
    parser.add_argument("--excel", type=Path, default=DEFAULT_EXCEL,
                        help="Path to Guests.xlsx")
    args = parser.parse_args()

    if not args.assignments.exists():
        print(f"Error: Assignments file not found at {args.assignments}")
        print("Export it from the UI first (Export to Excel button), "
              "then place the downloaded file at the project root or pass --assignments.")
        sys.exit(1)

    if not args.excel.exists():
        print(f"Error: Excel file not found at {args.excel}")
        sys.exit(1)

    with open(args.assignments, encoding="utf-8") as f:
        assignments = json.load(f)

    lookup = {}
    for entry in assignments:
        key = (entry["name"].strip(), entry["surname"].strip())
        lookup[key] = entry["cluster"]

    print(f"Loaded {len(lookup)} guest assignments")
    print(f"Opening: {args.excel}")

    wb = openpyxl.load_workbook(args.excel)
    if SHEET_NAME not in wb.sheetnames:
        print(f"Error: Sheet '{SHEET_NAME}' not found.")
        sys.exit(1)

    ws = wb[SHEET_NAME]
    updated = 0
    not_found = []

    for row_idx in range(2, ws.max_row + 1):
        name = ws.cell(row=row_idx, column=1).value
        if name is None:
            continue
        name = str(name).strip()
        surname = str(ws.cell(row=row_idx, column=2).value or "").strip()
        key = (name, surname)

        if key in lookup:
            cluster = lookup[key]
            if cluster:
                ws.cell(row=row_idx, column=TABLE_COL).value = cluster
                updated += 1
        else:
            not_found.append(f"{name} {surname}")

    output_path = args.excel.parent / f"{args.excel.stem}_updated{args.excel.suffix}"
    wb.save(output_path)
    print(f"Updated {updated} rows")
    if not_found:
        print(f"Warning: {len(not_found)} guests in Excel not found in assignments: "
              f"{', '.join(not_found[:10])}{'...' if len(not_found) > 10 else ''}")
    print(f"Saved to: {output_path}")


if __name__ == "__main__":
    main()
