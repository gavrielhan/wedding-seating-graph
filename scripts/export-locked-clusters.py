#!/usr/bin/env python3
"""
Reads locked-clusters.json (exported from the UI) and writes a "Locked Clusters"
tab in the wedding Google Sheet, one row per guest, with a bold title row
"Table <name> of size <N>" before each cluster.

The "Locked Clusters" tab is fully replaced each export (cleared, resized,
rewritten). Other tabs are untouched.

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


def build_rows(payload: dict) -> tuple[list[list[str]], list[int]]:
    """Returns (rows, title_row_indices). title_row_indices are 0-based."""
    rows: list[list[str]] = []
    title_indices: list[int] = []

    clusters = payload.get("clusters", [])
    for i, cluster in enumerate(clusters):
        name = cluster.get("name", "Unnamed cluster")
        size = cluster.get("size", len(cluster.get("members", [])))

        title_indices.append(len(rows))
        rows.append([f"Table {name} of size {size}"])

        for m in cluster.get("members", []):
            full = m.get("fullName") or f"{m.get('name', '')} {m.get('surname', '')}".strip()
            rows.append([full])

        # Blank separator row between clusters (but not after the very last one).
        if i < len(clusters) - 1:
            rows.append([""])

    return rows, title_indices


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

    if not payload.get("clusters"):
        print("No locked clusters in the input file. Nothing to export.")
        sys.exit(0)

    rows, title_indices = build_rows(payload)
    print(f"Built {len(rows)} rows across {len(payload['clusters'])} cluster(s) "
          f"({payload.get('totalGuests', '?')} guests).")

    if args.dry_run:
        print(f"[dry-run] Target tab: '{args.tab}' on sheet {sheet_id}")
        print("[dry-run] Preview:")
        for i, row in enumerate(rows[:40]):
            marker = " *" if i in title_indices else "  "
            print(f"{marker} {row[0]}")
        if len(rows) > 40:
            print(f"   ... and {len(rows) - 40} more rows")
        return

    if not sa_path.exists():
        print(f"Error: service account file not found at {sa_path}")
        sys.exit(1)

    print(f"Auth:   {sa_path}")
    print(f"Sheet:  {sheet_id}  (tab: {args.tab})")

    gc = gspread.service_account(filename=str(sa_path))
    sh = gc.open_by_key(sheet_id)

    try:
        ws = sh.worksheet(args.tab)
        ws.clear()
        # Resize so leftover empty rows from a previous, longer export don't linger.
        ws.resize(rows=max(len(rows), 1), cols=1)
        print(f"Cleared existing tab '{args.tab}'.")
    except gspread.WorksheetNotFound:
        ws = sh.add_worksheet(title=args.tab, rows=max(len(rows), 1), cols=1)
        print(f"Created new tab '{args.tab}'.")

    ws.update(values=rows, range_name="A1", value_input_option="USER_ENTERED")

    # Bold the title rows. gspread takes A1 ranges; rows are 1-based on the sheet.
    if title_indices:
        title_ranges = [f"A{idx + 1}" for idx in title_indices]
        ws.format(title_ranges, {
            "textFormat": {"bold": True, "fontSize": 11},
            "backgroundColor": {"red": 0.93, "green": 0.93, "blue": 0.98},
        })

    print(f"Wrote {len(rows)} rows ({len(title_indices)} cluster headers) to '{args.tab}'.")


if __name__ == "__main__":
    main()
