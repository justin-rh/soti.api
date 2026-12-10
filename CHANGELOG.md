# Changelog

All notable changes to this project are documented here.

Format: one `## YYYY-MM-DD` section per push (not per commit), with a subsection per author.
Only add/edit bullets under your own name to avoid merge conflicts. Newest date at top.
Add an optional `Notes:` line under your bullets to flag things to circle back on (e.g. affects another issue, needs verification, blocked on something).

## 2026-12-10
### Edgar Lopez
- By App, By Policy and Profiles: Filters panel (platform, status, and health on Profiles) in place of the source / family dropdowns, with removable active-filter chips
- Summary tiles are clickable and filter the table; platform tiles and badges are colour-coded
- Devices filters, export file naming and profile config exports
- Device detail: view-only Applications (all installed apps, flagged when older or newer than the catalog), Compliance, File Sync Policies, Scripts and Logs sections
- Server: read-only `/api/mc/devices/:id/` routes for installed apps, compliance, file sync, logs and script history

Notes: filter panels, tiles and device sections not yet checked in a browser; Scripts table not yet seen with real script history.

## 2026-12-09
### Edgar Lopez
- Renamed the dashboard to RFID Device Hub: new header logo and favicon
- MobiControl tab: platform switch with device counts, one Filters panel (Status, Compliance, Group, Tag) in place of four dropdowns, removable active-filter chips
- Device compare now takes two or more devices; the first one ticked is the reference
- Toolbars tidied across the MobiControl tabs: Columns / Views / Export CSV grouped on the right, sticky table headers
- MobiControl device tag management, tag filter, and column / view menus for MobiControl and Portals
- App Management tab: Apps and App Policies merged into one tab with By App / By Policy views
- Device Audit tags open a device detail modal

Notes: first push of the device tags, App Management and Zebra Updates work (see 2026-12-07).

### Justin Rhoda
- SOTI Connect tab now lists every printer: the device fetch pages through the API's 100-device cap (#7)
- watch-and-run.ps1: a failed `git pull` or `npm install` now leaves the current server running and logs the error, instead of restarting onto old code
- watch-and-run.ps1: startup checks for node on PATH, missing node_modules and a missing .env; crashed node restarts within seconds instead of at the next poll, backing off up to 5 minutes (and logging node's last error lines) if it keeps crashing on startup; node is stopped on Ctrl+C
- watch-and-run.ps1 `-Log` switch for unattended runs (Task Scheduler): script log plus node stdout/stderr under `logs/`
- watch-and-run.ps1: an error during a poll (e.g. git not found under Task Scheduler) is now logged with its line number and the loop carries on, instead of silently stopping node and exiting with code 0; startup check for git on PATH
- package.json: `allowScripts` approves better-sqlite3's install script, which npm 12 (Node 26) blocks by default

Notes: machines that ran `npm install-scripts approve` locally have the same edit uncommitted; run `git checkout -- package.json` there before the next pull.

## 2026-12-07
### Edgar Lopez
- Zebra Updates tab (MobiControl menu): fleet device list with per-model target build, list / department / build grouping, CSV export
- Latest from Zebra: newest LifeGuard release per fleet model, read from zebra.com's public download feed
- Compare versions: fixes, new features and known-issue changes between any two builds
- Releases from zebra.com are listed automatically with fixes and known issues from the release notes
- Fixed Zebra fleet list showing no devices (was matching on model text that no longer includes the manufacturer)
- Removed the download & verify section; the tab is view-only and cannot push updates

Notes: the zebra.com feed is undocumented, so the lookup could break if Zebra changes their site.

## 2026-07-24
### Justin Rhoda
- Simple Print example port updated to 3002
- Dropped HTTP port check from ping dashboard; fixed Simple Print links for IP-based access
- Scan gun firmware/build version now shown in MobiControl table

## 2026-07-23
### Justin Rhoda
- Fixed reader REST API auth issue; firmware now cached across offline checks

## 2026-07-07
### Justin Rhoda
- Initial commit of the RFID dashboard
