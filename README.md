# Wedding Seating Graph

Interactive force-directed graph for planning wedding table seating. Each guest is a colored bubble; create edges between people who should sit together, name clusters, and export back to Excel.

## Quick Start

```bash
npm install
pip install gspread google-auth openpyxl
npm start        # pulls guests from Google Sheets + starts dev server
```

The app pulls from this Google Sheet by default:
<https://docs.google.com/spreadsheets/d/1cvflrMUi7j2b48Dx6alXVti-fipFkiMD5GGebty5zBw>
(tab `Tables`), using the service account at `../wedding-app/service-account.json`.

Override with env vars if needed:
`GOOGLE_SHEET_ID`, `GOOGLE_SHEET_TAB`, `GOOGLE_SERVICE_ACCOUNT_PATH`.

## Usage

- **Select**: click a person to see their info and cluster
- **Connect**: click person A then person B (or use the "Connect To" sidebar)
- **Remove edge**: click an existing edge, or click two connected people
- **Name a cluster**: select anyone in a cluster, type a name, press Set
- **Lock a cluster**: select anyone in the cluster, press *Lock cluster & hide*. Locked clusters are hidden from the graph and protected from further edits. Unlock from the sidebar "Locked Clusters" list or from the selection panel.
- **Search**: type in the sidebar to find and zoom to a person
- **Filter**: toggle "Show only young" to fully hide non-young guests
- **Zoom/pan**: scroll wheel + drag background. Initial zoom is wide; **Reset Zoom** returns to it.
- **Drag**: drag any bubble to reposition it
- **Save/Load**: saves state (edges + cluster names + locks) to a JSON file; auto-saves to localStorage every 5s and on tab close
- **Reimport from Sheet**: pulls the latest from the Google Sheet without losing your edges, cluster names, or locks. Works because state is keyed by `name|surname` (so adding/removing guests in the sheet keeps everyone else's connections intact).

## Sheet Workflow

**Import** (Sheet -> app):

```bash
npm run import   # pulls the 'Tables' tab into public/guests_data.json
```

**Export** (app -> Sheet):

1. Click **Export to Excel** in the toolbar (downloads `cluster-assignments.json`)
2. Move the file to the project root, then run:

```bash
npm run export             # writes cluster names into the Table column
npm run export -- --dry-run  # preview without writing
```

**Export only locked clusters** (app -> Sheet, dedicated `Locked Clusters` tab):

Click **Export Locked -> Sheet** in the toolbar. The dev server hands the
current locked clusters straight to the Python script, which rewrites a
`Locked Clusters` tab in the same Google Sheet. No file download, no extra
command. Output is one column: each cluster gets a bolded header row
`Table <name> of size <N>`, followed by one row per guest (full name), with a
blank row between clusters.

You can also run the script manually if you have a JSON payload from somewhere
else:

```bash
npm run export-locked -- --input path/to/locked-clusters.json
npm run export-locked -- --dry-run --input path/to/locked-clusters.json
npm run export-locked -- --tab "Final Tables" --input path/to/locked-clusters.json
```

## Requirements

- Node.js 18+
- Python 3 with `gspread` + `google-auth` (`pip install gspread google-auth`)
- Service account JSON for the Google Sheet, by default at `../wedding-app/service-account.json`

## Scripts

| Command          | What it does                                       |
|------------------|----------------------------------------------------|
| `npm start`      | Pull guests from Google Sheets + launch dev server |
| `npm run import` | Re-pull guests from Google Sheets only             |
| `npm run export` | Write cluster names back to the Google Sheet       |
| `npm run export-locked` | Write only locked clusters into a "Locked Clusters" tab |
| `npm run dev`    | Launch dev server (skip import)                    |
| `npm run build`  | Production build                                   |
