#!/usr/bin/env python3
"""
Reads the 'Tables' sheet from the Guests Excel file and writes guests_data.json.

Usage:
  python3 scripts/import-guests.py                          # default: ../Guests.xlsx
  python3 scripts/import-guests.py /path/to/Guests.xlsx     # custom path
"""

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
DEFAULT_EXCEL = PROJECT_DIR.parent / "Guests.xlsx"
OUTPUT_PATH = PROJECT_DIR / "public" / "guests_data.json"

SHEET_NAME = "Tables"

def main():
    excel_path = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_EXCEL

    if not excel_path.exists():
        print(f"Error: Excel file not found at {excel_path}")
        print("Pass the path as an argument:  python3 scripts/import-guests.py /path/to/Guests.xlsx")
        sys.exit(1)

    print(f"Reading: {excel_path}")
    wb = openpyxl.load_workbook(excel_path, data_only=True)

    if SHEET_NAME not in wb.sheetnames:
        print(f"Error: Sheet '{SHEET_NAME}' not found. Available sheets: {wb.sheetnames}")
        sys.exit(1)

    ws = wb[SHEET_NAME]

    guests = []
    for row in ws.iter_rows(min_row=2, max_row=ws.max_row, values_only=True):
        name = row[0]
        if name is None:
            continue
        name = str(name).strip()
        surname = str(row[1]).strip() if row[1] else ""
        side = str(row[2]).strip() if row[2] else ""
        young = str(row[3]).strip() if row[3] else "0"
        table = str(row[4]).strip() if row[4] else ""

        guests.append({
            "name": name,
            "surname": surname,
            "side": side,
            "young": young,
            "table": table,
        })

    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    with open(OUTPUT_PATH, "w", encoding="utf-8") as f:
        json.dump(guests, f, indent=2, ensure_ascii=False)

    print(f"Wrote {len(guests)} guests to {OUTPUT_PATH}")

if __name__ == "__main__":
    main()
