# RFID Dashboard

Internal operations dashboard for monitoring RFID readers, portal availability, SOTI Connect printers, and MobiControl devices.

## Tabs

### SOTI Connect
Displays all printers managed by SOTI Connect with status, battery, firmware, group, alerts, RFID void/calibration counts, and a live **Activity** verdict (VOIDING / OK / Idle / Idle (V)) derived from RFID odometer deltas. The server polls SOTI Connect every 60 s in the background, so void detection keeps running with no browser open. A printer shows **VOIDING** when its most recent label activity is void-only within the last 15 minutes; valid labels printing clears it immediately. **Idle (V)** flags a printer whose last activity before going quiet was voids — likely abandoned in a non-working state — until valid labels print or a calibration reset occurs. Supports search, filter by status/group, sortable columns, and per-device actions (Check In / Test Print).

### MobiControl
Shows all MDM-enrolled devices from MobiControl with online/offline status, OS version, compliance state, last check-in, and assigned user. Filterable by platform, status, compliance, and group.

### Zebra Updates (MobiControl menu)
Read-only view of Zebra LifeGuard OS updates for the scan-gun fleet. **It never pushes or schedules an update.**
- **Fleet devices** — every Zebra gun from MobiControl with its build, its model's target (the newest build running on that model), and on/behind status. View as a list, grouped by department (SOTI group), or grouped by build. Exports to CSV.
- **Latest from Zebra** — newest LifeGuard release Zebra has published for each fleet model, read from zebra.com's public support-page download feed (checked at most every 6 hours, or on **Check now**). The last good result is kept in `data/zebra-catalog.json` and shown if zebra.com is unreachable.
- **Compare versions** — pick any two builds to see every fix, new feature, and known-issue change between them.
- **Releases** — each release's fixes and known issues, parsed from Zebra's release-notes PDFs. Releases found on zebra.com are listed automatically; others can be added by build ID.

To support another Zebra model, add it to `ZEBRA_MODEL_PAGES` in `server.js` (SOTI model name, Zebra feed model name, support-page slug). Watched issue keywords live in `data/zebra-updates.json` (`knownIssues`).

### Readers
Monitors Zebra FXR90 RFID readers by IP. Each host is checked via:
- **ICMP ping** — latency and reachability
- **TCP port check** — ports 80 (HTTP), 443 (SSL), 5084 (LLRP)
- **REST API probe** — firmware, serial, model, antenna count, temperature (HTTP Basic + Digest auth)

Comes pre-loaded with 31 reader hosts. Additional hosts can be added manually or loaded from an Excel file. Results can be exported to CSV.

### Portals
Monitors 10 internal web portals via HTTPS GET. Reports HTTP status code, response time, and reachability history. Self-signed certificates are accepted.

| Portal | URL | Location |
|--------|-----|----------|
| Portal #1 | https://10.180.2.81/ | — |
| Portal #2 | https://10.180.2.82/ | — |
| Portal #3 | https://10.180.2.83/ | — |
| Portal #4 | https://10.180.2.84/ | — |
| Portal #5 | https://10.180.2.85/ | — |
| Portal #6 | https://10.180.0.150 | Autostore - West |
| Portal #7 | https://10.180.2.50 | Autostore - East |
| Portal #8 | https://10.180.1.218 | K1 - North |
| Portal #9 | https://10.180.2.89 | K1 - South |
| Portal #10 | https://10.180.2.64 | WH4 |

## Setup

**Requirements:** Node.js 18+

```bash
npm install
```

Copy `.env.example` to `.env` and fill in your credentials (see Configuration below), then:

```bash
npm start
```

Open `http://localhost:3000`.

## Configuration

Create a `.env` file in the project root:

```env
# Server
PORT=3000

# SOTI Connect
SOTI_BASE_URL=https://your-tenant.soticonnect.cloud/Connect
SOTI_CLIENT_ID=your-client-id
SOTI_CLIENT_SECRET=your-client-secret
SOTI_USERNAME=your-api-username
SOTI_PASSWORD=your-api-password

# MobiControl
MC_BASE_URL=https://your-tenant.mobicontrolcloud.com
MC_CLIENT_ID=your-client-id
MC_CLIENT_SECRET=your-client-secret
MC_USERNAME=your-api-username
MC_PASSWORD=your-api-password

# Simple Print integration (optional)
SIMPLE_PRINT_URL=http://localhost:3002
```

> **Never commit `.env`** — it contains credentials.

## API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/devices` | SOTI Connect printers (served from 60 s background poll cache, incl. `printActivity`) |
| POST | `/api/devices/:id/action` | Trigger printer action |
| GET | `/api/mc/devices` | MobiControl devices |
| GET | `/api/ping/hosts` | Reader host list + status |
| POST | `/api/ping/run` | Run all reader checks |
| POST | `/api/ping/run/:id` | Check a single reader |
| POST | `/api/ping/hosts/add` | Add a host |
| DELETE | `/api/ping/hosts/:id` | Remove a host |
| POST | `/api/ping/excel/load` | Load hosts from Excel |
| POST | `/api/ping/excel/save` | Save results to Excel |
| POST | `/api/ping/settings` | Update auto-run interval / credentials |
| GET | `/api/ping/export/csv` | Download CSV export |
| GET | `/api/portals` | Portal list + status |
| POST | `/api/portals/run` | Run all portal checks |
| POST | `/api/portals/run/:id` | Check a single portal |
| POST | `/api/portals/settings` | Update portal auto-run interval |
