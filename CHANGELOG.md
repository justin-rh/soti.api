# Changelog

All notable changes to this project are documented here.

Format: one `## YYYY-MM-DD` section per push (not per commit), with a subsection per author.
Only add/edit bullets under your own name to avoid merge conflicts. Newest date at top.
Add an optional `Notes:` line under your bullets to flag things to circle back on (e.g. affects another issue, needs verification, blocked on something).

## 2026-12-07
### Edgar Lopez
- Zebra Updates tab (MobiControl menu): fleet device list with per-model target build, list / department / build grouping, CSV export
- Latest from Zebra: newest LifeGuard release per fleet model, read from zebra.com's public download feed
- Compare versions: fixes, new features and known-issue changes between any two builds
- Releases from zebra.com are listed automatically with fixes and known issues from the release notes
- Fixed Zebra fleet list showing no devices (was matching on model text that no longer includes the manufacturer)
- Removed the download & verify section; the tab is view-only and cannot push updates

Notes: local only on branch `device-tags-zebra`, not pushed. The zebra.com feed is undocumented, so the lookup could break if Zebra changes their site.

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
