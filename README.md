# Wedding Seating Graph

Interactive force-directed graph for planning wedding table seating. Each guest is a colored bubble; create edges between people who should sit together, name clusters, and export back to Excel.

## Quick Start

```bash
npm install
npm start        # imports guests from Excel + starts dev server
```

## Usage

- **Select**: click a person to see their info and cluster
- **Connect**: click person A then person B (or use the "Connect To" sidebar)
- **Remove edge**: click an existing edge, or click two connected people
- **Name a cluster**: select anyone in a cluster, type a name, press Set
- **Search**: type in the sidebar to find and zoom to a person
- **Filter**: toggle "Show only young" to dim everyone else
- **Zoom/pan**: scroll wheel + drag background
- **Drag**: drag any bubble to reposition it
- **Save/Load**: saves state (edges + cluster names) to a JSON file; auto-saves to localStorage every 5s

## Excel Workflow

**Import** (Excel -> app):

```bash
npm run import                                          # reads ../Guests.xlsx
python3 scripts/import-guests.py /path/to/Guests.xlsx   # custom path
```

**Export** (app -> Excel):

1. Click **Export to Excel** in the toolbar (downloads `cluster-assignments.json`)
2. Move the file to the project root, then run:

```bash
npm run export
```

This writes cluster names into the Table column of the Tables sheet, saving to `Guests_updated.xlsx`.

## Requirements

- Node.js 18+
- Python 3 with `openpyxl` (`pip install openpyxl`)

## Scripts

| Command          | What it does                                  |
|------------------|-----------------------------------------------|
| `npm start`      | Import guests from Excel + launch dev server  |
| `npm run import` | Re-import guests from Excel only              |
| `npm run export` | Write cluster names back to Excel             |
| `npm run dev`    | Launch dev server (skip import)               |
| `npm run build`  | Production build                              |
