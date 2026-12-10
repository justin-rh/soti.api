/* =========================================================
   RFID Dashboard — Connect + MobiControl
   ========================================================= */

(function () {
  'use strict';

  const REFRESH_INTERVAL = 60;

  // ─── Shared state ────────────────────────────────────────────────────────────

  let activeTab = 'connect';

  // Header DOM refs (shared)
  let elLastUpdated, elCountdown, elRefreshBtn, elRefreshIndicator, elHeaderSubtitle;

  // The line under the site name. The site name is the same on every tab, so the
  // MobiControl tabs lead with the system they belong to.
  const TAB_SUBTITLES = {
    connect:      'Printer Monitoring Dashboard',
    mobicontrol:  'MobiControl - Devices',
    advsettings:  'MobiControl - Group Advanced Settings',
    mcapps:       'MobiControl - App Management - By App',
    profiles:     'MobiControl - Profiles',
    apppolicies:  'MobiControl - App Management - By Policy',
    ping:         'RFID Reader Status',
    portals:      'Portal Availability Monitor',
    reporting:    'MobiControl - Reports',
    zebraupdates: 'MobiControl - Zebra OS / LifeGuard Updates',
  };

  // Shown next to "Next refresh" on tabs that only reload on demand.
  const NO_AUTO_REFRESH = 'Off';

  // ─── Tab switching ───────────────────────────────────────────────────────────

  const MOBICONTROL_GROUP_TABS = ['mobicontrol', 'advsettings', 'mcapps', 'profiles', 'apppolicies', 'reporting', 'zebraupdates'];

  // "App Management" is one nav entry over two views (By App = mcapps, By Policy =
  // apppolicies). Both keep their own tab ids so views, saved views and header
  // state work unchanged; the nav entry just reopens whichever was used last.
  const APPMGMT_VIEWS = ['mcapps', 'apppolicies'];
  let lastAppMgmtView = 'mcapps';

  function switchTab(name) {
    if (name === 'appmgmt') name = lastAppMgmtView;
    if (APPMGMT_VIEWS.includes(name)) lastAppMgmtView = name;
    activeTab = name;

    document.querySelectorAll('.tab-btn[data-tab]').forEach((btn) => {
      const isActive = btn.dataset.tab === name;
      btn.classList.toggle('tab-btn--active', isActive);
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });

    document.querySelectorAll('.tab-dropdown-item').forEach((item) => {
      const isActive = item.dataset.tab === name || (item.dataset.tab === 'appmgmt' && APPMGMT_VIEWS.includes(name));
      item.classList.toggle('tab-dropdown-item--active', isActive);
    });
    const groupBtn = document.getElementById('mobicontrol-group-btn');
    if (groupBtn) groupBtn.classList.toggle('tab-btn--active', MOBICONTROL_GROUP_TABS.includes(name));

    document.querySelectorAll('.tab-content').forEach((div) => {
      div.classList.toggle('tab-content--active', div.id === 'tab-' + name);
    });

    if (name === 'mcapps') loadMcAppsIfNeeded();
    if (name === 'profiles' && !profilesTab.loaded) fetchProfilesList();
    if (name === 'apppolicies' && !appPoliciesTab.loaded) fetchAppPoliciesList();
    if (name === 'reporting') loadReportIfNeeded();
    if (name === 'zebraupdates' && !zebraTab.loaded) loadZebraUpdates();

    if (elHeaderSubtitle) elHeaderSubtitle.textContent = TAB_SUBTITLES[name] || '';

    // Sync header meta to active tab state
    if (name === 'ping') {
      const secsLeft = pingTab.nextRunMs > 0
        ? Math.max(0, Math.floor((pingTab.nextRunMs - Date.now()) / 1000)) : null;
      elCountdown.textContent   = pingTab.autoEnabled && secsLeft != null ? fmtPingCd(secsLeft) : '—';
      elLastUpdated.textContent = pingTab.lastRunText || '—';
    } else if (name === 'portals') {
      const secsLeft = portalsTab.nextRunMs > 0
        ? Math.max(0, Math.floor((portalsTab.nextRunMs - Date.now()) / 1000)) : null;
      elCountdown.textContent   = portalsTab.autoEnabled && secsLeft != null ? fmtPingCd(secsLeft) : '—';
      elLastUpdated.textContent = portalsTab.lastRunText || '—';
    } else if (name === 'advsettings') {
      elCountdown.textContent   = NO_AUTO_REFRESH;
      elLastUpdated.textContent = mcAdvLastUpdatedText || 'Not loaded yet';
    } else if (name === 'mcapps') {
      elCountdown.textContent   = NO_AUTO_REFRESH;
      elLastUpdated.textContent = mcAppsLastUpdatedText || 'Not loaded yet';
    } else if (name === 'profiles') {
      elCountdown.textContent   = NO_AUTO_REFRESH;
      elLastUpdated.textContent = profilesTab.lastUpdatedText || 'Not loaded yet';
    } else if (name === 'apppolicies') {
      elCountdown.textContent   = NO_AUTO_REFRESH;
      elLastUpdated.textContent = appPoliciesTab.lastUpdatedText || 'Not loaded yet';
    } else if (name === 'reporting') {
      elCountdown.textContent   = NO_AUTO_REFRESH;
      elLastUpdated.textContent = activeState().lastUpdatedText || 'Not loaded yet';
    } else if (name === 'zebraupdates') {
      elCountdown.textContent   = NO_AUTO_REFRESH;
      elLastUpdated.textContent = zebraTab.lastUpdatedText || 'Not loaded yet';
    } else {
      const st = name === 'connect' ? connect : mc;
      elCountdown.textContent   = st.countdownValue + 's';
      elLastUpdated.textContent = st.lastUpdatedText || '—';
    }
  }

  // ─── Shared utilities ────────────────────────────────────────────────────────

  function esc(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Renders a JS value as indented, HTML-escaped, syntax-colored JSON (keys, strings,
  // numbers, booleans/null each get their own span class — see .json-* in style.css).
  function highlightJson(value) {
    // Only escape &/</> here (not quotes) so the regex below can still match on literal " marks.
    const json = JSON.stringify(value, null, 2)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return json.replace(
      /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(?:true|false)\b|\bnull\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g,
      (match) => {
        let cls = 'json-number';
        if (/^"/.test(match))            cls = /:$/.test(match) ? 'json-key' : 'json-string';
        else if (/true|false/.test(match)) cls = 'json-boolean';
        else if (/null/.test(match))       cls = 'json-null';
        return `<span class="${cls}">${match}</span>`;
      }
    );
  }

  function relativeTime(date) {
    if (!(date instanceof Date) || isNaN(date)) return '<span class="cell-na">—</span>';
    const diff = Math.floor((Date.now() - date.getTime()) / 1000);
    if (diff < 0)         return 'just now';
    if (diff < 60)        return diff + 's ago';
    if (diff < 3600)      return Math.floor(diff / 60) + ' min ago';
    if (diff < 86400)     return Math.floor(diff / 3600) + ' hr' + (Math.floor(diff / 3600) !== 1 ? 's' : '') + ' ago';
    if (diff < 86400 * 7) return Math.floor(diff / 86400) + ' day' + (Math.floor(diff / 86400) !== 1 ? 's' : '') + ' ago';
    return date.toLocaleDateString();
  }

  function buildStatusBadge(isOnline) {
    if (isOnline) return '<span class="badge badge--online"><span class="badge-dot"></span>Online</span>';
    return '<span class="badge badge--offline"><span class="badge-dot"></span>Offline</span>';
  }

  // ─── Shared display helpers for the MobiControl tabs ─────────────────────────
  // One place each for dates, platform names and status pills, so every tab
  // shows the same thing the same way.

  const DATE_FMT = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

  // Accepts a Date, an ISO timestamp or a plain YYYY-MM-DD date. A plain date is a
  // calendar day, so it is built in local time (parsing it as UTC can shift it a day).
  function parseWhen(value) {
    if (value instanceof Date) return isNaN(value) ? null : value;
    if (!value) return null;
    const m = DATE_ONLY_RE.exec(String(value));
    const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(value);
    return isNaN(d) ? null : d;
  }

  // "5 min ago" for anything in the last 24 hours, otherwise "Nov 18, 2026".
  function fmtWhen(value) {
    const d = parseWhen(value);
    if (!d) return '';
    if (DATE_ONLY_RE.test(String(value))) return DATE_FMT.format(d);
    const diff = Math.floor((Date.now() - d.getTime()) / 1000);
    if (diff >= 0 && diff < 86400) {
      if (diff < 60)   return diff + 's ago';
      if (diff < 3600) return Math.floor(diff / 60) + ' min ago';
      const hrs = Math.floor(diff / 3600);
      return hrs + ' hr' + (hrs !== 1 ? 's' : '') + ' ago';
    }
    return DATE_FMT.format(d);
  }

  // Table-cell version of fmtWhen: the exact timestamp shows on hover.
  function whenHtml(value) {
    const d = parseWhen(value);
    if (!d) return '<span class="cell-na">—</span>';
    const full = DATE_ONLY_RE.test(String(value)) ? DATE_FMT.format(d) : d.toLocaleString();
    return `<span title="${esc(full)}">${esc(fmtWhen(value))}</span>`;
  }

  // MobiControl's API names ("AndroidPlus", "AppleIOS", "InternalApplication") → plain words.
  const PLATFORM_LABELS = {
    androidplus: 'Android', android: 'Android', androidenterprise: 'Android', androidwork: 'Android',
    apple: 'Apple', appleios: 'iOS', ios: 'iOS',
    applemac: 'macOS', applemacuser: 'macOS', applemacdevice: 'macOS', macos: 'macOS',
    windows: 'Windows', windowsmodern: 'Windows', linux: 'Linux',
    internalapplication: 'Enterprise', enterprise: 'Enterprise',
  };

  function platformLabel(raw) {
    if (!raw) return '';
    return PLATFORM_LABELS[String(raw).toLowerCase().replace(/[^a-z]/g, '')] || String(raw);
  }

  // Coloured by platform, the same colours as the platform switch and cards.
  // `key` is given when the name alone can't tell (a Mac reports "Apple").
  function buildPlatformBadge(platform, key) {
    if (!platform) return '<span class="cell-na">—</span>';
    const k = key || mcPlatformKey({ platform });
    return `<span class="badge badge--platform platform-chip--${k}">${esc(platformLabel(platform))}</span>`;
  }

  // One tick-box filter in a Filters panel (By App, By Policy, Profiles).
  //   key      its name in the panel markup
  //   label    what the panel and chips call it ("Source", "Platform")
  //   options  () => [{ value, count }] — built each time the panel opens
  //   text     value => what to show for it (the value itself when left out)
  function makeTickFilter({ key, label, options, text }) {
    const f = { key, label, options, text: text || ((v) => v), values: new Set() };
    f.labels = () => [...f.values].map(f.text);
    // Views saved before the panel held one value as plain text.
    f.fromSaved = (v) => { f.values = new Set(Array.isArray(v) ? v : v ? [v] : []); };
    // For the summary cards: is the filter set to just these values, and
    // switch it between just these values and off.
    f.isExactly = (vals) => f.values.size === vals.length && vals.every((v) => f.values.has(v));
    f.toggleExactly = (vals) => { f.values = new Set(f.isExactly(vals) ? [] : vals); };
    // What the collapsed row says: "Any", the one value, or a count.
    f.summaryText = () => {
      const picked = [...f.values];
      if (!picked.length) return 'Any';
      return picked.length === 1 ? f.text(picked[0]) : `${picked.length} selected`;
    };
    return f;
  }

  // A Filters button over one or more tick filters: the same panel, count badge
  // and removable chips as the Devices tab. The page has <prefix>-filters-btn,
  // -filters-count, -filters-dropdown and -active-filters. onChange is called
  // after a tick or a chip removal.
  function makeFilterPanel({ prefix, filters, onChange }) {
    const p  = {};
    const el = (suffix) => document.getElementById(`${prefix}-${suffix}`);
    const byKey = (key) => filters.find((f) => f.key === key);
    // The panel is one list of filters; this is the one whose values are showing.
    let openKey = filters[0].key;

    p.clear  = () => filters.forEach((f) => f.values.clear());
    p.labels = () => filters.flatMap((f) => f.labels());

    p.renderPanel = () => {
      el('filters-dropdown').innerHTML = filters.map((f) => {
        const rows = f.options().map((o) => `
          <label class="tab-dropdown-checkbox-item filters-option">
            <input type="checkbox" data-filter="${f.key}" value="${esc(o.value)}"${f.values.has(o.value) ? ' checked' : ''}>
            <span class="filters-option-label">${esc(f.text(o.value))}</span>
            <span class="filters-option-count">${o.count}</span>
          </label>`).join('');
        const open = openKey === f.key;
        return `
        <div class="filters-section${open ? ' is-open' : ''}" data-section="${f.key}">
          <button type="button" class="filters-head" aria-expanded="${open}">
            <span class="filters-head-label">${esc(f.label)}</span>
            <span class="filters-head-value${f.values.size ? ' has-value' : ''}">${esc(f.summaryText())}</span>
            <span class="tab-chevron">▾</span>
          </button>
          <div class="filters-body"><div class="filters-options">${rows || '<div class="tab-dropdown-empty">None available</div>'}</div></div>
        </div>`;
      }).join('');
    };

    // The count on the Filters button and the chips under the toolbar.
    p.renderSummary = () => {
      const total = filters.reduce((n, f) => n + f.values.size, 0);
      el('filters-count').textContent = total;
      el('filters-count').classList.toggle('hidden', total === 0);
      el('filters-btn').classList.toggle('btn--filters-on', total > 0);
      el('active-filters').classList.toggle('hidden', total === 0);
      el('active-filters').innerHTML = filters.flatMap((f) => [...f.values].map((v) => `
        <span class="filter-chip">
          <span class="filter-chip-key">${esc(f.label)}</span>${esc(f.text(v))}
          <button type="button" class="filter-chip-remove" data-filter="${f.key}" data-value="${esc(v)}"
                  aria-label="Remove ${esc(f.label)} filter ${esc(f.text(v))}">✕</button>
        </span>`)).join('');
    };

    p.init = () => {
      const panel = el('filters-dropdown');
      el('filters-btn').addEventListener('click', p.renderPanel);
      setupDropdown(`${prefix}-filters-btn`, `${prefix}-filters-dropdown`);
      panel.addEventListener('change', (ev) => {
        const cb = ev.target.closest('input[data-filter]');
        if (!cb) return;
        const f = byKey(cb.dataset.filter);
        if (cb.checked) f.values.add(cb.value);
        else f.values.delete(cb.value);
        const value = cb.closest('.filters-section').querySelector('.filters-head-value');
        value.textContent = f.summaryText();
        value.classList.toggle('has-value', f.values.size > 0);
        onChange();
      });
      // Clicking a filter's row shows its values and tucks the others away.
      panel.addEventListener('click', (ev) => {
        const head = ev.target.closest('.filters-head');
        if (!head) return;
        const key = head.closest('.filters-section').dataset.section;
        openKey = openKey === key ? null : key;
        panel.querySelectorAll('.filters-section').forEach((sec) => {
          const open = sec.dataset.section === openKey;
          sec.classList.toggle('is-open', open);
          sec.querySelector('.filters-head').setAttribute('aria-expanded', open);
        });
      });
      el('active-filters').addEventListener('click', (ev) => {
        const btn = ev.target.closest('.filter-chip-remove');
        if (!btn) return;
        byKey(btn.dataset.filter).values.delete(btn.dataset.value);
        onChange();
      });
    };
    return p;
  }

  // Show a summary card as on or off (its filter is set / not set).
  function markCard(gridId, card, on) {
    const cardEl = document.querySelector(`#${gridId} .card--clickable[data-card="${card}"]`);
    if (!cardEl) return;
    cardEl.classList.toggle('is-active', on);
    cardEl.setAttribute('aria-pressed', on);
  }

  // The values a list of policies or profiles has for one field (family, status), with counts.
  function familyOptions(items, familyOf, picked) {
    const all = [...new Set([...items.map(familyOf).filter(Boolean), ...picked])].sort();
    return all.map((fam) => ({ value: fam, count: items.filter((x) => familyOf(x) === fam).length }));
  }

  // Summary cards that act as buttons: a click, Enter or Space on one calls fn
  // with the card's data-card value.
  function onCardActivate(container, fn) {
    container.addEventListener('click', (ev) => {
      const cardEl = ev.target.closest('.card--clickable');
      if (cardEl) fn(cardEl.dataset.card);
    });
    container.addEventListener('keydown', (ev) => {
      if ((ev.key !== 'Enter' && ev.key !== ' ') || !ev.target.classList.contains('card--clickable')) return;
      ev.preventDefault();
      fn(ev.target.dataset.card);
    });
  }

  // Assigned / Disabled / Draft pill used by the Profiles and App Policy lists.
  function buildAssignmentPill(status) {
    if (!status) return '<span class="cell-na">—</span>';
    const cls = status === 'Assigned' ? 'badge--online' : status === 'Draft' ? 'badge--warn' : 'badge--neutral';
    return `<span class="badge ${cls}">${esc(status)}</span>`;
  }

  function buildBatteryCell(battery) {
    if (battery === null || battery === undefined) return '<span class="battery-na">—</span>';
    const pct = parseFloat(battery);
    let cls = 'battery-high';
    if (pct < 20) cls = 'battery-low';
    else if (pct < 50) cls = 'battery-mid';
    return `<span class="${cls}">${Math.round(pct)}%</span>`;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //   View & Column Management (shared across tabs)
  // ═══════════════════════════════════════════════════════════════════════════

  // ── CSV export (shared by every tab) ───────────────────────────────────────

  // One CSV cell. Numbers are written as they are, so 0 stays 0. Text that Excel
  // would run as a formula (it starts with = + - or @) gets a leading apostrophe,
  // and text holding a comma, quote or line break is quoted.
  function csvCell(value) {
    if (value === null || value === undefined) return '';
    let s = String(value);
    if (typeof value !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  // Asks what to call an export. The box starts with the default name; leaving it
  // blank keeps the default, Cancel returns null (no export). Characters Windows
  // does not allow in file names become "_", and ".csv" is added when missing.
  function askCsvFileName(defaultName) { return askFileName(defaultName, 'csv'); }

  // Saves data as a readable JSON file, asking for the name first. Returns
  // false when the name box was cancelled.
  function downloadJsonFile(defaultName, data) {
    const filename = askFileName(defaultName, 'json');
    if (filename === null) return false;
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  }

  function downloadBlob(filename, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Builds a ZIP from [{ name, text }]. The files are stored as they are (not
  // compressed), which needs no library and opens in Windows like any other ZIP.
  function zipBlob(files) {
    const table = zipBlob.table || (zipBlob.table = Array.from({ length: 256 }, (_, n) => {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      return c >>> 0;
    }));
    const crc32 = (bytes) => {
      let c = 0xFFFFFFFF;
      for (let i = 0; i < bytes.length; i++) c = table[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
      return (c ^ 0xFFFFFFFF) >>> 0;
    };
    const enc  = new TextEncoder();
    const now  = new Date();
    const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const header = (size, fill) => { const v = new DataView(new ArrayBuffer(size)); fill(v); return new Uint8Array(v.buffer); };

    const parts = [];
    const central = [];
    let offset = 0;
    files.forEach((f) => {
      const name = enc.encode(f.name);
      const data = enc.encode(f.text);
      const crc  = crc32(data);
      // Shared by the entry's own header and its line in the index at the end.
      const common = (v, at) => {
        v.setUint16(at, 20, true);           // ZIP version needed
        v.setUint16(at + 2, 0x0800, true);   // file names are UTF-8
        v.setUint16(at + 4, 0, true);        // stored, not compressed
        v.setUint16(at + 6, time, true);
        v.setUint16(at + 8, date, true);
        v.setUint32(at + 10, crc, true);
        v.setUint32(at + 14, data.length, true);
        v.setUint32(at + 18, data.length, true);
        v.setUint16(at + 22, name.length, true);
      };
      const local = header(30, (v) => { v.setUint32(0, 0x04034b50, true); common(v, 4); });
      const where = offset;
      central.push(header(46, (v) => {
        v.setUint32(0, 0x02014b50, true);
        v.setUint16(4, 20, true);
        common(v, 6);
        v.setUint32(42, where, true);
      }), name);
      parts.push(local, name, data);
      offset += local.length + name.length + data.length;
    });
    const centralSize = central.reduce((n, p) => n + p.length, 0);
    const end = header(22, (v) => {
      v.setUint32(0, 0x06054b50, true);
      v.setUint16(8, files.length, true);
      v.setUint16(10, files.length, true);
      v.setUint32(12, centralSize, true);
      v.setUint32(16, offset, true);
    });
    return new Blob([...parts, ...central, end], { type: 'application/zip' });
  }

  function askFileName(defaultName, ext) {
    const typed = window.prompt(`Name this ${ext.toUpperCase()} file (leave blank for the default):`, defaultName);
    if (typed === null) return null;
    const name = typed.trim().replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/[. ]+$/, '');
    if (!name || name.toLowerCase() === `.${ext}`) return defaultName;
    return name.toLowerCase().endsWith(`.${ext}`) ? name : `${name}.${ext}`;
  }

  function downloadCsvData(defaultName, headers, rows) {
    const filename = askCsvFileName(defaultName);
    if (filename === null) return;
    const lines = [headers, ...rows].map((row) => row.map(csvCell).join(','));
    // The leading marker tells Excel the file is UTF-8, so characters like "–" survive.
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Dates in exports are local time as "2026-12-08 14:05" (date-only values stay
  // "2026-12-08"), which Excel reads as a real date and sorts correctly.
  function csvDateTime(value) {
    const d = parseWhen(value);
    if (!d) return '';
    const two = (n) => String(n).padStart(2, '0');
    const day = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
    return DATE_ONLY_RE.test(String(value)) ? day : `${day} ${two(d.getHours())}:${two(d.getMinutes())}`;
  }

  // The label of a filter dropdown's current choice, or '' when it is on "All".
  function filterLabel(selectEl) {
    return selectEl && selectEl.value ? selectEl.options[selectEl.selectedIndex].text.trim() : '';
  }

  // Export file names say what is in the file: <base>-<filters>-<date>.csv, e.g.
  // mobicontrol-devices-Android-Offline-2026-12-08.csv. No filter reads "all". A
  // search adds "filtered"; the search text itself stays out of the name.
  function exportFileName(base, filters, searched) {
    const slug = (p) => String(p).trim().replace(/\s*-\s*/g, '-').replace(/[^A-Za-z0-9.-]+/g, '_').replace(/^_+|_+$/g, '');
    const parts = (filters || []).map((p) => (p ? slug(p) : '')).filter(Boolean);
    if (!parts.length) parts.push('all');
    if (searched) parts.push('filtered');
    // Local calendar date: toISOString() is UTC and rolls to tomorrow in the evening.
    parts.push(csvDateTime(new Date()).slice(0, 10));
    return `${slug(base)}-${parts.join('-')}.csv`;
  }

  // Generic view management
  const viewStates = {
    connect: { hidden: new Set(), views: [], activeId: null },
    mobicontrol: { hidden: new Set(), views: [], activeId: null },
    portals: { hidden: new Set(), views: [], activeId: null },
    profiles: { hidden: new Set(), views: [], activeId: null },
    apppolicies: { hidden: new Set(), views: [], activeId: null },
  };

  async function loadViews(scope) {
    try {
      const res = await fetch(`/api/views/${scope}`);
      const data = await res.json();
      viewStates[scope].views = data.views || [];
    } catch (_) {
      viewStates[scope].views = [];
    }
  }

  function renderColumnsDropdown(scope, allColumns, hiddenColsSet) {
    const list = document.getElementById(`${scope}-columns-list`);
    if (!list) return;
    list.innerHTML = allColumns.map((col) => {
      const isHidden = hiddenColsSet.has(col.key);
      return `
        <label class="tab-dropdown-item" style="display:flex;align-items:center;gap:8px;padding:4px 8px;">
          <input type="checkbox" class="col-toggle" data-col="${col.key}" ${!isHidden ? 'checked' : ''} style="cursor:pointer;" />
          <span style="cursor:pointer;flex:1;">${col.label}</span>
        </label>
      `;
    }).join('');
    list.querySelectorAll('.col-toggle').forEach((cb) => {
      cb.addEventListener('change', () => {
        if (cb.checked) hiddenColsSet.delete(cb.dataset.col);
        else hiddenColsSet.add(cb.dataset.col);
        // A column toggled by hand is no longer auto-hidden or auto-shown.
        if (scope === 'mobicontrol') { mcAuto.touched.add(cb.dataset.col); mcAuto.hidden.delete(cb.dataset.col); }
        // Trigger re-render based on scope
        if (scope === 'connect') renderConnectTable();
        else if (scope === 'mobicontrol') renderMcTable();
        else if (scope === 'portals') renderPortalsTable();
        else if (scope === 'apppolicies') renderAppPoliciesList();
        else if (scope === 'profiles') renderProfilesList();
      });
    });
  }

  function toggleColumnDropdown(scope) {
    const btn = document.getElementById(`${scope}-columns-btn`);
    const dropdown = document.getElementById(`${scope}-columns-dropdown`);
    if (!dropdown) return;
    const isOpen = !dropdown.classList.contains('hidden');
    if (isOpen) dropdown.classList.add('hidden');
    else dropdown.classList.remove('hidden');
    btn.setAttribute('aria-expanded', !isOpen);
  }

  function toggleViewsDropdown(scope) {
    const btn = document.getElementById(`${scope}-views-btn`);
    const dropdown = document.getElementById(`${scope}-views-dropdown`);
    if (!dropdown) return;
    const isOpen = !dropdown.classList.contains('hidden');
    if (isOpen) dropdown.classList.add('hidden');
    else dropdown.classList.remove('hidden');
    btn.setAttribute('aria-expanded', !isOpen);
  }

  async function saveView(scope, renderFn, configFn) {
    const name = window.prompt('Name this view:');
    if (!name || !name.trim()) return;
    try {
      const res = await fetch(`/api/views/${scope}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), config: configFn() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save');
      await loadViews(scope);
      renderFn(scope);
    } catch (e) {
      alert('Could not save view: ' + e.message);
    }
  }

  // Apply column visibility by adding CSS rules
  function applyColumnVisibility(scope, table, columns) {
    const hidden = viewStates[scope].hidden;
    const style = document.getElementById(`${scope}-col-visibility`);
    if (style) style.remove();

    const newStyle = document.createElement('style');
    newStyle.id = `${scope}-col-visibility`;

    const rules = columns
      .map((col, idx) => {
        if (!hidden.has(col.key)) return null;
        // Hide both th and td for the column using original index
        const thSelector = `#${table} thead th:nth-child(${idx + 1})`;
        const tdSelector = `#${table} tbody td:nth-child(${idx + 1})`;
        return `${thSelector}, ${tdSelector} { display: none; }`;
      })
      .filter(Boolean)
      .join('\n');

    if (rules) newStyle.textContent = rules;
    document.head.appendChild(newStyle);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //   SOTI CONNECT TAB
  // ═══════════════════════════════════════════════════════════════════════════

  const connect = {
    devices:        [],
    countdownValue: REFRESH_INTERVAL,
    countdownTimer: null,
    lastUpdatedText: '',
    sort:           { key: null, dir: 'asc' },
    simplePrintUrl: '',
    el:             {},
  };

  async function initConnect() {
    const e = connect.el;
    e.errorBanner     = document.getElementById('error-banner');
    e.errorMessage    = document.getElementById('error-message');
    e.statTotal       = document.getElementById('stat-total');
    e.statOnline      = document.getElementById('stat-online');
    e.statOffline     = document.getElementById('stat-offline');
    e.statAlerts      = document.getElementById('stat-alerts');
    e.filterSearch    = document.getElementById('filter-search');
    e.filterStatus    = document.getElementById('filter-status');
    e.filterGroup     = document.getElementById('filter-group');
    e.btnClear        = document.getElementById('clear-filters');
    e.tableBody       = document.getElementById('table-body');
    e.noResults       = document.getElementById('no-results');
    e.rowCount        = document.getElementById('row-count');
    e.tableHeaders    = document.querySelectorAll('#printer-table th[data-sort]');

    e.filterSearch.addEventListener('input', renderConnectTable);
    e.filterStatus.addEventListener('change', renderConnectTable);
    e.filterGroup.addEventListener('change', renderConnectTable);
    e.btnClear.addEventListener('click', () => {
      e.filterSearch.value = '';
      e.filterStatus.value = '';
      e.filterGroup.value  = '';
      renderConnectTable();
    });
    e.tableBody.addEventListener('click', handleConnectActionClick);

    e.tableHeaders.forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.dataset.sort;
        if (connect.sort.key === key) {
          connect.sort.dir = connect.sort.dir === 'asc' ? 'desc' : 'asc';
        } else {
          connect.sort.key = key;
          connect.sort.dir = 'asc';
        }
        updateConnectSortHeaders();
        renderConnectTable();
      });
    });

    // Column and view management for Connect
    const connectColumns = [
      { key: 'name', label: 'Name' },
      { key: 'model', label: 'Model' },
      { key: 'group', label: 'Group' },
      { key: 'ip', label: 'IP Address' },
      { key: 'status', label: 'Status' },
      { key: 'battery', label: 'Battery' },
      { key: 'lastSeen', label: 'Last Contact' },
      { key: 'firmware', label: 'Firmware' },
      { key: 'description', label: 'Description' },
      { key: 'alert', label: 'Alert' },
      { key: 'rfid', label: 'RFID' },
      { key: 'activity', label: 'Activity' },
    ];
    renderColumnsDropdown('connect', connectColumns, viewStates.connect.hidden);

    const connectCsvBtn = document.getElementById('connect-csv-btn');
    if (connectCsvBtn) {
      connectCsvBtn.addEventListener('click', () => {
        const headers = ['Name', 'Model', 'Group', 'IP', 'Status', 'Battery', 'Last Seen', 'Firmware', 'Description', 'Alert', 'RFID', 'Activity'];
        // Exports the filtered rows, in the sort shown on screen.
        const rows = sortConnectDevices(filterConnectDevices(connect.devices)).map((d) => [
          d.name || '',
          d.model || '',
          d.group || '',
          d.ip || '',
          d.connectionStatus === 1 ? 'Online' : 'Offline',
          d.battery !== null ? `${d.battery}%` : '',
          d.lastSeen || '',
          d.firmware || '',
          d.description || '',
          d.hasAlert ? (d.alert?.id || 'Alert') : '',
          d.voidCount !== null ? `${d.voidCount} void` : '',
          d.printActivity?.state || '',
        ]);
        const f = connect.el;
        const filters = [filterLabel(f.filterStatus), filterLabel(f.filterGroup)];
        downloadCsvData(exportFileName('soti-printers', filters, f.filterSearch.value.trim()), headers, rows);
      });
    }

    const connectSaveViewBtn = document.getElementById('connect-save-view-btn');
    if (connectSaveViewBtn) {
      connectSaveViewBtn.addEventListener('click', () => {
        saveView('connect', renderConnectViewsMenu, () => ({
          search: connect.el.filterSearch.value,
          status: connect.el.filterStatus.value,
          group: connect.el.filterGroup.value,
          sortKey: connect.sort.key,
          sortDir: connect.sort.dir,
          hiddenCols: [...viewStates.connect.hidden],
        }));
      });
    }

    await loadViews('connect');
    renderConnectViewsMenu();

    startConnectCountdown();
    refreshConnect();
  }

  function renderConnectViewsMenu() {
    const list = document.getElementById('connect-views-list');
    if (!list) return;

    const activeView = viewStates.connect.views.find((v) => String(v.id) === viewStates.connect.activeId);
    const btn = document.getElementById('connect-views-btn');
    if (btn) {
      btn.innerHTML = activeView
        ? `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#10b981;margin-right:4px;vertical-align:middle;"></span>View: ${esc(activeView.name)} <span class="tab-chevron">▾</span>`
        : `Views <span class="tab-chevron">▾</span>`;
    }

    const defaultRow = `
      <button type="button" class="tab-dropdown-item ${viewStates.connect.activeId === null ? 'tab-dropdown-item--active' : ''}" data-connect-view-default>
        <span class="tab-dropdown-item-dot"></span>Default (all columns)
      </button>`;

    if (!viewStates.connect.views.length) {
      list.innerHTML = defaultRow + '<div class="tab-dropdown-empty">No saved views yet</div>';
    } else {
      list.innerHTML = defaultRow + viewStates.connect.views.map((v) => `
        <div class="tab-dropdown-view-row">
          <button type="button" class="tab-dropdown-item ${viewStates.connect.activeId === String(v.id) ? 'tab-dropdown-item--active' : ''}" data-connect-view-id="${v.id}">
            <span class="tab-dropdown-item-dot"></span>${esc(v.name)}
          </button>
          <button type="button" class="tab-dropdown-view-delete" data-connect-view-delete="${v.id}" title="Delete view">✕</button>
        </div>
      `).join('');
    }

    const defaultBtn = list.querySelector('[data-connect-view-default]');
    if (defaultBtn) {
      defaultBtn.addEventListener('click', () => {
        connect.el.filterSearch.value = '';
        connect.el.filterStatus.value = '';
        connect.el.filterGroup.value = '';
        viewStates.connect.hidden.clear();
        connect.sort = { key: null, dir: 'asc' };
        viewStates.connect.activeId = null;
        renderColumnsDropdown('connect', [
          { key: 'name', label: 'Name' },
          { key: 'model', label: 'Model' },
          { key: 'group', label: 'Group' },
          { key: 'ip', label: 'IP Address' },
          { key: 'status', label: 'Status' },
          { key: 'battery', label: 'Battery' },
          { key: 'lastSeen', label: 'Last Contact' },
          { key: 'firmware', label: 'Firmware' },
          { key: 'description', label: 'Description' },
          { key: 'alert', label: 'Alert' },
          { key: 'rfid', label: 'RFID' },
          { key: 'activity', label: 'Activity' },
        ], viewStates.connect.hidden);
        renderConnectViewsMenu();
        renderConnectTable();
        document.getElementById('connect-views-dropdown').classList.add('hidden');
      });
    }

    list.querySelectorAll('[data-connect-view-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const view = viewStates.connect.views.find((v) => String(v.id) === btn.dataset.connectViewId);
        if (!view) return;
        connect.el.filterSearch.value = view.config.search || '';
        connect.el.filterStatus.value = view.config.status || '';
        connect.el.filterGroup.value = view.config.group || '';
        viewStates.connect.hidden = new Set(view.config.hiddenCols || []);
        connect.sort = { key: view.config.sortKey || null, dir: view.config.sortDir || 'asc' };
        viewStates.connect.activeId = String(view.id);
        renderColumnsDropdown('connect', [
          { key: 'name', label: 'Name' },
          { key: 'model', label: 'Model' },
          { key: 'group', label: 'Group' },
          { key: 'ip', label: 'IP Address' },
          { key: 'status', label: 'Status' },
          { key: 'battery', label: 'Battery' },
          { key: 'lastSeen', label: 'Last Contact' },
          { key: 'firmware', label: 'Firmware' },
          { key: 'description', label: 'Description' },
          { key: 'alert', label: 'Alert' },
          { key: 'rfid', label: 'RFID' },
          { key: 'activity', label: 'Activity' },
        ], viewStates.connect.hidden);
        updateConnectSortHeaders();
        renderConnectViewsMenu();
        renderConnectTable();
        document.getElementById('connect-views-dropdown').classList.add('hidden');
      });
    });

    list.querySelectorAll('[data-connect-view-delete]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn.dataset.connectViewDelete;
        if (viewStates.connect.activeId === String(id)) viewStates.connect.activeId = null;
        try {
          await fetch(`/api/views/connect/${id}`, { method: 'DELETE' });
          await loadViews('connect');
          renderConnectViewsMenu();
        } catch (_) {}
      });
    });

    // Add Save View button at the bottom
    const divider = document.createElement('div');
    divider.className = 'tab-dropdown-divider';
    list.appendChild(divider);

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'tab-dropdown-item';
    saveBtn.textContent = '💾 Save Current View';
    saveBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      saveView('connect', renderConnectViewsMenu, () => ({
        search: connect.el.filterSearch.value,
        status: connect.el.filterStatus.value,
        group: connect.el.filterGroup.value,
        sortKey: connect.sort.key,
        sortDir: connect.sort.dir,
        hiddenCols: [...viewStates.connect.hidden],
      }));
    });
    list.appendChild(saveBtn);
  }

  function startConnectCountdown() {
    if (connect.countdownTimer) clearInterval(connect.countdownTimer);
    connect.countdownTimer = setInterval(() => {
      connect.countdownValue = Math.max(0, connect.countdownValue - 1);
      if (activeTab === 'connect') elCountdown.textContent = connect.countdownValue + 's';
      if (connect.countdownValue <= 0) refreshConnect();
    }, 1000);
  }

  async function refreshConnect() {
    connect.countdownValue = REFRESH_INTERVAL;
    if (activeTab === 'connect') {
      elCountdown.textContent = connect.countdownValue + 's';
      setRefreshing(true);
    }

    try {
      // Load config once
      if (!connect.simplePrintUrl) {
        try {
          const cfgRes = await fetch('/api/config');
          if (cfgRes.ok) {
            const cfg = await cfgRes.json();
            connect.simplePrintUrl = cfg.simplePrintUrl || '';
          }
        } catch (_) {}
      }

      const res = await fetch('/api/devices');
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      const data = await res.json();

      connect.devices = data.devices || [];
      connect.lastUpdatedText = data.lastUpdated ? new Date(data.lastUpdated).toLocaleTimeString() : '';

      if (activeTab === 'connect') {
        elLastUpdated.textContent = connect.lastUpdatedText;
        hideError(connect.el.errorBanner);
      }

      updateConnectSummary(data.summary);
      populateSelectFromData(connect.el.filterGroup, connect.devices.map((d) => d.group));
      renderConnectTable();
    } catch (err) {
      showError(connect.el.errorBanner, connect.el.errorMessage, err.message);
      if (connect.devices.length > 0) renderConnectTable();
    } finally {
      if (activeTab === 'connect') setRefreshing(false);
    }
  }

  function updateConnectSummary(s) {
    if (!s) return;
    connect.el.statTotal.textContent   = s.total   ?? '—';
    connect.el.statOnline.textContent  = s.online  ?? '—';
    connect.el.statOffline.textContent = s.offline ?? '—';
    connect.el.statAlerts.textContent  = s.alerts  ?? '—';
  }

  function updateConnectSortHeaders() {
    connect.el.tableHeaders.forEach((th) => {
      th.classList.remove('sort-asc', 'sort-desc');
      const icon = th.querySelector('.sort-icon');
      if (icon) icon.textContent = '↕';
    });
    if (!connect.sort.key) return;
    const active = document.querySelector(`#printer-table th[data-sort="${connect.sort.key}"]`);
    if (!active) return;
    active.classList.add(connect.sort.dir === 'asc' ? 'sort-asc' : 'sort-desc');
    const icon = active.querySelector('.sort-icon');
    if (icon) icon.textContent = connect.sort.dir === 'asc' ? '↑' : '↓';
  }

  function filterConnectDevices(devices) {
    const q      = connect.el.filterSearch.value.trim().toLowerCase();
    const status = connect.el.filterStatus.value;
    const group  = connect.el.filterGroup.value;
    return devices.filter((d) => {
      if (q) {
        if (![d.name, d.model, d.ip, d.serial, d.description].join(' ').toLowerCase().includes(q)) return false;
      }
      if (status === 'alert') { if (!d.hasAlert) return false; }
      else if (status) { if (d.status !== status) return false; }
      if (group && d.group !== group) return false;
      return true;
    });
  }

  function sortConnectDevices(devices) {
    if (!connect.sort.key) return devices;
    return [...devices].sort((a, b) => {
      let va = a[connect.sort.key];
      let vb = b[connect.sort.key];
      if (connect.sort.key === 'printActivity') { va = activityRank(a.printActivity); vb = activityRank(b.printActivity); }
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      if (connect.sort.key === 'battery') { va = parseFloat(va) || 0; vb = parseFloat(vb) || 0; }
      if (connect.sort.key === 'status')  { va = va === 'Online' ? 0 : 1; vb = vb === 'Online' ? 0 : 1; }
      if (connect.sort.key === 'lastSeen') { va = va ? new Date(va).getTime() : 0; vb = vb ? new Date(vb).getTime() : 0; }
      let cmp = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb));
      return connect.sort.dir === 'asc' ? cmp : -cmp;
    });
  }

  function renderConnectTable() {
    const filtered = filterConnectDevices(connect.devices);
    const sorted   = sortConnectDevices(filtered);
    const table    = document.getElementById('printer-table');

    if (sorted.length === 0 && connect.devices.length > 0) {
      connect.el.noResults.classList.remove('hidden');
      table.style.display = 'none';
    } else {
      connect.el.noResults.classList.add('hidden');
      table.style.display = '';
    }

    connect.el.rowCount.textContent = connect.devices.length > 0
      ? `Showing ${sorted.length} of ${connect.devices.length} printers` : '';

    const frag = document.createDocumentFragment();
    sorted.forEach((d) => frag.appendChild(buildConnectRow(d)));
    connect.el.tableBody.innerHTML = '';
    connect.el.tableBody.appendChild(frag);

    // Apply column visibility
    const connectColumns = [
      { key: 'name', label: 'Name' },
      { key: 'model', label: 'Model' },
      { key: 'group', label: 'Group' },
      { key: 'ip', label: 'IP Address' },
      { key: 'status', label: 'Status' },
      { key: 'battery', label: 'Battery' },
      { key: 'lastSeen', label: 'Last Contact' },
      { key: 'firmware', label: 'Firmware' },
      { key: 'description', label: 'Description' },
      { key: 'alert', label: 'Alert' },
      { key: 'rfid', label: 'RFID' },
      { key: 'activity', label: 'Activity' },
    ];
    applyColumnVisibility('connect', 'printer-table', connectColumns);
  }

  function simplePrintBaseUrl() {
    if (!connect.simplePrintUrl) return null;
    try {
      const u = new URL(connect.simplePrintUrl);
      // The Simple Print helper runs alongside whatever machine is viewing the
      // dashboard, so route to it using the host the page was loaded from
      // (localhost or an IP) rather than whatever host is baked into the config.
      u.hostname = window.location.hostname;
      return u.toString().replace(/\/$/, '');
    } catch (_) {
      return connect.simplePrintUrl;
    }
  }

  function buildConnectRow(d) {
    const tr = document.createElement('tr');
    if (d.connectionStatus !== 1) tr.classList.add('row-offline');
    if (d.hasAlert)                tr.classList.add('row-alert');

    const printBase = simplePrintBaseUrl();
    const printHref = printBase && d.ip
      ? `${printBase}?labelName=${encodeURIComponent(d.name)}&ip=${encodeURIComponent(d.ip)}`
      : null;

    tr.innerHTML = [
      `<td>${printHref ? `<a href="${printHref}" target="_blank" rel="noopener" class="cell-name-link">${esc(d.name)}</a>` : `<span class="cell-name">${esc(d.name)}</span>`}</td>`,
      `<td><span class="cell-model" title="${esc(d.model)}">${esc(d.model) || '<span class="cell-na">—</span>'}</span></td>`,
      `<td class="cell-group">${buildGroupCell(d)}</td>`,
      `<td class="cell-ip">${printHref ? `<a href="${printHref}" target="_blank" rel="noopener" class="cell-ip-link">${esc(d.ip)}</a>` : esc(d.ip) || '<span class="cell-na">—</span>'}</td>`,
      `<td>${buildStatusBadge(d.connectionStatus === 1)}</td>`,
      `<td class="cell-battery">${buildBatteryCell(d.battery)}</td>`,
      `<td class="cell-lastseen">${relativeTime(new Date(d.lastSeen))}</td>`,
      `<td class="cell-firmware">${esc(d.firmware) || '<span class="cell-na">—</span>'}</td>`,
      `<td class="cell-description">${esc(d.description) || '<span class="cell-na">—</span>'}</td>`,
      `<td>${buildAlertCell(d)}</td>`,
      `<td class="cell-rfid">${buildRfidCell(d)}</td>`,
      `<td class="cell-activity">${buildActivityCell(d)}</td>`,
      `<td class="cell-actions">${buildConnectActionButtons(d)}</td>`,
    ].join('');
    return tr;
  }

  function buildGroupCell(d) {
    if (!d.group || d.group === 'Unknown') return '<span class="cell-na">—</span>';
    if (d.groupPath && d.groupPath !== d.group)
      return `<span class="group-tooltip" title="${esc(d.groupPath)}">${esc(d.group)}</span>`;
    return esc(d.group);
  }

  function buildAlertCell(d) {
    if (!d.hasAlert || !d.alert) return '<span class="cell-na">—</span>';
    const cls   = d.alert.type === 'WARNING' ? 'cell-alert-text' : 'cell-alert-text alert-critical';
    const title = d.alert.timestamp ? esc(d.alert.type + ' — ' + d.alert.timestamp) : esc(d.alert.type);
    return `<span class="${cls}" title="${title}">${esc(d.alert.id || d.alert.type)}</span>`;
  }

  function buildRfidCell(d) {
    if (d.voidCount === null || d.voidCount === undefined) return '<span class="cell-na">—</span>';
    let voidCls = 'rfid-void-ok';
    if (d.voidCount >= 5)      voidCls = 'rfid-void-high';
    else if (d.voidCount >= 3) voidCls = 'rfid-void-warn';
    const calPart = d.calibrationCount > 0
      ? ` <span class="rfid-cal-count" title="${d.calibrationCount} calibration${d.calibrationCount !== 1 ? 's' : ''} logged">${d.calibrationCount} cal.</span>`
      : '';
    return `<span class="${voidCls}" title="${d.voidCount} void label${d.voidCount !== 1 ? 's' : ''} since last calibration">${d.voidCount} void</span>${calPart}`;
  }

  const ACTIVITY_RANK = { voiding: 0, idle_voiding: 1, ok: 2, idle: 3 };

  function activityRank(pa) {
    if (!pa || !pa.state) return 4;
    return ACTIVITY_RANK[pa.state] ?? 4;
  }

  // relativeTime() returns an HTML fragment (with quoted attributes) for
  // invalid dates; that's fine when it lands in innerHTML but breaks a
  // title="" attribute, so the tooltip needs a plain-text fallback instead.
  function activityTimeLabel(iso) {
    if (!iso) return 'never';
    return isNaN(Date.parse(iso)) ? 'unknown' : relativeTime(new Date(iso));
  }

  function buildActivityCell(d) {
    const pa = d.printActivity;
    if (!pa || !pa.state) return '<span class="cell-na">—</span>';
    const lastVoid  = activityTimeLabel(pa.lastVoidAt);
    const lastValid = activityTimeLabel(pa.lastValidAt);
    const tip = `Last void: ${lastVoid} · Last valid label: ${lastValid}`;
    switch (pa.state) {
      case 'voiding':
        return `<span class="badge badge--voiding" title="${tip}">VOIDING · ${pa.voidsInWindow} in 15m</span>`;
      case 'ok':
        return `<span class="badge badge--print-ok" title="${tip}">OK · printing</span>`;
      case 'idle_voiding':
        return `<span class="activity-idle" title="Stopped while voiding — no valid labels since. ${tip}">Idle <span class="activity-idle-v">(V)</span></span>`;
      default:
        return `<span class="activity-idle" title="${tip}">Idle</span>`;
    }
  }

  function buildConnectActionButtons(d) {
    if (d.connectionStatus !== 1)
      return `<button class="btn-action btn-checkin" data-id="${d.id}" data-action="base-module#checkin" title="Ask printer to re-establish SOTI connection">Check In</button>`;
    return `<button class="btn-action btn-testprint" data-id="${d.id}" data-action="GenericPrinterState#print-test-page" title="Print a test page">Test Print</button>`;
  }

  function handleConnectActionClick(e) {
    const btn = e.target.closest('.btn-action');
    if (!btn) return;
    const { id, action } = btn.dataset;
    if (!id || !action) return;
    btn.disabled = true;
    const original = btn.textContent;
    btn.textContent = '…';
    fetch(`/api/devices/${id}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actionId: action }),
    })
      .then((r) => r.json())
      .then((data) => {
        if (data.ok) {
          btn.textContent = '✓'; btn.classList.add('btn-action--done');
          setTimeout(() => { btn.textContent = original; btn.classList.remove('btn-action--done'); btn.disabled = false; }, 3000);
        } else {
          btn.textContent = '✗'; btn.classList.add('btn-action--err'); btn.title = data.error || 'Failed';
          setTimeout(() => { btn.textContent = original; btn.classList.remove('btn-action--err'); btn.disabled = false; }, 4000);
        }
      })
      .catch(() => { btn.textContent = '✗'; btn.disabled = false; });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //   MOBICONTROL TAB
  // ═══════════════════════════════════════════════════════════════════════════

  const mc = {
    devices:        [],
    countdownValue: REFRESH_INTERVAL,
    countdownTimer: null,
    lastUpdatedText: '',
    sort:           { key: null, dir: 'asc' },
    el:             {},
    expandedId:     null,
    detailCache:    {}, // { [deviceId]: { status: 'loading'|'loaded'|'error', data, error } }
    notesCache:     {}, // { [deviceId]: { status: 'loading'|'loaded'|'error', notes, error } }
    tagsCache:      {}, // { [deviceId]: { status: 'loading'|'loaded'|'error', tags, error } }
    tagCatalog:     [], // [{ key, label, color }] — fixed list from /api/mc/tags
    compareIds:     [], // device ids ticked for comparison; the first is the reference
  };

  // Device table columns, in table order. The compare checkbox is always shown,
  // so it is left out of the Columns menu (MC_TOGGLE_COLUMNS).
  const MC_COLUMNS = [
    { key: 'compare', label: 'Compare' },
    { key: 'name', label: 'Name' },
    { key: 'tags', label: 'Tags' },
    { key: 'platform', label: 'Platform' },
    { key: 'model', label: 'Model' },
    { key: 'group', label: 'Group' },
    { key: 'status', label: 'Status' },
    { key: 'osVersion', label: 'OS Version' },
    { key: 'firmware', label: 'Firmware' },
    { key: 'lastCheckIn', label: 'Last Check-in' },
    { key: 'userName', label: 'User' },
    { key: 'compliance', label: 'Compliance' },
  ];
  const MC_TOGGLE_COLUMNS = MC_COLUMNS.filter((c) => c.key !== 'compare');

  // What each column writes to the CSV export, keyed like MC_TOGGLE_COLUMNS.
  const MC_EXPORT_VALUES = {
    name:        (d) => d.name || '',
    tags:        (d) => (d.tags || []).map((t) => getTagDef(t).label).join('; '),
    platform:    (d) => platformLabel(d.platform),
    model:       (d) => d.model || '',
    group:       (d) => d.group || '',
    status:      (d) => d.status || '',
    osVersion:   (d) => d.osVersion || '',
    firmware:    (d) => d.firmware || '',
    lastCheckIn: (d) => csvDateTime(d.lastCheckIn),
    userName:    (d) => d.userName || '',
    compliance:  (d) => d.compliance || '',
  };

  // Columns that tell you nothing right now are hidden automatically: blank for
  // every device (Tags, User), the same everywhere (Compliance when the whole
  // fleet is compliant), or nearly so (Platform when 90%+ is one platform). They
  // come back on their own when that stops being true. `hidden` is what this
  // logic hid; `touched` is what the user set by hand, which is never overridden.
  const mcAuto = { hidden: new Set(), touched: new Set() };
  const MC_PLATFORM_DOMINANT = 0.9;

  function mcAutoHideColumns() {
    const devs = mc.devices;
    if (!devs.length) return;
    const platformCounts = {};
    devs.forEach((d) => { platformCounts[d.platform] = (platformCounts[d.platform] || 0) + 1; });
    const uninformative = {
      tags:       devs.every((d) => !(d.tags || []).length),
      userName:   devs.every((d) => !d.userName),
      compliance: devs.every((d) => d.compliance === 'Compliant'),
      platform:   Math.max(...Object.values(platformCounts)) / devs.length >= MC_PLATFORM_DOMINANT,
    };
    const hidden = viewStates.mobicontrol.hidden;
    let changed = false;
    Object.keys(uninformative).forEach((key) => {
      if (mcAuto.touched.has(key)) return;
      if (uninformative[key] && !hidden.has(key)) {
        hidden.add(key); mcAuto.hidden.add(key); changed = true;
      } else if (!uninformative[key] && mcAuto.hidden.has(key)) {
        hidden.delete(key); mcAuto.hidden.delete(key); changed = true;
      }
    });
    if (changed) renderColumnsDropdown('mobicontrol', MC_TOGGLE_COLUMNS, hidden);
  }

  // ─── Platform switch (Devices tab) ───────────────────────────────────────────
  // MobiControl reports iPads, iPhones and Macs all as "Apple", so the platform
  // a device is shown under is worked out here (same model test as the server's
  // device audit). Only platforms that have devices get a button.
  const MC_PLATFORMS = [
    { key: 'android', label: 'Android' },
    { key: 'ios',     label: 'iOS' },
    { key: 'macos',   label: 'macOS' },
    { key: 'windows', label: 'Windows' },
    { key: 'other',   label: 'Other' },
  ];

  function mcPlatformKey(d) {
    const p = String(d.platform || '').toLowerCase();
    if (p.includes('android')) return 'android';
    if (p.includes('mac')) return 'macos';
    if (p.includes('apple') || p.includes('ios')) return /\bmac/i.test(d.model || '') ? 'macos' : 'ios';
    if (p.includes('windows')) return 'windows';
    return 'other';
  }

  // Saved views made before the switch stored MobiControl's own name ("AndroidPlus").
  function mcPlatformKeyFromSaved(value) {
    if (!value) return '';
    return MC_PLATFORMS.some((p) => p.key === value) ? value : mcPlatformKey({ platform: value });
  }

  function mcPlatformCounts() {
    const counts = {};
    mc.devices.forEach((d) => { const k = mcPlatformKey(d); counts[k] = (counts[k] || 0) + 1; });
    return counts;
  }

  // The devices the summary cards describe: the whole fleet, or one platform.
  function mcPlatformDevices() {
    const key = mc.el.filterPlatform.value;
    return key ? mc.devices.filter((d) => mcPlatformKey(d) === key) : mc.devices;
  }

  function populateMcPlatformSelect() {
    const sel     = mc.el.filterPlatform;
    const current = sel.value;
    const counts  = mcPlatformCounts();
    const first   = sel.options[0]; // "All Platforms"
    sel.innerHTML = '';
    sel.appendChild(first);
    MC_PLATFORMS.filter((p) => counts[p.key]).forEach((p) => {
      const opt = document.createElement('option');
      opt.value = p.key; opt.textContent = p.label;
      sel.appendChild(opt);
    });
    sel.value = counts[current] ? current : '';
  }

  function mcPlatformLabel(key) {
    const p = MC_PLATFORMS.find((x) => x.key === key);
    return p ? p.label : key;
  }

  // The Platform section of the Filters panel. Unlike the sections under it,
  // it is one choice (a platform, or all of them): the summary cards and saved
  // views work on a single platform. The choice is kept in #mc-filter-platform.
  function mcPlatformSectionHtml() {
    const counts = mcPlatformCounts();
    const active = mc.el.filterPlatform.value;
    const row = (key, label, count) => `
        <label class="tab-dropdown-checkbox-item filters-option">
          <input type="radio" name="mc-platform-choice" data-platform="${key}" value="${key}"${active === key ? ' checked' : ''}>
          ${key ? `<span class="platform-dot platform-chip--${key}"></span>` : ''}
          <span class="filters-option-label">${esc(label)}</span>
          <span class="filters-option-count">${count}</span>
        </label>`;
    const open = mcFilterOpen === 'platform';
    return `
        <div class="filters-section${open ? ' is-open' : ''}" data-section="platform">
          <button type="button" class="filters-head" aria-expanded="${open}">
            <span class="filters-head-label">Platform</span>
            <span class="filters-head-value${active ? ' has-value' : ''}">${esc(active ? mcPlatformLabel(active) : 'Any')}</span>
            <span class="tab-chevron">▾</span>
          </button>
          <div class="filters-body">
            <div class="filters-options">${row('', 'All platforms', mc.devices.length)
              + MC_PLATFORMS.filter((p) => counts[p.key]).map((p) => row(p.key, p.label, counts[p.key])).join('')}</div>
          </div>
        </div>`;
  }

  // ─── Filters panel (Devices tab) ─────────────────────────────────────────────
  // Status, Compliance, Group and Tag live in one panel of tick boxes. Several
  // values can be ticked in a section (any of them matches); sections combine
  // (all must match). The values come from the devices themselves.
  const mcFilters = {
    status: new Set(), compliance: new Set(), group: new Set(), tag: new Set(),
    model: new Set(), osVersion: new Set(), firmware: new Set(), agentVersion: new Set(),
    lastSeen: new Set(), battery: new Set(),
  };
  // The panel is one list of filters; this is the one whose values are showing.
  let mcFilterOpen = null;
  // Levels of the Group tree that are open (by path). Everything starts closed,
  // so the list first shows just the sites.
  const mcGroupExpanded = new Set();

  const MC_COMPLIANCE_ORDER = ['Compliant', 'Non-Compliant', 'Unknown'];
  const MC_FILTER_DEFS = [
    { key: 'status', label: 'Status',
      values: () => ['Online', 'Offline'],
      has: (d, v) => d.status === v },
    { key: 'compliance', label: 'Compliance',
      values: () => {
        const seen = [...new Set(mc.devices.map((d) => d.compliance).filter(Boolean))];
        return [...MC_COMPLIANCE_ORDER.filter((v) => seen.includes(v)), ...seen.filter((v) => !MC_COMPLIANCE_ORDER.includes(v)).sort()];
      },
      has: (d, v) => d.compliance === v },
    // Group is a tree built from each device's full group path: the site
    // (Phoenix, Wisconsin…) first, then each level under it. Ticking a level
    // matches every device in it and below it. A value is the path from the
    // top, e.g. "\Master Electronics\Phoenix". Views saved before the tree
    // stored just the last level's name ("Picking"), which still matches by name.
    { key: 'group', label: 'Group', searchable: true,
      values: () => {
        const root = mcGroupRootLen();
        const keys = new Set();
        mc.devices.forEach((d) => {
          const parts = mcGroupParts(d.groupPath);
          for (let i = root + 1; i <= parts.length; i++) keys.add(mcGroupKey(parts.slice(0, i)));
        });
        // Sorting on the path keeps each level directly above what is inside it.
        const sortKey = (k) => mcGroupParts(k).join('\u0000').toLowerCase();
        return [...keys].sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));
      },
      depth: (v) => (mcGroupIsPath(v) ? Math.max(0, mcGroupParts(v).length - mcGroupRootLen() - 1) : 0),
      optionText: (v) => (mcGroupIsPath(v) ? mcGroupParts(v).pop() : v),
      searchText: (v) => mcGroupParts(v).join(' '),
      text: (v) => {
        if (!mcGroupIsPath(v)) return v;
        const parts = mcGroupParts(v);
        const rel   = parts.slice(mcGroupRootLen());
        if (!rel.length) return parts[parts.length - 1] || v;
        return rel.length === 1 ? rel[0] : `${rel[0]} › ${rel[rel.length - 1]}`;
      },
      has: (d, v) => {
        if (!mcGroupIsPath(v)) return d.group === v;
        const key = mcGroupKey(mcGroupParts(d.groupPath));
        return key === v || key.startsWith(`${v}\\`);
      } },
    { key: 'tag', label: 'Tag',
      values: () => mc.tagCatalog.map((t) => t.key),
      text: (v) => getTagDef(v).label,
      has: (d, v) => (d.tags || []).includes(v) },
    // How long since the device last talked to MobiControl — finds stale guns.
    { key: 'lastSeen', label: 'Last Check-in',
      values: () => MC_LAST_SEEN.map((b) => b.key).filter((k) => mc.devices.some((d) => mcLastSeenKey(d) === k)),
      text: (v) => (MC_LAST_SEEN.find((b) => b.key === v) || { label: v }).label,
      has: (d, v) => mcLastSeenKey(d) === v },
    { key: 'battery', label: 'Battery',
      values: () => MC_BATTERY.map((b) => b.key).filter((k) => mc.devices.some((d) => mcBatteryKey(d) === k)),
      text: (v) => (MC_BATTERY.find((b) => b.key === v) || { label: v }).label,
      has: (d, v) => mcBatteryKey(d) === v },
    mcValueFilter('model', 'Model'),
    mcValueFilter('osVersion', 'OS Version', { newestFirst: true }),
    mcValueFilter('firmware', 'Firmware', { newestFirst: true, searchable: true }),
    mcValueFilter('agentVersion', 'Agent Version', { newestFirst: true }),
  ];

  // A filter on one device field: the list is whatever values the fleet has now.
  // Versions sort as numbers ("14" after "9"), newest at the top.
  function mcValueFilter(key, label, opts = {}) {
    return {
      key, label, searchable: !!opts.searchable,
      values: () => {
        const seen = [...new Set(mc.devices.map((d) => d[key]).filter(Boolean).map(String))];
        seen.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        return opts.newestFirst ? seen.reverse() : seen;
      },
      has: (d, v) => String(d[key] || '') === v,
    };
  }

  const MC_LAST_SEEN = [
    { key: 'day',   label: 'Within 24 hours',  maxDays: 1 },
    { key: 'week',  label: '1 to 7 days ago',  maxDays: 7 },
    { key: 'month', label: '8 to 30 days ago', maxDays: 30 },
    { key: 'older', label: 'Over 30 days ago', maxDays: Infinity },
    { key: 'never', label: 'Never' },
  ];
  function mcLastSeenKey(d) {
    const when = parseWhen(d.lastCheckIn);
    if (!when) return 'never';
    const days = (Date.now() - when.getTime()) / 86400000;
    return MC_LAST_SEEN.find((b) => days <= b.maxDays).key;
  }

  // Same cut-offs as the battery colours in the table.
  const MC_BATTERY = [
    { key: 'low',     label: 'Low (under 20%)' },
    { key: 'mid',     label: 'Medium (20 to 49%)' },
    { key: 'high',    label: 'High (50% and up)' },
    { key: 'unknown', label: 'Not reported' },
  ];
  function mcBatteryKey(d) {
    const pct = d.battery === null || d.battery === undefined || d.battery === '' ? NaN : Number(d.battery);
    if (Number.isNaN(pct)) return 'unknown';
    return pct < 20 ? 'low' : pct < 50 ? 'mid' : 'high';
  }

  function mcFilterText(def, value) { return def.text ? def.text(value) : value; }

  // Group paths arrive as "\\Master Electronics\Phoenix\PHX - Scan Guns\…".
  function mcGroupParts(path) { return String(path || '').split(/[/\\]/).filter(Boolean); }
  function mcGroupKey(parts) { return `\\${parts.join('\\')}`; }
  function mcGroupIsPath(value) { return String(value).startsWith('\\'); }

  // Ticking in the Group tree. The filter keeps the highest level that is fully
  // ticked ("Phoenix", not its twenty groups), which keeps the chips and CSV
  // name short; the boxes underneath are shown ticked from that.
  //   tick:   the level replaces anything ticked inside it, and when that
  //           completes the level above, the level above takes over.
  //   untick: if a level above was the one ticked, it is swapped for everything
  //           in it except this branch, so the rest stays ticked.
  function mcGroupToggle(value, on) {
    const picked = mcFilters.group;
    const tree   = MC_FILTER_DEFS.find((d) => d.key === 'group').values();
    const parent = (v) => mcGroupKey(mcGroupParts(v).slice(0, -1));
    const kids   = (v) => tree.filter((t) => parent(t) === v);
    const inside = (v, top) => v.startsWith(`${top}\\`);

    [...picked].forEach((p) => { if (inside(p, value)) picked.delete(p); });
    if (on) {
      picked.add(value);
      let up = parent(value);
      // A level only takes over when no device sits directly in it.
      while (tree.includes(up) && kids(up).every((k) => picked.has(k))
             && !mc.devices.some((d) => mcGroupKey(mcGroupParts(d.groupPath)) === up)) {
        kids(up).forEach((k) => picked.delete(k));
        picked.add(up);
        up = parent(up);
      }
      return;
    }
    if (picked.delete(value)) return;
    const above = [...picked].find((p) => mcGroupIsPath(p) && inside(value, p));
    if (!above) return;
    picked.delete(above);
    let level = above;
    while (level !== value) {
      const next = kids(level).find((k) => k === value || inside(value, k));
      kids(level).forEach((k) => { if (k !== next) picked.add(k); });
      level = next;
    }
  }

  // Shows the Group boxes to match: ticked when the level or one above it is
  // ticked, a dash when only part of what is inside it is.
  function mcSyncGroupChecks(sec) {
    const picked = [...mcFilters.group];
    sec.querySelectorAll('input[data-filter="group"]').forEach((cb) => {
      const v = cb.value;
      if (!mcGroupIsPath(v)) return;
      cb.checked = picked.some((p) => p === v || v.startsWith(`${p}\\`));
      cb.indeterminate = !cb.checked && picked.some((p) => p.startsWith(`${v}\\`));
    });
  }

  // How many leading levels every device shares (the company folder). Those are
  // left out of the tree, so it starts at the sites.
  function mcGroupRootLen() {
    const all = mc.devices.map((d) => mcGroupParts(d.groupPath)).filter((p) => p.length);
    if (!all.length) return 0;
    const max = Math.min(...all.map((p) => p.length)) - 1;
    let n = 0;
    while (n < max && all.every((p) => p[n] === all[0][n])) n++;
    return n;
  }

  function mcClearFilters() {
    Object.values(mcFilters).forEach((set) => set.clear());
  }

  // Saved views: each filter is stored as a list. Views saved before the panel
  // held a single value per filter, so a plain string is read as a list of one.
  function mcFiltersToConfig() {
    const cfg = {};
    MC_FILTER_DEFS.forEach((def) => { cfg[def.key] = [...mcFilters[def.key]]; });
    return cfg;
  }

  function mcFiltersFromConfig(cfg) {
    MC_FILTER_DEFS.forEach((def) => {
      const v = cfg ? cfg[def.key] : null;
      mcFilters[def.key] = new Set(Array.isArray(v) ? v : v ? [v] : []);
    });
  }

  // Selected values as plain words, for the CSV file name.
  function mcFilterLabels() {
    return MC_FILTER_DEFS.flatMap((def) => [...mcFilters[def.key]].map((v) => mcFilterText(def, v)));
  }

  // Built each time the panel opens, so the counts are current. The count beside
  // a value is how many devices on the selected platform have it.
  function renderMcFiltersPanel() {
    const scope = mcPlatformDevices();
    document.getElementById('mc-filters-dropdown').innerHTML = mcPlatformSectionHtml() + MC_FILTER_DEFS.map((def) => {
      const values = [...new Set([...def.values(), ...mcFilters[def.key]])];
      // A tree opens far enough to show whatever is ticked inside it.
      if (def.depth) {
        mcFilters[def.key].forEach((picked) => values.forEach((v) => {
          if (picked.startsWith(`${v}\\`)) mcGroupExpanded.add(v);
        }));
      }
      const rows = values.map((v, i) => {
        const depth = def.depth ? def.depth(v) : 0;
        const next  = values[i + 1];
        const twisty = !def.depth ? ''
          : next && next.startsWith(`${v}\\`)
            ? `<button type="button" class="filters-twisty" data-toggle="${esc(v)}" aria-label="Show or hide what is inside ${esc(def.optionText(v))}"></button>`
            : '<span class="filters-twisty filters-twisty--none"></span>';
        const label = def.optionText ? def.optionText(v) : mcFilterText(def, v);
        const find  = def.searchText ? def.searchText(v) : mcFilterText(def, v);
        return `
        <label class="tab-dropdown-checkbox-item filters-option${def.depth && depth === 0 ? ' filters-option--top' : ''}"
               data-text="${esc(find.toLowerCase())}"${depth ? ` style="padding-left:${10 + depth * 16}px"` : ''}>
          ${twisty}<input type="checkbox" data-filter="${def.key}" value="${esc(v)}"${mcFilters[def.key].has(v) ? ' checked' : ''}>
          <span class="filters-option-label">${esc(label)}</span>
          <span class="filters-option-count">${scope.filter((d) => def.has(d, v)).length}</span>
        </label>`;
      }).join('');
      const open = mcFilterOpen === def.key;
      return `
        <div class="filters-section${open ? ' is-open' : ''}" data-section="${def.key}">
          <button type="button" class="filters-head" aria-expanded="${open}">
            <span class="filters-head-label">${esc(def.label)}</span>
            <span class="filters-head-value${mcFilters[def.key].size ? ' has-value' : ''}">${esc(mcFilterSummaryText(def))}</span>
            <span class="tab-chevron">▾</span>
          </button>
          <div class="filters-body">
            ${def.searchable ? `<input type="search" class="filter-input filters-narrow" placeholder="Type to narrow…" aria-label="Narrow ${esc(def.label)} list">` : ''}
            <div class="filters-options">${rows || '<div class="tab-dropdown-empty">None available</div>'}</div>
          </div>
        </div>`;
    }).join('');
    document.querySelectorAll('#mc-filters-dropdown .filters-section').forEach(mcApplyOptionVisibility);
    mcSyncGroupChecks(document.getElementById('mc-filters-dropdown'));
  }

  // Which rows of a filter's list show. With text in the narrow box, the rows
  // that match it. Otherwise everything, except rows inside a closed level of
  // the Group tree (the sites start closed; the arrow beside one opens it).
  function mcApplyOptionVisibility(sec) {
    const narrow = sec.querySelector('.filters-narrow');
    const term   = narrow ? narrow.value.trim().toLowerCase() : '';
    const rows   = [...sec.querySelectorAll('.filters-option')];
    const closed = rows.map((row) => row.querySelector('.filters-twisty[data-toggle]'))
      .filter((tw) => tw && !mcGroupExpanded.has(tw.dataset.toggle))
      .map((tw) => tw.dataset.toggle);
    // A match keeps the levels above it on show, so two groups with the same
    // name (Picking in Chicago and in Phoenix) can be told apart.
    const matched = term ? rows.filter((row) => row.dataset.text.includes(term)).map((row) => row.querySelector('input').value) : [];
    rows.forEach((row) => {
      const value = row.querySelector('input').value;
      const hide  = term
        ? !matched.some((m) => m === value || m.startsWith(`${value}\\`))
        : closed.some((c) => value.startsWith(`${c}\\`));
      row.classList.toggle('hidden', hide);
      const tw = row.querySelector('.filters-twisty[data-toggle]');
      if (tw) {
        const open = mcGroupExpanded.has(tw.dataset.toggle);
        tw.textContent = open ? '▾' : '▸';
        tw.setAttribute('aria-expanded', open);
      }
    });
  }

  // What a collapsed row says about its filter: "Any", the one value, or a count.
  function mcFilterSummaryText(def) {
    const picked = [...mcFilters[def.key]];
    if (!picked.length) return 'Any';
    return picked.length === 1 ? mcFilterText(def, picked[0]) : `${picked.length} selected`;
  }

  // The count on the Filters button and the removable chips under the toolbar.
  function renderMcFilterSummary() {
    const platform = mc.el.filterPlatform.value;
    const total   = Object.values(mcFilters).reduce((n, set) => n + set.size, 0) + (platform ? 1 : 0);
    const countEl = document.getElementById('mc-filters-count');
    countEl.textContent = total;
    countEl.classList.toggle('hidden', total === 0);
    document.getElementById('mc-filters-btn').classList.toggle('btn--filters-on', total > 0);

    const chipsEl = document.getElementById('mc-active-filters');
    chipsEl.classList.toggle('hidden', total === 0);
    const platformChip = !platform ? '' : `
      <span class="filter-chip">
        <span class="filter-chip-key">Platform</span><span class="platform-dot platform-chip--${platform}"></span>${esc(mcPlatformLabel(platform))}
        <button type="button" class="filter-chip-remove" data-filter="platform" data-value="${platform}"
                aria-label="Remove Platform filter ${esc(mcPlatformLabel(platform))}">✕</button>
      </span>`;
    chipsEl.innerHTML = platformChip + MC_FILTER_DEFS.flatMap((def) => [...mcFilters[def.key]].map((v) => `
      <span class="filter-chip">
        <span class="filter-chip-key">${esc(def.label)}</span>${esc(mcFilterText(def, v))}
        <button type="button" class="filter-chip-remove" data-filter="${def.key}" data-value="${esc(v)}"
                aria-label="Remove ${esc(def.label)} filter ${esc(mcFilterText(def, v))}">✕</button>
      </span>`)).join('');
  }

  function initMcFilters() {
    const panel = document.getElementById('mc-filters-dropdown');
    document.getElementById('mc-filters-btn').addEventListener('click', renderMcFiltersPanel);
    setupDropdown('mc-filters-btn', 'mc-filters-dropdown');

    panel.addEventListener('change', (ev) => {
      // Platform: one choice. The panel is rebuilt so the counts beside the
      // other filters' values are for the platform just picked.
      const radio = ev.target.closest('input[data-platform]');
      if (radio) {
        mc.el.filterPlatform.value = radio.dataset.platform;
        renderMcTable();
        renderMcFiltersPanel();
        return;
      }
      const cb = ev.target.closest('input[data-filter]');
      if (!cb) return;
      if (cb.dataset.filter === 'group' && mcGroupIsPath(cb.value)) {
        mcGroupToggle(cb.value, cb.checked);
        mcSyncGroupChecks(cb.closest('.filters-section'));
      } else if (cb.checked) mcFilters[cb.dataset.filter].add(cb.value);
      else mcFilters[cb.dataset.filter].delete(cb.value);
      const def   = MC_FILTER_DEFS.find((d) => d.key === cb.dataset.filter);
      const value = cb.closest('.filters-section').querySelector('.filters-head-value');
      value.textContent = mcFilterSummaryText(def);
      value.classList.toggle('has-value', mcFilters[def.key].size > 0);
      renderMcTable();
    });
    // Clicking a filter's row shows its values and tucks the others away.
    panel.addEventListener('click', (ev) => {
      // The arrow beside a group opens or closes what is inside it.
      const twisty = ev.target.closest('.filters-twisty[data-toggle]');
      if (twisty) {
        ev.preventDefault();
        const path = twisty.dataset.toggle;
        if (mcGroupExpanded.has(path)) mcGroupExpanded.delete(path);
        else mcGroupExpanded.add(path);
        mcApplyOptionVisibility(twisty.closest('.filters-section'));
        return;
      }
      const head = ev.target.closest('.filters-head');
      if (!head) return;
      const key = head.closest('.filters-section').dataset.section;
      mcFilterOpen = mcFilterOpen === key ? null : key;
      panel.querySelectorAll('.filters-section').forEach((sec) => {
        const open = sec.dataset.section === mcFilterOpen;
        sec.classList.toggle('is-open', open);
        sec.querySelector('.filters-head').setAttribute('aria-expanded', open);
      });
    });
    panel.addEventListener('input', (ev) => {
      if (!ev.target.classList.contains('filters-narrow')) return;
      mcApplyOptionVisibility(ev.target.closest('.filters-section'));
    });
    document.getElementById('mc-active-filters').addEventListener('click', (ev) => {
      const btn = ev.target.closest('.filter-chip-remove');
      if (!btn) return;
      if (btn.dataset.filter === 'platform') mc.el.filterPlatform.value = '';
      else mcFilters[btn.dataset.filter].delete(btn.dataset.value);
      renderMcTable();
    });
  }

  function initMobiControl() {
    const e = mc.el;
    e.errorBanner       = document.getElementById('mc-error-banner');
    e.errorMessage      = document.getElementById('mc-error-message');
    e.statTotal         = document.getElementById('stat-mc-total');
    e.statOnline        = document.getElementById('stat-mc-online');
    e.statOffline       = document.getElementById('stat-mc-offline');
    e.statNonCompliant  = document.getElementById('stat-mc-noncompliant');
    e.filterSearch      = document.getElementById('mc-filter-search');
    e.filterPlatform    = document.getElementById('mc-filter-platform');
    e.btnClear          = document.getElementById('mc-clear-filters');
    e.tableBody         = document.getElementById('mc-table-body');
    e.noResults         = document.getElementById('mc-no-results');
    e.rowCount          = document.getElementById('mc-row-count');
    e.tableHeaders      = document.querySelectorAll('#mc-table th[data-sort-mc]');
    e.compareBtn        = document.getElementById('mc-compare-btn');
    e.compareBtn.addEventListener('click', () => {
      if (mc.compareIds.length >= 2) openDeviceCompare(mc.compareIds);
    });

    e.filterSearch.addEventListener('input', renderMcTable);
    e.filterPlatform.addEventListener('change', renderMcTable);
    const grid = e.statTotal.closest('.summary-grid');
    // The cards are buttons: Online, Offline and Non-Compliant show those
    // devices; Total shows every device again (the same as Clear).
    MC_CARD_SPLITS.forEach((c) => {
      const cardEl = mcCardEl(c.key);
      if (!c.filter) cardEl.title = 'Show all devices (clears every filter)';
      cardEl.dataset.card = c.key;
      cardEl.classList.add('card--clickable');
      cardEl.setAttribute('role', 'button');
      cardEl.tabIndex = 0;
    });
    grid.addEventListener('click', (ev) => {
      const btn = ev.target.closest('.card-split-item');
      if (btn) { applyMcCardSplit(btn.dataset.card, btn.dataset.platform); return; }
      const cardEl = ev.target.closest('.card--clickable');
      if (cardEl) toggleMcCardFilter(cardEl.dataset.card);
    });
    grid.addEventListener('keydown', (ev) => {
      if ((ev.key !== 'Enter' && ev.key !== ' ') || !ev.target.classList.contains('card--clickable')) return;
      ev.preventDefault();
      toggleMcCardFilter(ev.target.dataset.card);
    });
    initMcFilters();
    e.btnClear.addEventListener('click', () => {
      e.filterSearch.value     = '';
      e.filterPlatform.value   = '';
      mcClearFilters();
      renderMcTable();
    });

    loadMcTagCatalog();

    e.tableHeaders.forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.dataset.sortMc;
        if (mc.sort.key === key) {
          mc.sort.dir = mc.sort.dir === 'asc' ? 'desc' : 'asc';
        } else {
          mc.sort.key = key;
          mc.sort.dir = 'asc';
        }
        updateMcSortHeaders();
        renderMcTable();
      });
    });

    // Column and view management for MobiControl
    renderColumnsDropdown('mobicontrol', MC_TOGGLE_COLUMNS, viewStates.mobicontrol.hidden);

    const mcCsvBtn = document.getElementById('mc-csv-btn');
    if (mcCsvBtn) {
      // Exports what is on screen: the filtered rows, in the sort shown, with the
      // columns ticked in Columns. Serial and IP have no column to tick, so they
      // are always added at the end.
      mcCsvBtn.addEventListener('click', () => {
        const hidden  = viewStates.mobicontrol.hidden;
        const cols    = MC_TOGGLE_COLUMNS.filter((c) => !hidden.has(c.key));
        const devices = sortMcDevices(filterMcDevices(mc.devices));
        const headers = [...cols.map((c) => c.label), 'Serial', 'IP'];
        const rows    = devices.map((d) => [...cols.map((c) => MC_EXPORT_VALUES[c.key](d)), d.serial || '', d.ip || '']);
        const f = mc.el;
        const filters = [filterLabel(f.filterPlatform), ...mcFilterLabels()];
        downloadCsvData(exportFileName('mobicontrol-devices', filters, f.filterSearch.value.trim()), headers, rows);
      });
    }

    const mcSaveViewBtn = document.getElementById('mc-save-view-btn');
    if (mcSaveViewBtn) {
      mcSaveViewBtn.addEventListener('click', () => {
        saveView('mobicontrol', renderMcViewsMenu, () => ({
          search: mc.el.filterSearch.value,
          platform: mc.el.filterPlatform.value,
          ...mcFiltersToConfig(),
          sortKey: mc.sort.key,
          sortDir: mc.sort.dir,
          hiddenCols: [...viewStates.mobicontrol.hidden],
        }));
      });
    }

    (async () => {
      await loadViews('mobicontrol');
      renderMcViewsMenu();
    })();

    startMcCountdown();
    refreshMc();
  }

  // ─── Device status tags (fixed catalog, applied/removed per device) ────────

  function getTagDef(key) {
    return mc.tagCatalog.find((t) => t.key === key) || { key, label: key, color: '#64748b' };
  }

  async function loadMcTagCatalog() {
    try {
      const res  = await fetch('/api/mc/tags');
      const data = await res.json();
      mc.tagCatalog = data.tags || [];
    } catch (e) {
      mc.tagCatalog = [];
    }
    // Tag chips show the catalog's labels, which have only just arrived.
    renderMcFilterSummary();
  }

  function buildMcTagChipsReadonly(tags) {
    if (!tags || !tags.length) return '<span class="cell-na">—</span>';
    return `<div class="mc-status-tag-list">${tags.map((key) => {
      const def = getTagDef(key);
      return `<span class="mc-status-tag" style="background:${def.color}22;color:${def.color};border-color:${def.color}55">${esc(def.label)}</span>`;
    }).join('')}</div>`;
  }

  async function fetchMcDeviceTags(deviceId) {
    try {
      const res  = await fetch(`/api/mc/devices/${encodeURIComponent(deviceId)}/tags`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      mc.tagsCache[deviceId] = { status: 'loaded', tags: data.tags || [] };
    } catch (e) {
      mc.tagsCache[deviceId] = { status: 'error', error: e.message };
    }
    if (mc.expandedId === deviceId) renderMcTable();
    if (deviceDetailModal.deviceId === deviceId) renderDeviceDetailModalBody();
  }

  function setDeviceTagsLocally(deviceId, tagRows) {
    const device = mc.devices.find((d) => d.id === deviceId);
    if (device) device.tags = tagRows.map((t) => t.tag);
  }

  async function addMcDeviceTag(deviceId, deviceName, tag, selectEl) {
    const taggedBy = getTechName();
    if (!taggedBy) { selectEl.value = ''; return; }
    selectEl.disabled = true;
    try {
      const res  = await fetch(`/api/mc/devices/${encodeURIComponent(deviceId)}/tags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tag, taggedBy, deviceName }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      mc.tagsCache[deviceId] = { status: 'loaded', tags: data.tags || [] };
      setDeviceTagsLocally(deviceId, data.tags || []);
      renderMcTable();
      if (deviceDetailModal.deviceId === deviceId) renderDeviceDetailModalBody();
    } catch (e) {
      alert('Could not add tag: ' + e.message);
      selectEl.disabled = false;
    }
  }

  async function removeMcDeviceTag(deviceId, deviceName, tag, btn) {
    btn.disabled = true;
    try {
      const res  = await fetch(`/api/mc/devices/${encodeURIComponent(deviceId)}/tags/${encodeURIComponent(tag)}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      mc.tagsCache[deviceId] = { status: 'loaded', tags: data.tags || [] };
      setDeviceTagsLocally(deviceId, data.tags || []);
      renderMcTable();
      if (deviceDetailModal.deviceId === deviceId) renderDeviceDetailModalBody();
    } catch (e) {
      alert('Could not remove tag: ' + e.message);
      btn.disabled = false;
    }
  }

  function buildMcTagsSection(deviceId, deviceName) {
    const entry = mc.tagsCache[deviceId] || { status: 'loading' };
    let chipsHtml;
    let currentKeys = [];
    if (entry.status === 'loading') {
      chipsHtml = '<span class="cell-na">Loading tags&hellip;</span>';
    } else if (entry.status === 'error') {
      chipsHtml = `<span class="cell-na">Failed to load tags: ${esc(entry.error)}</span>`;
    } else {
      currentKeys = entry.tags.map((t) => t.tag);
      chipsHtml = entry.tags.length
        ? `<div class="mc-status-tag-list">${entry.tags.map((t) => {
            const def = getTagDef(t.tag);
            return `<span class="mc-status-tag" style="background:${def.color}22;color:${def.color};border-color:${def.color}55">${esc(def.label)}<button type="button" class="mc-status-tag-remove" data-remove-tag="${esc(t.tag)}" aria-label="Remove ${esc(def.label)} tag">✕</button></span>`;
          }).join('')}</div>`
        : '<span class="cell-na">No tags on this device.</span>';
    }

    const available = mc.tagCatalog.filter((t) => !currentKeys.includes(t.key));
    const addControl = entry.status === 'loaded'
      ? `<select class="device-tag-add-select" ${!available.length ? 'disabled' : ''}>
           <option value="">${available.length ? '+ Add tag…' : 'All tags applied'}</option>
           ${available.map((t) => `<option value="${esc(t.key)}">${esc(t.label)}</option>`).join('')}
         </select>`
      : '';

    return `
      <h4>Tags</h4>
      <div class="device-tags-section">
        ${chipsHtml}
        ${addControl}
      </div>`;
  }

  function wireMcTagsControls(container, deviceId, deviceName) {
    const select = container.querySelector('.device-tag-add-select');
    if (select) {
      select.addEventListener('change', () => {
        if (select.value) addMcDeviceTag(deviceId, deviceName, select.value, select);
      });
    }
    container.querySelectorAll('[data-remove-tag]').forEach((btn) => {
      btn.addEventListener('click', () => removeMcDeviceTag(deviceId, deviceName, btn.dataset.removeTag, btn));
    });
  }

  function renderMcViewsMenu() {
    const list = document.getElementById('mobicontrol-views-list');
    if (!list) return;

    const activeView = viewStates.mobicontrol.views.find((v) => String(v.id) === viewStates.mobicontrol.activeId);
    const btn = document.getElementById('mobicontrol-views-btn');
    if (btn) {
      btn.innerHTML = activeView
        ? `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#10b981;margin-right:4px;vertical-align:middle;"></span>View: ${esc(activeView.name)} <span class="tab-chevron">▾</span>`
        : `Views <span class="tab-chevron">▾</span>`;
    }

    const defaultRow = `
      <button type="button" class="tab-dropdown-item ${viewStates.mobicontrol.activeId === null ? 'tab-dropdown-item--active' : ''}" data-mc-view-default>
        <span class="tab-dropdown-item-dot"></span>Default
      </button>`;

    if (!viewStates.mobicontrol.views.length) {
      list.innerHTML = defaultRow + '<div class="tab-dropdown-empty">No saved views yet</div>';
    } else {
      list.innerHTML = defaultRow + viewStates.mobicontrol.views.map((v) => `
        <div class="tab-dropdown-view-row">
          <button type="button" class="tab-dropdown-item ${viewStates.mobicontrol.activeId === String(v.id) ? 'tab-dropdown-item--active' : ''}" data-mc-view-id="${v.id}">
            <span class="tab-dropdown-item-dot"></span>${esc(v.name)}
          </button>
          <button type="button" class="tab-dropdown-view-delete" data-mc-view-delete="${v.id}" title="Delete view">✕</button>
        </div>
      `).join('');
    }

    const defaultBtn = list.querySelector('[data-mc-view-default]');
    if (defaultBtn) {
      defaultBtn.addEventListener('click', () => {
        mc.el.filterSearch.value = '';
        mc.el.filterPlatform.value = '';
        mcClearFilters();
        viewStates.mobicontrol.hidden.clear();
        // Back to automatic: renderMcTable() re-hides whatever is uninformative.
        mcAuto.hidden.clear();
        mcAuto.touched.clear();
        mc.sort = { key: null, dir: 'asc' };
        viewStates.mobicontrol.activeId = null;
        renderColumnsDropdown('mobicontrol', MC_TOGGLE_COLUMNS, viewStates.mobicontrol.hidden);
        updateMcSortHeaders();
        renderMcViewsMenu();
        renderMcTable();
        document.getElementById('mobicontrol-views-dropdown').classList.add('hidden');
      });
    }

    list.querySelectorAll('[data-mc-view-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const view = viewStates.mobicontrol.views.find((v) => String(v.id) === btn.dataset.mcViewId);
        if (!view) return;
        mc.el.filterSearch.value = view.config.search || '';
        mc.el.filterPlatform.value = mcPlatformKeyFromSaved(view.config.platform);
        mcFiltersFromConfig(view.config);
        viewStates.mobicontrol.hidden = new Set(view.config.hiddenCols || []);
        // A saved view's columns are shown exactly as saved, with no auto-hiding.
        mcAuto.hidden.clear();
        mcAuto.touched = new Set(MC_TOGGLE_COLUMNS.map((c) => c.key));
        mc.sort = { key: view.config.sortKey || null, dir: view.config.sortDir || 'asc' };
        viewStates.mobicontrol.activeId = String(view.id);
        renderColumnsDropdown('mobicontrol', MC_TOGGLE_COLUMNS, viewStates.mobicontrol.hidden);
        updateMcSortHeaders();
        renderMcViewsMenu();
        renderMcTable();
        document.getElementById('mobicontrol-views-dropdown').classList.add('hidden');
      });
    });

    list.querySelectorAll('[data-mc-view-delete]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn.dataset.mcViewDelete;
        if (viewStates.mobicontrol.activeId === String(id)) viewStates.mobicontrol.activeId = null;
        try {
          await fetch(`/api/views/mobicontrol/${id}`, { method: 'DELETE' });
          await loadViews('mobicontrol');
          renderMcViewsMenu();
        } catch (_) {}
      });
    });

    // Add Save View button at the bottom
    const divider = document.createElement('div');
    divider.className = 'tab-dropdown-divider';
    list.appendChild(divider);

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'tab-dropdown-item';
    saveBtn.textContent = 'Save current view';
    saveBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      saveView('mobicontrol', renderMcViewsMenu, () => ({
        search: mc.el.filterSearch.value,
        platform: mc.el.filterPlatform.value,
        ...mcFiltersToConfig(),
        sortKey: mc.sort.key,
        sortDir: mc.sort.dir,
        hiddenCols: [...viewStates.mobicontrol.hidden],
      }));
    });
    list.appendChild(saveBtn);
  }

  function startMcCountdown() {
    if (mc.countdownTimer) clearInterval(mc.countdownTimer);
    mc.countdownTimer = setInterval(() => {
      mc.countdownValue = Math.max(0, mc.countdownValue - 1);
      if (activeTab === 'mobicontrol') elCountdown.textContent = mc.countdownValue + 's';
      if (mc.countdownValue <= 0) refreshMc();
    }, 1000);
  }

  async function refreshMc() {
    mc.countdownValue = REFRESH_INTERVAL;
    if (activeTab === 'mobicontrol') {
      elCountdown.textContent = mc.countdownValue + 's';
      setRefreshing(true);
    }
    try {
      const res = await fetch('/api/mc/devices');
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      const data = await res.json();

      mc.devices = data.devices || [];
      mc.lastUpdatedText = data.lastUpdated ? new Date(data.lastUpdated).toLocaleTimeString() : '';

      if (activeTab === 'mobicontrol') {
        elLastUpdated.textContent = mc.lastUpdatedText;
        hideError(mc.el.errorBanner);
      }

      populateMcPlatformSelect();
      populateMcAdvGroupSelect(mc.devices);
      renderMcTable();
    } catch (err) {
      showError(mc.el.errorBanner, mc.el.errorMessage, err.message);
      if (mc.devices.length > 0) renderMcTable();
    } finally {
      if (activeTab === 'mobicontrol') setRefreshing(false);
    }
  }

  // The cards follow the platform switch: the whole fleet on All, otherwise just
  // that platform. Counted the same way the server's summary is.
  function updateMcSummary() {
    if (!mc.devices.length) return;
    const devs   = mcPlatformDevices();
    const online = devs.filter((d) => d.isOnline).length;
    mc.el.statTotal.textContent        = devs.length;
    mc.el.statOnline.textContent       = online;
    mc.el.statOffline.textContent      = devs.length - online;
    const nonCompliant = devs.filter(mcIsNonCompliant).length;
    mc.el.statNonCompliant.textContent = nonCompliant;
    renderMcPlatformMeter(devs);
    renderMcShareMeter('online',       'Online',        online,               devs.length);
    renderMcShareMeter('offline',      'Offline',       devs.length - online, devs.length);
    renderMcShareMeter('noncompliant', 'Non-compliant', nonCompliant,         devs.length);
    renderMcCardSplits();
  }

  // The bar in the Total card: the card's devices split by platform, one
  // segment per platform in its colour (a single colour when one is picked).
  function renderMcPlatformMeter(devs) {
    const counts = {};
    devs.forEach((d) => { const k = mcPlatformKey(d); counts[k] = (counts[k] || 0) + 1; });
    const parts = MC_PLATFORMS.filter((p) => counts[p.key]).map((p) => {
      const n   = counts[p.key];
      const pct = (n / devs.length) * 100;
      return { key: p.key, n, tip: `${p.label}: ${n} of ${devs.length} (${pct < 1 ? '<1' : Math.round(pct)}%)` };
    });
    const meter = document.getElementById('stat-mc-total-meter');
    meter.setAttribute('aria-label', parts.map((p) => p.tip).join(', '));
    meter.innerHTML = parts.map((p) =>
      `<span class="card-meter-seg platform-chip--${p.key}" style="flex-grow:${p.n}" title="${esc(p.tip)}"></span>`).join('');
  }

  // The bar in the Online, Offline and Non-Compliant cards: that card's share of
  // the devices the Total card counts (so it follows the platform switch too).
  function renderMcShareMeter(key, label, n, total) {
    const meter = document.getElementById(`stat-mc-${key}-meter`);
    const pct   = total ? Math.round((n / total) * 100) : 0;
    const tip   = `${label}: ${n} of ${total} (${pct}%)`;
    meter.setAttribute('aria-label', tip);
    meter.title = tip;
    meter.innerHTML = `<span class="card-meter-fill" style="width:${total ? (n / total) * 100 : 0}%"></span>`;
  }

  function mcIsNonCompliant(d) {
    return !!d.compliance && d.compliance.toLowerCase().includes('non');
  }

  // Under each card's number: how the whole fleet splits by platform for that
  // card. Always the whole fleet, whatever platform is picked, so the comparison
  // stays in view; the picked platform's entries stand out and the rest dim.
  // `filter`/`values` are the Filters-panel filter a click on the card also sets.
  const MC_CARD_SPLITS = [
    { key: 'total',        noun: 'devices',               has: () => true },
    { key: 'online',       noun: 'online devices',        has: (d) => d.isOnline,
      filter: 'status',     values: () => ['Online'] },
    { key: 'offline',      noun: 'offline devices',       has: (d) => !d.isOnline,
      filter: 'status',     values: () => ['Offline'] },
    { key: 'noncompliant', noun: 'non-compliant devices', has: mcIsNonCompliant,
      // The fleet's own non-compliant values; with none, the standard one, so a
      // click still filters (to an empty list) instead of doing nothing.
      filter: 'compliance', values: () => {
        const seen = [...new Set(mc.devices.filter(mcIsNonCompliant).map((d) => d.compliance))];
        return seen.length ? seen : ['Non-Compliant'];
      } },
  ];

  function mcCardEl(key) { return document.getElementById(`stat-mc-${key}`).closest('.card'); }

  // Clicking the card itself (not a platform entry) turns its Status or
  // Compliance filter on or off, leaving the platform as it is.
  function toggleMcCardFilter(cardKey) {
    const card = MC_CARD_SPLITS.find((c) => c.key === cardKey);
    if (!card.filter) { mc.el.btnClear.click(); return; }
    mcFilters[card.filter] = new Set(mcCardFilterOn(card) ? [] : card.values());
    renderMcTable();
  }

  // True when the card's own filter is set to exactly what a click on it sets.
  function mcCardFilterOn(card) {
    if (!card.filter) return true;
    const want = card.values();
    const have = mcFilters[card.filter];
    return have.size === want.length && want.every((v) => have.has(v));
  }

  function renderMcCardSplits() {
    const active = mc.el.filterPlatform.value;
    MC_CARD_SPLITS.forEach((card) => {
      const counts = {};
      mc.devices.filter(card.has).forEach((d) => { const k = mcPlatformKey(d); counts[k] = (counts[k] || 0) + 1; });
      const filterOn = mcCardFilterOn(card);
      if (card.filter) {
        const cardEl = mcCardEl(card.key);
        cardEl.classList.toggle('is-active', filterOn);
        cardEl.setAttribute('aria-pressed', filterOn);
        cardEl.title = filterOn ? `Showing ${card.noun} — click to show all` : `Show ${card.noun}`;
      }
      document.getElementById(`stat-mc-${card.key}-split`).innerHTML =
        MC_PLATFORMS.filter((p) => counts[p.key]).map((p) => {
          const on  = active === p.key && filterOn;
          const dim = active && active !== p.key;
          const tip = on ? 'Back to all platforms' : `Show the ${counts[p.key]} ${p.label} ${card.noun}`;
          return `
          <button type="button" class="card-split-item platform-chip--${p.key}${on ? ' is-active' : ''}${dim ? ' is-dim' : ''}"
                  data-card="${card.key}" data-platform="${p.key}" aria-pressed="${on}" title="${esc(tip)}">
            <span class="platform-dot"></span>${esc(p.label)}
            <span class="card-split-count">${counts[p.key]}</span>
          </button>`;
        }).join('');
    });
  }

  // Clicking a split entry shows those devices: the platform, plus the card's
  // own Status or Compliance filter (replacing whatever that filter held).
  // Clicking the entry that is already showing undoes both.
  function applyMcCardSplit(cardKey, platformKey) {
    const card = MC_CARD_SPLITS.find((c) => c.key === cardKey);
    const undo = mc.el.filterPlatform.value === platformKey && mcCardFilterOn(card);
    mc.el.filterPlatform.value = undo ? '' : platformKey;
    if (card.filter) mcFilters[card.filter] = new Set(undo ? [] : card.values());
    renderMcTable();
  }

  function updateMcSortHeaders() {
    mc.el.tableHeaders.forEach((th) => {
      th.classList.remove('sort-asc', 'sort-desc');
      const icon = th.querySelector('.sort-icon');
      if (icon) icon.textContent = '↕';
    });
    if (!mc.sort.key) return;
    const active = document.querySelector(`#mc-table th[data-sort-mc="${mc.sort.key}"]`);
    if (!active) return;
    active.classList.add(mc.sort.dir === 'asc' ? 'sort-asc' : 'sort-desc');
    const icon = active.querySelector('.sort-icon');
    if (icon) icon.textContent = mc.sort.dir === 'asc' ? '↑' : '↓';
  }

  function filterMcDevices(devices) {
    const q          = mc.el.filterSearch.value.trim().toLowerCase();
    const platform   = mc.el.filterPlatform.value;
    // A section with nothing ticked lets everything through; otherwise the
    // device must match at least one ticked value in that section.
    const active = MC_FILTER_DEFS.filter((def) => mcFilters[def.key].size);

    return devices.filter((d) => {
      if (q && ![d.name, d.model, d.serial, d.userName, d.ip].join(' ').toLowerCase().includes(q)) return false;
      if (platform && mcPlatformKey(d) !== platform) return false;
      return active.every((def) => [...mcFilters[def.key]].some((v) => def.has(d, v)));
    });
  }

  function sortMcDevices(devices) {
    if (!mc.sort.key) return devices;
    return [...devices].sort((a, b) => {
      let va = a[mc.sort.key];
      let vb = b[mc.sort.key];
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      if (mc.sort.key === 'battery')     { va = parseFloat(va) || 0; vb = parseFloat(vb) || 0; }
      if (mc.sort.key === 'status')      { va = va === 'Online' ? 0 : 1; vb = vb === 'Online' ? 0 : 1; }
      if (mc.sort.key === 'lastCheckIn') { va = va ? new Date(va).getTime() : 0; vb = vb ? new Date(vb).getTime() : 0; }
      let cmp = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb));
      return mc.sort.dir === 'asc' ? cmp : -cmp;
    });
  }

  function renderMcTable() {
    updateMcSummary();
    renderMcFilterSummary();
    const filtered = filterMcDevices(mc.devices);
    const sorted   = sortMcDevices(filtered);
    const table    = document.getElementById('mc-table');

    if (sorted.length === 0 && mc.devices.length > 0) {
      mc.el.noResults.classList.remove('hidden');
      table.style.display = 'none';
    } else {
      mc.el.noResults.classList.add('hidden');
      table.style.display = '';
    }

    mc.el.rowCount.textContent = mc.devices.length > 0
      ? `Showing ${sorted.length} of ${mc.devices.length} devices` : '';

    const frag = document.createDocumentFragment();
    sorted.forEach((d) => buildMcRow(d).forEach((row) => frag.appendChild(row)));
    mc.el.tableBody.innerHTML = '';
    mc.el.tableBody.appendChild(frag);

    mc.el.tableBody.querySelectorAll('tr[data-device-id]').forEach((row) => {
      row.addEventListener('click', () => toggleMcDeviceDetail(row.dataset.deviceId));
    });
    mc.el.tableBody.querySelectorAll('.view-profile-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        navigateToProfile(btn.dataset.profileId, btn.dataset.profileName);
      });
    });
    mc.el.tableBody.querySelectorAll('.row-menu-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openMcRowMenu(btn, btn.dataset.deviceId);
      });
    });
    renderMcRowMenu();
    mc.el.tableBody.querySelectorAll('.mc-compare-checkbox').forEach((cb) => {
      cb.addEventListener('click', (e) => e.stopPropagation());
      cb.addEventListener('change', () => toggleCompareDevice(cb.dataset.deviceId, cb.checked));
    });

    // Apply column visibility
    mcAutoHideColumns();
    applyColumnVisibility('mobicontrol', 'mc-table', MC_COLUMNS);
  }

  function toggleCompareDevice(deviceId, checked) {
    if (checked) {
      if (!mc.compareIds.includes(deviceId)) mc.compareIds.push(deviceId);
    } else {
      mc.compareIds = mc.compareIds.filter((id) => id !== deviceId);
    }
    // Two or more can be compared; the first one ticked is the reference.
    mc.el.compareBtn.textContent = `Compare (${mc.compareIds.length})`;
    mc.el.compareBtn.disabled = mc.compareIds.length < 2;
    renderMcTable();
  }

  function toggleMcDeviceDetail(deviceId) {
    if (mc.expandedId === deviceId) {
      mc.expandedId = null;
      renderMcTable();
      return;
    }
    mc.expandedId = deviceId;
    if (!mc.detailCache[deviceId]) {
      mc.detailCache[deviceId] = { status: 'loading' };
      fetchMcDeviceDetail(deviceId);
    }
    if (!mc.notesCache[deviceId]) {
      mc.notesCache[deviceId] = { status: 'loading' };
      fetchMcDeviceNotes(deviceId);
    }
    if (!mc.tagsCache[deviceId]) {
      mc.tagsCache[deviceId] = { status: 'loading' };
      fetchMcDeviceTags(deviceId);
    }
    renderMcTable();
  }

  // ─── Device notes (technician troubleshooting log, local to soti.api) ────────

  const TECH_NAME_KEY = 'soti_tech_name';

  function getTechName() {
    let name = localStorage.getItem(TECH_NAME_KEY);
    if (!name) {
      name = (window.prompt('Enter your name (used to sign device notes):') || '').trim();
      if (name) localStorage.setItem(TECH_NAME_KEY, name);
    }
    return name;
  }

  async function fetchMcDeviceNotes(deviceId) {
    try {
      const res  = await fetch(`/api/mc/devices/${encodeURIComponent(deviceId)}/notes`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      mc.notesCache[deviceId] = { status: 'loaded', notes: data.notes || [] };
    } catch (e) {
      mc.notesCache[deviceId] = { status: 'error', error: e.message };
    }
    if (mc.expandedId === deviceId) renderMcTable();
    if (deviceDetailModal.deviceId === deviceId) renderDeviceDetailModalBody();
  }

  async function submitMcDeviceNote(deviceId, deviceName, noteText, btn) {
    const technician = getTechName();
    if (!technician) return;
    if (!noteText || !noteText.trim()) return;
    btn.disabled = true;
    try {
      const res  = await fetch(`/api/mc/devices/${encodeURIComponent(deviceId)}/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ technician, note: noteText.trim(), deviceName }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      mc.notesCache[deviceId] = { status: 'loaded', notes: data.notes || [] };
      renderMcTable();
      if (deviceDetailModal.deviceId === deviceId) renderDeviceDetailModalBody();
    } catch (e) {
      alert('Could not save note: ' + e.message);
      btn.disabled = false;
    }
  }

  function buildMcNotesSection(deviceId, deviceName) {
    const entry = mc.notesCache[deviceId] || { status: 'loading' };
    let listHtml;
    if (entry.status === 'loading') {
      listHtml = '<span class="cell-na">Loading notes&hellip;</span>';
    } else if (entry.status === 'error') {
      listHtml = `<span class="cell-na">Failed to load notes: ${esc(entry.error)}</span>`;
    } else if (!entry.notes.length) {
      listHtml = '<span class="cell-na">No notes yet for this device.</span>';
    } else {
      listHtml = `<ul class="device-notes-list">${entry.notes.map((n) => `
        <li class="device-note">
          <div class="device-note-meta"><strong>${esc(n.technician)}</strong> <span class="cell-na">${esc(fmtReportDate(n.created_at))}</span></div>
          <div class="device-note-text">${esc(n.note)}</div>
        </li>`).join('')}</ul>`;
    }

    return `
      <h4>Notes</h4>
      <div class="device-notes-section">
        ${listHtml}
        <div class="device-note-form">
          <textarea class="device-note-input" placeholder="Add a note (e.g. pulled for battery replacement)&hellip;" rows="2"></textarea>
          <button type="button" class="btn btn--sm device-note-add-btn">Add Note</button>
        </div>
      </div>`;
  }

  async function fetchMcDeviceDetail(deviceId) {
    try {
      const [detailRes, profilesRes] = await Promise.all([
        fetch(`/api/mc/devices/${encodeURIComponent(deviceId)}/detail`),
        fetch(`/api/mc/devices/${encodeURIComponent(deviceId)}/profiles`),
      ]);
      const data = await detailRes.json();
      if (!detailRes.ok) throw new Error(data.error || `Request failed (${detailRes.status})`);

      const profilesData = await profilesRes.json().catch(() => ({}));
      if (!profilesRes.ok) console.error('[mc device profiles]', profilesData.error || `HTTP ${profilesRes.status}`);
      data.profiles = profilesRes.ok ? (profilesData.profiles || []) : [];

      mc.detailCache[deviceId] = { status: 'loaded', data };
    } catch (e) {
      mc.detailCache[deviceId] = { status: 'error', error: e.message };
    }
    if (mc.expandedId === deviceId) renderMcTable();
    if (deviceDetailModal.deviceId === deviceId) renderDeviceDetailModalBody();
  }

  function isProfileStatusHealthy(status) {
    return status === 'Installed';
  }

  function buildMcProfilesSection(profiles) {
    if (!profiles || !profiles.length) return '<h4>Profiles</h4><span class="cell-na">No profiles associated with this device</span>';

    const rows = profiles.map((p) => {
      const badProfile = !isProfileStatusHealthy(p.Status);
      const items = [
        ...(p.Configurations || []).map((c) => ({ label: c.DeviceConfigurationType && c.DeviceConfigurationType.ConfigurationType && c.DeviceConfigurationType.ConfigurationType.Name || c.Name || 'Configuration', status: c.Status })),
        ...(p.Packages || []).map((pkg) => ({ label: `${pkg.Name}${pkg.Version ? ` (${pkg.Version})` : ''}`, status: pkg.Status })),
      ];
      const itemsHtml = items.length
        ? `<ul class="mcapp-perm-list">${items.map((i) => {
            const bad = !isProfileStatusHealthy(i.status);
            return `<li>${bad ? '<span class="profile-status-bad">⚠</span> ' : ''}${esc(i.label)} — <strong${bad ? ' class="profile-status-bad"' : ''}>${esc(i.status)}</strong></li>`;
          }).join('')}</ul>`
        : '';
      return `
        <div class="detail-profile${badProfile ? ' detail-profile--bad' : ''}">
          <div class="detail-profile-header">
            ${badProfile ? '<span class="profile-status-bad">⚠</span> ' : ''}<strong>${esc(p.Name)}</strong>
            <span class="cell-na">v${esc(p.VersionNumber)}</span>
            <span class="badge${badProfile ? ' badge--compliance-unknown' : ' badge--online'}">${esc(p.Status)}</span>
            <button type="button" class="btn btn--sm view-profile-btn" data-profile-id="${esc(p.ReferenceId)}" data-profile-name="${esc(p.Name)}">View Profile</button>
          </div>
          ${itemsHtml}
        </div>`;
    }).join('');

    return `<h4>Profiles</h4>${rows}`;
  }

  // ─── Row actions menu (the ⋯ beside a device's name) ────────────────────────
  // One menu, moved to whichever row asked for it. It sits outside the table so
  // the 60-second refresh redrawing the rows doesn't close it. Tags here are the
  // dashboard's own (saved locally), the same ones the detail panel edits.
  const mcRowMenu = { el: null, deviceId: null, open: null, anchor: null };

  // The other devices in the same MobiControl group (same full path, so two
  // groups that merely share a name are not mixed).
  function mcGroupMates(d) {
    return mc.devices.filter((x) => x.id !== d.id && x.groupPath === d.groupPath);
  }

  function closeMcRowMenu() {
    if (!mcRowMenu.deviceId) return;
    mcRowMenu.deviceId = null;
    mcRowMenu.el.classList.add('hidden');
    document.querySelectorAll('.row-menu-btn[aria-expanded="true"]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
  }

  function renderMcRowMenu() {
    if (!mcRowMenu.deviceId) return;
    const d = mc.devices.find((x) => x.id === mcRowMenu.deviceId);
    if (!d) { closeMcRowMenu(); return; }
    const tags      = d.tags || [];
    const inCompare = mc.compareIds.includes(d.id);
    const groupMates = mcGroupMates(d).length;
    const tagRows   = mc.tagCatalog.map((t) => {
      const on = tags.includes(t.key);
      return `
        <button type="button" class="tab-dropdown-item" data-row-tag="${esc(t.key)}" role="menuitemcheckbox" aria-checked="${on}">
          <span class="row-menu-check">${on ? '✓' : ''}</span>
          <span class="row-menu-swatch" style="background:${esc(t.color)}"></span>${esc(t.label)}
        </button>`;
    }).join('');
    // Tags fold away like a filter does, so the menu stays short as actions are
    // added. The row says what is applied without opening it.
    const open    = mcRowMenu.open === 'tags';
    const applied = tags.length === 0 ? 'None' : tags.length === 1 ? getTagDef(tags[0]).label : `${tags.length} applied`;
    mcRowMenu.el.innerHTML = `
      <div class="row-menu-header">
        <span class="row-menu-caption">Device</span>
        <span class="row-menu-name">${esc(d.name)}</span>
      </div>
      <div class="filters-section${open ? ' is-open' : ''}">
        <button type="button" class="filters-head" data-row-toggle="tags" aria-expanded="${open}">
          <span class="filters-head-label">Tags</span>
          <span class="filters-head-value${tags.length ? ' has-value' : ''}">${esc(applied)}</span>
          <span class="tab-chevron">▾</span>
        </button>
        <div class="filters-body">${tagRows || '<div class="tab-dropdown-empty">No tags defined</div>'}</div>
      </div>
      <div class="filters-section">
        <button type="button" class="filters-head" data-row-action="details" role="menuitem">
          <span class="filters-head-label">${mc.expandedId === d.id ? 'Hide details' : 'Open details and notes'}</span>
        </button>
      </div>
      <div class="filters-section">
        <button type="button" class="filters-head" data-row-action="compare" role="menuitem">
          <span class="filters-head-label">${inCompare ? 'Remove from compare' : 'Add to compare'}</span>
        </button>
      </div>
      <div class="filters-section">
        <button type="button" class="filters-head" data-row-action="compare-group" role="menuitem"${groupMates ? '' : ' disabled'}>
          <span class="filters-head-label">Compare with its group</span>
          <span class="filters-head-value">${groupMates ? `${groupMates} other${groupMates === 1 ? '' : 's'}` : 'Only device'}</span>
        </button>
      </div>`;
  }

  function openMcRowMenu(btn, deviceId) {
    if (!mcRowMenu.el) {
      const el = document.createElement('div');
      el.className = 'tab-dropdown row-menu hidden';
      el.setAttribute('role', 'menu');
      document.getElementById('tab-mobicontrol').appendChild(el);
      mcRowMenu.el = el;

      el.addEventListener('click', (ev) => {
        const d = mc.devices.find((x) => x.id === mcRowMenu.deviceId);
        const item = ev.target.closest('button');
        if (!d || !item) return;
        if (item.dataset.rowToggle) {
          // Folded in place rather than redrawn: redrawing would detach the
          // button just clicked, and the outside-click check would close the menu.
          mcRowMenu.open = mcRowMenu.open === item.dataset.rowToggle ? null : item.dataset.rowToggle;
          const isOpen = mcRowMenu.open !== null;
          item.closest('.filters-section').classList.toggle('is-open', isOpen);
          item.setAttribute('aria-expanded', isOpen);
          positionMcRowMenu();
          return;
        }
        if (item.dataset.rowTag) {
          // Stays open so several tags can be set in one go; renderMcTable()
          // redraws the ticks once the change is saved.
          if ((d.tags || []).includes(item.dataset.rowTag)) removeMcDeviceTag(d.id, d.name, item.dataset.rowTag, item);
          else addMcDeviceTag(d.id, d.name, item.dataset.rowTag, item);
          return;
        }
        closeMcRowMenu();
        if (item.dataset.rowAction === 'details') toggleMcDeviceDetail(d.id);
        if (item.dataset.rowAction === 'compare') { toggleCompareDevice(d.id, !mc.compareIds.includes(d.id)); renderMcTable(); }
        if (item.dataset.rowAction === 'compare-group') {
          openDeviceCompare([d.id, ...mcGroupMates(d).map((x) => x.id)], `its group (${d.group})`);
        }
      });
      document.addEventListener('click', (ev) => {
        if (!mcRowMenu.el.contains(ev.target) && !ev.target.closest('.row-menu-btn')) closeMcRowMenu();
      });
      document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeMcRowMenu(); });
      window.addEventListener('scroll', closeMcRowMenu, true);
      window.addEventListener('resize', closeMcRowMenu);
    }

    if (mcRowMenu.deviceId === deviceId) { closeMcRowMenu(); return; }
    closeMcRowMenu();
    mcRowMenu.deviceId = deviceId;
    mcRowMenu.open     = null; // every section starts folded
    mcRowMenu.anchor   = btn.getBoundingClientRect();
    btn.setAttribute('aria-expanded', 'true');
    renderMcRowMenu();
    mcRowMenu.el.classList.remove('hidden');
    positionMcRowMenu();
  }

  // Below the ⋯ button, or above it when there isn't room. Run again whenever a
  // section opens, since that changes the menu's height.
  function positionMcRowMenu() {
    const el = mcRowMenu.el;
    const r  = mcRowMenu.anchor;
    const h  = el.offsetHeight;
    const w  = el.offsetWidth;
    el.style.top  = (r.bottom + 4 + h > window.innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4) + 'px';
    el.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + 'px';
  }

  function buildMcRow(d) {
    const tr = document.createElement('tr');
    tr.dataset.deviceId = d.id;
    tr.classList.add('row-clickable');
    if (!d.isOnline) tr.classList.add('row-offline');
    if (d.compliance && d.compliance.toLowerCase().includes('non')) tr.classList.add('row-alert');

    const isChecked = mc.compareIds.includes(d.id);
    tr.innerHTML = [
      `<td><input type="checkbox" class="mc-compare-checkbox" data-device-id="${esc(d.id)}" ${isChecked ? 'checked' : ''} aria-label="Select ${esc(d.name)} for comparison" /></td>`,
      `<td><div class="cell-name-wrap"><span class="cell-name">${esc(d.name) || '<span class="cell-na">—</span>'}</span>` +
        `<button type="button" class="row-menu-btn" data-device-id="${esc(d.id)}" aria-haspopup="true" aria-expanded="${mcRowMenu.deviceId === d.id}" aria-label="Actions for ${esc(d.name)}" title="Actions">⋯</button></div></td>`,
      `<td class="cell-tags">${buildMcTagChipsReadonly(d.tags)}</td>`,
      `<td>${buildPlatformBadge(d.platform, mcPlatformKey(d))}</td>`,
      `<td><span class="cell-model" title="${esc(d.model)}">${esc(d.model) || '<span class="cell-na">—</span>'}</span></td>`,
      `<td class="cell-group">${d.groupPath && d.groupPath !== d.group
          ? `<span class="group-tooltip" title="${esc(d.groupPath)}">${esc(d.group)}</span>`
          : esc(d.group) || '<span class="cell-na">—</span>'}</td>`,
      `<td>${buildStatusBadge(d.isOnline)}</td>`,
      `<td class="cell-os">${esc(d.osVersion) || '<span class="cell-na">—</span>'}</td>`,
      `<td class="cell-firmware" title="${esc(d.firmware)}">${esc(d.firmware) || '<span class="cell-na">—</span>'}</td>`,
      `<td class="cell-lastseen">${whenHtml(d.lastCheckIn)}</td>`,
      `<td class="cell-mc-user">${esc(d.userName) || '<span class="cell-na">—</span>'}</td>`,
      `<td>${buildComplianceBadge(d.compliance)}</td>`,
    ].join('');

    if (mc.expandedId !== d.id) return [tr];
    return [tr, buildMcDeviceDetailRow(d.id)];
  }

  function statRow(label, value) {
    if (value === null || value === undefined || value === '') return '';
    return `<div class="detail-stat"><span class="detail-stat-label">${esc(label)}</span><span class="detail-stat-value">${esc(String(value))}</span></div>`;
  }

  function formatBytes(n) {
    if (n === null || n === undefined) return null;
    const num = Number(n);
    if (!Number.isFinite(num)) return null;
    const gb = num / (1024 ** 3);
    return gb >= 1 ? `${gb.toFixed(1)} GB` : `${(num / (1024 ** 2)).toFixed(0)} MB`;
  }

  // ─── Device detail: Applications, Compliance, File Sync Policies, Scripts, Logs ─
  // Lists read from MobiControl for one device. Each section is closed until
  // clicked and loads only then. The device detail is rebuilt whenever its
  // other data arrives, so what is open and loaded is kept here, not in the page.
  const DD_EXTRA = [
    { kind: 'installedApplications', label: 'Applications' },
    { kind: 'compliancePolicies',    label: 'Compliance' },
    { kind: 'fileSyncPolicies',      label: 'File Sync Policies' },
    { kind: 'scripts',               label: 'Scripts' },
    { kind: 'logs',                  label: 'Logs' },
  ];
  const DD_LOG_SEVERITIES = ['Error', 'Warning', 'Information'];
  const DD_LOG_DAYS = 7;
  const DD_LOG_PAGE = 100;
  // "<deviceId>:<kind>" -> what is open and loaded. Logs also keep the ticked
  // severities, the per-severity counts and whether more rows can be loaded;
  // Scripts keep the run counts and the script or output being viewed.
  const ddExtraCache = {};

  function ddExtraEntry(deviceId, kind) {
    const key = `${deviceId}:${kind}`;
    if (!ddExtraCache[key]) {
      ddExtraCache[key] = {
        open: false, status: 'idle', items: [], error: '', search: '',
        severities: new Set(['Error', 'Warning']), summary: [], hasMore: false, loadingMore: false,
        counts: null, view: null,
      };
    }
    return ddExtraCache[key];
  }

  // Where a section's rows come from.
  function ddExtraUrl(deviceId, kind, en, skip) {
    const base = `/api/mc/devices/${encodeURIComponent(deviceId)}`;
    if (kind === 'logs') {
      return `${base}/logs?days=${DD_LOG_DAYS}&severities=${[...en.severities].join(',')}&skip=${skip || 0}&take=${DD_LOG_PAGE}`;
    }
    if (kind === 'scripts') return `${base}/scripts`;
    return `${base}/extra/${kind}`;
  }

  function ddSeverityBadge(sev) {
    const cls = sev === 'Error' ? 'badge--compliance-fail' : sev === 'Warning' ? 'badge--warn' : 'badge--neutral';
    return `<span class="badge ${cls}">${esc(sev || '—')}</span>`;
  }

  // Logs: the last week, newest first. Error and Warning are ticked to start
  // with; a scan gun writes hundreds of Information rows a day.
  function ddLogsTable(en) {
    const na = '<span class="cell-na">—</span>';
    const count = (sev) => en.summary.filter((s) => s.severity === sev).reduce((n, s) => n + (s.count || 0), 0);
    const tools = `
      <div class="dd-extra-tools">
        ${DD_LOG_SEVERITIES.map((sev) => `
        <label class="dd-extra-sev-label">
          <input type="checkbox" class="dd-extra-sev" value="${sev}"${en.severities.has(sev) ? ' checked' : ''}>
          ${sev} <span class="cell-na">(${count(sev)})</span>
        </label>`).join('')}
        <span class="cell-na">Last ${DD_LOG_DAYS} days, newest first</span>
      </div>`;
    if (!en.severities.size) return `${tools}<span class="cell-na">Tick at least one severity to see log rows.</span>`;
    if (!en.items.length) return `${tools}<span class="cell-na">No log rows for the ticked severities in the last ${DD_LOG_DAYS} days.</span>`;
    return `${tools}
      <table class="printer-table dd-extra-table">
        <thead><tr><th>When</th><th>Severity</th><th>Message</th><th>Source</th><th>User</th></tr></thead>
        <tbody>${en.items.map((l) => `
        <tr>
          <td class="cell-lastseen">${l.Timestamp ? whenHtml(l.Timestamp) : na}</td>
          <td>${ddSeverityBadge(l.EventSeverity)}</td>
          <td>${esc(l.Message) || na}</td>
          <td>${esc(l.SourceName || l.LogSource) || na}</td>
          <td>${esc(l.UserName) || na}</td>
        </tr>`).join('')}</tbody>
      </table>
      ${en.hasMore ? `<button type="button" class="btn btn--sm dd-extra-more"${en.loadingMore ? ' disabled' : ''}>${en.loadingMore ? 'Loading…' : `Load ${DD_LOG_PAGE} more`}</button>` : ''}`;
  }

  // Scripts: what has run on the device. View-only — the script that was sent
  // and what it printed can be opened under a row.
  function ddScriptsTable(en) {
    const na = '<span class="cell-na">—</span>';
    const counts = en.counts ? `<div class="dd-extra-tools"><span class="cell-na">${en.counts.succeeded} succeeded, ${en.counts.failed} failed</span></div>` : '';
    if (!en.items.length) return `${counts}<span class="cell-na">No scripts have run on this device.</span>`;
    return `${counts}
      <table class="printer-table dd-extra-table">
        <thead><tr><th>Run</th><th>Status</th><th>Origin</th><th>Took</th><th>Info</th><th></th></tr></thead>
        <tbody>${en.items.map((s) => {
          const id   = s.DeviceScriptExecutionReferenceId || '';
          const view = en.view && en.view.id === id ? en.view : null;
          const btn  = (what, label) => `<button type="button" class="btn btn--sm dd-script-view${view && view.what === what ? ' btn--filters-on' : ''}" data-exec="${esc(id)}" data-what="${what}">${label}</button>`;
          const shown = !view ? '' : `
        <tr class="dd-script-view-row"><td colspan="6">${
          view.status === 'loading' ? '<span class="cell-na">Loading&hellip;</span>'
          : view.status === 'error' ? `<span class="cell-na">Could not load: ${esc(view.error)}</span>`
          : view.content ? `<pre class="mcapp-schema">${esc(view.content)}</pre>`
          : `<span class="cell-na">${view.what === 'output' ? 'This run has no saved output.' : 'No script content.'}</span>`}</td></tr>`;
          return `
        <tr>
          <td class="cell-lastseen">${s.CreatedDate ? whenHtml(s.CreatedDate) : na}</td>
          <td><span class="badge ${s.ExecutionStatus === 'Success' ? 'badge--online' : 'badge--compliance-fail'}">${esc(s.ExecutionStatus || '—')}</span></td>
          <td>${esc(s.ScriptOrigin) || na}</td>
          <td>${esc(s.ExecutionTime) || na}</td>
          <td>${esc(s.ExtraInfo) || na}</td>
          <td class="cell-nowrap">${id ? `${btn('content', 'Script')} ${btn('output', 'Output')}` : ''}</td>
        </tr>${shown}`;
        }).join('')}</tbody>
      </table>`;
  }

  // Compares dotted versions ("1.3.1.2" against "1.3.6"). Null when either has
  // a part that is not a number, so an odd version is never shown as old.
  function ddCompareVersions(a, b) {
    const pa = String(a || '').split('.').map(Number);
    const pb = String(b || '').split('.').map(Number);
    if (!a || !b || pa.some(Number.isNaN) || pb.some(Number.isNaN)) return null;
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const diff = (pa[i] || 0) - (pb[i] || 0);
      if (diff !== 0) return diff;
    }
    return 0;
  }

  // How an installed app's version sits against the Enterprise app catalog
  // (By App). Store apps update themselves, so only Enterprise apps are compared.
  function ddAppDrift(app) {
    const cat = mcApps.find((a) => a._source === 'Enterprise' && a.AppPackageId === app.ApplicationId);
    if (!cat || app.Status !== 'Installed') return { rank: 2, html: '<span class="cell-na">—</span>', text: '' };
    const cmp = ddCompareVersions(app.Version, cat.AppVersion);
    if (cmp === null) return { rank: 1, html: `<span class="badge badge--neutral">Catalog ${esc(cat.AppVersion)}</span>`, text: 'catalog' };
    if (cmp < 0) return { rank: 0, html: `<span class="badge badge--warn" title="The catalog has ${esc(cat.AppVersion)}">Older than catalog (${esc(cat.AppVersion)})</span>`, text: 'older than catalog' };
    if (cmp > 0) return { rank: 1, html: `<span class="badge badge--zu-newer" title="The catalog has ${esc(cat.AppVersion)}">Newer than catalog (${esc(cat.AppVersion)})</span>`, text: 'newer than catalog' };
    return { rank: 1, html: '<span class="badge badge--online">Matches catalog</span>', text: 'matches catalog' };
  }

  function ddExtraTable(kind, en) {
    const na = '<span class="cell-na">—</span>';
    if (kind === 'logs') return ddLogsTable(en);
    if (kind === 'scripts') return ddScriptsTable(en);
    if (!en.items.length) return '<span class="cell-na">Nothing reported for this device.</span>';

    if (kind === 'installedApplications') {
      const term = en.search.trim().toLowerCase();
      const rows = en.items
        .map((a) => ({ a, drift: ddAppDrift(a) }))
        // Older-than-catalog first, then other catalog apps, then the rest by name.
        .sort((x, y) => x.drift.rank - y.drift.rank || String(x.a.Name || '').localeCompare(String(y.a.Name || '')))
        .map(({ a, drift }) => {
          const text = `${a.Name || ''} ${a.ApplicationId || ''} ${a.Version || ''} ${a.Status || ''} ${drift.text}`.toLowerCase();
          return `
          <tr data-text="${esc(text)}"${term && !text.includes(term) ? ' class="hidden"' : ''}>
            <td>${esc(a.Name) || na}</td>
            <td class="cell-mono">${esc(a.ApplicationId) || na}</td>
            <td>${esc(a.Version) || na}</td>
            <td>${drift.html}</td>
            <td>${esc(a.Status) || na}</td>
            <td>${esc(formatBytes(a.SizeInBytes)) || na}</td>
            <td class="cell-lastseen">${a.InstalledOn ? whenHtml(a.InstalledOn) : na}</td>
          </tr>`;
        }).join('');
      const older = en.items.filter((a) => ddAppDrift(a).rank === 0).length;
      return `
        <div class="dd-extra-tools">
          <input type="search" class="filter-input dd-extra-search" placeholder="Search name, package, version…"
                 aria-label="Search installed applications" value="${esc(en.search)}">
          <span class="cell-na">${older ? `${older} older than the catalog` : 'None older than the catalog'}${mcAppsLoaded ? '' : ' (catalog not loaded; versions not compared)'}</span>
        </div>
        <table class="printer-table dd-extra-table">
          <thead><tr><th>Name</th><th>Package</th><th>Version</th><th>Against catalog</th><th>Status</th><th>Size</th><th>Installed</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>`;
    }

    if (kind === 'compliancePolicies') {
      return `
        <table class="printer-table dd-extra-table">
          <thead><tr><th>Policy</th><th>Status</th><th>Non-compliant since</th><th>Last check</th><th>Description</th></tr></thead>
          <tbody>${en.items.map((c) => `
          <tr>
            <td>${esc(c.Name) || na}</td>
            <td>${buildComplianceBadge(String(c.Status || ''))}</td>
            <td class="cell-lastseen">${c.NonComplianceDate ? whenHtml(c.NonComplianceDate) : na}</td>
            <td class="cell-lastseen">${c.LastComplianceCheckDate ? whenHtml(c.LastComplianceCheckDate) : na}</td>
            <td>${esc(c.Description) || na}</td>
          </tr>`).join('')}</tbody>
        </table>`;
    }

    return `
      <table class="printer-table dd-extra-table">
        <thead><tr><th>Policy</th><th>Status</th><th>Direction</th><th>Activated</th><th>Deactivated</th></tr></thead>
        <tbody>${en.items.map((f) => `
        <tr>
          <td>${esc(f.Name) || na}</td>
          <td>${buildAssignmentPill(f.Status)}</td>
          <td>${esc(f.Direction) || na}</td>
          <td class="cell-lastseen">${f.ActivationDate ? whenHtml(f.ActivationDate) : na}</td>
          <td class="cell-lastseen">${f.DeActivationDate ? whenHtml(f.DeActivationDate) : na}</td>
        </tr>`).join('')}</tbody>
      </table>`;
  }

  function buildDdExtraSection(deviceId, section) {
    const en = ddExtraEntry(deviceId, section.kind);
    let body = '';
    if (en.open) {
      if (en.status === 'loaded') body = ddExtraTable(section.kind, en);
      else if (en.status === 'error') body = `<span class="cell-na">Could not load: ${esc(en.error)}</span>`;
      else body = '<span class="cell-na">Loading&hellip;</span>';
    }
    return `
      <div class="dd-extra" data-device="${esc(deviceId)}" data-kind="${section.kind}">
        <button type="button" class="dd-extra-head" aria-expanded="${en.open}">
          <span class="dd-extra-twisty">${en.open ? '▾' : '▸'}</span>${esc(section.label)}${en.status === 'loaded' ? ` <span class="cell-na">(${en.items.length})</span>` : ''}
        </button>
        ${en.open ? `<div class="dd-extra-body">${body}</div>` : ''}
      </div>`;
  }

  function buildDdExtraSections(deviceId) {
    return DD_EXTRA.map((s) => buildDdExtraSection(deviceId, s)).join('');
  }

  // Redraw one section wherever it is on the page (inline row and pop-up).
  function refreshDdExtra(deviceId, kind) {
    const section = DD_EXTRA.find((s) => s.kind === kind);
    document.querySelectorAll(`.dd-extra[data-kind="${kind}"]`).forEach((elx) => {
      if (elx.dataset.device === deviceId) elx.outerHTML = buildDdExtraSection(deviceId, section);
    });
  }

  async function loadDdExtra(deviceId, kind) {
    const en = ddExtraEntry(deviceId, kind);
    // MobiControl needs at least one severity; with none ticked there is nothing to ask for.
    if (kind === 'logs' && !en.severities.size) {
      en.items = [];
      en.hasMore = false;
      en.status = 'loaded';
      refreshDdExtra(deviceId, kind);
      return;
    }
    en.status = 'loading';
    refreshDdExtra(deviceId, kind);
    try {
      // Applications are compared with the By App catalog, so make sure it is loaded.
      const catalog = kind === 'installedApplications' ? loadMcAppsIfNeeded().catch(() => {}) : null;
      const res  = await fetch(ddExtraUrl(deviceId, kind, en));
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      await catalog;
      en.items   = data.items || [];
      en.summary = data.summary || [];
      en.hasMore = !!data.hasMore;
      en.counts  = data.counts || null;
      en.view    = null;
      en.status  = 'loaded';
    } catch (e) {
      en.status = 'error';
      en.error  = e.message;
    }
    refreshDdExtra(deviceId, kind);
  }

  // The next page of log rows, added under the ones already showing.
  async function loadMoreDdLogs(deviceId) {
    const en = ddExtraEntry(deviceId, 'logs');
    if (en.loadingMore) return;
    en.loadingMore = true;
    refreshDdExtra(deviceId, 'logs');
    try {
      const res  = await fetch(ddExtraUrl(deviceId, 'logs', en, en.items.length));
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      en.items   = en.items.concat(data.items || []);
      en.hasMore = !!data.hasMore;
    } catch (e) {
      en.status = 'error';
      en.error  = e.message;
    }
    en.loadingMore = false;
    refreshDdExtra(deviceId, 'logs');
  }

  // Show (or hide again) the script sent in one run, or what it printed.
  async function toggleDdScriptView(deviceId, execId, what) {
    const en = ddExtraEntry(deviceId, 'scripts');
    if (en.view && en.view.id === execId && en.view.what === what) {
      en.view = null;
      refreshDdExtra(deviceId, 'scripts');
      return;
    }
    const view = { id: execId, what, status: 'loading', content: '', error: '' };
    en.view = view;
    refreshDdExtra(deviceId, 'scripts');
    try {
      const res  = await fetch(`/api/mc/devices/${encodeURIComponent(deviceId)}/scripts/${encodeURIComponent(execId)}/${what}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      view.content = data.content || '';
      view.status  = 'loaded';
    } catch (e) {
      view.status = 'error';
      view.error  = e.message;
    }
    if (en.view === view) refreshDdExtra(deviceId, 'scripts');
  }

  function initDdExtra() {
    document.addEventListener('click', (ev) => {
      const more = ev.target.closest('.dd-extra-more');
      if (more) { loadMoreDdLogs(more.closest('.dd-extra').dataset.device); return; }
      const viewBtn = ev.target.closest('.dd-script-view');
      if (viewBtn) { toggleDdScriptView(viewBtn.closest('.dd-extra').dataset.device, viewBtn.dataset.exec, viewBtn.dataset.what); return; }
      const head = ev.target.closest('.dd-extra-head');
      if (!head) return;
      const { device, kind } = head.closest('.dd-extra').dataset;
      const en = ddExtraEntry(device, kind);
      en.open = !en.open;
      if (en.open && en.status !== 'loaded' && en.status !== 'loading') loadDdExtra(device, kind);
      else refreshDdExtra(device, kind);
    });
    // Ticking a severity reloads the log rows for the ticked ones.
    document.addEventListener('change', (ev) => {
      if (!ev.target.classList.contains('dd-extra-sev')) return;
      const { device } = ev.target.closest('.dd-extra').dataset;
      const en = ddExtraEntry(device, 'logs');
      if (ev.target.checked) en.severities.add(ev.target.value);
      else en.severities.delete(ev.target.value);
      loadDdExtra(device, 'logs');
    });
    // Narrow the applications list as you type, without redrawing it.
    document.addEventListener('input', (ev) => {
      if (!ev.target.classList.contains('dd-extra-search')) return;
      const sec  = ev.target.closest('.dd-extra');
      const term = ev.target.value.trim().toLowerCase();
      ddExtraEntry(sec.dataset.device, sec.dataset.kind).search = ev.target.value;
      sec.querySelectorAll('tbody tr').forEach((tr) => tr.classList.toggle('hidden', !!term && !tr.dataset.text.includes(term)));
    });
  }

  // Shared between the MobiControl tab's inline expanded row and the
  // standalone Device Detail modal (opened by clicking a device tag
  // elsewhere, e.g. Profile & Policy Coverage) so both show identical data.
  function buildDeviceDetailContent(deviceId, deviceName, data) {
    const detail = data.detail || {};
    const mem    = detail.Memory || {};
    const av     = detail.Antivirus || {};
    const attrs  = data.customAttributes || [];

    const storageSection = `
      <h4>Storage &amp; Battery</h4>
      <div class="detail-stat-grid">
        ${statRow('Battery', detail.BatteryStatus != null ? `${detail.BatteryStatus}%` : null)}
        ${statRow('Total Storage', formatBytes(mem.TotalStorage))}
        ${statRow('Available Storage', formatBytes(mem.AvailableStorage))}
        ${statRow('Total Memory', formatBytes(mem.TotalMemory))}
        ${statRow('Available Memory', formatBytes(mem.AvailableMemory))}
        ${statRow('Last Virus Scan', av.LastVirusScan ? relativeTime(new Date(av.LastVirusScan)) : null)}
        ${statRow('Infected Files', av.InfectedFilesCount)}
      </div>`;

    const securitySection = `
      <h4>Enrollment &amp; Security</h4>
      <div class="detail-stat-grid">
        ${statRow('Agent Version', detail.AgentVersion)}
        ${statRow('Android API Level', detail.AndroidApiLevel)}
        ${statRow('Device Admin', detail.AndroidDeviceAdmin)}
        ${statRow('SafetyNet Attestation', detail.SafetynetAttestationStatus)}
        ${statRow('Android Enterprise', detail.AndroidForWork && detail.AndroidForWork.AfwProvisionStage)}
        ${statRow('Enterprise Name', detail.AndroidForWork && detail.AndroidForWork.AndroidEnterpriseName)}
        ${statRow('Exchange Status', detail.ExchangeStatus)}
        ${statRow('Exchange Blocked', detail.ExchangeBlocked)}
      </div>`;

    const attrsSection = attrs.length
      ? `<h4>Custom Attributes</h4>
         <div class="detail-stat-grid">
           ${attrs.map((a) => statRow(a.Name, a.Value)).join('') || '<span class="cell-na">No values set</span>'}
         </div>`
      : '';

    return `
      <div class="mcapp-detail">
        ${storageSection}
        ${securitySection}
        ${buildMcProfilesSection(data.profiles)}
        ${buildDdExtraSections(deviceId)}
        ${attrsSection}
        ${buildMcTagsSection(deviceId, deviceName)}
        ${buildMcNotesSection(deviceId, deviceName)}
        <h4>All Fields</h4>
        <pre class="mcapp-schema">${highlightJson(detail)}</pre>
      </div>`;
  }

  function buildMcDeviceDetailRow(deviceId) {
    const tr = document.createElement('tr');
    tr.className = 'mc-detail-row';
    const entry = mc.detailCache[deviceId] || { status: 'loading' };
    const device = mc.devices.find((d) => d.id === deviceId);
    const deviceName = device ? device.name : '';

    let inner;
    if (entry.status === 'loading') {
      inner = `<span class="cell-na">Loading device detail&hellip;</span>${buildMcTagsSection(deviceId, deviceName)}${buildMcNotesSection(deviceId, deviceName)}`;
    } else if (entry.status === 'error') {
      inner = `<span class="cell-na">Failed to load detail: ${esc(entry.error)}</span>${buildMcTagsSection(deviceId, deviceName)}${buildMcNotesSection(deviceId, deviceName)}`;
    } else {
      inner = buildDeviceDetailContent(deviceId, deviceName, entry.data);
    }

    tr.innerHTML = `<td colspan="12">${inner}</td>`;

    const addBtn = tr.querySelector('.device-note-add-btn');
    if (addBtn) {
      addBtn.addEventListener('click', () => {
        const textarea = tr.querySelector('.device-note-input');
        submitMcDeviceNote(deviceId, deviceName, textarea.value, addBtn);
      });
    }
    wireMcTagsControls(tr, deviceId, deviceName);

    return tr;
  }

  function buildComplianceBadge(compliance) {
    if (!compliance || compliance === 'Unknown')
      return '<span class="badge badge--compliance-unknown">Unknown</span>';
    if (compliance.toLowerCase().includes('non'))
      return `<span class="badge badge--compliance-fail">${esc(compliance)}</span>`;
    return `<span class="badge badge--compliance-ok">${esc(compliance)}</span>`;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //   PING MONITOR TAB
  // ═══════════════════════════════════════════════════════════════════════════

  const pingTab = {
    hosts:        [],
    autoEnabled:  true,
    autoInterval: 5,
    excelLoaded:  false,
    lastRunText:  '',
    nextRunMs:    0,       // absolute ms timestamp of next server auto-run
    cdTimer:      null,    // 1s countdown tick
    pollTimer:    null,    // 3s status poll
    el:           {},
  };

  function fmtPingCd(secs) {
    if (secs <= 0) return '—';
    const m = Math.floor(secs / 60), s = secs % 60;
    return m > 0 ? `${m}m ${String(s).padStart(2,'0')}s` : `${s}s`;
  }

  function pingToast(msg, err = false) {
    const el = document.getElementById('ping-toast');
    el.textContent = msg;
    el.className   = 'show' + (err ? ' err' : '');
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.className = ''; }, 3000);
  }

  let mcAdvRows = []; // all rows from the last successful fetch, before search filtering
  let mcAdvLastUpdatedText = '';

  function initMcAdvConfig() {
    const select = document.getElementById('mc-adv-group-select');
    const search = document.getElementById('mc-adv-search');
    select.addEventListener('change', fetchMcAdvConfig);
    search.addEventListener('input', () => renderMcAdvConfigTable(mcAdvRows));
  }

  // Populate the group dropdown from the actual groups present in the currently
  // loaded MobiControl devices — dedup by full groupPath (the value the API needs),
  // label shown is the leaf group name for readability.
  function populateMcAdvGroupSelect(devices) {
    const select = document.getElementById('mc-adv-group-select');
    const current = select.value;
    const byPath = new Map();
    devices.forEach((d) => {
      if (d.groupPath && !byPath.has(d.groupPath)) byPath.set(d.groupPath, d.group);
    });
    const entries = [...byPath.entries()].sort((a, b) => a[0].localeCompare(b[0]));

    select.innerHTML = '';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Select a group…';
    select.appendChild(placeholder);
    entries.forEach(([groupPath, label]) => {
      const opt = document.createElement('option');
      opt.value = groupPath;
      opt.textContent = `${label}  (${groupPath})`;
      opt.title = groupPath;
      select.appendChild(opt);
    });
    if (byPath.has(current)) select.value = current;
  }

  async function fetchMcAdvConfig() {
    const path  = document.getElementById('mc-adv-group-select').value;
    const body  = document.getElementById('mc-adv-config-body');
    const errEl = document.getElementById('mc-adv-config-error');
    errEl.classList.add('hidden');
    if (!path) {
      mcAdvRows = [];
      body.innerHTML = '<tr class="table-placeholder"><td colspan="6">Select a group above</td></tr>';
      updateMcAdvStats([]);
      return;
    }
    body.innerHTML = '<tr class="table-placeholder"><td colspan="6">Loading&hellip;</td></tr>';
    try {
      const url = `/api/mc/devicegroups/advanced-config?path=${encodeURIComponent(path)}`;
      const res  = await fetch(url);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      mcAdvRows = (data.GroupSettings || []).flatMap((g) =>
        (g.GroupAdvancedSettings || []).map((s) => ({ family: g.TargetFamily, ...s }))
      );
      mcAdvLastUpdatedText = new Date().toLocaleTimeString();
      if (activeTab === 'advsettings') elLastUpdated.textContent = mcAdvLastUpdatedText;
      renderMcAdvConfigTable(mcAdvRows);
    } catch (e) {
      mcAdvRows = [];
      body.innerHTML = '';
      errEl.textContent = e.message;
      errEl.classList.remove('hidden');
      updateMcAdvStats([]);
    }
  }

  function updateMcAdvStats(rows) {
    const inherited = rows.filter((r) => r.IsInherited).length;
    document.getElementById('stat-adv-total').textContent      = rows.length;
    document.getElementById('stat-adv-inherited').textContent  = inherited;
    document.getElementById('stat-adv-overridden').textContent = rows.length - inherited;
  }

  function renderMcAdvConfigTable(rows) {
    updateMcAdvStats(rows);

    const body      = document.getElementById('mc-adv-config-body');
    const noResults = document.getElementById('mc-adv-no-results');
    const term      = document.getElementById('mc-adv-search').value.trim().toLowerCase();
    const filtered  = term
      ? rows.filter((r) => (r.SettingName || '').toLowerCase().includes(term) || (r.family || '').toLowerCase().includes(term))
      : rows;

    if (!rows.length) {
      noResults.classList.add('hidden');
      body.innerHTML = '<tr class="table-placeholder"><td colspan="6">No settings found</td></tr>';
      return;
    }
    if (!filtered.length) {
      body.innerHTML = '';
      noResults.classList.remove('hidden');
      return;
    }
    noResults.classList.add('hidden');
    body.innerHTML = filtered.map((r) => `
      <tr>
        <td>${esc(platformLabel(r.family))}</td>
        <td>${r.SettingName || ''}</td>
        <td>${r.IsInherited ? 'Yes' : 'No'}</td>
        <td>${r.InheritsFrom || '<span class="cell-na">—</span>'}</td>
        <td class="cell-lastseen">${whenHtml(r.LastUpdate)}</td>
        <td>${r.ConfiguredBy || '<span class="cell-na">—</span>'}</td>
      </tr>
    `).join('');
  }

  // ─── MobiControl Enterprise Apps ─────────────────────────────────────────────

  const MC_APPLIED_TO_REFRESH_MS = 15 * 60 * 1000; // 15 minutes

  let mcApps = [];
  let mcAppsLoaded = false;
  let mcAppsExpandedId = null;
  let mcAppliedTo = {};       // { [appId]: { status: 'idle'|'loading'|'loaded'|'error', data, error, lastUpdatedText } }
  let mcAppliedToTimer = null; // auto-refresh timer for whichever row is currently expanded
  let mcAppliedToPolicyExpanded = {}; // { [`${appId}::${policyKey}`]: boolean } — explicit user toggle overrides
  let mcAppActiveStatus = {};       // { [appId]: { active, policies } } — populated after the main list loads
  let mcAppActiveStatusLoaded = false;
  let mcAppsLastUpdatedText = '';
  let mcAppConfigsByPolicy = {};    // { [appId]: { status: 'idle'|'loading'|'loaded'|'error', data, error } } — Google Play apps only

  const MCAPPS_COLUMNS = [
    { key: 'icon',     label: 'Icon',        index: 1 },
    { key: 'name',     label: 'App Name',    index: 2 },
    { key: 'platform', label: 'Platform',    index: 3 },
    { key: 'version',  label: 'Version',     index: 4 },
    { key: 'author',   label: 'Author',      index: 5 },
    { key: 'pkg',      label: 'Package ID',  index: 6 },
    { key: 'origin',   label: 'Origin',      index: 7 },
    { key: 'perms',    label: 'Permissions', index: 8 },
    { key: 'status',   label: 'Status',      index: 9 },
  ];

  // What each column writes to the CSV export, keyed like MCAPPS_COLUMNS. These use
  // the same lookups as the table: permissions and status are not fields on the app.
  const MCAPPS_EXPORT_VALUES = {
    name:     (a) => a.AppName || '',
    platform: (a) => platformLabel(a.platform),
    version:  (a) => a.AppVersion || '',
    author:   (a) => a.AppAuthor || '',
    pkg:      (a) => a.AppPackageId || '',
    origin:   (a) => mcAppOriginLabel(a),
    perms:    (a) => mcAppPermissions(a).length,
    status:   (a) => {
      if (!mcAppActiveStatusLoaded) return 'Checking';
      const st = mcAppActiveStatus[a.ReferenceId || a.AppPackageId || ''];
      return st && st.active ? 'Active' : 'Inactive';
    },
  };

  let mcAppsHiddenCols = new Set(); // column keys currently hidden
  let mcAppsSort = { key: null, dir: 'asc' };
  let mcAppsSavedViews = [];
  let mcAppsActiveViewId = null; // id of the saved view currently applied, or null for the default view
  // Filters set by clicking the summary cards.
  let mcAppsPlatform = '';      // 'android' | 'ios' | 'macos' | '' for every platform
  let mcAppsConfigOnly = false; // only apps with a config schema

  // Generic click-to-open dropdown wiring (button toggles, outside click / Escape closes).
  function setupDropdown(btnId, dropdownId) {
    const btn = document.getElementById(btnId);
    const dropdown = document.getElementById(dropdownId);
    if (!btn || !dropdown) return;

    function close() {
      dropdown.classList.add('hidden');
      btn.setAttribute('aria-expanded', 'false');
    }
    function toggle() {
      const isOpen = !dropdown.classList.contains('hidden');
      if (isOpen) close();
      else { dropdown.classList.remove('hidden'); btn.setAttribute('aria-expanded', 'true'); }
    }
    btn.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
    document.addEventListener('click', (e) => {
      if (!dropdown.classList.contains('hidden') && !dropdown.contains(e.target) && e.target !== btn) close();
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    return { close, toggle };
  }

  function initMcApps() {
    document.getElementById('mcapps-search').addEventListener('input', () => renderMcAppsTable(mcApps));
    mcAppsPanel.init();
    onCardActivate(document.getElementById('stat-mcapps-total').closest('.summary-grid'), (card) => {
      if (card === 'total') {
        mcAppsPlatform = '';
        mcAppsConfigOnly = false;
        document.getElementById('mcapps-search').value = '';
        mcAppsPanel.clear();
      } else if (card === 'config') {
        mcAppsConfigOnly = !mcAppsConfigOnly;
      } else {
        mcAppsPlatform = mcAppsPlatform === card ? '' : card;
      }
      renderMcAppsTable(mcApps);
    });

    setupDropdown('mcapps-columns-btn', 'mcapps-columns-dropdown');
    setupDropdown('mcapps-views-btn', 'mcapps-views-dropdown');

    renderMcAppsColumnsMenu();
    document.getElementById('mcapps-save-view-btn').addEventListener('click', saveMcAppsView);

    // CSV export for apps
    const mcappsCsvBtn = document.getElementById('mcapps-csv-btn');
    if (mcappsCsvBtn) {
      // Exports what is on screen: the filtered rows, in the sort shown, with the
      // columns ticked in Columns (the icon column has nothing to export).
      mcappsCsvBtn.addEventListener('click', () => {
        const cols = MCAPPS_COLUMNS.filter((c) => MCAPPS_EXPORT_VALUES[c.key] && !mcAppsHiddenCols.has(c.key));
        const apps = sortMcApps(filterMcApps(mcApps));
        const name = exportFileName('mobicontrol-apps',
          [platformLabel(mcAppsPlatform), mcAppsConfigOnly ? 'ConfigSchema' : '',
            ...mcAppsPanel.labels()],
          document.getElementById('mcapps-search').value.trim());
        downloadCsvData(name, cols.map((c) => c.label), apps.map((a) => cols.map((c) => MCAPPS_EXPORT_VALUES[c.key](a))));
      });
    }

    document.querySelectorAll('#mcapps-table th[data-sort-mcapp]').forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.dataset.sortMcapp;
        if (mcAppsSort.key === key) mcAppsSort.dir = mcAppsSort.dir === 'asc' ? 'desc' : 'asc';
        else { mcAppsSort.key = key; mcAppsSort.dir = 'asc'; }
        updateMcAppsSortHeaders();
        renderMcAppsTable(mcApps);
      });
    });

    loadMcAppsViews();
  }

  function renderMcAppsColumnsMenu() {
    const dropdown = document.getElementById('mcapps-columns-dropdown');
    dropdown.innerHTML = MCAPPS_COLUMNS.map((c) => `
      <label class="tab-dropdown-checkbox-item">
        <input type="checkbox" data-col-key="${c.key}" ${mcAppsHiddenCols.has(c.key) ? '' : 'checked'} />
        ${esc(c.label)}
      </label>
    `).join('');
    dropdown.querySelectorAll('input[data-col-key]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const key = cb.dataset.colKey;
        if (cb.checked) mcAppsHiddenCols.delete(key);
        else mcAppsHiddenCols.add(key);
        applyMcAppsColumnVisibility();
      });
    });
  }

  function applyMcAppsColumnVisibility() {
    const table = document.getElementById('mcapps-table');
    MCAPPS_COLUMNS.forEach((c) => table.classList.toggle(`hide-col-${c.index}`, mcAppsHiddenCols.has(c.key)));
  }

  function updateMcAppsSortHeaders() {
    document.querySelectorAll('#mcapps-table th[data-sort-mcapp]').forEach((th) => {
      th.classList.remove('sort-asc', 'sort-desc');
      const icon = th.querySelector('.sort-icon');
      if (icon) icon.textContent = '↕';
    });
    if (!mcAppsSort.key) return;
    const active = document.querySelector(`#mcapps-table th[data-sort-mcapp="${mcAppsSort.key}"]`);
    if (!active) return;
    active.classList.add(mcAppsSort.dir === 'asc' ? 'sort-asc' : 'sort-desc');
    const icon = active.querySelector('.sort-icon');
    if (icon) icon.textContent = mcAppsSort.dir === 'asc' ? '↑' : '↓';
  }

  function sortMcApps(apps) {
    if (!mcAppsSort.key) return apps;
    const key = mcAppsSort.key;
    return [...apps].sort((a, b) => {
      let va, vb;
      if (key === '_permsCount') {
        va = mcAppPermissions(a).length; vb = mcAppPermissions(b).length;
      } else if (key === '_active') {
        const idA = a.ReferenceId || a.AppPackageId || '';
        const idB = b.ReferenceId || b.AppPackageId || '';
        va = mcAppActiveStatus[idA] && mcAppActiveStatus[idA].active ? 1 : 0;
        vb = mcAppActiveStatus[idB] && mcAppActiveStatus[idB].active ? 1 : 0;
      } else {
        va = a[key]; vb = b[key];
      }
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      const cmp = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb));
      return mcAppsSort.dir === 'asc' ? cmp : -cmp;
    });
  }

  // ─── Saved views (Apps tab) — shared across all technicians via the server ────

  function currentMcAppsViewConfig() {
    return {
      search: document.getElementById('mcapps-search').value,
      source: [...mcAppsFilter.values],
      status: [...mcAppsStatusFilter.values],
      platform: mcAppsPlatform,
      configOnly: mcAppsConfigOnly,
      sortKey: mcAppsSort.key,
      sortDir: mcAppsSort.dir,
      hiddenCols: [...mcAppsHiddenCols],
    };
  }

  function applyMcAppsViewConfig(config, viewId) {
    document.getElementById('mcapps-search').value = config.search || '';
    mcAppsFilter.fromSaved(config.source);
    mcAppsStatusFilter.fromSaved(config.status);
    mcAppsPlatform = config.platform || '';
    mcAppsConfigOnly = !!config.configOnly;
    mcAppsSort ={ key: config.sortKey || null, dir: config.sortDir || 'asc' };
    mcAppsHiddenCols = new Set(config.hiddenCols || []);
    mcAppsActiveViewId = viewId != null ? String(viewId) : null;
    renderMcAppsColumnsMenu();
    applyMcAppsColumnVisibility();
    updateMcAppsSortHeaders();
    updateMcAppsViewsButton();
    renderMcAppsViewsMenu();
    renderMcAppsTable(mcApps);
  }

  function updateMcAppsViewsButton() {
    const btn = document.getElementById('mcapps-views-btn');
    const active = mcAppsSavedViews.find((v) => String(v.id) === mcAppsActiveViewId);
    btn.innerHTML = active
      ? `<span class="tab-dropdown-item-dot" style="opacity:1;display:inline-block;margin-right:2px"></span>View: ${esc(active.name)} <span class="tab-chevron">▾</span>`
      : `Views <span class="tab-chevron">▾</span>`;
  }

  async function loadMcAppsViews() {
    try {
      const res = await fetch('/api/views/mcapps');
      const data = await res.json();
      mcAppsSavedViews = data.views || [];
    } catch (_) {
      mcAppsSavedViews = [];
    }
    renderMcAppsViewsMenu();
  }

  function renderMcAppsViewsMenu() {
    const list = document.getElementById('mcapps-views-list');
    updateMcAppsViewsButton();

    const defaultRow = `
      <button type="button" class="tab-dropdown-item ${mcAppsActiveViewId === null ? 'tab-dropdown-item--active' : ''}" data-view-default>
        <span class="tab-dropdown-item-dot"></span>Default (all columns, no filter)
      </button>`;

    if (!mcAppsSavedViews.length) {
      list.innerHTML = defaultRow + '<div class="tab-dropdown-empty">No saved views yet</div>';
    } else {
      list.innerHTML = defaultRow + mcAppsSavedViews.map((v) => `
        <div class="tab-dropdown-view-row">
          <button type="button" class="tab-dropdown-item ${mcAppsActiveViewId === String(v.id) ? 'tab-dropdown-item--active' : ''}" data-view-id="${v.id}">
            <span class="tab-dropdown-item-dot"></span>${esc(v.name)}
          </button>
          <button type="button" class="tab-dropdown-view-delete" data-view-delete="${v.id}" title="Delete view">✕</button>
        </div>
      `).join('');
    }

    const defaultBtn = list.querySelector('[data-view-default]');
    if (defaultBtn) defaultBtn.addEventListener('click', () => {
      applyMcAppsViewConfig({ search: '', source: '', sortKey: null, sortDir: 'asc', hiddenCols: [] }, null);
      document.getElementById('mcapps-views-dropdown').classList.add('hidden');
    });
    list.querySelectorAll('[data-view-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const view = mcAppsSavedViews.find((v) => String(v.id) === btn.dataset.viewId);
        if (view) applyMcAppsViewConfig(view.config, view.id);
        document.getElementById('mcapps-views-dropdown').classList.add('hidden');
      });
    });
    list.querySelectorAll('[data-view-delete]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn.dataset.viewDelete;
        if (mcAppsActiveViewId === String(id)) mcAppsActiveViewId = null;
        try {
          await fetch(`/api/views/mcapps/${id}`, { method: 'DELETE' });
          await loadMcAppsViews();
        } catch (_) {}
      });
    });

    // Add Save View button at the bottom
    const divider = document.createElement('div');
    divider.className = 'tab-dropdown-divider';
    list.appendChild(divider);

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'tab-dropdown-item';
    saveBtn.textContent = 'Save current view';
    saveBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      saveMcAppsView();
    });
    list.appendChild(saveBtn);
  }

  async function saveMcAppsView() {
    const name = window.prompt('Name this view (e.g. "Active Android apps"):');
    if (!name || !name.trim()) return;
    try {
      const res = await fetch('/api/views/mcapps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), config: currentMcAppsViewConfig() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save view');
      mcAppsActiveViewId = String(data.id);
      await loadMcAppsViews();
    } catch (e) {
      alert('Could not save view: ' + e.message);
    }
  }

  let mcAppsLoadPromise = null;
  async function loadMcAppsIfNeeded() {
    if (mcAppsLoaded) return;
    // Share an in-flight load so a cross-link can await the same fetch switchTab started.
    if (!mcAppsLoadPromise) mcAppsLoadPromise = fetchMcApps().finally(() => { mcAppsLoadPromise = null; });
    await mcAppsLoadPromise;
  }

  // ─── App Management cross-links (By App <-> By Policy) ───────────────────────

  async function openAppPolicy(referenceId, nameHint, familyHint) {
    if (!appPoliciesTab.loaded) await fetchAppPoliciesList();
    const policy = appPoliciesTab.all.find((p) => p.ReferenceId === referenceId);
    navigateToAppPolicy(referenceId, policy ? policy.Name : nameHint, policy ? policy.Family : familyHint);
  }

  // Apple enterprise apps carry the itms-services URL as AppPackageId in the catalog
  // but the bundle id in policy app lists, so match on ReferenceId first.
  async function openAppFromPolicy(referenceId, packageId) {
    switchTab('mcapps');
    await loadMcAppsIfNeeded();
    const match = (referenceId && mcApps.find((a) => a.ReferenceId === referenceId))
      || mcApps.find((a) => a.AppPackageId === packageId || a.StrongId === packageId);
    document.getElementById('mcapps-search').value = match ? (match.AppPackageId || match.AppName || '') : (packageId || '');
    mcAppsPanel.clear();
    mcAppsPlatform = '';
    mcAppsConfigOnly = false;
    mcAppsExpandedId = match ? (match.ReferenceId || match.AppPackageId) : null;
    renderMcAppsTable(mcApps);
  }

  // The server caches app-management reads for a few minutes (shared by the Apps
  // and App Policies tabs); explicit Refresh clicks clear it so they get live data.
  async function clearMcAppsCache() {
    try { await fetch('/api/mc/apps/cache/clear', { method: 'POST' }); } catch (_) { /* still refetch below */ }
  }

  async function fetchMcApps() {
    const body    = document.getElementById('mcapps-table-body');
    const banner  = document.getElementById('mcapps-error-banner');
    const message = document.getElementById('mcapps-error-message');
    hideError(banner);
    body.innerHTML = '<tr class="table-placeholder"><td colspan="9">Loading apps&hellip;</td></tr>';
    try {
      const [entRes, playRes, iosEntRes, appleStoreRes, macEntRes] = await Promise.all([
        fetch('/api/mc/apps/enterprise'),
        fetch('/api/mc/apps/googleplay'),
        fetch('/api/mc/apps/ios-enterprise'),
        fetch('/api/mc/apps/apple-appstore'),
        fetch('/api/mc/apps/macos-enterprise'),
      ]);
      const entData        = await entRes.json();
      const playData       = await playRes.json().catch(() => ({}));
      const iosEntData     = await iosEntRes.json().catch(() => ({}));
      const appleStoreData = await appleStoreRes.json().catch(() => ({}));
      const macEntData     = await macEntRes.json().catch(() => ({}));
      if (!entRes.ok) throw new Error(entData.error || `Request failed (${entRes.status})`);

      const entApps  = (entData.apps || []).map((a) => ({ ...a, _source: 'Enterprise', platform: 'android' }));
      // Play Store lookup failing (e.g. older MobiControl without the endpoint) shouldn't
      // block the enterprise catalog from showing — just log it and carry on with entApps only.
      const playApps = playRes.ok ? (playData.apps || []).map((a) => ({ ...a, _source: 'GooglePlayStore', platform: 'android' })) : [];
      if (!playRes.ok) console.error('[mcapps googleplay]', playData.error || `HTTP ${playRes.status}`);

      // Same treatment for iOS — an older MobiControl version (pre-2025.1.0) or a
      // permissions gap shouldn't block the rest of the catalog from rendering.
      const iosEntApps = iosEntRes.ok ? (iosEntData.apps || []).map((a) => ({ ...a, _source: 'Enterprise', platform: 'ios' })) : [];
      if (!iosEntRes.ok) console.error('[mcapps ios-enterprise]', iosEntData.error || `HTTP ${iosEntRes.status}`);

      // Public Apple App Store apps assigned via an "Apple" family app policy — the
      // iOS counterpart of Google Play Store apps.
      const appleStoreApps = appleStoreRes.ok ? (appleStoreData.apps || []).map((a) => ({ ...a, _source: 'AppleAppStore', platform: 'ios' })) : [];
      if (!appleStoreRes.ok) console.error('[mcapps apple-appstore]', appleStoreData.error || `HTTP ${appleStoreRes.status}`);

      const macEntApps = macEntRes.ok ? (macEntData.apps || []).map((a) => ({ ...a, _source: 'Enterprise', platform: 'macos' })) : [];
      if (!macEntRes.ok) console.error('[mcapps macos-enterprise]', macEntData.error || `HTTP ${macEntRes.status}`);

      mcApps = [...entApps, ...playApps, ...iosEntApps, ...appleStoreApps, ...macEntApps];
      mcAppsLoaded = true;
      mcAppsLastUpdatedText = new Date().toLocaleTimeString();
      if (activeTab === 'mcapps') elLastUpdated.textContent = mcAppsLastUpdatedText;
      renderMcAppsTable(mcApps);
      fetchMcAppActiveStatus(); // slower bulk lookup — table renders first, statuses fill in after
    } catch (e) {
      body.innerHTML = '';
      showError(banner, message, e.message);
    }
  }

  async function fetchMcAppActiveStatus() {
    try {
      const [entRes, playRes, appleRes] = await Promise.all([
        fetch('/api/mc/apps/enterprise/active-status'),
        fetch('/api/mc/apps/googleplay/active-status'),
        fetch('/api/mc/apps/apple/active-status'),
      ]);
      const entData   = await entRes.json();
      const playData  = await playRes.json().catch(() => ({}));
      const appleData = await appleRes.json().catch(() => ({}));
      if (!entRes.ok) throw new Error(entData.error || `Request failed (${entRes.status})`);
      if (!appleRes.ok) console.error('[mcapps apple active-status]', appleData.error || `HTTP ${appleRes.status}`);

      mcAppActiveStatus = {
        ...(entData.statuses || {}),
        ...(playRes.ok ? (playData.statuses || {}) : {}),
        ...(appleRes.ok ? (appleData.statuses || {}) : {}),
      };
      mcAppActiveStatusLoaded = true;
      renderMcAppsTable(mcApps);
    } catch (e) {
      console.error('[mcapps active-status]', e.message);
      mcAppActiveStatusLoaded = true; // stop showing "Checking…" even on failure
      renderMcAppsTable(mcApps);
    }
  }

  function updateMcAppsStats(apps) {
    const configurable = apps.filter((a) => a.AppConfigurationSchema).length;
    const androidCount = apps.filter((a) => a.platform === 'android').length;
    const iosCount      = apps.filter((a) => a.platform === 'ios').length;
    const macCount      = apps.filter((a) => a.platform === 'macos').length;
    document.getElementById('stat-mcapps-total').textContent         = apps.length;
    document.getElementById('stat-mcapps-configurable').textContent  = configurable;
    document.getElementById('stat-mcapps-android').textContent       = androidCount;
    document.getElementById('stat-mcapps-ios').textContent           = iosCount;
    document.getElementById('stat-mcapps-macos').textContent         = macCount;

    // Mark the cards whose filter is on.
    document.querySelectorAll('#tab-mcapps .card--clickable[aria-pressed]').forEach((cardEl) => {
      const on = cardEl.dataset.card === 'config' ? mcAppsConfigOnly : cardEl.dataset.card === mcAppsPlatform;
      cardEl.classList.toggle('is-active', on);
      cardEl.setAttribute('aria-pressed', on);
    });
  }

  // The apps left after the card filters (platform, config schema), the source
  // filter and the search box — used by the table and the CSV export.
  function filterMcApps(apps) {
    const term     = document.getElementById('mcapps-search').value.trim().toLowerCase();
    const bySource = apps.filter((a) =>
      (!mcAppsFilter.values.size || mcAppsFilter.values.has(a._source)) &&
      (!mcAppsStatusFilter.values.size || mcAppsStatusFilter.values.has(mcAppStatusText(a))) &&
      (!mcAppsPlatform || a.platform === mcAppsPlatform) &&
      (!mcAppsConfigOnly || a.AppConfigurationSchema));
    if (!term) return bySource;
    return bySource.filter((a) => {
      const id     = a.ReferenceId || a.AppPackageId || '';
      const active = mcAppActiveStatus[id] ? mcAppActiveStatus[id].active : false;
      const statusText = active ? 'active' : 'inactive';
      return (a.AppName || '').toLowerCase().includes(term) ||
        (a.AppPackageId || '').toLowerCase().includes(term) ||
        (a.AppAuthor || '').toLowerCase().includes(term) ||
        statusText.includes(term);
    });
  }

  // ─── Filters panel (By App) ──────────────────────────────────────────────────
  // One filter so far: Source. Several can be ticked (any of them matches).
  const MCAPPS_SOURCES = [
    { key: 'Enterprise',      label: 'Enterprise' },
    { key: 'GooglePlayStore', label: 'Google Play' },
    { key: 'AppleAppStore',   label: 'App Store' },
  ];

  function mcAppsSourceLabel(key) {
    const s = MCAPPS_SOURCES.find((x) => x.key === key);
    return s ? s.label : key;
  }

  const mcAppsFilter = makeTickFilter({
    key: 'source',
    label: 'Source',
    text: mcAppsSourceLabel,
    // The count beside a source is how many apps have it under the card filters that are on.
    options: () => {
      const scope = mcApps.filter((a) =>
        (!mcAppsPlatform || a.platform === mcAppsPlatform) &&
        (!mcAppsConfigOnly || a.AppConfigurationSchema));
      return MCAPPS_SOURCES.map((s) => ({ value: s.key, count: scope.filter((a) => a._source === s.key).length }));
    },
  });

  function mcAppStatusText(a) {
    const st = mcAppActiveStatus[a.ReferenceId || a.AppPackageId || ''];
    return st && st.active ? 'Active' : 'Inactive';
  }

  const mcAppsStatusFilter = makeTickFilter({
    key: 'status',
    label: 'Status',
    options: () => ['Active', 'Inactive'].map((v) => ({ value: v, count: mcApps.filter((a) => mcAppStatusText(a) === v).length })),
  });

  const mcAppsPanel = makeFilterPanel({
    prefix: 'mcapps',
    filters: [mcAppsFilter, mcAppsStatusFilter],
    onChange: () => renderMcAppsTable(mcApps),
  });

  function renderMcAppsTable(apps) {
    updateMcAppsStats(apps);
    mcAppsPanel.renderSummary();

    const body      = document.getElementById('mcapps-table-body');
    const noResults = document.getElementById('mcapps-no-results');
    const filtered  = filterMcApps(apps);

    if (!apps.length) {
      noResults.classList.add('hidden');
      body.innerHTML = '<tr class="table-placeholder"><td colspan="9">No apps found</td></tr>';
      return;
    }
    if (!filtered.length) {
      body.innerHTML = '';
      noResults.classList.remove('hidden');
      return;
    }
    noResults.classList.add('hidden');
    const sorted = sortMcApps(filtered);
    body.innerHTML = sorted.map((a) => buildMcAppRows(a)).join('');

    body.querySelectorAll('tr[data-app-id]').forEach((row) => {
      row.addEventListener('click', () => {
        const clickedId = row.dataset.appId;
        mcAppsExpandedId = mcAppsExpandedId === clickedId ? null : clickedId;
        clearMcAppliedToTimer();
        renderMcAppsTable(apps);
      });
    });

    body.querySelectorAll('[data-applied-to-action]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const appId = btn.dataset.appliedToAction;
        if (btn.hasAttribute('data-applied-to-refresh')) await clearMcAppsCache();
        fetchMcAppliedTo(appId, apps);
      });
    });

    body.querySelectorAll('.view-app-schema-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const appId = btn.dataset.appId;
        const app = apps.find((a) => (a.ReferenceId || a.AppPackageId) === appId);
        if (!app || !app.AppConfigurationSchema) return;
        let parsed = null;
        try { parsed = JSON.parse(app.AppConfigurationSchema); } catch (_) {}
        if (parsed !== null) openConfigViewerModal(`${app.AppName} — Configuration Schema`, parsed);
      });
    });

    body.querySelectorAll('.view-app-config-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const appId = btn.dataset.appId;
        const app = apps.find((a) => (a.ReferenceId || a.AppPackageId) === appId);
        if (!app || !app.AppConfiguration) return;
        let parsed = null;
        try { parsed = JSON.parse(app.AppConfiguration); } catch (_) {}
        if (parsed !== null) openConfigViewerModal(`${app.AppName} — Applied Configuration`, parsed);
      });
    });

    body.querySelectorAll('[data-config-by-policy-action]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const appId = btn.dataset.configByPolicyAction;
        fetchMcAppConfigsByPolicy(appId, apps);
      });
    });

    body.querySelectorAll('.view-app-policy-config-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const appId = btn.dataset.appId;
        const app = apps.find((a) => (a.ReferenceId || a.AppPackageId) === appId);
        const state = mcAppConfigsByPolicy[appId];
        if (!app || !state || state.status !== 'loaded') return;
        const c = (state.data.configs || [])[Number(btn.dataset.configIndex)];
        if (!c || !c.appConfiguration) return;
        let parsed = null;
        try { parsed = JSON.parse(c.appConfiguration); } catch (_) {}
        if (parsed !== null) openConfigViewerModal(`${app.AppName} — ${c.policyName}`, parsed);
      });
    });

    body.querySelectorAll('.view-policy-log-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openPolicyLogsModal(btn.dataset.policyRef, btn.dataset.policyName);
      });
    });

    body.querySelectorAll('.open-policy-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation(); // also keeps the Applied To policy header from toggling
        openAppPolicy(btn.dataset.policyRef, btn.dataset.policyName, btn.dataset.policyFamily);
      });
    });

    body.querySelectorAll('.applied-to-policy-toggle').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const key = el.dataset.policyToggle;
        const currentlyExpanded = mcAppliedToPolicyExpanded[key] ?? el.querySelector('.applied-to-chevron').textContent === '▾';
        mcAppliedToPolicyExpanded[key] = !currentlyExpanded;
        renderMcAppsTable(apps);
      });
    });

    body.querySelectorAll('.export-app-assignments-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const appId = btn.dataset.appId;
        const app   = apps.find((a) => (a.ReferenceId || a.AppPackageId) === appId);
        const state = mcAppliedTo[appId];
        if (!app || !state || state.status !== 'loaded') return;

        const groups  = (state.data.groups  || []).filter((g) => !g.excluded);
        const devices = (state.data.devices || []).filter((d) => !d.excluded);
        const rows = [
          ...groups.flatMap((g) => devicesForGroupPath(g.path).map((d) => ({
            App: app.AppName, Policy: g.policyName, Group: g.path, Device: d.name, AssignmentType: 'Group',
          }))),
          ...devices.map((d) => ({
            App: app.AppName, Policy: d.policyName, Group: d.parentPath, Device: d.deviceName, AssignmentType: 'Individual',
          })),
        ];
        downloadCsv(`${app.AppName}-assignments.csv`, rows);
      });
    });
  }

  function clearMcAppliedToTimer() {
    if (mcAppliedToTimer) { clearInterval(mcAppliedToTimer); mcAppliedToTimer = null; }
  }

  async function fetchMcAppliedTo(appId, apps) {
    mcAppliedTo[appId] = { ...(mcAppliedTo[appId] || {}), status: 'loading' };
    renderMcAppsTable(apps);

    // Applied-to devices are cross-referenced against the MobiControl device list;
    // make sure it's actually loaded (user may not have visited the Devices tab yet).
    if (!mc.devices.length) await refreshMc();

    const app = mcApps.find((a) => (a.ReferenceId || a.AppPackageId) === appId);
    let endpoint;
    if (app && app._source === 'GooglePlayStore') endpoint = `/api/mc/apps/googleplay/${encodeURIComponent(appId)}/applied-to`;
    else if (app && (app.platform === 'ios' || app.platform === 'macos')) endpoint = `/api/mc/apps/apple/${encodeURIComponent(appId)}/applied-to`;
    else endpoint = `/api/mc/apps/enterprise/${encodeURIComponent(appId)}/applied-to`;

    try {
      const res  = await fetch(endpoint);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      mcAppliedTo[appId] = {
        status: 'loaded',
        data,
        lastUpdatedText: new Date(data.lastUpdated).toLocaleTimeString(),
      };
      clearMcAppliedToTimer();
      mcAppliedToTimer = setInterval(() => fetchMcAppliedTo(appId, mcApps), MC_APPLIED_TO_REFRESH_MS);
    } catch (e) {
      mcAppliedTo[appId] = { status: 'error', error: e.message };
    }
    renderMcAppsTable(apps);
  }

  // Which per-policy configs endpoint applies to a given app, or null if this
  // app's platform/source doesn't have one (falls back to the static single-value view).
  function mcAppConfigsEndpoint(app) {
    if (!app) return null;
    if (app._source === 'GooglePlayStore') return `/api/mc/apps/googleplay/${encodeURIComponent(app.AppPackageId)}/configs`;
    if (app._source === 'Enterprise' && app.platform === 'android') return `/api/mc/apps/enterprise/${encodeURIComponent(app.ReferenceId)}/configs`;
    if ((app._source === 'AppleAppStore' || app._source === 'Enterprise') && (app.platform === 'ios' || app.platform === 'macos')) return `/api/mc/apps/apple/${encodeURIComponent(app.ReferenceId)}/configs`;
    return null;
  }

  async function fetchMcAppConfigsByPolicy(appId, apps) {
    mcAppConfigsByPolicy[appId] = { status: 'loading' };
    renderMcAppsTable(apps);

    const app = apps.find((a) => (a.ReferenceId || a.AppPackageId) === appId);
    const endpoint = mcAppConfigsEndpoint(app);
    if (!endpoint) {
      mcAppConfigsByPolicy[appId] = { status: 'error', error: 'No per-policy config lookup available for this app' };
      renderMcAppsTable(apps);
      return;
    }

    try {
      const res  = await fetch(endpoint);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      mcAppConfigsByPolicy[appId] = { status: 'loaded', data };
    } catch (e) {
      mcAppConfigsByPolicy[appId] = { status: 'error', error: e.message };
    }
    renderMcAppsTable(apps);
  }

  function buildAppConfigsByPolicyBlock(appId) {
    const state = mcAppConfigsByPolicy[appId];
    if (!state || state.status === 'idle') {
      return `<button type="button" class="btn-clear" data-config-by-policy-action="${esc(appId)}">Show configuration by policy</button>`;
    }
    if (state.status === 'loading') {
      return '<span class="cell-na">Loading configuration per policy&hellip;</span>';
    }
    if (state.status === 'error') {
      return `<span class="cell-na">Failed to load: ${esc(state.error)}</span>
        <button type="button" class="btn-clear" data-config-by-policy-action="${esc(appId)}">Retry</button>`;
    }

    const configs = state.data.configs || [];
    if (!configs.length) {
      return '<span class="cell-na">No policy currently includes this app</span>';
    }
    const famHint = mcAppPolicyFamily(appId);

    return configs.map((c, i) => {
      let parsed = null;
      if (c.appConfiguration) { try { parsed = JSON.parse(c.appConfiguration); } catch (_) {} }
      const perms = c.permissions || [];
      const permsList = perms.length
        ? `<ul class="mcapp-perm-list">${perms.map((p) => `
            <li>
              <strong>${esc(p.name)}</strong>${p.description ? ` — ${esc(p.description)}` : ''}
              <span class="badge${p.state === 'Allow' ? ' badge--online' : ' badge--compliance-fail'}" style="margin-left:6px;">${esc(p.state)}</span>
            </li>`).join('')}</ul>`
        : '<span class="cell-na">No permissions set by this policy</span>';

      return `
        <div class="detail-profile" style="margin-bottom:8px;">
          <div class="detail-profile-header">
            <strong>${esc(c.policyName)}</strong>
            <span class="badge${c.policyStatus === 'Assigned' ? ' badge--online' : ' badge--compliance-unknown'}">${esc(c.policyStatus)}</span>
            <button type="button" class="btn btn--sm open-policy-btn" data-policy-ref="${esc(c.policyReferenceId)}" data-policy-name="${esc(c.policyName)}" data-policy-family="${famHint}">Open Policy &rarr;</button>
            <button type="button" class="btn btn--sm view-policy-log-btn" data-policy-ref="${esc(c.policyReferenceId)}" data-policy-name="${esc(c.policyName)}">View Full Policy Log</button>
            ${parsed !== null ? `<button type="button" class="btn btn--sm view-app-policy-config-btn" data-app-id="${esc(appId)}" data-config-index="${i}">Fullscreen / Export</button>` : ''}
          </div>
          <div style="margin:6px 0;"><strong style="font-size:0.8rem;">Permissions</strong>${permsList}</div>
          ${parsed !== null
            ? `<pre class="mcapp-schema">${highlightJson(parsed)}</pre>`
            : '<span class="cell-na">No configuration set by this policy</span>'}
        </div>`;
    }).join('');
  }

  // Policy family for an app's policies — only a fallback for openAppPolicy if the
  // policy isn't in the loaded policy list.
  function mcAppPolicyFamily(appId) {
    const app = mcApps.find((a) => (a.ReferenceId || a.AppPackageId) === appId);
    return app && app.platform === 'android' ? 'Android' : 'Apple';
  }

  // Devices explicitly targeted by group (respecting subgroups) — cross-referenced
  // against the already-loaded MobiControl device list rather than a second API call.
  function devicesForGroupPath(groupPath) {
    return mc.devices.filter((d) =>
      d.groupPath === groupPath || (d.groupPath || '').startsWith(groupPath + '\\'));
  }

  // ─── Device list (shared by By App "Applied To" and By Policy "Assigned To") ──
  // Compact (default): one column per department — parsed from the fleet's
  // "Department - NNN" naming — with a number chip per device (green = online).
  // List: sortable/filterable table. Lists live inside HTML that's rebuilt as a
  // string, so state is kept here by key and events are delegated (see
  // initDeviceLists) — filtering/sorting redraws only that list's body.
  let deviceListMode = 'compact'; // shared by every list, so the choice sticks
  const deviceLists = {}; // key -> { rows, showLogs, term, sortKey, sortDir }
  const DEVICE_NAME_RE = /^(.*?)\s*-\s*(\d+)\s*$/;

  // devices: [{ id, name, logRule? , parentPath? }] — enriched from the loaded MC device list.
  function buildDeviceList(key, devices, opts = {}) {
    const byId = new Map(mc.devices.map((d) => [d.id, d]));
    const rows = devices.map((d) => {
      const full = byId.get(d.id) || {};
      const name = full.name || d.name || d.id || '';
      const m = name.match(DEVICE_NAME_RE);
      return {
        id: d.id, name,
        dept: m ? m[1] : 'Other',
        num: m ? m[2] : null,
        model: full.model || '',
        isOnline: full.isOnline === true,
        lastCheckIn: full.lastCheckIn || null,
        battery: full.battery ?? null,
        parentPath: d.parentPath || '',
        logApp: opts.logApp || null,
        logRule: d.logRule || null,
      };
    });
    const prev = deviceLists[key] || {};
    deviceLists[key] = {
      rows, showLogs: !!opts.logApp,
      term: prev.term || '', sortKey: prev.sortKey || 'name', sortDir: prev.sortDir || 'asc',
    };
    if (!rows.length) return '<span class="cell-na">No matching devices currently in our device list</span>';
    const online = rows.filter((r) => r.isOnline).length;
    return `
      <div class="devlist" data-devlist-key="${esc(key)}">
        <div class="devlist-bar">
          <span class="cell-na">${rows.length} device${rows.length === 1 ? '' : 's'} · ${online} online</span>
          <input type="search" class="devlist-search" placeholder="Filter devices&hellip;" value="${esc(deviceLists[key].term)}" />
          <div class="appmgmt-toggle" role="group" aria-label="Device list layout">
            <button type="button" class="btn btn--sm appmgmt-toggle-btn${deviceListMode === 'compact' ? ' appmgmt-toggle-btn--active' : ''}" data-devlist-mode="compact">Compact</button>
            <button type="button" class="btn btn--sm appmgmt-toggle-btn${deviceListMode === 'list' ? ' appmgmt-toggle-btn--active' : ''}" data-devlist-mode="list">List</button>
          </div>
        </div>
        <div class="devlist-body">${buildDeviceListBody(key)}</div>
      </div>`;
  }

  function buildDeviceListBody(key) {
    const st = deviceLists[key];
    const term = st.term.trim().toLowerCase();
    const rows = term
      ? st.rows.filter((r) => `${r.name} ${r.dept} ${r.model}`.toLowerCase().includes(term))
      : st.rows;
    if (!rows.length) return '<span class="cell-na">No devices match this filter</span>';
    const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
    const chipTitle = (r) => [r.name, r.model, r.isOnline ? 'Online' : 'Offline',
      r.lastCheckIn ? `last check-in ${new Date(r.lastCheckIn).toLocaleString()}` : null].filter(Boolean).join(' · ');

    if (deviceListMode === 'compact') {
      const depts = new Map();
      rows.forEach((r) => { if (!depts.has(r.dept)) depts.set(r.dept, []); depts.get(r.dept).push(r); });
      // Biggest departments first; "Other" (names that don't follow the pattern) always last.
      const ordered = [...depts.entries()].sort((a, b) =>
        (a[0] === 'Other') - (b[0] === 'Other') || b[1].length - a[1].length || a[0].localeCompare(b[0]));
      return `<div class="devlist-depts">${ordered.map(([dept, list]) => `
        <div class="devlist-dept">
          <div class="devlist-dept-head"><strong>${esc(dept)}</strong>
            <span class="cell-na">${list.length} · ${list.filter((r) => r.isOnline).length} online</span></div>
          <div class="devlist-chips">${list.slice().sort(byName).map((r) => `
            <button type="button" class="devchip${r.isOnline ? ' devchip--on' : ''}" data-devchip-id="${esc(r.id)}" data-devchip-name="${esc(r.name)}"
              title="${esc(chipTitle(r))}">${esc(r.num || r.name)}</button>`).join('')}</div>
        </div>`).join('')}</div>`;
    }

    const cmp = {
      name: byName,
      dept: (a, b) => a.dept.localeCompare(b.dept) || byName(a, b),
      model: (a, b) => a.model.localeCompare(b.model) || byName(a, b),
      online: (a, b) => (b.isOnline - a.isOnline) || byName(a, b),
      lastCheckIn: (a, b) => (new Date(b.lastCheckIn || 0) - new Date(a.lastCheckIn || 0)),
      battery: (a, b) => (parseFloat(b.battery ?? -1) - parseFloat(a.battery ?? -1)),
    }[st.sortKey] || byName;
    const sorted = rows.slice().sort(cmp);
    if (st.sortDir === 'desc') sorted.reverse();
    const th = (k, label) => `<th class="sortable${st.sortKey === k ? (st.sortDir === 'asc' ? ' sort-asc' : ' sort-desc') : ''}" data-devlist-sort="${k}">${label} <span class="sort-icon">${st.sortKey === k ? (st.sortDir === 'asc' ? '↑' : '↓') : '↕'}</span></th>`;
    return `
      <table class="printer-table devlist-table">
        <thead><tr>${th('name', 'Name')}${th('dept', 'Department')}${th('model', 'Model')}${th('online', 'Online')}${th('lastCheckIn', 'Last Check-in')}${th('battery', 'Battery')}${st.showLogs ? '<th>Logs</th>' : ''}</tr></thead>
        <tbody>${sorted.map((r) => `
          <tr>
            <td><button type="button" class="devlist-name" data-devchip-id="${esc(r.id)}" data-devchip-name="${esc(r.name)}">${esc(r.name)}</button>
              ${r.parentPath ? `<span class="cell-na" title="${esc(r.parentPath)}">(${esc(r.parentPath.split('\\').filter(Boolean).pop())})</span>` : ''}</td>
            <td>${esc(r.dept)}</td>
            <td>${esc(r.model) || '<span class="cell-na">—</span>'}</td>
            <td>${buildStatusBadge(r.isOnline)}</td>
            <td class="cell-lastseen">${r.lastCheckIn ? relativeTime(new Date(r.lastCheckIn)) : '<span class="cell-na">—</span>'}</td>
            <td>${buildBatteryCell(r.battery)}</td>
            ${st.showLogs ? `<td>${r.logRule ? `<button type="button" class="mcapp-log-btn" data-log-app="${esc(r.logApp)}" data-log-device="${esc(r.id)}" data-log-rule="${esc(r.logRule)}">View logs</button>` : ''}</td>` : ''}
          </tr>`).join('')}</tbody>
      </table>`;
  }

  function redrawDeviceList(container) {
    const key = container.dataset.devlistKey;
    if (!deviceLists[key]) return;
    container.querySelector('.devlist-body').innerHTML = buildDeviceListBody(key);
    container.querySelectorAll('[data-devlist-mode]').forEach((b) =>
      b.classList.toggle('appmgmt-toggle-btn--active', b.dataset.devlistMode === deviceListMode));
  }

  function initDeviceLists() {
    document.addEventListener('click', (e) => {
      const container = e.target.closest('.devlist');
      if (!container) return;
      const modeBtn = e.target.closest('[data-devlist-mode]');
      const sortTh  = e.target.closest('[data-devlist-sort]');
      const chip    = e.target.closest('[data-devchip-id]');
      const logBtn  = e.target.closest('.mcapp-log-btn');
      if (!modeBtn && !sortTh && !chip && !logBtn) return;
      e.stopPropagation();
      if (modeBtn) {
        deviceListMode = modeBtn.dataset.devlistMode;
        document.querySelectorAll('.devlist').forEach(redrawDeviceList);
      } else if (sortTh) {
        const st = deviceLists[container.dataset.devlistKey];
        const k = sortTh.dataset.devlistSort;
        st.sortDir = st.sortKey === k && st.sortDir === 'asc' ? 'desc' : 'asc';
        st.sortKey = k;
        redrawDeviceList(container);
      } else if (logBtn) {
        openMcAppLogsModal(logBtn.dataset.logApp, logBtn.dataset.logDevice, logBtn.dataset.logRule);
      } else {
        openDeviceDetailModal(chip.dataset.devchipId, chip.dataset.devchipName);
      }
    }, true); // capture: run before row/header click handlers in the host views
    document.addEventListener('input', (e) => {
      if (!e.target.classList.contains('devlist-search')) return;
      const container = e.target.closest('.devlist');
      deviceLists[container.dataset.devlistKey].term = e.target.value;
      redrawDeviceList(container);
    });
  }

  function buildMcAppIconCell(a) {
    let src = null;
    if (a._source === 'GooglePlayStore' && a.AppIconUrl) src = a.AppIconUrl;
    else if (a._source === 'AppleAppStore' && a._appleIconReferenceId) src = `/api/mc/apps/apple/${encodeURIComponent(a._appleIconReferenceId)}/icon`;
    else if (a.platform === 'ios' && a.ReferenceId) src = `/api/mc/apps/ios-enterprise/${encodeURIComponent(a.ReferenceId)}/icon`;
    else if (a.platform === 'macos' && a.ReferenceId) src = `/api/mc/apps/macos-enterprise/${encodeURIComponent(a.ReferenceId)}/icon`;
    else if (a.ReferenceId) src = `/api/mc/apps/enterprise/${encodeURIComponent(a.ReferenceId)}/icon`;
    if (!src) return '<span class="mcapp-icon-placeholder"></span>';
    return `<img class="mcapp-icon" src="${esc(src)}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('span'), {className:'mcapp-icon-placeholder'}))" />`;
  }

  function buildAppStatusBadge(appId) {
    if (!mcAppActiveStatusLoaded) return '<span class="cell-na">Checking&hellip;</span>';
    const entry  = mcAppActiveStatus[appId];
    const active = !!(entry && entry.active);
    return active
      ? '<span class="badge badge--online"><span class="badge-dot"></span>Active</span>'
      : '<span class="badge badge--compliance-unknown">Inactive</span>';
  }

  function mcAppPermissions(a) {
    return a._source === 'GooglePlayStore' ? (a.AvailableAppPermissions || []) : (a.Permissions || []);
  }

  function mcAppOriginLabel(a) {
    if (a._source === 'GooglePlayStore') return 'Google Play';
    if (a._source === 'AppleAppStore') return 'App Store';
    return platformLabel(a.AppOriginType);
  }

  function buildMcAppRows(a) {
    const id         = a.ReferenceId || a.AppPackageId || '';
    const perms      = mcAppPermissions(a);
    const isExpanded = mcAppsExpandedId === id;

    const mainRow = `
      <tr data-app-id="${esc(id)}" class="row-clickable">
        <td>${buildMcAppIconCell(a)}</td>
        <td>${esc(a.AppName) || '<span class="cell-na">—</span>'}</td>
        <td>${buildPlatformBadge(a.platform)}</td>
        <td>${esc(a.AppVersion) || '<span class="cell-na">—</span>'}</td>
        <td>${esc(a.AppAuthor) || '<span class="cell-na">—</span>'}</td>
        <td>${esc(a.AppPackageId) || '<span class="cell-na">—</span>'}</td>
        <td class="cell-nowrap">${esc(mcAppOriginLabel(a)) || '<span class="cell-na">—</span>'}</td>
        <td>${perms.length}</td>
        <td>${buildAppStatusBadge(id)}</td>
      </tr>`;

    if (!isExpanded) return mainRow;

    const permsList = perms.length
      ? `<ul class="mcapp-perm-list">${perms.map((p) =>
          `<li><strong>${esc(p.Name)}</strong>${p.Description ? ` — ${esc(p.Description)}` : ''}</li>`).join('')}</ul>`
      : '<span class="cell-na">No permissions listed</span>';

    const supportsPolicyConfigs = mcAppConfigsEndpoint(a) !== null;

    let configSectionHtml;
    if (supportsPolicyConfigs) {
      configSectionHtml = `
        <h4>Configuration by Policy</h4>
        <p class="cell-na">This app can be configured differently by each policy that includes it — shown separately below.</p>
        ${buildAppConfigsByPolicyBlock(id)}`;
    } else {
      let configBlock = '<span class="cell-na">No configuration applied</span>';
      let configViewBtn = '';
      if (a.AppConfiguration) {
        let parsed = null;
        try { parsed = JSON.parse(a.AppConfiguration); } catch (_) {}
        const html = parsed !== null ? highlightJson(parsed) : esc(a.AppConfiguration);
        configBlock = `<pre class="mcapp-schema">${html}</pre>`;
        if (parsed !== null) configViewBtn = `<button type="button" class="btn btn--sm view-app-config-btn" data-app-id="${esc(id)}">Fullscreen / Export</button>`;
      }

      let schemaBlock = '<span class="cell-na">No configuration schema</span>';
      let schemaViewBtn = '';
      if (a.AppConfigurationSchema) {
        let parsed = null;
        try { parsed = JSON.parse(a.AppConfigurationSchema); } catch (_) {}
        const html = parsed !== null ? highlightJson(parsed) : esc(a.AppConfigurationSchema);
        schemaBlock = `<pre class="mcapp-schema">${html}</pre>`;
        if (parsed !== null) schemaViewBtn = `<button type="button" class="btn btn--sm view-app-schema-btn" data-app-id="${esc(id)}">Fullscreen / Export</button>`;
      }

      configSectionHtml = `
        <div class="detail-profile-header" style="justify-content:flex-start;"><h4 style="margin:0;">Applied Configuration</h4>${configViewBtn}</div>
        ${configBlock}
        <div class="detail-profile-header" style="justify-content:flex-start;"><h4 style="margin:0;">Configuration Schema</h4>${schemaViewBtn}</div>
        ${schemaBlock}`;
    }

    return mainRow + `
      <tr class="mcapp-detail-row">
        <td colspan="9">
          <div class="mcapp-detail">
            ${a.AppDescription ? `<p>${esc(a.AppDescription)}</p>` : ''}
            <h4>Permissions</h4>
            ${permsList}
            ${configSectionHtml}
            <h4>Applied To</h4>
            ${buildAppliedToBlock(id, a.AppPackageId)}
          </div>
        </td>
      </tr>`;
  }

  function buildAppliedToBlock(appId, appPackageId) {
    const state = mcAppliedTo[appId];
    // Per-device log lookups (appFeedbackDetails) are confirmed to only work for
    // Android Enterprise apps — Google Play and Apple apps return "invalid reference"
    // errors even with correct device/policy IDs, so hide the button for those.
    const logApp = mcApps.find((a) => (a.ReferenceId || a.AppPackageId) === appId) || {};
    const supportsLogs = logApp._source === 'Enterprise' && logApp.platform === 'android';

    if (!state || state.status === 'idle') {
      return `<button type="button" class="btn-clear" data-applied-to-action="${esc(appId)}">Show where this is applied</button>`;
    }
    if (state.status === 'loading') {
      return '<span class="cell-na">Loading applied groups &amp; devices&hellip;</span>';
    }
    if (state.status === 'error') {
      return `
        <div style="color: var(--color-offline); margin-bottom: 8px;">${esc(state.error)}</div>
        <button type="button" class="btn-clear" data-applied-to-action="${esc(appId)}">Retry</button>`;
    }

    const { data, lastUpdatedText } = state;
    const groups  = (data.groups  || []).filter((g) => !g.excluded);
    const devices = (data.devices || []).filter((d) => !d.excluded);

    if (!groups.length && !devices.length) {
      return `
        <span class="cell-na">Not currently assigned to any group or device.</span>
        <div class="mcapp-applied-footer">
          Last checked ${esc(lastUpdatedText)}
          <button type="button" class="btn-clear" data-applied-to-action="${esc(appId)}" data-applied-to-refresh>Refresh</button>
        </div>`;
    }

    const exportBtn = `<button type="button" class="btn btn--sm export-app-assignments-btn" data-app-id="${esc(appId)}">Export</button>`;

    // Group everything by policy first — a policy is the actual unit of assignment,
    // so seeing "this policy covers these groups/devices" beats reading a policy
    // badge on every individual group/device row.
    const byPolicy = new Map();
    const policyKeyOf = (p) => p.policyReferenceId || p.policyName || 'unknown';
    groups.forEach((g) => {
      const key = policyKeyOf(g);
      if (!byPolicy.has(key)) byPolicy.set(key, { policyName: g.policyName, policyReferenceId: g.policyReferenceId, groups: [], devices: [] });
      byPolicy.get(key).groups.push(g);
    });
    devices.forEach((d) => {
      const key = policyKeyOf(d);
      if (!byPolicy.has(key)) byPolicy.set(key, { policyName: d.policyName, policyReferenceId: d.policyReferenceId, groups: [], devices: [] });
      byPolicy.get(key).devices.push(d);
    });

    const policyEntries = [...byPolicy.entries()];
    const singlePolicy = policyEntries.length === 1;

    const policyBlocks = policyEntries.map(([policyKey, entry]) => {
      const groupTotal  = entry.groups.reduce((sum, g) => sum + devicesForGroupPath(g.path).length, 0);
      const totalDevices = groupTotal + entry.devices.length;
      const stateKey = `${appId}::${policyKey}`;
      const isExpanded = mcAppliedToPolicyExpanded[stateKey] ?? singlePolicy;

      const logApp = supportsLogs ? appPackageId : null;
      const groupBlocks = entry.groups.map((g) => {
        const groupDevices = devicesForGroupPath(g.path);
        return `
          <div class="mcapp-group-block">
            <div class="mcapp-group-path">${esc(g.path)} <span class="cell-na">(${groupDevices.length} device${groupDevices.length === 1 ? '' : 's'})</span></div>
            ${buildDeviceList(`app::${stateKey}::${g.path}`,
              groupDevices.map((d) => ({ id: d.id, name: d.name, logRule: g.policyReferenceId })), { logApp })}
          </div>`;
      }).join('');

      const individualBlock = entry.devices.length
        ? `<div class="mcapp-group-block">
            <div class="mcapp-group-path">Individually assigned devices</div>
            ${buildDeviceList(`app::${stateKey}::individual`,
              entry.devices.map((d) => ({ id: d.deviceId, name: d.deviceName, parentPath: d.parentPath, logRule: d.policyReferenceId })), { logApp })}
          </div>`
        : '';

      return `
        <div class="detail-profile" style="margin-bottom:8px;">
          <div class="detail-profile-header applied-to-policy-toggle" data-policy-toggle="${esc(stateKey)}" style="cursor:pointer;">
            <span class="applied-to-chevron">${isExpanded ? '▾' : '▸'}</span>
            <strong>${esc(entry.policyName)}</strong>
            <span class="cell-na">(${entry.groups.length} group${entry.groups.length === 1 ? '' : 's'}, ${entry.devices.length} individual device${entry.devices.length === 1 ? '' : 's'}, ${totalDevices} total)</span>
            ${entry.policyReferenceId ? `<button type="button" class="btn btn--sm open-policy-btn" style="margin-left:auto;" data-policy-ref="${esc(entry.policyReferenceId)}" data-policy-name="${esc(entry.policyName)}" data-policy-family="${mcAppPolicyFamily(appId)}">Open Policy &rarr;</button>` : ''}
          </div>
          ${isExpanded ? `<div style="margin-top:8px;">${groupBlocks}${individualBlock}</div>` : ''}
        </div>`;
    }).join('');

    return `
      <div style="text-align:right;margin-bottom:6px;">${exportBtn}</div>
      ${policyBlocks}
      <div class="mcapp-applied-footer">
        Last checked ${esc(lastUpdatedText)} · auto-refreshes every 15 min
        <button type="button" class="btn-clear" data-applied-to-action="${esc(appId)}" data-applied-to-refresh>Refresh</button>
      </div>`;
  }

  // ─── App Logs modal ──────────────────────────────────────────────────────────

  const mcAppLogsModal = { appId: null, deviceId: null, ruleReferenceId: null, el: {} };

  function initMcAppLogsModal() {
    const e = mcAppLogsModal.el;
    e.backdrop = document.getElementById('mcapp-logs-modal-backdrop');
    e.title    = document.getElementById('mcapp-logs-modal-title');
    e.start    = document.getElementById('mcapp-logs-start');
    e.end      = document.getElementById('mcapp-logs-end');
    e.severity = document.getElementById('mcapp-logs-severity');
    e.fetchBtn = document.getElementById('mcapp-logs-fetch');
    e.errorEl  = document.getElementById('mcapp-logs-error');
    e.body     = document.getElementById('mcapp-logs-body');
    e.closeBtn = document.getElementById('mcapp-logs-modal-close');

    e.closeBtn.addEventListener('click', closeMcAppLogsModal);
    e.backdrop.addEventListener('click', (ev) => { if (ev.target === e.backdrop) closeMcAppLogsModal(); });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && !e.backdrop.classList.contains('hidden')) closeMcAppLogsModal();
    });
    e.fetchBtn.addEventListener('click', fetchMcAppLogs);
  }

  function openMcAppLogsModal(appId, deviceId, ruleReferenceId) {
    mcAppLogsModal.appId = appId;
    mcAppLogsModal.deviceId = deviceId;
    mcAppLogsModal.ruleReferenceId = ruleReferenceId;

    const e = mcAppLogsModal.el;
    const app = mcApps.find((a) => a.AppPackageId === appId || a.ReferenceId === appId);
    e.title.textContent = app ? `Application Logs — ${app.AppName}` : 'Application Logs';
    e.errorEl.classList.add('hidden');
    e.body.innerHTML = '<div class="cell-na" style="padding:16px 0;">Pick a date range and click Load Logs.</div>';
    e.severity.value = '';

    if (!deviceId || !ruleReferenceId) {
      e.errorEl.textContent = 'Missing device or policy reference — cannot look up logs for this entry.';
      e.errorEl.classList.remove('hidden');
    }

    e.backdrop.classList.remove('hidden');
  }

  function closeMcAppLogsModal() {
    mcAppLogsModal.el.backdrop.classList.add('hidden');
  }

  async function fetchMcAppLogs() {
    const e = mcAppLogsModal.el;
    const { appId, deviceId, ruleReferenceId } = mcAppLogsModal;
    if (!deviceId || !ruleReferenceId) return;

    const startVal = e.start.value;
    const endVal   = e.end.value;
    if (!startVal || !endVal) {
      e.errorEl.textContent = 'Start and end date/time are required.';
      e.errorEl.classList.remove('hidden');
      return;
    }

    const severities = e.severity.value ? [e.severity.value] : [];
    e.errorEl.classList.add('hidden');
    e.body.innerHTML = '<div class="cell-na" style="padding:16px 0;">Loading&hellip;</div>';

    try {
      const params = new URLSearchParams({
        deviceId,
        ruleReferenceId,
        startDate: new Date(startVal).toISOString(),
        endDate: new Date(endVal).toISOString(),
      });
      severities.forEach((s) => params.append('severities', s));

      const res  = await fetch(`/api/mc/apps/enterprise/${encodeURIComponent(appId)}/logs?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      renderMcAppLogs(data.logs || []);
    } catch (err) {
      e.body.innerHTML = '';
      e.errorEl.textContent = err.message;
      e.errorEl.classList.remove('hidden');
    }
  }

  function renderMcAppLogs(logs) {
    const body = mcAppLogsModal.el.body;
    if (!logs.length) {
      body.innerHTML = '<div class="cell-na" style="padding:16px 0;">No log entries found for this range.</div>';
      return;
    }
    body.innerHTML = `
      <table class="printer-table">
        <thead><tr><th>Timestamp</th><th>Severity</th><th>Configuration</th><th>Message</th></tr></thead>
        <tbody>
          ${logs.map((l) => `
            <tr>
              <td class="cell-lastseen">${l.Timestamp ? new Date(l.Timestamp).toLocaleString() : '<span class="cell-na">—</span>'}</td>
              <td>${buildLogSeverityBadge(l.Severity)}</td>
              <td>${esc(l.Configuration) || '<span class="cell-na">—</span>'}</td>
              <td>${esc(l.Message) || '<span class="cell-na">—</span>'}</td>
            </tr>`).join('')}
        </tbody>
      </table>`;
  }

  function buildLogSeverityBadge(severity) {
    if (severity === 'Error') return '<span class="badge badge--compliance-fail">Error</span>';
    if (severity === 'Info')  return '<span class="badge badge--compliance-ok">Info</span>';
    return '<span class="badge badge--compliance-unknown">Unspecified</span>';
  }

  // ─── Full Policy Log modal ───────────────────────────────────────────────────
  // Shows every logged event for a policy across ALL devices, not scoped to one
  // device like the Application Logs modal above.

  const policyLogsModal = { policyReferenceId: null, el: {} };

  function initPolicyLogsModal() {
    const e = policyLogsModal.el;
    e.backdrop = document.getElementById('policy-logs-modal-backdrop');
    e.title    = document.getElementById('policy-logs-modal-title');
    e.start    = document.getElementById('policy-logs-start');
    e.end      = document.getElementById('policy-logs-end');
    e.severity = document.getElementById('policy-logs-severity');
    e.fetchBtn = document.getElementById('policy-logs-fetch');
    e.errorEl  = document.getElementById('policy-logs-error');
    e.body     = document.getElementById('policy-logs-body');
    e.closeBtn = document.getElementById('policy-logs-modal-close');

    e.closeBtn.addEventListener('click', closePolicyLogsModal);
    e.backdrop.addEventListener('click', (ev) => { if (ev.target === e.backdrop) closePolicyLogsModal(); });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && !e.backdrop.classList.contains('hidden')) closePolicyLogsModal();
    });
    e.fetchBtn.addEventListener('click', fetchPolicyLogs);
  }

  function openPolicyLogsModal(policyReferenceId, policyName) {
    policyLogsModal.policyReferenceId = policyReferenceId;
    const e = policyLogsModal.el;
    e.title.textContent = `Policy Log — ${policyName}`;
    e.errorEl.classList.add('hidden');
    e.body.innerHTML = '<div class="cell-na" style="padding:16px 0;">Pick a date range and click Load Logs.</div>';
    e.severity.value = '';
    e.backdrop.classList.remove('hidden');
  }

  function closePolicyLogsModal() {
    policyLogsModal.el.backdrop.classList.add('hidden');
  }

  async function fetchPolicyLogs() {
    const e = policyLogsModal.el;
    const { policyReferenceId } = policyLogsModal;
    if (!policyReferenceId) return;

    const startVal = e.start.value;
    const endVal   = e.end.value;
    if (!startVal || !endVal) {
      e.errorEl.textContent = 'Start and end date/time are required.';
      e.errorEl.classList.remove('hidden');
      return;
    }

    e.errorEl.classList.add('hidden');
    e.body.innerHTML = '<div class="cell-na" style="padding:16px 0;">Loading&hellip;</div>';

    try {
      const params = new URLSearchParams({
        startDate: new Date(startVal).toISOString(),
        endDate: new Date(endVal).toISOString(),
      });
      if (e.severity.value) params.append('logSeverities', e.severity.value);

      const res  = await fetch(`/api/mc/apps/policies/${encodeURIComponent(policyReferenceId)}/logs?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      renderPolicyLogs(e.body, data.logs || []);
    } catch (err) {
      e.body.innerHTML = '';
      e.errorEl.textContent = err.message;
      e.errorEl.classList.remove('hidden');
    }
  }

  // Shared by the policy-log modal (By App) and the inline log on the policy detail page (By Policy).
  function renderPolicyLogs(body, logs) {
    if (!logs.length) {
      body.innerHTML = '<div class="cell-na" style="padding:16px 0;">No log entries found for this range.</div>';
      return;
    }
    body.innerHTML = `
      <table class="printer-table">
        <thead><tr><th>Timestamp</th><th>Severity</th><th>Source</th><th>Message</th></tr></thead>
        <tbody>
          ${logs.map((l) => `
            <tr>
              <td class="cell-lastseen">${l.TimeStamp ? new Date(l.TimeStamp).toLocaleString() : '<span class="cell-na">—</span>'}</td>
              <td>${buildEventSeverityBadge(l.EventSeverity)}</td>
              <td>${esc(l.SourceName) || '<span class="cell-na">—</span>'}</td>
              <td>${esc(l.Message) || '<span class="cell-na">—</span>'}</td>
            </tr>`).join('')}
        </tbody>
      </table>`;
  }

  // Downloads an array of flat objects as a CSV file — used for sharing app/policy
  // assignment data with people who just want to open it in Excel, not JSON.
  function downloadCsv(filename, rows) {
    if (!rows.length) return;
    const headers = Object.keys(rows[0]);
    downloadCsvData(filename.replace(/[^a-z0-9-_. ]+/gi, '_'), headers, rows.map((r) => headers.map((h) => r[h])));
  }

  // ─── Configuration Viewer modal ──────────────────────────────────────────────

  const configViewerModal = { el: {}, currentLabel: '', currentJson: '' };

  function initConfigViewerModal() {
    const e = configViewerModal.el;
    e.backdrop    = document.getElementById('config-viewer-modal-backdrop');
    e.title       = document.getElementById('config-viewer-modal-title');
    e.body        = document.getElementById('config-viewer-body');
    e.closeBtn    = document.getElementById('config-viewer-modal-close');
    e.copyBtn     = document.getElementById('config-viewer-copy');
    e.downloadBtn = document.getElementById('config-viewer-download');

    e.closeBtn.addEventListener('click', closeConfigViewerModal);
    e.backdrop.addEventListener('click', (ev) => { if (ev.target === e.backdrop) closeConfigViewerModal(); });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && !e.backdrop.classList.contains('hidden')) closeConfigViewerModal();
    });

    e.copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(configViewerModal.currentJson);
        e.copyBtn.textContent = 'Copied!';
        setTimeout(() => { e.copyBtn.textContent = 'Copy JSON'; }, 1500);
      } catch (_) {
        e.copyBtn.textContent = 'Copy failed';
        setTimeout(() => { e.copyBtn.textContent = 'Copy JSON'; }, 1500);
      }
    });

    e.downloadBtn.addEventListener('click', () => {
      const blob = new Blob([configViewerModal.currentJson], { type: 'application/json' });
      const url  = URL.createObjectURL(blob);
      const a    = document.createElement('a');
      a.href = url;
      a.download = `${(configViewerModal.currentLabel || 'configuration').replace(/[^a-z0-9-_]+/gi, '_')}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });
  }

  function openConfigViewerModal(label, fields) {
    const e = configViewerModal.el;
    configViewerModal.currentLabel = label;
    configViewerModal.currentJson  = JSON.stringify(fields, null, 2);
    e.title.textContent = label;
    e.body.innerHTML = highlightJson(fields);
    e.backdrop.classList.remove('hidden');
  }

  function closeConfigViewerModal() {
    configViewerModal.el.backdrop.classList.add('hidden');
  }

  // ─── Device Compare modal ────────────────────────────────────────────────────

  const deviceCompareModal = { el: {} };

  function initDeviceCompareModal() {
    const e = deviceCompareModal.el;
    e.backdrop = document.getElementById('device-compare-modal-backdrop');
    e.title    = document.getElementById('device-compare-modal-title');
    e.errorEl  = document.getElementById('device-compare-error');
    e.body     = document.getElementById('device-compare-body');
    e.closeBtn = document.getElementById('device-compare-modal-close');

    e.closeBtn.addEventListener('click', closeDeviceCompareModal);
    e.backdrop.addEventListener('click', (ev) => { if (ev.target === e.backdrop) closeDeviceCompareModal(); });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && !e.backdrop.classList.contains('hidden')) closeDeviceCompareModal();
    });
  }

  function closeDeviceCompareModal() {
    deviceCompareModal.el.backdrop.classList.add('hidden');
  }

  // Compares the first device (the reference) with the others. Up to four
  // devices are shown side by side; more than that (a whole group) is shown as
  // the reference against what most of the others have, so the odd one out
  // stands out. Everything is read-only.
  const CMP_COLUMN_LIMIT = 8;             // above this, the summary layout (the table scrolls sideways before then)
  const CMP_CONCURRENCY  = 6;             // MobiControl requests in flight at once
  const CMP_CACHE_MS     = 5 * 60 * 1000;
  const CMP_NONE         = '—';
  const CMP_UNAVAILABLE  = 'Unavailable';
  const cmpDeviceCache   = new Map();     // device id  → { at, data }
  const cmpGroupCache    = new Map();     // group path → { at, settings }
  const cmp = { ids: [], context: '', diffOnly: true, open: new Set(), sections: [], runId: 0, wired: false };

  async function cmpFetchJson(url) {
    const res  = await fetch(url);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  // One device's profiles, app policies and detail. A part that fails to load
  // comes back null and shows as "Unavailable" rather than failing the lot.
  async function cmpLoadDevice(id) {
    const hit = cmpDeviceCache.get(id);
    if (hit && Date.now() - hit.at < CMP_CACHE_MS) return hit.data;
    const base = `/api/mc/devices/${encodeURIComponent(id)}`;
    const [profiles, policies, detail] = await Promise.allSettled([
      cmpFetchJson(`${base}/profiles`),
      cmpFetchJson(`${base}/appPolicies`),
      cmpFetchJson(`${base}/detail`),
    ]);
    const data = {
      profiles:    profiles.status === 'fulfilled' ? (profiles.value.profiles || []) : null,
      appPolicies: policies.status === 'fulfilled' ? (policies.value.appPolicies || []) : null,
      detail:      detail.status === 'fulfilled' ? (detail.value.detail || {}) : null,
      attributes:  detail.status === 'fulfilled' ? (detail.value.customAttributes || []) : null,
    };
    if (data.profiles && data.appPolicies && data.detail) cmpDeviceCache.set(id, { at: Date.now(), data });
    return data;
  }

  async function cmpLoadGroupSettings(path) {
    const hit = cmpGroupCache.get(path);
    if (hit && Date.now() - hit.at < CMP_CACHE_MS) return hit.settings;
    let settings = null;
    try {
      settings = (await cmpFetchJson(`/api/mc/devicegroups/advanced-config?path=${encodeURIComponent(path)}`)).GroupSettings || [];
      cmpGroupCache.set(path, { at: Date.now(), settings });
    } catch (_) { /* shown as Unavailable */ }
    return settings;
  }

  // Runs fn over items with at most `limit` running at once.
  async function cmpEachLimited(items, limit, fn) {
    let next = 0;
    const worker = async () => { while (next < items.length) { const i = next++; await fn(items[i], i); } };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  }

  function cmpDevice(id) {
    return mc.devices.find((d) => d.id === id) || { id, name: id };
  }

  // ids[0] is the reference device. `context` is a short phrase for the title,
  // e.g. "its group (Picking)".
  async function openDeviceCompare(ids, context) {
    const e = deviceCompareModal.el;
    if (!cmp.wired) { wireDeviceCompare(); cmp.wired = true; }
    cmp.ids      = [...ids];
    cmp.context  = context || '';
    cmp.diffOnly = true;
    cmp.open     = null; // decided after loading: sections with differences open
    const runId  = ++cmp.runId;

    e.title.textContent = cmpTitle();
    e.errorEl.classList.add('hidden');
    e.backdrop.classList.remove('hidden');
    const progress = (done) => {
      e.body.innerHTML = `<div class="cell-na" style="padding:16px 0;">Loading device ${Math.min(done + 1, ids.length)} of ${ids.length}&hellip;</div>`;
    };
    progress(0);

    try {
      const dataById = new Map();
      let done = 0;
      await cmpEachLimited(cmp.ids, CMP_CONCURRENCY, async (id) => {
        dataById.set(id, await cmpLoadDevice(id));
        done++;
        if (runId === cmp.runId) progress(done);
      });

      // Group settings only matter when the devices sit in different groups.
      const paths = [...new Set(cmp.ids.map((id) => cmpDevice(id).groupPath).filter(Boolean))];
      const settingsByPath = new Map();
      if (paths.length > 1) {
        await cmpEachLimited(paths, CMP_CONCURRENCY, async (p) => { settingsByPath.set(p, await cmpLoadGroupSettings(p)); });
      }
      if (runId !== cmp.runId) return; // a newer comparison was opened meanwhile

      cmp.dataById       = dataById;
      cmp.settingsByPath = settingsByPath;
      cmp.sections       = buildCompareSections();
      cmp.open           = new Set(cmp.sections.filter((s) => s.diffCount).map((s) => s.key));
      renderDeviceCompare();
    } catch (err) {
      if (runId !== cmp.runId) return;
      e.body.innerHTML = '';
      e.errorEl.textContent = err.message;
      e.errorEl.classList.remove('hidden');
    }
  }

  // The title stays plain: device names are full of " - ", which reads badly
  // strung together with more dashes. Who is compared with whom goes on its own
  // line (cmpSubtitle), e.g. "Aggregation - 001 (reference) against Receiving - 003 and VA - 003".
  function cmpTitle() { return 'Compare devices'; }

  function cmpSubtitle() {
    const ref    = cmpDevice(cmp.ids[0]);
    const others = cmp.ids.slice(1).map((id) => cmpDevice(id).name);
    let against;
    if (cmp.context) against = cmp.context;
    else if (others.length > 3) against = `${others.length} other devices`;
    else against = others.length > 1 ? `${others.slice(0, -1).join(', ')} and ${others[others.length - 1]}` : others[0];
    return `${ref.name} (reference) against ${against}`;
  }

  // "FactoryResetProtectionSection" → "Factory Reset Protection"
  function cmpConfigName(c) {
    const raw = (c.DeviceConfigurationType && c.DeviceConfigurationType.ConfigurationType && c.DeviceConfigurationType.ConfigurationType.Name) || c.Name || 'Configuration';
    return raw.replace(/Section$/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  }

  // What is inside a profile on one device: label → status. Repeated labels get a number.
  function cmpProfileParts(p) {
    const parts = new Map();
    const add = (label, value) => {
      let key = label;
      for (let n = 2; parts.has(key); n++) key = `${label} (${n})`;
      parts.set(key, value);
    };
    (p.Configurations || []).forEach((c) => add(cmpConfigName(c), c.Status || CMP_NONE));
    (p.Packages || []).forEach((pkg) => add(`Package: ${pkg.Name}`, `${pkg.Status || CMP_NONE}${pkg.Version ? ` · ${pkg.Version}` : ''}`));
    return parts;
  }

  // Every section is a list of items; every item has one value per device. A
  // row counts as a difference when the devices don't all show the same value.
  function buildCompareSections() {
    const devs  = cmp.ids.map(cmpDevice);
    const data  = (d) => cmp.dataById.get(d.id) || {};
    const clean = (v) => (v === null || v === undefined || v === '' ? CMP_NONE : String(v));
    const yesNo = (v) => (v === true ? 'Yes' : v === false ? 'No' : CMP_NONE);
    const item  = (label, fn, indent) => ({ label, indent: !!indent, values: Object.fromEntries(devs.map((d) => [d.id, clean(fn(d))])) });
    const fromDetail = (fn) => (d) => (data(d).detail ? fn(data(d).detail) : CMP_UNAVAILABLE);
    const sections = [];

    // Things that change by the minute (battery, last check-in, IP) are left out.
    sections.push({ key: 'basics', label: 'Device basics', items: [
      item('Model',           (d) => d.model),
      item('OS version',      (d) => d.osVersion),
      item('Firmware build',  (d) => d.firmware),
      item('Security patch',  fromDetail((x) => x.BuildSecurityPatch)),
      item('MX version',      fromDetail((x) => x.MXVersion)),
      item('Agent version',   (d) => d.agentVersion),
      item('Group',           (d) => d.group),
      item('Compliance',      (d) => d.compliance),
      item('Encrypted',       fromDetail((x) => yesNo(x.IsEncrypted))),
      item('Passcode set',    fromDetail((x) => yesNo(x.PasscodeEnabled))),
      item('Time zone',       fromDetail((x) => x.TimeZone)),
      item('Language',        fromDetail((x) => x.Language)),
      item('Management mode', fromDetail((x) => x.Kind)),
    ] });

    // Profiles, each followed by the configurations and packages inside it.
    const profMaps = new Map(devs.map((d) => [d.id, data(d).profiles ? new Map(data(d).profiles.map((p) => [p.Name, p])) : null]));
    const profItems = [];
    [...new Set(devs.flatMap((d) => (profMaps.get(d.id) ? [...profMaps.get(d.id).keys()] : [])))].sort().forEach((name) => {
      const profOf = (d) => (profMaps.get(d.id) ? profMaps.get(d.id).get(name) : undefined);
      profItems.push(item(name, (d) => {
        if (!profMaps.get(d.id)) return CMP_UNAVAILABLE;
        const p = profOf(d);
        return p ? `${p.Status} · v${p.VersionNumber}` : 'Not present';
      }));
      const partsOf = new Map(devs.map((d) => [d.id, profOf(d) ? cmpProfileParts(profOf(d)) : null]));
      [...new Set(devs.flatMap((d) => (partsOf.get(d.id) ? [...partsOf.get(d.id).keys()] : [])))].forEach((part) => {
        profItems.push(item(part, (d) => {
          if (!profMaps.get(d.id)) return CMP_UNAVAILABLE;
          const parts = partsOf.get(d.id);
          return parts ? (parts.has(part) ? parts.get(part) : 'Not present') : 'Not present';
        }, true));
      });
    });
    sections.push({ key: 'profiles', label: 'Profiles', items: profItems });

    const polMaps = new Map(devs.map((d) => [d.id, data(d).appPolicies ? new Map(data(d).appPolicies.map((p) => [p.Name, p])) : null]));
    sections.push({ key: 'policies', label: 'App policies', items:
      [...new Set(devs.flatMap((d) => (polMaps.get(d.id) ? [...polMaps.get(d.id).keys()] : [])))].sort().map((name) => item(name, (d) => {
        if (!polMaps.get(d.id)) return CMP_UNAVAILABLE;
        const p = polMaps.get(d.id).get(name);
        return p ? (p.Status || 'Assigned') : 'Not present';
      })) });

    const attrMaps = new Map(devs.map((d) => [d.id, data(d).attributes ? new Map(data(d).attributes.map((a) => [a.Name, a.Value])) : null]));
    sections.push({ key: 'attributes', label: 'Custom attributes', items:
      [...new Set(devs.flatMap((d) => (attrMaps.get(d.id) ? [...attrMaps.get(d.id).keys()] : [])))].sort().map((name) => item(name, (d) => {
        if (!attrMaps.get(d.id)) return CMP_UNAVAILABLE;
        return attrMaps.get(d.id).get(name);
      })) });

    // MobiControl only says where each group setting comes from, not its value.
    if (cmp.settingsByPath.size > 1) {
      const setMaps = new Map(devs.map((d) => {
        const groups = cmp.settingsByPath.get(d.groupPath);
        if (!groups) return [d.id, null];
        const mine = groups.filter((g) => mcPlatformKey({ platform: g.TargetFamily }) === mcPlatformKey(d));
        return [d.id, new Map(mine.flatMap((g) => g.GroupAdvancedSettings || []).map((s) => [s.SettingName, s]))];
      }));
      sections.push({ key: 'groupsettings', label: 'Group advanced settings', items:
        [...new Set(devs.flatMap((d) => (setMaps.get(d.id) ? [...setMaps.get(d.id).keys()] : [])))].sort().map((name) => item(name, (d) => {
          if (!setMaps.get(d.id)) return CMP_UNAVAILABLE;
          const s = setMaps.get(d.id).get(name);
          if (!s) return 'Not present';
          return s.IsInherited ? `Inherited from ${s.InheritsFrom || 'parent'}` : 'Set on this group';
        })) });
    }

    sections.push({ key: 'tags', label: 'Dashboard tags', items:
      mc.tagCatalog.filter((t) => devs.some((d) => (d.tags || []).includes(t.key)))
        .map((t) => item(t.label, (d) => ((d.tags || []).includes(t.key) ? 'Applied' : CMP_NONE))) });

    const refId = cmp.ids[0];
    sections.forEach((s) => {
      // Rows that are blank on every device say nothing.
      s.items = s.items.filter((it) => Object.values(it.values).some((v) => v !== CMP_NONE));
      s.items.forEach((it) => {
        const others = cmp.ids.slice(1).map((id) => it.values[id]);
        const counts = new Map();
        others.forEach((v) => counts.set(v, (counts.get(v) || 0) + 1));
        // On a tie the reference's own value counts as the typical one, so the
        // reference is only "out of step" when most of the others really differ.
        const refVal    = it.values[refId];
        it.typical      = [...counts.entries()].sort((a, b) => b[1] - a[1] || (b[0] === refVal) - (a[0] === refVal))[0][0];
        it.typicalCount = counts.get(it.typical);
        it.diff         = new Set(Object.values(it.values)).size > 1;
        it.refOut       = it.values[refId] !== it.typical; // the reference is the one out of step
      });
      s.diffCount = s.items.filter((it) => it.diff).length;
    });
    return sections.filter((s) => s.items.length);
  }

  // The rows to show for a section. A profile's parts stay with their profile:
  // the profile row is kept whenever one of its parts differs.
  function cmpVisibleItems(section) {
    if (!cmp.diffOnly) return section.items;
    return section.items.filter((it, i) => {
      if (it.diff) return true;
      if (it.indent) return false;
      for (let j = i + 1; j < section.items.length && section.items[j].indent; j++) if (section.items[j].diff) return true;
      return false;
    });
  }

  function renderDeviceCompare() {
    const e       = deviceCompareModal.el;
    const devs    = cmp.ids.map(cmpDevice);
    const ref     = devs[0];
    const columns = devs.length <= CMP_COLUMN_LIMIT;
    const total   = cmp.sections.reduce((n, s) => n + s.diffCount, 0);
    const withDiff = cmp.sections.filter((s) => s.diffCount).length;
    e.title.textContent = cmpTitle();

    const head = columns
      ? `<th>Item</th>${devs.map((d, i) => `<th class="compare-col-header">${esc(d.name)}${i === 0 && devs.length > 2 ? '<span class="cmp-ref">reference</span>' : ''}</th>`).join('')}`
      : `<th>Item</th><th class="compare-col-header">${esc(ref.name)}<span class="cmp-ref">reference</span></th><th>Most of the others</th><th>Devices that differ from most</th>`;

    const rowHtml = (it) => {
      const refVal = it.values[ref.id];
      const cls    = it.indent ? 'cmp-child' : '';
      // The colour is on the cell, not the row. `state` is how the value sits
      // against the reference: 'diff' (amber), 'same' (green) or '' (plain,
      // the reference's own column). "Not present" always gets its own marker:
      // a row only exists because some device has the item, so it is a gap.
      const cell   = (v, state) => {
        if (v === 'Not present') return '<td><span class="cmp-missing">Not present</span></td>';
        const inner = v === CMP_NONE || v === CMP_UNAVAILABLE ? `<span class="cell-na">${esc(v)}</span>` : esc(v);
        return `<td${state ? ` class="cmp-cell--${state}"` : ''}>${inner}</td>`;
      };
      if (columns) {
        return `<tr class="${cls}"><td>${esc(it.label)}</td>${devs.map((d, i) => cell(it.values[d.id], i === 0 ? '' : it.values[d.id] !== refVal ? 'diff' : 'same')).join('')}</tr>`;
      }
      const outliers = devs.slice(1).filter((d) => it.values[d.id] !== it.typical);
      const names    = outliers.map((d) => `${d.name} (${it.values[d.id]})`);
      const shown    = names.slice(0, 3).join(', ') + (names.length > 3 ? `, +${names.length - 3} more` : '');
      return `<tr class="${cls}"><td>${esc(it.label)}</td>${cell(refVal, it.refOut ? 'diff' : '')}` +
        `<td>${esc(it.typical)} <span class="cmp-note">${it.typicalCount} of ${devs.length - 1}</span></td>` +
        `<td title="${esc(names.join('\n'))}">${names.length ? esc(shown) : '<span class="cell-na">None</span>'}</td></tr>`;
    };

    const sectionsHtml = cmp.sections.map((s) => {
      const items = cmpVisibleItems(s);
      const open  = cmp.open.has(s.key);
      return `
        <div class="cmp-section${open ? ' is-open' : ''}" data-cmp-section="${s.key}">
          <button type="button" class="cmp-head" aria-expanded="${open}">
            <span class="cmp-head-label">${esc(s.label)}</span>
            <span class="cmp-count${s.diffCount ? '' : ' cmp-count--same'}">${s.diffCount ? `${s.diffCount} difference${s.diffCount === 1 ? '' : 's'}` : 'Same'}</span>
            <span class="tab-chevron">▾</span>
          </button>
          <div class="cmp-body">
            ${items.length
              ? `<table class="printer-table cmp-table"><thead><tr>${head}</tr></thead><tbody>${items.map(rowHtml).join('')}</tbody></table>`
              : '<div class="cmp-empty">No differences in this section.</div>'}
          </div>
        </div>`;
    }).join('');

    const refPicker = devs.length > 2
      ? `<label class="cmp-toggle">Reference
           <select id="cmp-ref-select" class="filter-select">${devs.map((d) => `<option value="${esc(d.id)}"${d.id === ref.id ? ' selected' : ''}>${esc(d.name)}</option>`).join('')}</select>
         </label>`
      : '';

    const legend = `
      <div class="cmp-legend">
        <span class="cmp-key"><span class="cmp-key-diff">Amber</span> ${columns ? 'differs from the reference' : 'the reference differs from most of the others'}</span>
        <span class="cmp-key"><span class="cmp-missing">Not present</span> missing on that device</span>
        ${columns ? '<span class="cmp-key"><span class="cmp-key-same">Green</span> same as the reference</span>' : ''}
      </div>`;

    e.body.innerHTML = `
      <div class="cmp-subtitle">${esc(cmpSubtitle())}</div>
      <div class="cmp-toolbar">
        <span class="cmp-summary">${total
          ? `${total} difference${total === 1 ? '' : 's'} across ${withDiff} section${withDiff === 1 ? '' : 's'}`
          : 'No differences found'}</span>
        <span class="cmp-note">${devs.length} devices compared</span>
        <span class="cmp-spacer"></span>
        ${refPicker}
        <label class="cmp-toggle"><input type="checkbox" id="cmp-diff-only"${cmp.diffOnly ? ' checked' : ''}> Differences only</label>
        <button type="button" class="btn btn--sm" id="cmp-copy-btn">Copy summary</button>
        <button type="button" class="btn btn--sm" id="cmp-csv-btn">Export CSV</button>
      </div>
      ${total ? legend : ''}
      ${sectionsHtml}`;
  }

  // Plain text for pasting into a ticket: the differences only.
  function cmpSummaryText() {
    const devs    = cmp.ids.map(cmpDevice);
    const ref     = devs[0];
    const columns = devs.length <= CMP_COLUMN_LIMIT;
    const total   = cmp.sections.reduce((n, s) => n + s.diffCount, 0);
    const lines   = [`Device comparison: ${cmpSubtitle()}`, `${total} difference${total === 1 ? '' : 's'}`];
    cmp.sections.filter((s) => s.diffCount).forEach((s) => {
      lines.push('', `[${s.label}]`);
      s.items.filter((it) => it.diff).forEach((it) => {
        if (columns) {
          lines.push(`- ${it.label}: ${devs.map((d) => `${d.name} = ${it.values[d.id]}`).join('; ')}`);
        } else {
          const outliers = devs.slice(1).filter((d) => it.values[d.id] !== it.typical).map((d) => `${d.name} (${it.values[d.id]})`);
          lines.push(`- ${it.label}: ${ref.name} = ${it.values[ref.id]}; most others = ${it.typical} (${it.typicalCount} of ${devs.length - 1})` +
            (outliers.length ? `; differ: ${outliers.join(', ')}` : ''));
        }
      });
    });
    return lines.join('\n');
  }

  function wireDeviceCompare() {
    const body = deviceCompareModal.el.body;
    body.addEventListener('click', async (ev) => {
      const head = ev.target.closest('.cmp-head');
      if (head) {
        const sec = head.closest('.cmp-section');
        const key = sec.dataset.cmpSection;
        if (cmp.open.has(key)) cmp.open.delete(key); else cmp.open.add(key);
        sec.classList.toggle('is-open', cmp.open.has(key));
        head.setAttribute('aria-expanded', cmp.open.has(key));
        return;
      }
      if (ev.target.id === 'cmp-csv-btn') {
        // One column per device, whichever layout is on screen.
        const devs = cmp.ids.map(cmpDevice);
        const rows = cmp.sections.flatMap((s) => cmpVisibleItems(s).map((it) =>
          [s.label, it.label, it.diff ? 'Yes' : 'No', ...devs.map((d) => it.values[d.id])]));
        const parts = [devs[0].name, devs.length === 2 ? devs[1].name : `${devs.length} devices`, cmp.diffOnly ? 'differences' : ''];
        downloadCsvData(exportFileName('device-compare', parts), ['Section', 'Item', 'Differs', ...devs.map((d) => d.name)], rows);
        return;
      }
      if (ev.target.id === 'cmp-copy-btn') {
        const btn = ev.target;
        try {
          await navigator.clipboard.writeText(cmpSummaryText());
          btn.textContent = 'Copied';
        } catch (_) {
          btn.textContent = 'Copy failed';
        }
        setTimeout(() => { btn.textContent = 'Copy summary'; }, 1500);
      }
    });
    body.addEventListener('change', (ev) => {
      if (ev.target.id === 'cmp-diff-only') {
        cmp.diffOnly = ev.target.checked;
        renderDeviceCompare();
      }
      if (ev.target.id === 'cmp-ref-select') {
        // Same devices, a different one as the yardstick. Nothing is fetched again.
        const id = ev.target.value;
        cmp.ids = [id, ...cmp.ids.filter((x) => x !== id)];
        cmp.sections = buildCompareSections();
        renderDeviceCompare();
      }
    });
  }

  // ─── Device Detail modal ─────────────────────────────────────────────────────
  // Standalone popup for jumping into a single device's full detail from
  // anywhere in the app that lists a device by name (e.g. a device tag in
  // Profile & Policy Coverage), without needing the MobiControl tab open.
  // Reuses mc.detailCache/mc.notesCache so it never re-fetches data the MC
  // tab already has, and vice versa.
  const deviceDetailModal = { deviceId: null, deviceName: null, el: {} };

  function initDeviceDetailModal() {
    const e = deviceDetailModal.el;
    e.backdrop = document.getElementById('device-detail-modal-backdrop');
    e.title    = document.getElementById('device-detail-modal-title');
    e.errorEl  = document.getElementById('device-detail-modal-error');
    e.body     = document.getElementById('device-detail-modal-body');
    e.closeBtn = document.getElementById('device-detail-modal-close');

    e.closeBtn.addEventListener('click', closeDeviceDetailModal);
    e.backdrop.addEventListener('click', (ev) => { if (ev.target === e.backdrop) closeDeviceDetailModal(); });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && !e.backdrop.classList.contains('hidden')) closeDeviceDetailModal();
    });
  }

  function closeDeviceDetailModal() {
    deviceDetailModal.el.backdrop.classList.add('hidden');
    deviceDetailModal.deviceId = null;
  }

  function openDeviceDetailModal(deviceId, deviceName) {
    const e = deviceDetailModal.el;
    deviceDetailModal.deviceId = deviceId;
    deviceDetailModal.deviceName = deviceName;
    e.title.textContent = deviceName || deviceId;
    e.errorEl.classList.add('hidden');
    e.backdrop.classList.remove('hidden');
    if (!mc.detailCache[deviceId]) {
      mc.detailCache[deviceId] = { status: 'loading' };
      fetchMcDeviceDetail(deviceId);
    }
    if (!mc.notesCache[deviceId]) {
      mc.notesCache[deviceId] = { status: 'loading' };
      fetchMcDeviceNotes(deviceId);
    }
    if (!mc.tagsCache[deviceId]) {
      mc.tagsCache[deviceId] = { status: 'loading' };
      fetchMcDeviceTags(deviceId);
    }
    renderDeviceDetailModalBody();
  }

  function renderDeviceDetailModalBody() {
    const e = deviceDetailModal.el;
    const { deviceId, deviceName } = deviceDetailModal;
    if (!deviceId) return;
    const entry = mc.detailCache[deviceId] || { status: 'loading' };
    let inner;
    if (entry.status === 'loading') {
      inner = `<span class="cell-na">Loading device detail&hellip;</span>${buildMcTagsSection(deviceId, deviceName)}${buildMcNotesSection(deviceId, deviceName)}`;
    } else if (entry.status === 'error') {
      inner = `<span class="cell-na">Failed to load detail: ${esc(entry.error)}</span>${buildMcTagsSection(deviceId, deviceName)}${buildMcNotesSection(deviceId, deviceName)}`;
    } else {
      inner = buildDeviceDetailContent(deviceId, deviceName, entry.data);
    }
    e.body.innerHTML = inner;
    const addBtn = e.body.querySelector('.device-note-add-btn');
    if (addBtn) {
      addBtn.addEventListener('click', () => {
        const textarea = e.body.querySelector('.device-note-input');
        submitMcDeviceNote(deviceId, deviceName, textarea.value, addBtn);
      });
    }
    wireMcTagsControls(e.body, deviceId, deviceName);
  }

  // ─── MobiControl Profiles tab ────────────────────────────────────────────────

  // ─── Zebra Updates tab ───────────────────────────────────────────────────────

  const zebraTab = {
    loaded: false,
    lastUpdatedText: '',
    state: null,
    fleet: null,
    latest: null,
    openBuild: null,
    cmpFrom: '',
    cmpTo: '',
  };

  function zuEl(id) { return document.getElementById(id); }

  function zuShowError(msg) {
    zuEl('zu-error-message').textContent = msg;
    zuEl('zu-error-banner').classList.remove('hidden');
  }

  async function zuApi(url, options) {
    const res = await fetch(url, options);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  function zuJson(method, body) {
    return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) };
  }

  function zuVsBadge(vs) {
    if (vs === null || vs === undefined) return '<span class="cell-na">—</span>';
    if (vs === 0) return '<span class="badge badge--online">On target</span>';
    if (vs < 0) return '<span class="badge badge--offline">Behind</span>';
    return '<span class="badge badge--zu-newer">Newer</span>';
  }

  function zuShortBuild(build) {
    return String(build || '').replace(/-STD-[A-Z]{3}-\d{2}$/, '');
  }

  function initZebraUpdates() {
    zuEl('zu-dev-toggle').addEventListener('click', () => { zuDev.showAll = !zuDev.showAll; renderZebraDevices(); });
    zuEl('zu-add-btn').addEventListener('click', addZebraRelease);
    zuEl('zu-latest-refresh').addEventListener('click', async () => { await loadZebraLatest(true); await loadZebraState(); });
    zuEl('zu-cmp-from').addEventListener('change', (e) => { zebraTab.cmpFrom = e.target.value; loadZebraCompare(); });
    zuEl('zu-cmp-to').addEventListener('change', (e) => { zebraTab.cmpTo = e.target.value; loadZebraCompare(); });
    ['zu-dev-search'].forEach((id) => zuEl(id).addEventListener('input', renderZebraDevices));
    ['zu-dev-status', 'zu-dev-model', 'zu-dev-view'].forEach((id) => zuEl(id).addEventListener('change', renderZebraDevices));
    zuEl('zu-dev-expand').addEventListener('click', () => {
      const view = zuEl('zu-dev-view').value;
      zuFilteredDevices().forEach((d) => zuDev.expanded.add(zuGroupKey(d, view)));
      renderZebraDevices();
    });
    zuEl('zu-dev-collapse').addEventListener('click', () => { zuDev.expanded.clear(); renderZebraDevices(); });
    zuEl('zu-dev-export').addEventListener('click', exportZebraDevices);
    zuEl('zu-build-tiles').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-zu-tile]');
      if (!btn) return;
      const b = zebraTab.fleet.builds[Number(btn.dataset.zuTile)];
      const f = zuDev.buildFilter;
      zuDev.buildFilter = f && f.build === b.build && f.model === b.model ? null : { build: b.build, model: b.model };
      renderZebraBuildTiles();
      renderZebraDevices();
    });
    zuEl('zu-dev-body').addEventListener('click', (e) => {
      const row = e.target.closest('tr[data-zu-group]');
      if (!row) return;
      const g = row.dataset.zuGroup;
      if (zuDev.expanded.has(g)) zuDev.expanded.delete(g); else zuDev.expanded.add(g);
      renderZebraDevices();
    });
    document.querySelectorAll('#tab-zebraupdates th[data-zu-sort]').forEach((th) => th.addEventListener('click', () => {
      const key = th.dataset.zuSort;
      zuDev.sortDir = zuDev.sortKey === key ? -zuDev.sortDir : (key === 'lastCheckIn' ? -1 : 1);
      zuDev.sortKey = key;
      renderZebraDevices();
    }));
    zuEl('zu-releases-body').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-zu-action]');
      if (!btn) return;
      const build = btn.dataset.build;
      if (btn.dataset.zuAction === 'details') {
        zebraTab.openBuild = zebraTab.openBuild === build ? null : build;
        renderZebraReleases();
        renderZebraReleaseDetail();
      } else if (btn.dataset.zuAction === 'refresh') {
        btn.disabled = true;
        btn.textContent = 'Reading…';
        try { await zuApi(`/api/zebra/releases/${encodeURIComponent(build)}/refresh`, { method: 'POST' }); await loadZebraState(); }
        catch (err) { zuShowError(err.message); btn.disabled = false; btn.textContent = 'Re-read notes'; }
      } else if (btn.dataset.zuAction === 'compare') {
        // Compare this release against the build most of the fleet is on.
        zebraTab.cmpTo = zuShortBuild(build);
        zebraTab.cmpFrom = zuCommonFleetBuild() || zebraTab.cmpFrom;
        renderZebraCompareOptions();
        await loadZebraCompare();
        zuEl('zu-cmp-result').scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else if (btn.dataset.zuAction === 'remove') {
        if (btn.dataset.confirm !== 'yes') { btn.dataset.confirm = 'yes'; btn.textContent = 'Click again to remove'; return; }
        try { await zuApi(`/api/zebra/releases/${encodeURIComponent(build)}`, { method: 'DELETE' }); await loadZebraState(); }
        catch (err) { zuShowError(err.message); }
      }
    });
  }

  async function loadZebraUpdates() {
    zebraTab.loaded = true;
    zuEl('zu-error-banner').classList.add('hidden');
    // In order: the fleet sets each model's target, the zebra.com check lists any new
    // releases, then the release list and comparison are drawn from both.
    await loadZebraFleet(false);
    await loadZebraLatest(false);
    await loadZebraState();
  }

  async function loadZebraState() {
    try {
      zebraTab.state = await zuApi('/api/zebra/state');
      renderZebraSummary();
      renderZebraReleases();
      renderZebraReleaseDetail();
      renderZebraConstraints();
      renderZebraCompareOptions();
      await loadZebraCompare();
    } catch (err) {
      zuShowError(err.message);
    }
  }

  async function loadZebraFleet(force) {
    zuEl('zu-build-tiles').innerHTML = '<span class="zu-hint">Loading builds&hellip;</span>';
    try {
      zebraTab.fleet = await zuApi('/api/zebra/fleet-builds' + (force ? '?refresh=1' : ''));
      zebraTab.lastUpdatedText = new Date(zebraTab.fleet.lastUpdated).toLocaleTimeString();
      if (activeTab === 'zebraupdates') elLastUpdated.textContent = zebraTab.lastUpdatedText;
      const f = zuDev.buildFilter;
      if (f && !zebraTab.fleet.builds.some((b) => b.build === f.build && b.model === f.model)) zuDev.buildFilter = null;
      renderZebraBuildTiles();
      const models = [...new Set(zebraTab.fleet.devices.map((d) => d.model))].sort();
      const modelSel = zuEl('zu-dev-model');
      const keep = modelSel.value;
      modelSel.innerHTML = '<option value="">All models</option>' +
        models.map((m) => `<option value="${esc(m)}"${m === keep ? ' selected' : ''}>${esc(m)}</option>`).join('');
      renderZebraDevices();
      renderZebraSummary();
      if (force) { await loadZebraLatest(false); await loadZebraState(); }
    } catch (err) {
      zuEl('zu-build-tiles').innerHTML = '';
      zuEl('zu-dev-body').innerHTML = `<tr class="table-placeholder"><td colspan="7">${esc(err.message)}</td></tr>`;
      zuShowError(`Could not load Zebra devices from SOTI: ${err.message}`);
    }
  }

  // Release dates are calendar days: show them like every other date ("Nov 18, 2026").
  function zuDate(iso) {
    return iso ? fmtWhen(String(iso).slice(0, 10)) : '';
  }

  // The build most guns are on (short form): the usual starting point for a comparison.
  function zuCommonFleetBuild() {
    const totals = new Map();
    for (const b of (zebraTab.fleet ? zebraTab.fleet.builds : [])) {
      const id = zuShortBuild(b.build);
      if (id && b.vsTarget !== null) totals.set(id, (totals.get(id) || 0) + b.total);
    }
    return [...totals.entries()].sort((x, y) => y[1] - x[1]).map(([id]) => id)[0] || '';
  }

  // ── Latest from Zebra: read-only check of zebra.com's public download list ──
  async function loadZebraLatest(force) {
    const btn = zuEl('zu-latest-refresh');
    btn.disabled = true;
    if (force || !zebraTab.latest) {
      zuEl('zu-latest-body').innerHTML = '<tr class="table-placeholder"><td colspan="7">Checking zebra.com and reading release notes&hellip;</td></tr>';
    }
    try {
      zebraTab.latest = await zuApi('/api/zebra/latest' + (force ? '?refresh=1' : ''));
      renderZebraLatest();
      renderZebraSummary();
    } catch (err) {
      zuEl('zu-latest-body').innerHTML = `<tr class="table-placeholder"><td colspan="7">${esc(err.message)}</td></tr>`;
    } finally {
      btn.disabled = false;
    }
  }

  function renderZebraLatest() {
    const data = zebraTab.latest;
    const link = (url, text) => `<a class="cell-ip-link" href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>`;
    zuEl('zu-latest-body').innerHTML = data.models.map((m) => {
      let status;
      if (!m.supported) status = '<span class="cell-na">No zebra.com lookup set up for this model</span>';
      else if (!m.latest) status = '<span class="cell-na">No release found</span>';
      else if (!m.target) status = '<span class="cell-na">Fleet build unknown</span>';
      else if (!m.newer.length) status = '<span class="badge badge--online">On latest</span>';
      else {
        status = `<span class="badge badge--offline" title="${esc(m.newer.map((r) => r.build).join(', '))}">${m.newer.length} release${m.newer.length === 1 ? '' : 's'} behind</span>`;
      }
      const links = [
        m.latest && m.latest.releaseNotesUrl ? link(m.latest.releaseNotesUrl, 'Release notes') : '',
        m.pageUrl ? link(m.pageUrl, 'Zebra page') : '',
      ].filter(Boolean).join(' · ');
      return `
        <tr>
          <td class="cell-model">${esc(m.model)}</td>
          <td>${m.devices}</td>
          <td class="cell-firmware">${esc(zuShortBuild(m.target)) || '<span class="cell-na">unknown</span>'}</td>
          <td class="cell-firmware">${m.latest ? esc(m.latest.build) : '<span class="cell-na">—</span>'}</td>
          <td>${m.latest ? esc(zuDate(m.latest.releaseDate)) : '<span class="cell-na">—</span>'}</td>
          <td>${status}</td>
          <td>${links || '<span class="cell-na">—</span>'}</td>
        </tr>`;
    }).join('') || '<tr class="table-placeholder"><td colspan="7">No Zebra devices found.</td></tr>';

    const parts = [data.checkedAt ? `Checked zebra.com ${new Date(data.checkedAt).toLocaleString()}.` : 'zebra.com has not been checked successfully yet.'];
    for (const e of data.errors) parts.push(`${e.model}: lookup failed (${e.message}); showing the last result.`);
    parts.push('View only: nothing is sent to devices from this tab.');
    zuEl('zu-latest-status').textContent = parts.join(' ');
  }

  // ── Compare any two versions ──
  function renderZebraCompareOptions() {
    const st = zebraTab.state;
    if (!st) return;
    const targetModels = new Map();
    for (const [model, build] of Object.entries((zebraTab.fleet && zebraTab.fleet.targets) || {})) {
      const id = zuShortBuild(build);
      targetModels.set(id, [...(targetModels.get(id) || []), model]);
    }
    const options = new Map(); // short build -> label, newest first
    for (const r of st.releases) {
      const id = zuShortBuild(r.build);
      const notes = [zuDate(r.releaseDate), targetModels.has(id) ? `${targetModels.get(id).join(', ')} target` : ''].filter(Boolean);
      options.set(id, notes.join(' · '));
    }
    for (const b of (zebraTab.fleet ? zebraTab.fleet.builds : [])) {
      const id = zuShortBuild(b.build);
      if (id && b.vsTarget !== null && !options.has(id)) options.set(id, 'in fleet, notes not listed');
    }
    const ids = [...options.keys()];
    if (!options.has(zebraTab.cmpTo)) zebraTab.cmpTo = ids[0] || '';
    if (!options.has(zebraTab.cmpFrom)) {
      const common = zuCommonFleetBuild();
      zebraTab.cmpFrom = options.has(common) ? common : (ids[ids.length - 1] || '');
    }
    const html = (selected) => ids.map((id) =>
      `<option value="${esc(id)}"${id === selected ? ' selected' : ''}>${esc(id)}${options.get(id) ? ` (${esc(options.get(id))})` : ''}</option>`).join('');
    zuEl('zu-cmp-from').innerHTML = html(zebraTab.cmpFrom);
    zuEl('zu-cmp-to').innerHTML = html(zebraTab.cmpTo);
  }

  function zuUpdateBody(s, matchedItems) {
    return `
        <p class="zu-hint">${esc(s.summary)}</p>
        ${zuList('Resolved issues (what this update fixes)', s.resolvedIssues, matchedItems)}
        ${zuList('New features', s.newFeatures, matchedItems)}
        ${zuList('Usage notes', s.usageNotes)}
        ${!s.resolvedIssues.length && !s.newFeatures.length ? '<p class="zu-hint">No bug fixes or features listed: security patches only.</p>' : ''}`;
  }

  async function loadZebraCompare() {
    const box = zuEl('zu-cmp-result');
    const { cmpFrom, cmpTo } = zebraTab;
    if (!cmpFrom || !cmpTo) { box.innerHTML = '<p class="zu-hint">No versions to compare yet.</p>'; return; }
    let c;
    try {
      c = await zuApi(`/api/zebra/compare?from=${encodeURIComponent(cmpFrom)}&to=${encodeURIComponent(cmpTo)}`);
    } catch (err) {
      box.innerHTML = `<p class="zu-hint">${esc(err.message)}</p>`;
      return;
    }
    // Ignore a reply that arrives after the selection changed again.
    if (cmpFrom !== zebraTab.cmpFrom || cmpTo !== zebraTab.cmpTo) return;
    if (c.same) { box.innerHTML = '<p class="zu-hint">Pick two different versions to see what changed between them.</p>'; return; }

    const sideText = (s) => [esc(s.build), s.releaseDate ? `released ${esc(zuDate(s.releaseDate))}` : '',
      s.securityBulletin ? `security bulletin ${esc(s.securityBulletin)}` : ''].filter(Boolean).join(' · ');
    const matched = new Set(c.matches.map((m) => m.item));
    const issueNames = [...new Set(c.matches.map((m) => m.issueTitle))];
    const fixes = c.updates.reduce((n, s) => n + s.resolvedIssues.length, 0);
    const features = c.updates.reduce((n, s) => n + s.newFeatures.length, 0);

    let known;
    const d = c.constraintsDiff;
    if (d) {
      known = (zuList(`Cleared: listed for ${c.from.build}, no longer listed`, d.fixed) +
        zuList(`New: listed for ${c.to.build} only`, d.added) +
        zuList('Still open in both', d.stillOpen)) || '<p class="zu-hint">Zebra lists no known issues for either build.</p>';
    } else {
      const unread = [c.from, c.to].filter((s) => !s.knownConstraints).map((s) => s.build);
      known = `<p class="zu-hint">Known issues can't be compared: release notes for ${esc(unread.join(' and '))} haven't been read.</p>` +
        [c.from, c.to].filter((s) => s.knownConstraints).map((s) => zuList(`Known issues in ${s.build}`, s.knownConstraints)).join('');
    }

    box.innerHTML = `
      <div class="zu-detail zu-detail--flat">
        <p><strong>From</strong> ${sideText(c.from)}<br><strong>To</strong> ${sideText(c.to)}</p>
        <p>
          <span class="badge zu-count">${c.updates.length} update${c.updates.length === 1 ? '' : 's'}</span>
          <span class="badge badge--online">${fixes} fix${fixes === 1 ? '' : 'es'}</span>
          <span class="badge badge--zu-newer">${features} new feature${features === 1 ? '' : 's'}</span>
          ${issueNames.map((n) => `<span class="badge badge--compliance-ok" title="One of our watched issues is mentioned (highlighted below)">${esc(n)}</span>`).join(' ')}
        </p>
        ${c.missing.length ? `<p class="zu-hint zu-warn">Incomplete: no change list could be read for ${esc(c.missing.join(', '))}. Use Re-read notes on those releases.</p>` : ''}
        <div class="zu-update">
          <h3>Zebra known issues</h3>
          ${known}
        </div>
        <div class="zu-update">
          <h3>Updates in between, newest first</h3>
          ${c.updates.map((s) => `<div class="zu-update"><h4>${esc(s.build)}</h4>${zuUpdateBody(s, matched)}</div>`).join('') ||
            '<p class="zu-hint">No update details found between these builds.</p>'}
        </div>
      </div>`;
  }

  // buildFilter: { build, model } set by clicking a build tile, or null.
  const zuDev = { sortKey: 'name', sortDir: 1, expanded: new Set(), buildFilter: null, showAll: false };
  // The plain list shows this many guns until "Show all" is clicked, so the sections
  // below it stay within reach without a second scrollbar inside the page.
  const ZU_PREVIEW_ROWS = 15;
  const zuNameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

  function renderZebraBuildTiles() {
    const fleet = zebraTab.fleet;
    const f = zuDev.buildFilter;
    zuEl('zu-build-tiles').innerHTML = fleet.builds.map((b, i) => {
      const active = f && f.build === b.build && f.model === b.model;
      const tone = b.vsTarget === 0 ? 'ok' : b.vsTarget > 0 ? 'newer' : 'behind';
      return `
        <button type="button" class="zu-tile zu-tile--${tone}${active ? ' zu-tile--active' : ''}" data-zu-tile="${i}"
          aria-pressed="${active ? 'true' : 'false'}" title="${active ? 'Click to clear this filter' : 'Show only these guns'}">
          <span class="zu-tile-build">${esc(zuShortBuild(b.build)) || 'Unknown build'}</span>
          <span class="zu-tile-meta">${esc(b.model)} · <strong>${b.total}</strong></span>
          ${zuVsBadge(b.vsTarget)}
        </button>`;
    }).join('') || '<span class="zu-hint">No Zebra devices found.</span>';
  }

  // Grouping key for the grouped views.
  function zuGroupKey(d, view) {
    return view === 'build' ? `${zuShortBuild(d.build) || 'Unknown build'} · ${d.model}` : (d.group || '(no group)');
  }

  function zuStatusText(vs) {
    if (vs === null || vs === undefined) return 'Unknown build';
    return vs === 0 ? 'On target' : vs < 0 ? 'Behind' : 'Newer';
  }

  function zuFilteredDevices() {
    const fleet = zebraTab.fleet;
    if (!fleet) return [];
    const term = zuEl('zu-dev-search').value.trim().toLowerCase();
    const model = zuEl('zu-dev-model').value;
    const status = zuEl('zu-dev-status').value;
    const tile = zuDev.buildFilter;
    const rows = fleet.devices.filter((d) =>
      (!tile || (d.build === tile.build && d.model === tile.model)) &&
      // A picked tile overrides the status filter, so On-target tiles still show their guns.
      (tile || status === 'all' ||
        (status === 'behind' && (d.vsTarget === null || d.vsTarget < 0)) ||
        (status === 'ontarget' && d.vsTarget !== null && d.vsTarget >= 0)) &&
      (!model || d.model === model) &&
      (!term || `${d.name} ${d.groupPath} ${d.build} ${d.serial}`.toLowerCase().includes(term)));
    const { sortKey, sortDir } = zuDev;
    const val = (d) => {
      if (sortKey === 'lastCheckIn') return Date.parse(d.lastCheckIn) || 0;
      if (sortKey === 'vsTarget') return d.vsTarget === null ? -2 : d.vsTarget;
      return d[sortKey] || '';
    };
    return rows.sort((a, b) => {
      const va = val(a), vb = val(b);
      const c = typeof va === 'number' ? va - vb : zuNameCollator.compare(va, vb);
      return (c || zuNameCollator.compare(a.name, b.name)) * (c ? sortDir : 1);
    });
  }

  function zuDeviceRow(d) {
    return `
      <tr>
        <td>${esc(d.name)}</td>
        <td class="cell-model">${esc(d.model)}</td>
        <td class="cell-firmware">${esc(zuShortBuild(d.build)) || '<span class="cell-na">unknown</span>'}</td>
        <td class="cell-firmware">${esc(zuShortBuild(d.target)) || '<span class="cell-na">—</span>'}</td>
        <td>${zuVsBadge(d.vsTarget)}</td>
        <td title="${esc(d.groupPath)}">${esc(d.group)}</td>
        <td class="cell-lastseen">${whenHtml(d.lastCheckIn)}</td>
      </tr>`;
  }

  function renderZebraDevices() {
    const fleet = zebraTab.fleet;
    if (!fleet) return;
    const rows = zuFilteredDevices();
    const view = zuEl('zu-dev-view').value;
    const grouped = view !== 'list';
    zuEl('zu-dev-expand').classList.toggle('hidden', !grouped);
    zuEl('zu-dev-collapse').classList.toggle('hidden', !grouped);
    document.querySelectorAll('#tab-zebraupdates th[data-zu-sort]').forEach((th) => {
      th.classList.toggle('zu-sorted', th.dataset.zuSort === zuDev.sortKey);
      th.dataset.dir = zuDev.sortDir > 0 ? 'asc' : 'desc';
    });
    const behindTotal = fleet.devices.filter((d) => d.vsTarget === null || d.vsTarget < 0).length;
    zuEl('zu-dev-count').textContent = `${rows.length} shown · ${behindTotal} of ${fleet.total} guns behind their model's target`;
    const body = zuEl('zu-dev-body');
    const more = zuEl('zu-dev-more');
    more.classList.add('hidden');
    if (!rows.length) {
      body.innerHTML = `<tr class="table-placeholder"><td colspan="7">${behindTotal || zuEl('zu-dev-status').value !== 'behind' ? 'No guns match the filter.' : 'Every gun is on its model\'s target build.'}</td></tr>`;
      return;
    }
    if (!grouped) {
      const collapsible = rows.length > ZU_PREVIEW_ROWS;
      const shown = collapsible && !zuDev.showAll ? rows.slice(0, ZU_PREVIEW_ROWS) : rows;
      body.innerHTML = shown.map(zuDeviceRow).join('');
      if (collapsible) {
        more.classList.remove('hidden');
        zuEl('zu-dev-toggle').textContent = zuDev.showAll ? `Show first ${ZU_PREVIEW_ROWS}` : `Show all ${rows.length} guns`;
        if (!zuDev.showAll) zuEl('zu-dev-count').textContent = `First ${ZU_PREVIEW_ROWS} of ${rows.length} shown · ${behindTotal} of ${fleet.total} guns behind their model's target`;
      }
      return;
    }
    const searching = zuEl('zu-dev-search').value.trim() !== '';
    const groups = new Map();
    for (const d of rows) {
      const key = zuGroupKey(d, view);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(d);
    }
    // Build groups follow the server's newest-first build order; departments sort by name.
    const buildOrder = new Map(fleet.builds.map((b, i) => [zuGroupKey(b, 'build'), i]));
    const keys = [...groups.keys()].sort(view === 'build'
      ? (a, b) => (buildOrder.get(a) ?? 999) - (buildOrder.get(b) ?? 999)
      : zuNameCollator.compare);
    // A single picked tile has one group: open it so the guns show straight away.
    const autoOpen = searching || (zuDev.buildFilter && keys.length === 1);
    body.innerHTML = keys.map((g) => {
      const list = groups.get(g);
      const behind = list.filter((d) => d.vsTarget === null || d.vsTarget < 0).length;
      const open = autoOpen || zuDev.expanded.has(g);
      return `
        <tr class="zu-group-row" data-zu-group="${esc(g)}">
          <td colspan="7"><span class="zu-caret">${open ? '▾' : '▸'}</span> <strong>${esc(g)}</strong>
            <span class="badge zu-count">${list.length} gun${list.length === 1 ? '' : 's'}</span>
            ${behind ? `<span class="badge badge--offline">${behind} behind</span>` : '<span class="badge badge--online">All on target</span>'}</td>
        </tr>${open ? list.map(zuDeviceRow).join('') : ''}`;
    }).join('');
  }

  // A picked build tile overrides the status filter (and names its own model), so
  // it replaces both in the file name.
  function zuExportFileName() {
    const tile   = zuDev.buildFilter;
    const status = zuEl('zu-dev-status').value;
    const filters = tile
      ? [zuShortBuild(tile.build), tile.model]
      : [zuEl('zu-dev-model').value, status === 'all' ? '' : status];
    return exportFileName('zebra-os-builds', filters, zuEl('zu-dev-search').value.trim());
  }

  function exportZebraDevices() {
    const headers = ['Device', 'Model', 'Serial', 'Android version', 'Build', 'Status vs target', 'Target build',
      'Department', 'SOTI group path', 'Online', 'Last check-in'];
    const rows = zuFilteredDevices().map((d) => [
      d.name, d.model, d.serial, d.androidVersion, d.build, zuStatusText(d.vsTarget), d.target || '',
      d.group, d.groupPath, d.isOnline ? 'Online' : 'Offline', csvDateTime(d.lastCheckIn),
    ]);
    downloadCsvData(zuExportFileName(), headers, rows);
  }

  function renderZebraSummary() {
    const fleet = zebraTab.fleet;
    if (fleet) {
      const targets = Object.entries(fleet.targets || {}).sort(([a], [b]) => a.localeCompare(b));
      zuEl('zu-stat-target').innerHTML = targets.map(([model, build]) =>
        `<div class="zu-target-line"><span class="zu-target-model">${esc(model)}</span> ${esc(zuShortBuild(build))}</div>`).join('') || '—';
      const on = fleet.devices.filter((d) => d.vsTarget === 0).length;
      const behind = fleet.devices.filter((d) => d.vsTarget === null || d.vsTarget < 0).length;
      zuEl('zu-stat-ontarget').textContent = `${on} / ${fleet.total}`;
      zuEl('zu-stat-behind').textContent = String(behind);
    }
    // Newest release Zebra has published for any fleet model; falls back to the listed releases.
    const published = ((zebraTab.latest && zebraTab.latest.models) || []).map((m) => m.latest).filter(Boolean)
      .sort((a, b) => String(b.releaseDate || '').localeCompare(String(a.releaseDate || '')))[0];
    const st = zebraTab.state;
    if (published) {
      zuEl('zu-stat-newest').textContent = published.build;
      zuEl('zu-stat-newest-date').textContent = published.releaseDate ? `Released ${zuDate(published.releaseDate)}` : '';
    } else if (st && st.releases.length) {
      zuEl('zu-stat-newest').textContent = zuShortBuild(st.releases[0].build);
      zuEl('zu-stat-newest-date').textContent = 'Newest listed release (zebra.com not checked)';
    }
  }

  function zuConstraintSummary(r) {
    if (!r.knownConstraints) return '<span class="cell-na">notes not read</span>';
    if (r.vsTarget <= 0) return `${r.knownConstraints.length} listed`;
    const d = r.constraintsVsTarget;
    if (!d) return `${r.knownConstraints.length} listed`;
    const parts = [];
    if (d.fixed.length) parts.push(`<span class="badge badge--online">${d.fixed.length} fixed</span>`);
    if (d.added.length) parts.push(`<span class="badge badge--offline">${d.added.length} new</span>`);
    parts.push(`<span class="zu-hint">${d.stillOpen.length} unchanged</span>`);
    return parts.join(' ');
  }

  function renderZebraReleases() {
    const rows = zebraTab.state.releases.map((r) => {
      const issueNames = [...new Set(r.matches.map((m) => m.issueTitle))];
      return `
        <tr${r.vsTarget > 0 ? ' class="zu-row-newer"' : ''}>
          <td class="cell-firmware">${esc(zuShortBuild(r.build))}${r.releaseNotesUrl ? `<br><a class="cell-ip-link" href="${esc(r.releaseNotesUrl)}" target="_blank" rel="noopener">Release notes</a>` : ''}</td>
          <td>${r.releaseDate ? esc(zuDate(r.releaseDate)) : '<span class="cell-na">—</span>'}</td>
          <td>${r.parsed ? esc(r.parsed.securityBulletin || '—') : '<span class="cell-na">notes not read</span>'}</td>
          <td>${zuVsBadge(r.vsTarget)}</td>
          <td>${zuConstraintSummary(r)}</td>
          <td>${issueNames.length ? issueNames.map((n) => `<span class="badge badge--compliance-ok">${esc(n)}</span>`).join(' ') : '<span class="cell-na">none</span>'}</td>
          <td class="cell-actions">
            <button class="btn btn--sm" data-zu-action="details" data-build="${esc(r.build)}">${zebraTab.openBuild === r.build ? 'Hide' : 'Details'}</button>
            <button class="btn btn--sm" data-zu-action="compare" data-build="${esc(r.build)}" title="Compare this release with the build most of the fleet is on">Compare</button>
            <button class="btn btn--sm" data-zu-action="refresh" data-build="${esc(r.build)}">Re-read notes</button>
            ${r.vsTarget === 0 || r.source === 'zebra.com' ? '' : `<button class="btn btn--sm" data-zu-action="remove" data-build="${esc(r.build)}" title="Take this hand-added release off the list">Remove</button>`}
          </td>
        </tr>`;
    });
    zuEl('zu-releases-body').innerHTML = rows.join('') ||
      '<tr class="table-placeholder"><td colspan="7">No releases listed yet. Click Check now under Latest from Zebra, or add one by hand.</td></tr>';
  }

  function zuList(title, items, highlight) {
    return items && items.length
      ? `<h4>${esc(title)}</h4><ul>${items.map((i) => `<li${highlight && highlight.has(i) ? ' class="zu-match"' : ''}>${esc(i)}</li>`).join('')}</ul>`
      : '';
  }

  function renderZebraReleaseDetail() {
    const box = zuEl('zu-release-detail');
    const r = zebraTab.state && zebraTab.state.releases.find((x) => x.build === zebraTab.openBuild);
    if (!r) { box.classList.add('hidden'); box.innerHTML = ''; return; }
    const matchedItems = new Set(r.matches.map((m) => m.item));
    const updateBody = (s) => `
        <p class="zu-hint">${esc(s.summary)}</p>
        ${zuList('Resolved issues (what this hotfix fixes)', s.resolvedIssues, matchedItems)}
        ${zuList('New features', s.newFeatures, matchedItems)}
        ${zuList('Usage notes', s.usageNotes)}
        ${!s.resolvedIssues.length && !s.newFeatures.length ? '<p class="zu-hint">No bug fixes or features listed: security patches only.</p>' : ''}`;

    const own = r.ownUpdate
      ? `<h3>What this hotfix fixed${r.previousUpdate ? ` (vs previous update ${esc(zuShortBuild(r.previousUpdate))})` : ''}</h3>${updateBody(r.ownUpdate)}`
      : '<p class="zu-hint">This build\'s own LifeGuard section wasn\'t found in the notes.</p>';

    const d = r.constraintsVsPrevious;
    let known;
    if (!r.knownConstraints) known = '<p class="zu-hint">Release notes not read yet.</p>';
    else if (!d) known = zuList('Zebra known issues in this build', r.knownConstraints) || '<p class="zu-hint">None listed.</p>';
    else {
      known = (zuList('Fixed (no longer listed)', d.fixed) + zuList('New in this build', d.added) + zuList('Still open', d.stillOpen)) ||
        '<p class="zu-hint">None listed.</p>';
      if (!d.fixed.length && !d.added.length) known = '<p class="zu-hint">Same list as the previous release: nothing fixed or added.</p>' + known;
    }

    // Cumulative view only adds something when more than this hotfix's own update is in range.
    const cumulative = r.sinceBaseline.length > 1
      ? `<h3>All updates since ${esc(zuShortBuild(zebraTab.state.baseline))} (${r.sinceBaseline.length})</h3>` +
        r.sinceBaseline.map((s) => `<div class="zu-update"><h4>${esc(s.build)}</h4>${updateBody(s)}</div>`).join('')
      : '';

    box.innerHTML = `
      <div class="zu-detail">
        <h3>${esc(zuShortBuild(r.build))}</h3>
        ${r.parsed && r.parsed.models ? `<p class="zu-hint">Covers: ${esc(r.parsed.models)}</p>` : ''}
        <div class="zu-update">${own}</div>
        <div class="zu-update">
          <h3>Zebra known issues${r.previousListed ? ` vs ${esc(zuShortBuild(r.previousListed))}` : ''}</h3>
          ${known}
        </div>
        ${cumulative ? `<div class="zu-update">${cumulative}</div>` : ''}
      </div>`;
    box.classList.remove('hidden');
  }

  function renderZebraConstraints() {
    const st = zebraTab.state;
    const box = zuEl('zu-constraints');
    const target = st.releases.find((r) => r.build === st.currentTarget);
    if (!target || !target.knownConstraints) {
      box.innerHTML = `<p class="zu-hint">Release notes for ${esc(zuShortBuild(st.currentTarget))} haven't been read yet. Click Re-read notes on that release.</p>`;
      return;
    }
    const newer = st.releases.filter((r) => r.vsTarget > 0 && r.constraintsVsTarget);
    const fixedBy = new Map();
    for (const r of newer) for (const c of r.constraintsVsTarget.fixed) if (!fixedBy.has(c)) fixedBy.set(c, r.build);
    box.innerHTML = target.knownConstraints.length
      ? `<ul>${target.knownConstraints.map((c) => `<li>${esc(c)}${fixedBy.has(c)
        ? ` <span class="badge badge--online">Fixed in ${esc(zuShortBuild(fixedBy.get(c)))}</span>` : ''}</li>`).join('')}</ul>`
      : '<p class="zu-hint">Zebra lists no known constraints for this build.</p>';
  }

  async function addZebraRelease() {
    const btn = zuEl('zu-add-btn');
    btn.disabled = true;
    btn.textContent = 'Reading release notes…';
    try {
      await zuApi('/api/zebra/releases', zuJson('POST', {
        build: zuEl('zu-add-build').value.trim(),
        releaseNotesUrl: zuEl('zu-add-url').value.trim(),
      }));
      zuEl('zu-add-build').value = '';
      zuEl('zu-add-url').value = '';
      zuEl('zu-error-banner').classList.add('hidden');
      await loadZebraState();
    } catch (err) {
      zuShowError(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Add release';
    }
  }

  const profilesTab = {
    lastUpdatedText: '',
    all:    [],
    loaded: false,
    sort:   { key: 'Name', dir: 'asc' },
  };

  const profileColumns = [
    { key: 'name', label: 'Name' },
    { key: 'family', label: 'Family' },
    { key: 'status', label: 'Status' },
    { key: 'version', label: 'Version' },
    { key: 'lastModified', label: 'Last Modified' },
  ];

  // What each column writes to the CSV export, keyed like profileColumns.
  const PROFILE_EXPORT_VALUES = {
    name:         (p) => p.Name || '',
    family:       (p) => platformLabel(p.DeviceFamily),
    status:       (p) => p.Status || '',
    version:      (p) => p.ActiveVersionNumber ?? '',
    lastModified: (p) => csvDateTime(p.LastModified),
  };

  // ─── Filters panel (Profiles) ────────────────────────────────────────────────
  // One filter so far: Platform (the profile's device family).
  const profileFilter = makeTickFilter({
    key: 'platform',
    label: 'Platform',
    text: platformLabel,
    options: () => familyOptions(profilesTab.all, (p) => p.DeviceFamily, profileFilter.values),
  });

  const profileStatusFilter = makeTickFilter({
    key: 'status',
    label: 'Status',
    options: () => familyOptions(profilesTab.all, (p) => p.Status, profileStatusFilter.values),
  });

  // Profiles with an error or an unfinished version (the Needs Attention card).
  const PROFILE_ATTENTION = 'Needs attention';
  const profileNeedsAttention = (p) => !!(p.HasError || p.HasIncompleteVersion);
  const profileHealthFilter = makeTickFilter({
    key: 'health',
    label: 'Health',
    options: () => [{ value: PROFILE_ATTENTION, count: profilesTab.all.filter(profileNeedsAttention).length }],
  });

  const profilePanel = makeFilterPanel({
    prefix: 'profiles',
    filters: [profileFilter, profileStatusFilter, profileHealthFilter],
    onChange: () => renderProfilesList(),
  });

  function initProfilesList() {
    document.getElementById('profiles-list-search').addEventListener('input', renderProfilesList);
    profilePanel.init();
    // A platform card shows just that platform's profiles; Total shows them all again.
    onCardActivate(document.getElementById('profiles-summary-grid'), (card) => {
      if (card === 'total') {
        profilePanel.clear();
        document.getElementById('profiles-list-search').value = '';
      } else if (card === 'assigned') {
        profileStatusFilter.toggleExactly(['Assigned']);
      } else if (card === 'disabled') {
        profileStatusFilter.toggleExactly(['Disabled', 'Draft']);
      } else if (card === 'attention') {
        profileHealthFilter.toggleExactly([PROFILE_ATTENTION]);
      } else {
        const only = profileFilter.values.size === 1 && profileFilter.values.has(card);
        profileFilter.values = new Set(only ? [] : [card]);
      }
      renderProfilesList();
    });
    document.getElementById('profiles-back-btn').addEventListener('click', showProfilesList);

    // Column and view management for Profiles
    renderColumnsDropdown('profiles', profileColumns, viewStates.profiles.hidden);

    const profilesCsvBtn = document.getElementById('profiles-csv-btn');
    if (profilesCsvBtn) {
      // Exports what is on screen: the filtered rows, in the sort shown, with the columns ticked in Columns.
      profilesCsvBtn.addEventListener('click', () => {
        const cols = profileColumns.filter((c) => !viewStates.profiles.hidden.has(c.key));
        const name = exportFileName('mobicontrol-profiles',
          profilePanel.labels(),
          document.getElementById('profiles-list-search').value.trim());
        downloadCsvData(name, cols.map((c) => c.label),
          profilesFilteredSorted().map((p) => cols.map((c) => PROFILE_EXPORT_VALUES[c.key](p))));
      });
    }

    // Every profile on screen (the filtered list) with all of its configurations, in one JSON file.
    // Both buttons read every profile on screen (the filtered list) with all of
    // its configurations; `save` then writes them out. The button counts up
    // while it works.
    const wireProfilesExport = (btnId, save) => {
      const btn = document.getElementById(btnId);
      if (!btn) return;
      btn.addEventListener('click', async () => {
        const list = profilesFilteredSorted();
        if (!list.length) return;
        const label = btn.textContent;
        btn.disabled = true;
        try {
          const profiles = [];
          let done = 0;
          const queue = [...list.entries()];
          // Four at a time, so MobiControl is not hit with every request at once.
          await Promise.all(Array.from({ length: 4 }, async () => {
            while (queue.length) {
              const [i, p] = queue.shift();
              profiles[i] = await fetchProfileExport(p);
              btn.textContent = `Exporting ${++done}/${list.length}…`;
            }
          }));
          const failed = profiles.filter((p) => p.error);
          const fileName = (base, ext) => exportFileName(base, profilePanel.labels(),
            document.getElementById('profiles-list-search').value.trim()).replace(/\.csv$/, `.${ext}`);
          save(profiles, fileName);
          if (failed.length) {
            showError(document.getElementById('profiles-error-banner'), document.getElementById('profiles-error-message'),
              `${failed.length} of ${profiles.length} profiles could not be read and are marked with an error in the export: ${failed.map((p) => p.name).join(', ')}`);
          }
        } finally {
          btn.disabled = false;
          btn.textContent = label;
        }
      });
    };

    // One JSON file holding all of them.
    wireProfilesExport('profiles-configs-btn', (profiles, fileName) => {
      downloadJsonFile(fileName('mobicontrol-profile-configs', 'json'),
        { exportedAt: new Date().toISOString(), profileCount: profiles.length, profiles });
    });

    // One JSON file per profile (the same file Export Profile makes), in a ZIP.
    wireProfilesExport('profiles-zip-btn', (profiles, fileName) => {
      const zipName = askFileName(fileName('mobicontrol-profiles', 'zip'), 'zip');
      if (zipName === null) return;
      const exportedAt = new Date().toISOString();
      const used = new Set();
      const files = profiles.map((p) => {
        const base = String(p.name || p.referenceId || 'profile').trim().replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/[. ]+$/, '') || 'profile';
        // Two profiles with the same name get "-2", "-3"… so neither is lost.
        let name = base;
        for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}-${n}`;
        used.add(name.toLowerCase());
        return { name: `${name}.json`, text: JSON.stringify({ exportedAt, profileCount: 1, profiles: [p] }, null, 2) };
      });
      downloadBlob(zipName, zipBlob(files));
    });

    const profilesSaveViewBtn = document.getElementById('profiles-save-view-btn');
    if (profilesSaveViewBtn) {
      profilesSaveViewBtn.addEventListener('click', () => {
        saveView('profiles', renderProfilesViewsMenu, () => ({
          search: document.getElementById('profiles-list-search').value,
          family: [...profileFilter.values], status: [...profileStatusFilter.values], health: [...profileHealthFilter.values],
          sortKey: profilesTab.sort.key,
          sortDir: profilesTab.sort.dir,
          hiddenCols: [...viewStates.profiles.hidden],
        }));
      });
    }

    (async () => {
      await loadViews('profiles');
      renderProfilesViewsMenu();
    })();

    document.querySelectorAll('#profiles-list-table th[data-sort-profiles]').forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.dataset.sortProfiles;
        if (profilesTab.sort.key === key) profilesTab.sort.dir = profilesTab.sort.dir === 'asc' ? 'desc' : 'asc';
        else { profilesTab.sort.key = key; profilesTab.sort.dir = 'asc'; }
        renderProfilesList();
      });
    });
  }

  function renderProfilesViewsMenu() {
    const list = document.getElementById('profiles-views-list');
    if (!list) return;

    const activeView = viewStates.profiles.views.find((v) => String(v.id) === viewStates.profiles.activeId);
    const btn = document.getElementById('profiles-views-btn');
    if (btn) {
      btn.innerHTML = activeView
        ? `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#10b981;margin-right:4px;vertical-align:middle;"></span>View: ${esc(activeView.name)} <span class="tab-chevron">▾</span>`
        : `Views <span class="tab-chevron">▾</span>`;
    }

    const defaultRow = `
      <button type="button" class="tab-dropdown-item ${viewStates.profiles.activeId === null ? 'tab-dropdown-item--active' : ''}" data-profiles-view-default>
        <span class="tab-dropdown-item-dot"></span>Default (all columns)
      </button>`;

    if (!viewStates.profiles.views.length) {
      list.innerHTML = defaultRow + '<div class="tab-dropdown-empty">No saved views yet</div>';
    } else {
      list.innerHTML = defaultRow + viewStates.profiles.views.map((v) => `
        <div class="tab-dropdown-view-row">
          <button type="button" class="tab-dropdown-item ${viewStates.profiles.activeId === String(v.id) ? 'tab-dropdown-item--active' : ''}" data-profiles-view-id="${v.id}">
            <span class="tab-dropdown-item-dot"></span>${esc(v.name)}
          </button>
          <button type="button" class="tab-dropdown-view-delete" data-profiles-view-delete="${v.id}" title="Delete view">✕</button>
        </div>
      `).join('');
    }

    const defaultBtn = list.querySelector('[data-profiles-view-default]');
    if (defaultBtn) {
      defaultBtn.addEventListener('click', () => {
        document.getElementById('profiles-list-search').value = '';
        profilePanel.clear();
        viewStates.profiles.hidden.clear();
        profilesTab.sort = { key: null, dir: 'asc' };
        viewStates.profiles.activeId = null;
        renderColumnsDropdown('profiles', profileColumns, viewStates.profiles.hidden);
        renderProfilesViewsMenu();
        renderProfilesList();
        document.getElementById('profiles-views-dropdown').classList.add('hidden');
      });
    }

    list.querySelectorAll('[data-profiles-view-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const view = viewStates.profiles.views.find((v) => String(v.id) === btn.dataset.profilesViewId);
        if (!view) return;
        document.getElementById('profiles-list-search').value = view.config.search || '';
        profileFilter.fromSaved(view.config.family);
        profileStatusFilter.fromSaved(view.config.status);
        profileHealthFilter.fromSaved(view.config.health);
        viewStates.profiles.hidden = new Set(view.config.hiddenCols || []);
        profilesTab.sort = { key: view.config.sortKey || null, dir: view.config.sortDir || 'asc' };
        viewStates.profiles.activeId = String(view.id);
        renderColumnsDropdown('profiles', profileColumns, viewStates.profiles.hidden);
        renderProfilesViewsMenu();
        renderProfilesList();
        document.getElementById('profiles-views-dropdown').classList.add('hidden');
      });
    });

    list.querySelectorAll('[data-profiles-view-delete]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn.dataset.profilesViewDelete;
        if (viewStates.profiles.activeId === String(id)) viewStates.profiles.activeId = null;
        try {
          await fetch(`/api/views/profiles/${id}`, { method: 'DELETE' });
          await loadViews('profiles');
          renderProfilesViewsMenu();
        } catch (_) {}
      });
    });

    // Add Save View button at the bottom
    const divider = document.createElement('div');
    divider.className = 'tab-dropdown-divider';
    list.appendChild(divider);

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'tab-dropdown-item';
    saveBtn.textContent = 'Save current view';
    saveBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      saveView('profiles', renderProfilesViewsMenu, () => ({
        search: document.getElementById('profiles-list-search').value,
        family: [...profileFilter.values], status: [...profileStatusFilter.values], health: [...profileHealthFilter.values],
        sortKey: profilesTab.sort.key,
        sortDir: profilesTab.sort.dir,
        hiddenCols: [...viewStates.profiles.hidden],
      }));
    });
    list.appendChild(saveBtn);
  }

  function showProfilesList() {
    document.getElementById('profiles-summary-grid').classList.remove('hidden');
    document.getElementById('profiles-list-section').classList.remove('hidden');
    document.getElementById('profiles-detail').classList.add('hidden');
    if (!profilesTab.loaded) fetchProfilesList();
  }

  async function fetchProfilesList() {
    const tbody = document.getElementById('profiles-list-table-body');
    tbody.innerHTML = '<tr class="table-placeholder"><td colspan="5">Loading profiles&hellip;</td></tr>';
    hideError(document.getElementById('profiles-error-banner'));
    try {
      const res  = await fetch('/api/mc/profiles');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);

      profilesTab.all = data.profiles || [];
      profilesTab.loaded = true;
      profilesTab.lastUpdatedText = data.lastUpdated ? new Date(data.lastUpdated).toLocaleTimeString() : new Date().toLocaleTimeString();
      if (activeTab === 'profiles') elLastUpdated.textContent = profilesTab.lastUpdatedText;

      updateProfilesStats(profilesTab.all);
      renderProfilesList();
    } catch (e) {
      tbody.innerHTML = '';
      showError(document.getElementById('profiles-error-banner'), document.getElementById('profiles-error-message'), e.message);
    }
  }

  function updateProfilesStats(profiles) {
    const assigned  = profiles.filter((p) => p.Status === 'Assigned').length;
    const disabled  = profiles.filter((p) => p.Status === 'Disabled' || p.Status === 'Draft').length;
    const attention = profiles.filter((p) => p.HasError || p.HasIncompleteVersion).length;
    document.getElementById('stat-profiles-total').textContent     = profiles.length;
    document.getElementById('stat-profiles-assigned').textContent  = assigned;
    document.getElementById('stat-profiles-disabled').textContent  = disabled;
    document.getElementById('stat-profiles-attention').textContent = attention;

    const familyCounts = {};
    profiles.forEach((p) => {
      const fam = p.DeviceFamily || 'Unknown';
      familyCounts[fam] = (familyCounts[fam] || 0) + 1;
    });
    const familyCardsEl = document.getElementById('profiles-family-cards');
    familyCardsEl.innerHTML = Object.keys(familyCounts).sort().map((fam) => `
      <div class="card card--platform platform-chip--${mcPlatformKey({ platform: fam })} card--clickable"
           data-card="${esc(fam)}" role="button" tabindex="0" aria-pressed="false">
        <div class="card-label">${esc(platformLabel(fam))}</div>
        <div class="card-value">${familyCounts[fam]}</div>
      </div>`).join('');
  }

  // The profiles left after the family filter and search box, in the sort shown —
  // used by the table and the CSV export.
  function profilesFilteredSorted() {
    const term   = document.getElementById('profiles-list-search').value.trim().toLowerCase();

    let filtered = profilesTab.all;
    if (profileFilter.values.size) filtered = filtered.filter((p) => profileFilter.values.has(p.DeviceFamily));
    if (profileStatusFilter.values.size) filtered = filtered.filter((p) => profileStatusFilter.values.has(p.Status));
    if (profileHealthFilter.values.size) filtered = filtered.filter(profileNeedsAttention);
    if (term)   filtered = filtered.filter((p) => (p.Name || '').toLowerCase().includes(term));

    const { key, dir } = profilesTab.sort;
    return [...filtered].sort((a, b) => {
      let va = a[key], vb = b[key];
      if (key === 'LastModified') { va = va ? new Date(va).getTime() : 0; vb = vb ? new Date(vb).getTime() : 0; }
      const cmp = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb));
      return dir === 'asc' ? cmp : -cmp;
    });
  }

  function renderProfilesList() {
    applyColumnVisibility('profiles', 'profiles-list-table', profileColumns);
    const tbody   = document.getElementById('profiles-list-table-body');
    const noRes   = document.getElementById('profiles-list-no-results');
    const sorted  = profilesFilteredSorted();

    profilePanel.renderSummary();
    markCard('profiles-summary-grid', 'assigned', profileStatusFilter.isExactly(['Assigned']));
    markCard('profiles-summary-grid', 'disabled', profileStatusFilter.isExactly(['Disabled', 'Draft']));
    markCard('profiles-summary-grid', 'attention', profileHealthFilter.values.size > 0);
    // Mark the platform cards whose filter is on.
    document.querySelectorAll('#profiles-family-cards .card--clickable').forEach((cardEl) => {
      const on = profileFilter.values.has(cardEl.dataset.card);
      cardEl.classList.toggle('is-active', on);
      cardEl.setAttribute('aria-pressed', on);
    });

    if (!profilesTab.all.length) {
      noRes.classList.add('hidden');
      tbody.innerHTML = '<tr class="table-placeholder"><td colspan="5">No profiles found</td></tr>';
      return;
    }
    if (!sorted.length) {
      tbody.innerHTML = '';
      noRes.classList.remove('hidden');
      return;
    }
    noRes.classList.add('hidden');
    tbody.innerHTML = sorted.map((p) => {
      const badProfile = p.HasError || p.HasIncompleteVersion;
      return `
      <tr class="row-clickable${badProfile ? ' row-alert' : ''}" data-profile-id="${esc(p.ReferenceId)}" data-profile-name="${esc(p.Name)}">
        <td>${badProfile ? '<span class="profile-status-bad">⚠</span> ' : ''}${esc(p.Name)}</td>
        <td>${buildPlatformBadge(p.DeviceFamily)}</td>
        <td>${buildAssignmentPill(p.Status)}</td>
        <td>${esc(p.ActiveVersionNumber)}</td>
        <td class="cell-lastseen">${whenHtml(p.LastModified)}</td>
      </tr>`;
    }).join('');

    tbody.querySelectorAll('tr[data-profile-id]').forEach((row) => {
      row.addEventListener('click', () => navigateToProfile(row.dataset.profileId, row.dataset.profileName));
    });
  }

  function navigateToProfile(referenceId, name) {
    switchTab('profiles');
    document.getElementById('profiles-summary-grid').classList.add('hidden');
    document.getElementById('profiles-list-section').classList.add('hidden');
    const detailEl = document.getElementById('profiles-detail');
    const contentEl = document.getElementById('profiles-detail-content');
    detailEl.classList.remove('hidden');
    contentEl.innerHTML = `<div class="mcapp-detail"><span class="cell-na">Loading ${esc(name)}&hellip;</span></div>`;
    hideError(document.getElementById('profiles-error-banner'));
    fetchProfileDetail(referenceId, name);
  }

  function buildEventSeverityBadge(severity) {
    if (severity === 'Error')   return '<span class="badge badge--compliance-fail">Error</span>';
    if (severity === 'Warning') return '<span class="badge badge--compliance-unknown">Warning</span>';
    return '<span class="badge badge--compliance-ok">Information</span>';
  }

  // One profile as it goes into an export file: what it is, then every
  // configuration in it, exactly as MobiControl returns them.
  function profileExportEntry(profile, configurations) {
    return {
      name: profile.Name || '',
      referenceId: profile.ReferenceId || '',
      deviceFamily: profile.DeviceFamily || '',
      status: profile.Status || '',
      activeVersion: profile.ActiveVersionNumber ?? null,
      lastModified: profile.LastModified || null,
      lastModifiedBy: profile.LastModifiedBy || '',
      configurationCount: configurations.length,
      profile,
      configurations,
    };
  }

  // `listRow` is the profile's row from the list; it stands in for the detail
  // when a call fails, and the entry then carries the error.
  async function fetchProfileExport(listRow) {
    const id = encodeURIComponent(listRow.ReferenceId);
    try {
      const [profRes, payRes] = await Promise.all([fetch(`/api/mc/profiles/${id}`), fetch(`/api/mc/profiles/${id}/payloads`)]);
      const profData = await profRes.json();
      const payData  = await payRes.json();
      if (!profRes.ok) throw new Error(profData.error || `Profile request failed (${profRes.status})`);
      if (!payRes.ok)  throw new Error(payData.error || `Configurations request failed (${payRes.status})`);
      return profileExportEntry(profData.profile || listRow, (payData.payloadInfo || {}).Payloads || []);
    } catch (e) {
      return { ...profileExportEntry(listRow, []), error: e.message };
    }
  }

  async function fetchProfileDetail(referenceId, name) {
    const banner  = document.getElementById('profiles-error-banner');
    const message = document.getElementById('profiles-error-message');
    const detailEl = document.getElementById('profiles-detail-content');
    try {
      const [profRes, versRes, logsRes, payloadsRes] = await Promise.all([
        fetch(`/api/mc/profiles/${encodeURIComponent(referenceId)}`),
        fetch(`/api/mc/profiles/${encodeURIComponent(referenceId)}/versions`),
        fetch(`/api/mc/profiles/${encodeURIComponent(referenceId)}/logs`),
        fetch(`/api/mc/profiles/${encodeURIComponent(referenceId)}/payloads`),
      ]);
      const profData = await profRes.json();
      if (!profRes.ok) throw new Error(profData.error || `Request failed (${profRes.status})`);

      const versData     = await versRes.json().catch(() => ({}));
      const logsData     = await logsRes.json().catch(() => ({}));
      const payloadsData = await payloadsRes.json().catch(() => ({}));
      const profile   = profData.profile || {};
      const versions  = versRes.ok ? (versData.versions || []) : [];
      const logs      = logsRes.ok ? (logsData.logs || []) : [];
      const payloadInfo = payloadsRes.ok ? (payloadsData.payloadInfo || {}) : {};
      const configurations = payloadInfo.Payloads || [];

      const statusBad = profile.HasError || profile.HasIncompleteVersion;

      detailEl.innerHTML = `
        <div class="mcapp-detail">
          <div class="detail-profile-header" style="margin-bottom:12px;">
            ${statusBad ? '<span class="profile-status-bad">⚠</span> ' : ''}<strong style="font-size:1.05rem;">${esc(profile.Name || name)}</strong>
            <span class="badge${statusBad ? ' badge--compliance-unknown' : ' badge--online'}">${esc(profile.Status) || '—'}</span>
            ${payloadsRes.ok ? '<button type="button" class="btn btn--sm export-profile-btn" style="margin-left:auto;" title="Save this profile and all of its configurations as one JSON file">Export Profile</button>' : ''}
          </div>
          ${profile.Description ? `<p>${esc(profile.Description)}</p>` : ''}

          <h4>Overview</h4>
          <div class="detail-stat-grid">
            ${statRow('Device Family', profile.DeviceFamily)}
            ${statRow('Active Version', profile.ActiveVersionNumber)}
            ${statRow('Draft Version', profile.DraftVersionNumber)}
            ${statRow('Has Error', profile.HasError)}
            ${statRow('Has Incomplete Version', profile.HasIncompleteVersion)}
            ${statRow('Installation Priority', profile.InstallationPriority)}
            ${statRow('Assigned By', profile.AssignedBy)}
            ${statRow('Assigned Date', profile.AssignedDate ? new Date(profile.AssignedDate).toLocaleString() : null)}
            ${statRow('Last Modified By', profile.LastModifiedBy)}
            ${statRow('Last Modified', profile.LastModified ? new Date(profile.LastModified).toLocaleString() : null)}
          </div>

          <h4>Configurations</h4>
          ${configurations.length ? configurations.map((c, i) => {
            const label = c.UserSpecifiedName || c['$type'] || 'Configuration';
            const { '$type': _t, UserSpecifiedName: _n, ...fields } = c;
            const hasFields = Object.keys(fields).length > 0;
            return `
              <div class="detail-profile" style="margin-bottom:8px;">
                <div class="detail-profile-header">
                  <strong>${esc(label)}</strong>
                  ${hasFields ? `<button type="button" class="btn btn--sm view-config-btn" data-config-index="${i}" style="margin-left:auto;">Fullscreen / Export</button>` : ''}
                </div>
                ${hasFields ? `<pre class="mcapp-schema">${highlightJson(fields)}</pre>` : ''}
              </div>`;
          }).join('') : '<span class="cell-na">No configurations found (this profile may only deploy packages)</span>'}

          <h4>Versions</h4>
          ${versions.length ? `
            <table class="printer-table">
              <thead><tr><th>Version</th><th>Status</th><th>Payloads</th><th>Packages</th><th>Modified</th><th>Modified By</th></tr></thead>
              <tbody>
                ${versions.map((v) => `
                  <tr>
                    <td>${esc(v.VersionNumber)}</td>
                    <td>${esc(v.ProfileVersionStatus)}</td>
                    <td>${esc(v.PayloadsCount)}</td>
                    <td>${esc(v.PackagesCount)}</td>
                    <td class="cell-lastseen">${v.ModifiedByDate ? new Date(v.ModifiedByDate).toLocaleString() : '<span class="cell-na">—</span>'}</td>
                    <td>${esc(v.ModifiedBy) || '<span class="cell-na">—</span>'}</td>
                  </tr>`).join('')}
              </tbody>
            </table>` : '<span class="cell-na">No version history</span>'}

          <h4>Recent Logs</h4>
          ${logs.length ? `
            <table class="printer-table">
              <thead><tr><th>Timestamp</th><th>Severity</th><th>Source</th><th>Message</th></tr></thead>
              <tbody>
                ${logs.map((l) => `
                  <tr>
                    <td class="cell-lastseen">${l.Timestamp ? new Date(l.Timestamp).toLocaleString() : '<span class="cell-na">—</span>'}</td>
                    <td>${buildEventSeverityBadge(l.EventSeverity)}</td>
                    <td>${esc(l.SourceName) || '<span class="cell-na">—</span>'}</td>
                    <td>${esc(l.Message) || '<span class="cell-na">—</span>'}</td>
                  </tr>`).join('')}
              </tbody>
            </table>` : '<span class="cell-na">No logs available</span>'}
        </div>`;

      const exportProfileBtn = detailEl.querySelector('.export-profile-btn');
      if (exportProfileBtn) {
        exportProfileBtn.addEventListener('click', () => {
          const base = exportFileName(`${profile.Name || name}-profile`, []).replace('-all-', '-').replace(/\.csv$/, '.json');
          downloadJsonFile(base, { exportedAt: new Date().toISOString(), profileCount: 1, profiles: [profileExportEntry(profile, configurations)] });
        });
      }

      detailEl.querySelectorAll('.view-config-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const c = configurations[Number(btn.dataset.configIndex)];
          const label = c.UserSpecifiedName || c['$type'] || 'Configuration';
          const { '$type': _t, UserSpecifiedName: _n, ...fields } = c;
          openConfigViewerModal(`${profile.Name || name} — ${label}`, fields);
        });
      });

      profilesTab.lastUpdatedText = new Date().toLocaleTimeString();
      if (activeTab === 'profiles') elLastUpdated.textContent = profilesTab.lastUpdatedText;
    } catch (e) {
      detailEl.innerHTML = '';
      showError(banner, message, e.message);
    }
  }

  // ─── MobiControl App Policies tab ────────────────────────────────────────────

  const appPoliciesTab = {
    lastUpdatedText: '',
    all:    [],
    loaded: false,
    sort:   { key: 'Name', dir: 'asc' },
    currentPolicyId: null,
  };

  const apppoliciesColumns = [
    { key: 'name', label: 'Name' },
    { key: 'family', label: 'Family' },
    { key: 'apps', label: 'Apps' },
    { key: 'status', label: 'Status' },
    { key: 'lastModified', label: 'Last Modified' },
  ];

  // What each column writes to the CSV export, keyed like apppoliciesColumns.
  const APPPOLICY_EXPORT_VALUES = {
    name:         (p) => p.Name || '',
    family:       (p) => platformLabel(p.Family),
    apps:         (p) => p.Apps ?? '',
    status:       (p) => p.Status || '',
    lastModified: (p) => csvDateTime(p.LastModified),
  };

  // ─── Filters panel (By Policy) ───────────────────────────────────────────────
  // One filter so far: Platform (the policy's family).
  const appPolicyFilter = makeTickFilter({
    key: 'platform',
    label: 'Platform',
    text: platformLabel,
    options: () => familyOptions(appPoliciesTab.all, (p) => p.Family, appPolicyFilter.values),
  });

  const appPolicyStatusFilter = makeTickFilter({
    key: 'status',
    label: 'Status',
    options: () => familyOptions(appPoliciesTab.all, (p) => p.Status, appPolicyStatusFilter.values),
  });

  const appPolicyPanel = makeFilterPanel({
    prefix: 'apppolicies',
    filters: [appPolicyFilter, appPolicyStatusFilter],
    onChange: () => renderAppPoliciesList(),
  });

  function initAppPoliciesList() {
    document.getElementById('apppolicies-list-search').addEventListener('input', renderAppPoliciesList);
    appPolicyPanel.init();
    document.getElementById('apppolicies-back-btn').addEventListener('click', showAppPoliciesList);
    // A platform card shows just that platform's policies; Total shows them all again.
    onCardActivate(document.getElementById('apppolicies-summary-grid'), (card) => {
      if (card === 'total') {
        appPolicyPanel.clear();
        document.getElementById('apppolicies-list-search').value = '';
      } else if (card === 'assigned') {
        appPolicyStatusFilter.toggleExactly(['Assigned']);
      } else if (card === 'disabled') {
        appPolicyStatusFilter.toggleExactly(['Disabled', 'Draft']);
      } else {
        const only = appPolicyFilter.values.size === 1 && appPolicyFilter.values.has(card);
        appPolicyFilter.values = new Set(only ? [] : [card]);
      }
      renderAppPoliciesList();
    });

    // Column and view management for App Policies
    renderColumnsDropdown('apppolicies', apppoliciesColumns, viewStates.apppolicies.hidden);

    const apppoliciesCsvBtn = document.getElementById('apppolicies-csv-btn');
    if (apppoliciesCsvBtn) {
      // Exports what is on screen: the filtered rows, in the sort shown, with the columns ticked in Columns.
      apppoliciesCsvBtn.addEventListener('click', () => {
        const cols = apppoliciesColumns.filter((c) => !viewStates.apppolicies.hidden.has(c.key));
        const name = exportFileName('mobicontrol-apppolicies',
          appPolicyPanel.labels(),
          document.getElementById('apppolicies-list-search').value.trim());
        downloadCsvData(name, cols.map((c) => c.label),
          appPoliciesFilteredSorted().map((p) => cols.map((c) => APPPOLICY_EXPORT_VALUES[c.key](p))));
      });
    }

    const apppoliciesSaveViewBtn = document.getElementById('apppolicies-save-view-btn');
    if (apppoliciesSaveViewBtn) {
      apppoliciesSaveViewBtn.addEventListener('click', () => {
        saveView('apppolicies', renderAppPoliciesViewsMenu, () => ({
          search: document.getElementById('apppolicies-list-search').value,
          family: [...appPolicyFilter.values], status: [...appPolicyStatusFilter.values],
          sortKey: appPoliciesTab.sort.key,
          sortDir: appPoliciesTab.sort.dir,
          hiddenCols: [...viewStates.apppolicies.hidden],
        }));
      });
    }

    (async () => {
      await loadViews('apppolicies');
      renderAppPoliciesViewsMenu();
    })();

    document.querySelectorAll('#apppolicies-list-table th[data-sort-apppolicies]').forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.dataset.sortApppolicies;
        if (appPoliciesTab.sort.key === key) appPoliciesTab.sort.dir = appPoliciesTab.sort.dir === 'asc' ? 'desc' : 'asc';
        else { appPoliciesTab.sort.key = key; appPoliciesTab.sort.dir = 'asc'; }
        renderAppPoliciesList();
      });
    });
  }

  function renderAppPoliciesViewsMenu() {
    const list = document.getElementById('apppolicies-views-list');
    if (!list) return;

    const activeView = viewStates.apppolicies.views.find((v) => String(v.id) === viewStates.apppolicies.activeId);
    const btn = document.getElementById('apppolicies-views-btn');
    if (btn) {
      btn.innerHTML = activeView
        ? `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#10b981;margin-right:4px;vertical-align:middle;"></span>View: ${esc(activeView.name)} <span class="tab-chevron">▾</span>`
        : `Views <span class="tab-chevron">▾</span>`;
    }

    const defaultRow = `
      <button type="button" class="tab-dropdown-item ${viewStates.apppolicies.activeId === null ? 'tab-dropdown-item--active' : ''}" data-apppolicies-view-default>
        <span class="tab-dropdown-item-dot"></span>Default (all columns)
      </button>`;

    if (!viewStates.apppolicies.views.length) {
      list.innerHTML = defaultRow + '<div class="tab-dropdown-empty">No saved views yet</div>';
    } else {
      list.innerHTML = defaultRow + viewStates.apppolicies.views.map((v) => `
        <div class="tab-dropdown-view-row">
          <button type="button" class="tab-dropdown-item ${viewStates.apppolicies.activeId === String(v.id) ? 'tab-dropdown-item--active' : ''}" data-apppolicies-view-id="${v.id}">
            <span class="tab-dropdown-item-dot"></span>${esc(v.name)}
          </button>
          <button type="button" class="tab-dropdown-view-delete" data-apppolicies-view-delete="${v.id}" title="Delete view">✕</button>
        </div>
      `).join('');
    }

    const defaultBtn = list.querySelector('[data-apppolicies-view-default]');
    if (defaultBtn) {
      defaultBtn.addEventListener('click', () => {
        document.getElementById('apppolicies-list-search').value = '';
        appPolicyPanel.clear();
        viewStates.apppolicies.hidden.clear();
        appPoliciesTab.sort = { key: null, dir: 'asc' };
        viewStates.apppolicies.activeId = null;
        renderColumnsDropdown('apppolicies', apppoliciesColumns, viewStates.apppolicies.hidden);
        renderAppPoliciesViewsMenu();
        renderAppPoliciesList();
        document.getElementById('apppolicies-views-dropdown').classList.add('hidden');
      });
    }

    list.querySelectorAll('[data-apppolicies-view-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const view = viewStates.apppolicies.views.find((v) => String(v.id) === btn.dataset.apppoliciesViewId);
        if (!view) return;
        document.getElementById('apppolicies-list-search').value = view.config.search || '';
        appPolicyFilter.fromSaved(view.config.family);
        appPolicyStatusFilter.fromSaved(view.config.status);
        viewStates.apppolicies.hidden = new Set(view.config.hiddenCols || []);
        appPoliciesTab.sort = { key: view.config.sortKey || null, dir: view.config.sortDir || 'asc' };
        viewStates.apppolicies.activeId = String(view.id);
        renderColumnsDropdown('apppolicies', apppoliciesColumns, viewStates.apppolicies.hidden);
        renderAppPoliciesViewsMenu();
        renderAppPoliciesList();
        document.getElementById('apppolicies-views-dropdown').classList.add('hidden');
      });
    });

    list.querySelectorAll('[data-apppolicies-view-delete]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn.dataset.apppoliciesViewDelete;
        if (viewStates.apppolicies.activeId === String(id)) viewStates.apppolicies.activeId = null;
        try {
          await fetch(`/api/views/apppolicies/${id}`, { method: 'DELETE' });
          await loadViews('apppolicies');
          renderAppPoliciesViewsMenu();
        } catch (_) {}
      });
    });

    // Add Save View button at the bottom
    const divider = document.createElement('div');
    divider.className = 'tab-dropdown-divider';
    list.appendChild(divider);

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'tab-dropdown-item';
    saveBtn.textContent = 'Save current view';
    saveBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      saveView('apppolicies', renderAppPoliciesViewsMenu, () => ({
        search: document.getElementById('apppolicies-list-search').value,
        family: [...appPolicyFilter.values], status: [...appPolicyStatusFilter.values],
        sortKey: appPoliciesTab.sort.key,
        sortDir: appPoliciesTab.sort.dir,
        hiddenCols: [...viewStates.apppolicies.hidden],
      }));
    });
    list.appendChild(saveBtn);
  }

  function showAppPoliciesList() {
    document.getElementById('apppolicies-summary-grid').classList.remove('hidden');
    document.getElementById('apppolicies-list-section').classList.remove('hidden');
    document.getElementById('apppolicies-detail').classList.add('hidden');
    if (!appPoliciesTab.loaded) fetchAppPoliciesList();
  }

  async function fetchAppPoliciesList() {
    const tbody = document.getElementById('apppolicies-list-table-body');
    tbody.innerHTML = '<tr class="table-placeholder"><td colspan="5">Loading app policies&hellip;</td></tr>';
    hideError(document.getElementById('apppolicies-error-banner'));
    try {
      const res  = await fetch('/api/mc/apps/policies');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);

      appPoliciesTab.all = data.policies || [];
      appPoliciesTab.loaded = true;
      appPoliciesTab.lastUpdatedText = data.lastUpdated ? new Date(data.lastUpdated).toLocaleTimeString() : new Date().toLocaleTimeString();
      if (activeTab === 'apppolicies') elLastUpdated.textContent = appPoliciesTab.lastUpdatedText;

      updateAppPoliciesStats(appPoliciesTab.all);
      renderAppPoliciesList();
    } catch (e) {
      tbody.innerHTML = '';
      showError(document.getElementById('apppolicies-error-banner'), document.getElementById('apppolicies-error-message'), e.message);
    }
  }

  function updateAppPoliciesStats(policies) {
    const assigned = policies.filter((p) => p.Status === 'Assigned').length;
    const disabled = policies.filter((p) => p.Status === 'Disabled' || p.Status === 'Draft').length;
    document.getElementById('stat-apppolicies-total').textContent    = policies.length;
    document.getElementById('stat-apppolicies-assigned').textContent = assigned;
    document.getElementById('stat-apppolicies-disabled').textContent = disabled;

    const familyCounts = {};
    policies.forEach((p) => {
      const fam = p.Family || 'Unknown';
      familyCounts[fam] = (familyCounts[fam] || 0) + 1;
    });
    document.getElementById('apppolicies-family-cards').innerHTML = Object.keys(familyCounts).sort().map((fam) => `
      <div class="card card--platform platform-chip--${mcPlatformKey({ platform: fam })} card--clickable"
           data-card="${esc(fam)}" role="button" tabindex="0" aria-pressed="false">
        <div class="card-label">${esc(platformLabel(fam))}</div>
        <div class="card-value">${familyCounts[fam]}</div>
      </div>`).join('');
  }

  // The app policies left after the family filter and search box, in the sort
  // shown — used by the table and the CSV export.
  function appPoliciesFilteredSorted() {
    const term   = document.getElementById('apppolicies-list-search').value.trim().toLowerCase();

    let filtered = appPoliciesTab.all;
    if (appPolicyFilter.values.size) filtered = filtered.filter((p) => appPolicyFilter.values.has(p.Family));
    if (appPolicyStatusFilter.values.size) filtered = filtered.filter((p) => appPolicyStatusFilter.values.has(p.Status));
    if (term)   filtered = filtered.filter((p) => (p.Name || '').toLowerCase().includes(term));

    const { key, dir } = appPoliciesTab.sort;
    return [...filtered].sort((a, b) => {
      let va = a[key], vb = b[key];
      if (key === 'LastModified') { va = va ? new Date(va).getTime() : 0; vb = vb ? new Date(vb).getTime() : 0; }
      const cmp = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb));
      return dir === 'asc' ? cmp : -cmp;
    });
  }

  function renderAppPoliciesList() {
    applyColumnVisibility('apppolicies', 'apppolicies-list-table', apppoliciesColumns);
    const tbody  = document.getElementById('apppolicies-list-table-body');
    const noRes  = document.getElementById('apppolicies-list-no-results');
    const sorted = appPoliciesFilteredSorted();

    appPolicyPanel.renderSummary();
    markCard('apppolicies-summary-grid', 'assigned', appPolicyStatusFilter.isExactly(['Assigned']));
    markCard('apppolicies-summary-grid', 'disabled', appPolicyStatusFilter.isExactly(['Disabled', 'Draft']));
    // Mark the platform cards whose filter is on.
    document.querySelectorAll('#apppolicies-family-cards .card--clickable').forEach((cardEl) => {
      const on = appPolicyFilter.values.has(cardEl.dataset.card);
      cardEl.classList.toggle('is-active', on);
      cardEl.setAttribute('aria-pressed', on);
    });

    if (!appPoliciesTab.all.length) {
      noRes.classList.add('hidden');
      tbody.innerHTML = '<tr class="table-placeholder"><td colspan="5">No app policies found</td></tr>';
      return;
    }
    if (!sorted.length) {
      tbody.innerHTML = '';
      noRes.classList.remove('hidden');
      return;
    }
    noRes.classList.add('hidden');
    tbody.innerHTML = sorted.map((p) => `
      <tr class="row-clickable" data-policy-id="${esc(p.ReferenceId)}" data-policy-name="${esc(p.Name)}" data-policy-family="${esc(p.Family)}">
        <td>${esc(p.Name)}</td>
        <td>${buildPlatformBadge(p.Family)}</td>
        <td>${esc(p.Apps)}</td>
        <td>${buildAssignmentPill(p.Status)}</td>
        <td class="cell-lastseen">${whenHtml(p.LastModified)}</td>
      </tr>`).join('');

    tbody.querySelectorAll('tr[data-policy-id]').forEach((row) => {
      row.addEventListener('click', () => navigateToAppPolicy(row.dataset.policyId, row.dataset.policyName, row.dataset.policyFamily));
    });
  }

  function navigateToAppPolicy(referenceId, name, family) {
    switchTab('apppolicies');
    document.getElementById('apppolicies-summary-grid').classList.add('hidden');
    document.getElementById('apppolicies-list-section').classList.add('hidden');
    const detailEl  = document.getElementById('apppolicies-detail');
    const contentEl = document.getElementById('apppolicies-detail-content');
    detailEl.classList.remove('hidden');
    contentEl.innerHTML = `<div class="mcapp-detail"><span class="cell-na">Loading ${esc(name)}&hellip;</span></div>`;
    hideError(document.getElementById('apppolicies-error-banner'));
    appPoliciesTab.currentPolicyId = referenceId;
    fetchAppPolicyDetail(referenceId, name, family);
  }

  async function fetchAppPolicyDetail(referenceId, name, family) {
    const banner   = document.getElementById('apppolicies-error-banner');
    const message  = document.getElementById('apppolicies-error-message');
    const contentEl = document.getElementById('apppolicies-detail-content');
    try {
      const policy = appPoliciesTab.all.find((p) => p.ReferenceId === referenceId) || { Name: name, Family: family };

      // Devices-within-group resolution is cross-referenced against the MobiControl
      // device list — make sure it's actually loaded (user may not have visited Devices yet).
      if (!mc.devices.length) await refreshMc();

      const [appsRes, appliedRes] = await Promise.all([
        fetch(`/api/mc/apps/policies/${encodeURIComponent(referenceId)}/apps?family=${encodeURIComponent(family)}`),
        fetch(`/api/mc/apps/policies/${encodeURIComponent(referenceId)}/applied-to`),
      ]);
      const appsData    = await appsRes.json().catch(() => ({}));
      const appliedData = await appliedRes.json().catch(() => ({}));
      const apps    = appsRes.ok ? (appsData.apps || []) : [];
      const groups  = appliedRes.ok ? (appliedData.groups || []) : [];
      const devices = appliedRes.ok ? (appliedData.devices || []) : [];

      const statusOk = policy.Status === 'Assigned';

      const groupsWithDevices = groups.map((path) => ({
        path,
        devices: devicesForGroupPath(path).slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),
      }));

      // Flat export rows: every resolved device (from groups + individually assigned),
      // one row per device, so this can be shared/opened in Excel.
      const exportRows = [
        ...groupsWithDevices.flatMap((g) => g.devices.map((d) => ({
          Policy: policy.Name, Group: g.path, Device: d.name, AssignmentType: 'Group',
        }))),
        ...devices.map((d) => ({
          Policy: policy.Name, Group: d.parentPath, Device: d.deviceName, AssignmentType: 'Individual',
        })),
      ];

      contentEl.innerHTML = `
        <div class="mcapp-detail">
          <div class="detail-profile-header" style="margin-bottom:12px;">
            <strong style="font-size:1.05rem;">${esc(policy.Name)}</strong>
            <span class="badge${statusOk ? ' badge--online' : ' badge--compliance-unknown'}">${esc(policy.Status) || '—'}</span>
            <span class="badge">${esc(policy.Family)}</span>
          </div>
          ${policy.Description ? `<p>${esc(policy.Description)}</p>` : ''}

          <h4>Overview</h4>
          <div class="detail-stat-grid">
            ${statRow('Family', policy.Family)}
            ${statRow('Apps', policy.Apps)}
            ${statRow('Created By', policy.CreatedBy)}
            ${statRow('Created Date', policy.CreatedDate ? new Date(policy.CreatedDate).toLocaleString() : null)}
            ${statRow('Assigned By', policy.AssignedBy)}
            ${statRow('Assigned Date', policy.AssignedDate ? new Date(policy.AssignedDate).toLocaleString() : null)}
            ${statRow('Last Modified By', policy.LastModifiedBy)}
            ${statRow('Last Modified', policy.LastModified ? new Date(policy.LastModified).toLocaleString() : null)}
          </div>

          <h4>Apps Pushed by This Policy</h4>
          ${apps.length ? `
            <ul class="mcapp-perm-list">
              ${apps.map((a) => `<li><strong>${esc(a.name)}</strong>${a.version ? ` (v${esc(a.version)})` : ''} <span class="cell-na">— ${esc(a.packageId)} · ${esc(a.source)}</span>
                <button type="button" class="btn btn--sm open-app-btn" style="margin-left:6px;" data-app-ref="${esc(a.referenceId || '')}" data-app-pkg="${esc(a.packageId || '')}">View app &rarr;</button></li>`).join('')}
            </ul>` : '<span class="cell-na">No apps found for this policy</span>'}

          <div class="detail-profile-header" style="justify-content:flex-start;">
            <h4 style="margin:0;">Assigned To</h4>
            ${exportRows.length ? `<button type="button" class="btn btn--sm export-policy-assignments-btn">Export</button>` : ''}
          </div>
          ${(groupsWithDevices.length || devices.length) ? `
            ${groupsWithDevices.map((g) => `
              <div class="mcapp-group-block">
                <div class="mcapp-group-path">${esc(g.path)} <span class="cell-na">(${g.devices.length} device${g.devices.length === 1 ? '' : 's'})</span></div>
                ${buildDeviceList(`policy::${referenceId}::${g.path}`, g.devices.map((d) => ({ id: d.id, name: d.name })))}
              </div>`).join('')}
            ${devices.length ? `
              <div class="mcapp-group-block">
                <div class="mcapp-group-path">Individually assigned devices</div>
                ${buildDeviceList(`policy::${referenceId}::individual`,
                  devices.map((d) => ({ id: d.deviceId, name: d.deviceName, parentPath: d.parentPath })))}
              </div>` : ''}
          ` : '<span class="cell-na">Not currently assigned to any group or device.</span>'}

          <h4>Policy Log</h4>
          <p class="cell-na">Every logged event for this policy, across all devices.</p>
          <div class="filter-bar" style="box-shadow:none;padding:0 0 12px 0;">
            <label class="modal-field">
              Start <input type="datetime-local" id="apppolicy-log-start" />
            </label>
            <label class="modal-field">
              End <input type="datetime-local" id="apppolicy-log-end" />
            </label>
            <label class="modal-field">
              Severity
              <select id="apppolicy-log-severity" class="filter-select">
                <option value="">All Severities</option>
                <option value="Information">Information</option>
                <option value="Warning">Warning</option>
                <option value="Error">Error</option>
              </select>
            </label>
            <button type="button" id="apppolicy-log-fetch" class="btn btn--sm">Load Logs</button>
          </div>
          <div id="apppolicy-log-error" class="no-results hidden" style="padding:16px;"></div>
          <div id="apppolicy-log-body">
            <div class="cell-na" style="padding:16px 0;">Pick a date range and click Load Logs.</div>
          </div>
        </div>`;

      document.getElementById('apppolicy-log-fetch').addEventListener('click', () => fetchAppPolicyLogs(referenceId));
      contentEl.querySelectorAll('.open-app-btn').forEach((btn) => {
        btn.addEventListener('click', () => openAppFromPolicy(btn.dataset.appRef, btn.dataset.appPkg));
      });

      const exportBtn = contentEl.querySelector('.export-policy-assignments-btn');
      if (exportBtn) exportBtn.addEventListener('click', () => downloadCsv(`${policy.Name}-assignments.csv`, exportRows));

      appPoliciesTab.lastUpdatedText = new Date().toLocaleTimeString();
      if (activeTab === 'apppolicies') elLastUpdated.textContent = appPoliciesTab.lastUpdatedText;
    } catch (e) {
      contentEl.innerHTML = '';
      showError(banner, message, e.message);
    }
  }

  async function fetchAppPolicyLogs(referenceId) {
    const startEl = document.getElementById('apppolicy-log-start');
    const endEl   = document.getElementById('apppolicy-log-end');
    const sevEl   = document.getElementById('apppolicy-log-severity');
    const errorEl = document.getElementById('apppolicy-log-error');
    const bodyEl  = document.getElementById('apppolicy-log-body');

    if (!startEl.value || !endEl.value) {
      errorEl.textContent = 'Start and end date/time are required.';
      errorEl.classList.remove('hidden');
      return;
    }
    errorEl.classList.add('hidden');
    bodyEl.innerHTML = '<div class="cell-na" style="padding:16px 0;">Loading&hellip;</div>';

    try {
      const params = new URLSearchParams({
        startDate: new Date(startEl.value).toISOString(),
        endDate: new Date(endEl.value).toISOString(),
      });
      if (sevEl.value) params.append('logSeverities', sevEl.value);

      const res  = await fetch(`/api/mc/apps/policies/${encodeURIComponent(referenceId)}/logs?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);

      renderPolicyLogs(bodyEl, data.logs || []);
    } catch (e) {
      bodyEl.innerHTML = '';
      errorEl.textContent = e.message;
      errorEl.classList.remove('hidden');
    }
  }

  function initPing() {
    const e = pingTab.el;
    e.sTotal       = document.getElementById('ping-s-total');
    e.sUp          = document.getElementById('ping-s-up');
    e.sDown        = document.getElementById('ping-s-down');
    e.sUnreachable = document.getElementById('ping-s-unreachable');
    e.sApi         = document.getElementById('ping-s-api');
    e.sLat         = document.getElementById('ping-s-lat');
    e.excelPath    = document.getElementById('ping-excel-path');
    e.excelBadge   = document.getElementById('ping-excel-badge');
    e.excelSaveBtn = document.getElementById('ping-excel-save-btn');
    e.csvBtn       = document.getElementById('ping-csv-btn');
    e.autoChk      = document.getElementById('ping-auto-chk');
    e.intervalSel  = document.getElementById('ping-interval-sel');
    e.runBtn       = document.getElementById('ping-run-btn');
    e.addInput     = document.getElementById('ping-add-input');
    e.addBtn       = document.getElementById('ping-add-btn');
    e.apiUser      = document.getElementById('ping-api-user');
    e.apiPass      = document.getElementById('ping-api-pass');
    e.authBtn      = document.getElementById('ping-auth-btn');
    e.tbody        = document.getElementById('ping-tbody');
    e.lastRun      = document.getElementById('ping-last-run');
    e.rowCount     = document.getElementById('ping-row-count');

    document.getElementById('ping-excel-load-btn').addEventListener('click', pingLoadExcel);
    e.excelSaveBtn.addEventListener('click', pingSaveExcel);
    e.csvBtn.addEventListener('click', () => { window.location.href = '/api/ping/export/csv'; });
    e.runBtn.addEventListener('click', triggerPingRun);
    e.autoChk.addEventListener('change', pingUpdateSettings);
    e.intervalSel.addEventListener('change', pingUpdateSettings);
    e.addInput.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') pingAddHost(); });
    e.addBtn.addEventListener('click', pingAddHost);
    e.authBtn.addEventListener('click', pingApplyAuth);

    startPingPoll();
  }

  function startPingPoll() {
    if (pingTab.pollTimer) clearInterval(pingTab.pollTimer);
    pingTab.pollTimer = setInterval(fetchPingHosts, 3000);
    fetchPingHosts();
  }

  function startPingCdTick(nextRunIn) {
    if (pingTab.cdTimer) clearInterval(pingTab.cdTimer);
    if (!nextRunIn || !pingTab.autoEnabled) { pingTab.nextRunMs = 0; return; }
    pingTab.nextRunMs = Date.now() + nextRunIn * 1000;
    pingTab.cdTimer = setInterval(() => {
      if (activeTab !== 'ping') return;
      const secsLeft = Math.max(0, Math.floor((pingTab.nextRunMs - Date.now()) / 1000));
      elCountdown.textContent = pingTab.autoEnabled ? fmtPingCd(secsLeft) : '—';
      if (secsLeft <= 0) clearInterval(pingTab.cdTimer);
    }, 1000);
  }

  async function fetchPingHosts() {
    try {
      const res  = await fetch('/api/ping/hosts');
      const data = await res.json();
      pingTab.hosts        = data.hosts        || [];
      pingTab.autoEnabled  = data.auto_enabled;
      pingTab.autoInterval = data.auto_interval;
      pingTab.excelLoaded  = !!data.excel_path;

      pingTab.el.autoChk.checked        = pingTab.autoEnabled;
      pingTab.el.intervalSel.value      = String(pingTab.autoInterval);
      pingTab.el.excelBadge.classList.toggle('hidden', !pingTab.excelLoaded);
      pingTab.el.excelSaveBtn.style.display = pingTab.excelLoaded ? '' : 'none';

      renderPingStats(pingTab.hosts);
      renderPingTable(pingTab.hosts);

      if (data.next_run_in !== undefined && data.next_run_in !== null) {
        startPingCdTick(data.next_run_in);
        if (activeTab === 'ping') {
          elCountdown.textContent = pingTab.autoEnabled ? fmtPingCd(data.next_run_in) : '—';
        }
      } else if (activeTab === 'ping') {
        elCountdown.textContent = '—';
      }
    } catch(_) {}
  }

  function renderPingStats(hosts) {
    const up          = hosts.filter(h => h.status === 'up').length;
    const offline     = hosts.filter(h => h.status === 'down' && h.ever_up).length;
    const unreachable = hosts.filter(h => h.status === 'down' && !h.ever_up).length;
    const api         = hosts.filter(h => h.api && h.api.reachable && !h.api.auth_error).length;
    const lats        = hosts.filter(h => h.latency != null).map(h => h.latency);
    const avg         = lats.length ? Math.round(lats.reduce((a, b) => a + b, 0) / lats.length) : null;
    const e           = pingTab.el;
    e.sTotal.textContent       = hosts.length;
    e.sUp.textContent          = up;
    e.sDown.textContent        = offline;
    e.sUnreachable.textContent = unreachable;
    e.sApi.textContent         = api;
    e.sLat.textContent         = avg != null ? avg + 'ms' : '—';
  }

  function renderPingTable(hosts) {
    const tbody = pingTab.el.tbody;
    pingTab.el.rowCount.textContent = hosts.length > 0 ? `${hosts.length} host${hosts.length !== 1 ? 's' : ''}` : '';

    if (!hosts.length) {
      tbody.innerHTML = `<tr class="table-placeholder"><td colspan="11">No hosts yet — load an Excel file or add a host above</td></tr>`;
      return;
    }

    const frag = document.createDocumentFragment();
    hosts.forEach((h, i) => {
      const tr = document.createElement('tr');
      if (h.status === 'down') tr.classList.add(h.ever_up ? 'row-alert' : 'row-offline');

      tr.innerHTML = [
        `<td style="color:var(--color-text-muted);font-family:var(--font-mono);font-size:11px">${i + 1}</td>`,
        `<td class="ping-addr">${esc(h.addr)}</td>`,
        `<td style="font-size:0.8rem;color:var(--color-text-muted)">${h.label ? esc(h.label) : '<span class="cell-na">—</span>'}</td>`,
        `<td>${buildPingStatusBadge(h)}</td>`,
        `<td>${buildPortTags(h.ports)}</td>`,
        `<td>${buildApiInfo(h.api)}</td>`,
        `<td>${buildApiCachedAt(h.api)}</td>`,
        `<td class="ping-latency ${latClass(h.latency)}">${h.latency != null ? h.latency + 'ms' : '—'}</td>`,
        `<td class="ping-checked">${h.checked || '—'}</td>`,
        `<td>${buildMiniHist(h.history)}</td>`,
        `<td><div class="ping-row-actions">
          <button class="btn btn--sm" data-ping-check="${h.id}">check</button>
          <button class="btn btn--sm" style="color:var(--color-offline);border-color:rgba(239,68,68,.3)" data-ping-delete="${h.id}">✕</button>
        </div></td>`,
      ].join('');
      frag.appendChild(tr);
    });
    tbody.innerHTML = '';
    tbody.appendChild(frag);
  }

  function buildPingStatusBadge(h) {
    if (h.status === 'pending') return '<span class="ping-badge ping-badge--pending">checking</span>';
    if (h.status === 'idle')    return '<span class="ping-badge ping-badge--idle">idle</span>';
    if (h.status === 'up')      return '<span class="ping-badge ping-badge--up">online</span>';
    if (h.ever_up)              return '<span class="ping-badge ping-badge--warn">offline</span>';
    return '<span class="ping-badge ping-badge--down">unreachable</span>';
  }

  function buildPortTags(ports) {
    if (!ports || !Object.keys(ports).length) return '<span class="cell-na">—</span>';
    const defs = [{ p: '443', label: 'SSL' }, { p: '5084', label: 'LLRP' }];
    return '<div class="port-tags">' + defs.map(d => {
      const v   = ports[d.p];
      const cls = v === true ? 'port-open' : v === false ? 'port-closed' : 'port-none';
      return `<span class="port-tag ${cls}" title="Port ${d.p}">${d.label}</span>`;
    }).join('') + '</div>';
  }

  function buildApiInfo(api) {
    if (!api || !Object.keys(api).length) return '<span class="cell-na">—</span>';
    if (api.auth_error) return '<span class="api-auth-err">401 · check credentials</span>';

    const hasData = api.firmware || api.antennas_total != null || api.temperature != null;
    if (!api.reachable && !hasData) return '<span class="cell-na">—</span>';

    const parts = [];
    if (api.firmware)            parts.push(`<span class="api-fw">FW&nbsp;${esc(api.firmware)}</span>`);
    if (api.antennas_total != null) {
      const txt = api.antennas_active != null
        ? `${api.antennas_active}/${api.antennas_total}\xa0ant`
        : `${api.antennas_total}\xa0ant`;
      parts.push(`<span class="api-ant">${txt}</span>`);
    }
    if (api.temperature != null) {
      const t   = parseFloat(api.temperature);
      const cls = t > 70 ? 'temp-hot' : t > 50 ? 'temp-warm' : 'temp-ok';
      parts.push(`<span class="${cls}">${t.toFixed(1)}°C</span>`);
    }
    if (!parts.length) return api.reachable ? '<span class="api-ok">✓ reachable</span>' : '<span class="cell-na">—</span>';

    const cls   = api.stale ? 'ping-api-info ping-api-info--stale' : 'ping-api-info';
    const title = api.stale ? ` title="Cached — last confirmed ${api.lastSeenAt ? esc(api.lastSeenAt) : 'unknown'}"` : '';
    const tag   = api.stale ? '<span class="api-stale-tag">cached</span>' : '';
    return `<div class="${cls}"${title}>` + parts.join('<span class="api-sep">&nbsp;·&nbsp;</span>') + tag + '</div>';
  }

  function buildApiCachedAt(api) {
    if (!api || !api.stale || !api.lastSeenAt) return '<span class="cell-na">—</span>';
    const d = new Date(api.lastSeenAt);
    if (isNaN(d)) return '<span class="cell-na">—</span>';
    return `<span title="${esc(api.lastSeenAt)}">${relativeTime(d)}</span>`;
  }

  function buildMiniHist(history) {
    if (!history || !history.length) return '<span class="cell-na">—</span>';
    return '<div class="mini-hist">' +
      history.map(h => `<span class="h-${h}" title="${h}"></span>`).join('') + '</div>';
  }

  function latClass(ms) {
    if (ms == null) return '';
    if (ms < 100)   return 'fast';
    if (ms < 300)   return 'slow';
    return '';
  }

  // Event delegation for per-row ping actions
  document.addEventListener('click', (ev) => {
    const checkBtn  = ev.target.closest('[data-ping-check]');
    const deleteBtn = ev.target.closest('[data-ping-delete]');
    if (checkBtn) {
      const id = parseInt(checkBtn.dataset.pingCheck);
      fetch(`/api/ping/run/${id}`, { method: 'POST' });
      const row = checkBtn.closest('tr');
      setTimeout(fetchPingHosts, 500);
    }
    if (deleteBtn) {
      const id = parseInt(deleteBtn.dataset.pingDelete);
      fetch(`/api/ping/hosts/${id}`, { method: 'DELETE' }).then(fetchPingHosts);
    }
  });

  async function triggerPingRun() {
    const btn = pingTab.el.runBtn;
    btn.disabled = true; btn.textContent = '⏳ Running…';
    await fetch('/api/ping/run', { method: 'POST' });
    pingTab.el.lastRun.textContent = 'Last run: ' + new Date().toLocaleTimeString();
    if (activeTab === 'ping') pingTab.lastRunText = new Date().toLocaleTimeString();
    // Fast-poll until no 'pending' status
    let ticks = 0;
    const t = setInterval(async () => {
      await fetchPingHosts();
      ticks++;
      const stillPending = pingTab.hosts.some(h => h.status === 'pending');
      if (!stillPending || ticks > 60) {
        clearInterval(t);
        btn.disabled = false; btn.textContent = '▶ Run all';
      }
    }, 500);
  }

  async function pingAddHost() {
    const addr = pingTab.el.addInput.value.trim();
    if (!addr) return;
    const r    = await fetch('/api/ping/hosts/add', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ addr }),
    });
    const data = await r.json();
    if (data.error) { pingToast(data.error, true); return; }
    pingTab.el.addInput.value = '';
    pingToast('Host added');
    fetchPingHosts();
  }

  async function pingLoadExcel() {
    const filePath = pingTab.el.excelPath.value.trim();
    if (!filePath) { pingToast('Enter a file path first', true); return; }
    const r    = await fetch('/api/ping/excel/load', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: filePath }),
    });
    const data = await r.json();
    if (data.error) { pingToast(data.error, true); return; }
    pingToast(`Loaded ${data.added} hosts from Excel`);
    fetchPingHosts();
  }

  async function pingSaveExcel() {
    const r    = await fetch('/api/ping/excel/save', { method: 'POST' });
    const data = await r.json();
    if (data.error) { pingToast(data.error, true); return; }
    pingToast('Saved to Excel');
  }

  async function pingUpdateSettings() {
    const auto_enabled  = pingTab.el.autoChk.checked;
    const auto_interval = parseInt(pingTab.el.intervalSel.value);
    await fetch('/api/ping/settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ auto_enabled, auto_interval }),
    });
    if (!auto_enabled && activeTab === 'ping') elCountdown.textContent = '—';
    fetchPingHosts();
  }

  async function pingApplyAuth() {
    const api_username = pingTab.el.apiUser.value.trim();
    const api_password = pingTab.el.apiPass.value;
    if (!api_username) { pingToast('Username required', true); return; }
    const r    = await fetch('/api/ping/settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_username, api_password }),
    });
    const data = await r.json();
    if (data.error) { pingToast(data.error, true); return; }
    pingToast('Credentials updated — re-run checks to apply');
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //   PORTALS TAB
  // ═══════════════════════════════════════════════════════════════════════════

  const portalsTab = {
    portals:      [],
    autoEnabled:  true,
    autoInterval: 5,
    lastRunText:  '',
    nextRunMs:    0,
    cdTimer:      null,
    pollTimer:    null,
    el:           {},
  };

  function initPortals() {
    const e = portalsTab.el;
    e.sTotal      = document.getElementById('portal-s-total');
    e.sUp         = document.getElementById('portal-s-up');
    e.sDown       = document.getElementById('portal-s-down');
    e.sLat        = document.getElementById('portal-s-lat');
    e.autoChk     = document.getElementById('portal-auto-chk');
    e.intervalSel = document.getElementById('portal-interval-sel');
    e.runBtn      = document.getElementById('portal-run-btn');
    e.tbody       = document.getElementById('portal-tbody');
    e.lastRun     = document.getElementById('portal-last-run');
    e.rowCount    = document.getElementById('portal-row-count');

    e.runBtn.addEventListener('click', triggerPortalsRun);
    e.autoChk.addEventListener('change', portalsUpdateSettings);
    e.intervalSel.addEventListener('change', portalsUpdateSettings);

    // Column and view management for Portals
    const portalColumns = [
      { key: 'id', label: '#' },
      { key: 'location', label: 'Location' },
      { key: 'name', label: 'Portal' },
      { key: 'url', label: 'URL' },
      { key: 'status', label: 'Status' },
      { key: 'http', label: 'HTTP' },
      { key: 'responseTime', label: 'Response Time' },
      { key: 'lastChecked', label: 'Last Checked' },
      { key: 'history', label: 'History' },
    ];
    renderColumnsDropdown('portals', portalColumns, viewStates.portals.hidden);

    const portalCsvBtn = document.getElementById('portal-csv-btn');
    if (portalCsvBtn) {
      portalCsvBtn.addEventListener('click', () => {
        const headers = ['#', 'Location', 'Portal', 'URL', 'Status', 'HTTP', 'Response Time', 'Last Checked'];
        const rows = portalsTab.portals.map((p, idx) => [
          idx + 1,
          p.location || '',
          p.name || '',
          p.url || '',
          p.status || '',
          p.httpCode || '',
          p.responseTime ? `${p.responseTime}ms` : '',
          p.checkedAt ? new Date(p.checkedAt).toLocaleString() : '',
        ]);
        downloadCsvData(exportFileName('portals', []), headers, rows);
      });
    }

    const portalSaveViewBtn = document.getElementById('portal-save-view-btn');
    if (portalSaveViewBtn) {
      portalSaveViewBtn.addEventListener('click', () => {
        saveView('portals', renderPortalViewsMenu, () => ({
          hiddenCols: [...viewStates.portals.hidden],
        }));
      });
    }

    (async () => {
      await loadViews('portals');
      renderPortalViewsMenu();
    })();

    startPortalsPoll();
  }

  function renderPortalViewsMenu() {
    const list = document.getElementById('portals-views-list');
    if (!list) return;

    const activeView = viewStates.portals.views.find((v) => String(v.id) === viewStates.portals.activeId);
    const btn = document.getElementById('portals-views-btn');
    if (btn) {
      btn.innerHTML = activeView
        ? `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#10b981;margin-right:4px;vertical-align:middle;"></span>View: ${esc(activeView.name)} <span class="tab-chevron">▾</span>`
        : `Views <span class="tab-chevron">▾</span>`;
    }

    const defaultRow = `
      <button type="button" class="tab-dropdown-item ${viewStates.portals.activeId === null ? 'tab-dropdown-item--active' : ''}" data-portal-view-default>
        <span class="tab-dropdown-item-dot"></span>Default (all columns)
      </button>`;

    if (!viewStates.portals.views.length) {
      list.innerHTML = defaultRow + '<div class="tab-dropdown-empty">No saved views yet</div>';
    } else {
      list.innerHTML = defaultRow + viewStates.portals.views.map((v) => `
        <div class="tab-dropdown-view-row">
          <button type="button" class="tab-dropdown-item ${viewStates.portals.activeId === String(v.id) ? 'tab-dropdown-item--active' : ''}" data-portal-view-id="${v.id}">
            <span class="tab-dropdown-item-dot"></span>${esc(v.name)}
          </button>
          <button type="button" class="tab-dropdown-view-delete" data-portal-view-delete="${v.id}" title="Delete view">✕</button>
        </div>
      `).join('');
    }

    const defaultBtn = list.querySelector('[data-portal-view-default]');
    if (defaultBtn) {
      defaultBtn.addEventListener('click', () => {
        viewStates.portals.hidden.clear();
        viewStates.portals.activeId = null;
        renderColumnsDropdown('portals', [
          { key: 'id', label: '#' },
          { key: 'location', label: 'Location' },
          { key: 'name', label: 'Portal' },
          { key: 'url', label: 'URL' },
          { key: 'status', label: 'Status' },
          { key: 'http', label: 'HTTP' },
          { key: 'responseTime', label: 'Response Time' },
          { key: 'lastChecked', label: 'Last Checked' },
          { key: 'history', label: 'History' },
        ], viewStates.portals.hidden);
        renderPortalViewsMenu();
        renderPortalsTable(portalsTab.portals);
        document.getElementById('portals-views-dropdown').classList.add('hidden');
      });
    }

    list.querySelectorAll('[data-portal-view-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const view = viewStates.portals.views.find((v) => String(v.id) === btn.dataset.portalViewId);
        if (!view) return;
        viewStates.portals.hidden = new Set(view.config.hiddenCols || []);
        viewStates.portals.activeId = String(view.id);
        renderColumnsDropdown('portals', [
          { key: 'id', label: '#' },
          { key: 'location', label: 'Location' },
          { key: 'name', label: 'Portal' },
          { key: 'url', label: 'URL' },
          { key: 'status', label: 'Status' },
          { key: 'http', label: 'HTTP' },
          { key: 'responseTime', label: 'Response Time' },
          { key: 'lastChecked', label: 'Last Checked' },
          { key: 'history', label: 'History' },
        ], viewStates.portals.hidden);
        renderPortalViewsMenu();
        renderPortalsTable(portalsTab.portals);
        document.getElementById('portals-views-dropdown').classList.add('hidden');
      });
    });

    list.querySelectorAll('[data-portal-view-delete]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn.dataset.portalViewDelete;
        if (viewStates.portals.activeId === String(id)) viewStates.portals.activeId = null;
        try {
          await fetch(`/api/views/portals/${id}`, { method: 'DELETE' });
          await loadViews('portals');
          renderPortalViewsMenu();
        } catch (_) {}
      });
    });
  }

  function startPortalsPoll() {
    if (portalsTab.pollTimer) clearInterval(portalsTab.pollTimer);
    portalsTab.pollTimer = setInterval(fetchPortals, 3000);
    fetchPortals();
  }

  function startPortalsCdTick(nextRunIn) {
    if (portalsTab.cdTimer) clearInterval(portalsTab.cdTimer);
    if (!nextRunIn || !portalsTab.autoEnabled) { portalsTab.nextRunMs = 0; return; }
    portalsTab.nextRunMs = Date.now() + nextRunIn * 1000;
    portalsTab.cdTimer = setInterval(() => {
      if (activeTab !== 'portals') return;
      const secsLeft = Math.max(0, Math.floor((portalsTab.nextRunMs - Date.now()) / 1000));
      elCountdown.textContent = portalsTab.autoEnabled ? fmtPingCd(secsLeft) : '—';
      if (secsLeft <= 0) clearInterval(portalsTab.cdTimer);
    }, 1000);
  }

  async function fetchPortals() {
    try {
      const res  = await fetch('/api/portals');
      const data = await res.json();
      portalsTab.portals      = data.portals       || [];
      portalsTab.autoEnabled  = data.auto_enabled;
      portalsTab.autoInterval = data.auto_interval;

      portalsTab.el.autoChk.checked    = portalsTab.autoEnabled;
      portalsTab.el.intervalSel.value  = String(portalsTab.autoInterval);

      renderPortalsStats(portalsTab.portals);
      renderPortalsTable(portalsTab.portals);

      if (data.next_run_in !== undefined && data.next_run_in !== null) {
        startPortalsCdTick(data.next_run_in);
        if (activeTab === 'portals')
          elCountdown.textContent = portalsTab.autoEnabled ? fmtPingCd(data.next_run_in) : '—';
      } else if (activeTab === 'portals') {
        elCountdown.textContent = '—';
      }
    } catch(_) {}
  }

  function renderPortalsStats(portals) {
    const up   = portals.filter(p => p.status === 'up').length;
    const down = portals.filter(p => ['down', 'pending'].includes(p.status)).length;
    const lats = portals.filter(p => p.latency != null).map(p => p.latency);
    const avg  = lats.length ? Math.round(lats.reduce((a, b) => a + b, 0) / lats.length) : null;
    const e    = portalsTab.el;
    e.sTotal.textContent = portals.length;
    e.sUp.textContent    = up;
    e.sDown.textContent  = down;
    e.sLat.textContent   = avg != null ? avg + 'ms' : '—';
  }

  function renderPortalsTable(portals) {
    const tbody = portalsTab.el.tbody;
    portalsTab.el.rowCount.textContent = portals.length > 0 ? `${portals.length} portal${portals.length !== 1 ? 's' : ''}` : '';

    if (!portals.length) {
      tbody.innerHTML = `<tr class="table-placeholder"><td colspan="10">No portals configured</td></tr>`;
      return;
    }

    const frag = document.createDocumentFragment();
    portals.forEach((p, i) => {
      const tr = document.createElement('tr');
      if (p.status === 'down') tr.classList.add('row-offline');

      const httpBadge = p.httpCode != null
        ? `<span class="port-tag ${p.httpCode < 400 ? 'port-open' : p.httpCode < 500 ? 'port-tag--warn' : 'port-closed'}">${p.httpCode}</span>`
        : '<span class="cell-na">—</span>';

      tr.innerHTML = [
        `<td style="color:var(--color-text-muted);font-family:var(--font-mono);font-size:11px">${i + 1}</td>`,
        `<td style="font-size:0.82rem">${p.location ? esc(p.location) : '<span class="cell-na">—</span>'}</td>`,
        `<td style="font-size:0.82rem;font-weight:500">${esc(p.label)}</td>`,
        `<td class="ping-addr" style="font-size:0.78rem">${esc(p.url)}</td>`,
        `<td>${buildPortalStatusBadge(p)}</td>`,
        `<td>${httpBadge}</td>`,
        `<td class="ping-latency ${latClass(p.latency)}">${p.latency != null ? p.latency + 'ms' : '—'}</td>`,
        `<td class="ping-checked">${p.checked || '—'}</td>`,
        `<td>${buildMiniHist(p.history)}</td>`,
        `<td><button class="btn btn--sm" data-portal-check="${p.id}">check</button></td>`,
      ].join('');
      frag.appendChild(tr);
    });
    tbody.innerHTML = '';
    tbody.appendChild(frag);

    // Apply column visibility
    const portalColumns = [
      { key: 'id', label: '#' },
      { key: 'location', label: 'Location' },
      { key: 'name', label: 'Portal' },
      { key: 'url', label: 'URL' },
      { key: 'status', label: 'Status' },
      { key: 'http', label: 'HTTP' },
      { key: 'responseTime', label: 'Response Time' },
      { key: 'lastChecked', label: 'Last Checked' },
      { key: 'history', label: 'History' },
      { key: 'actions', label: 'Actions' },
    ];
    applyColumnVisibility('portals', 'portal-table', portalColumns);
  }

  function buildPortalStatusBadge(p) {
    if (p.status === 'pending') return '<span class="ping-badge ping-badge--pending">checking</span>';
    if (p.status === 'idle')    return '<span class="ping-badge ping-badge--idle">idle</span>';
    if (p.status === 'up')      return '<span class="ping-badge ping-badge--up">online</span>';
    if (p.ever_up)              return '<span class="ping-badge ping-badge--warn">offline</span>';
    return '<span class="ping-badge ping-badge--down">unreachable</span>';
  }

  // Event delegation for portal per-row check
  document.addEventListener('click', (ev) => {
    const checkBtn = ev.target.closest('[data-portal-check]');
    if (checkBtn) {
      const id = parseInt(checkBtn.dataset.portalCheck);
      fetch(`/api/portals/run/${id}`, { method: 'POST' });
      setTimeout(fetchPortals, 500);
    }
  });

  async function triggerPortalsRun() {
    const btn = portalsTab.el.runBtn;
    btn.disabled = true; btn.textContent = '⏳ Running…';
    await fetch('/api/portals/run', { method: 'POST' });
    portalsTab.el.lastRun.textContent = 'Last run: ' + new Date().toLocaleTimeString();
    if (activeTab === 'portals') portalsTab.lastRunText = new Date().toLocaleTimeString();
    let ticks = 0;
    const t = setInterval(async () => {
      await fetchPortals();
      ticks++;
      const stillPending = portalsTab.portals.some(p => p.status === 'pending');
      if (!stillPending || ticks > 60) {
        clearInterval(t);
        btn.disabled = false; btn.textContent = '▶ Run all';
      }
    }, 500);
  }

  async function portalsUpdateSettings() {
    const auto_enabled  = portalsTab.el.autoChk.checked;
    const auto_interval = parseInt(portalsTab.el.intervalSel.value);
    await fetch('/api/portals/settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ auto_enabled, auto_interval }),
    });
    if (!auto_enabled && activeTab === 'portals') elCountdown.textContent = '—';
    fetchPortals();
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //   Shared helpers
  // ═══════════════════════════════════════════════════════════════════════════

  function setRefreshing(on) {
    elRefreshBtn.disabled = on;
    elRefreshIndicator.classList.toggle('hidden', !on);
  }

  function showError(banner, msgEl, msg) {
    msgEl.textContent = 'API error: ' + msg + '. Showing last known data.';
    banner.classList.remove('hidden');
  }

  function hideError(banner) {
    banner.classList.add('hidden');
  }

  // labelFn (optional) turns a raw value into what the option shows; the option's
  // value stays raw so filtering and saved views keep working.
  function populateSelectFromData(selectEl, values, labelFn) {
    const current = selectEl.value;
    const unique  = [...new Set(values.filter(Boolean))].sort();
    const first   = selectEl.options[0]; // "All …" option
    selectEl.innerHTML = '';
    selectEl.appendChild(first);
    unique.forEach((v) => {
      const opt = document.createElement('option');
      opt.value = v; opt.textContent = labelFn ? labelFn(v) : v;
      selectEl.appendChild(opt);
    });
    if (unique.includes(current)) selectEl.value = current;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //   Reporting
  // ═══════════════════════════════════════════════════════════════════════════

  // Device fields available to any report (built-in or user-created) — used both
  // for the built-in Offline Duration columns and the "New Report" column picker.
  const DEVICE_FIELDS = [
    { key: 'name', label: 'Name' },
    { key: 'serial', label: 'Serial' },
    { key: 'group', label: 'Group' },
    { key: 'enrollmentTime', label: 'Enrolled', kind: 'date' },
    { key: 'lastCheckIn', label: 'Last Check-in', kind: 'date' },
    { key: 'offlineDurationMs', label: 'Offline For', kind: 'duration' },
    { key: 'isDuplicateSerial', label: 'Duplicate?', kind: 'bool' },
    { key: 'isOnline', label: 'Online?', kind: 'bool' },
    { key: 'compliance', label: 'Compliance' },
    { key: 'missingProfiles', label: 'Missing Profiles', kind: 'namelist' },
    { key: 'missingAppPolicies', label: 'Missing App Policies', kind: 'namelist' },
    { key: 'isStale', label: 'Stale', kind: 'bool' },
    { key: 'fetchError', label: 'Fetch Error' },
  ];

  function deviceField(key) {
    return DEVICE_FIELDS.find((f) => f.key === key) || { key, label: key };
  }

  // Columns actually rendered in the Profile & Policy Coverage table
  // (#report-coverage-table). Kept separate from DEVICE_FIELDS because that
  // report never shows the plain device table — see updateReportViewToggle().
  const COVERAGE_COLUMNS = [
    { key: 'name', label: 'Name' },
    { key: 'kind', label: 'Kind' },
    { key: 'scope', label: 'Scope' },
    { key: 'appliedTo', label: 'Applied To' },
    { key: 'expectedOn', label: 'Expected On' },
    { key: 'missing', label: 'Missing' },
    { key: 'pctOfExpected', label: '% of Expected' },
  ];

  // The Columns/Views controls must reflect whichever table is actually
  // visible for the active report, not the report profile's device columns.
  function activeColumnsConfig() {
    return activeReportId === 'device-audit' ? COVERAGE_COLUMNS : reportColumns();
  }

  // Built-in report profiles. User-created reports (loaded from
  // /api/custom-reports) are appended after them — each gets its own profile
  // in the sidebar and its own independent state below.
  const BUILTIN_PROFILES = [
    {
      id: 'offline-duration',
      name: 'Offline Duration',
      builtin: true,
      endpoint: '/api/reports/offline-duration',
      hint: 'Devices currently offline, sorted longest-offline first. Use this to find devices to reclaim or decommission.',
      columns: ['name', 'serial', 'group', 'enrollmentTime', 'lastCheckIn', 'offlineDurationMs', 'isDuplicateSerial'].map(deviceField),
    },
    {
      id: 'device-audit',
      name: 'Profile & Policy Coverage',
      builtin: true,
      endpoint: '/api/reports/device-audit',
      hint: 'How well each profile and app policy is applied across eligible devices, based on real group targeting rules.',
      columns: ['name', 'group', 'lastCheckIn', 'missingProfiles', 'missingAppPolicies', 'isStale', 'fetchError'].map(deviceField),
    },
  ];

  let customReports = [];

  function reportProfiles() {
    return [...BUILTIN_PROFILES, ...customReports.map((r) => ({
      id: `custom-${r.id}`,
      dbId: r.id,
      name: r.name,
      builtin: false,
      endpoint: `/api/custom-reports/${r.id}/data`,
      hint: 'Custom report.',
      columns: (r.config.columns && r.config.columns.length ? r.config.columns : ['name']).map(deviceField),
    }))];
  }

  function findProfile(id) {
    return reportProfiles().find((p) => p.id === id);
  }

  let activeReportId = 'offline-duration';

  // Per-profile state — switching profiles never resets another profile's
  // sort/filter/column/view configuration, since each has its own entry here.
  const reportState = new Map();

  function activeState() {
    if (!reportState.has(activeReportId)) {
      reportState.set(activeReportId, {
        loaded: false,
        devices: [],
        groupGaps: [],
        sortKey: activeReportId === 'offline-duration' ? 'offlineDurationMs' : 'name',
        sortDir: 'desc',
        lastUpdatedText: '',
        minDays: 0,
        hidden: new Set(),
        autoHidden: new Set(), // columns blank on every row right now (e.g. "Duplicate?" with no duplicates)
        touched: new Set(),    // columns the user set by hand — never auto-hidden
        views: [],
        activeId: null,
        coverage: [],
        coverageView: false,
        totalDevices: 0,
      });
    }
    return reportState.get(activeReportId);
  }

  // Saved views/columns are scoped per report profile so they don't leak between report types.
  function reportViewScope() {
    return `report-${activeReportId}`;
  }

  function reportColumns() {
    const profile = findProfile(activeReportId);
    return profile ? profile.columns : [];
  }

  function filterReportDevices(devices) {
    const state = activeState();
    if (activeReportId !== 'offline-duration' || state.minDays <= 0) return devices;
    const minMs = state.minDays * 86400000;
    return devices.filter((d) => d.offlineDurationMs != null && d.offlineDurationMs >= minMs);
  }

  function fmtReportDate(iso) {
    if (!iso) return 'Unknown';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? 'Unknown' : d.toLocaleString();
  }

  function reportCellHtml(col, d) {
    switch (col.kind) {
      case 'date':     return whenHtml(d[col.key]);
      case 'duration':  return esc(d.offlineDurationLabel || '—');
      case 'bool':      return col.key === 'isDuplicateSerial'
        ? (d.isDuplicateSerial ? '<span class="badge badge--compliance-fail">Duplicate</span>' : '')
        : (d[col.key] ? 'Yes' : 'No');
      case 'namelist': {
        const names = d[col.key];
        if (!Array.isArray(names) || !names.length) return '—';
        return names.map((n) => `<span class="badge badge--compliance-fail">${esc(n)}</span>`).join(' ');
      }
      default:          return esc(d[col.key]) || '—';
    }
  }

  function reportCellPlain(col, d) {
    switch (col.kind) {
      case 'date':      return csvDateTime(d[col.key]);
      case 'duration':  return d.offlineDurationLabel || '';
      case 'bool':      return d[col.key] ? 'Yes' : 'No';
      case 'namelist':  return Array.isArray(d[col.key]) ? d[col.key].join('; ') : '';
      default:          return d[col.key] ?? '';
    }
  }

  function sortReportDevices(devices) {
    const { sortKey, sortDir } = activeState();
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...devices].sort((a, b) => {
      const av = a[sortKey];
      const bv = b[sortKey];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
      return String(av).localeCompare(String(bv)) * dir;
    });
  }

  function renderReportTableHead() {
    const head = document.getElementById('report-table-head');
    if (!head) return;
    head.innerHTML = `<tr>${reportColumns().map((col) => `
      <th data-sort-report="${col.key}">${esc(col.label)} <span class="sort-icon">↕</span></th>
    `).join('')}</tr>`;
    head.querySelectorAll('th[data-sort-report]').forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.dataset.sortReport;
        const state = activeState();
        if (state.sortKey === key) {
          state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
        } else {
          state.sortKey = key;
          state.sortDir = 'desc';
        }
        renderReportTable();
      });
    });
  }

  function renderReportTable() {
    const table    = document.getElementById('report-table');
    const body     = document.getElementById('report-table-body');
    const noResult = document.getElementById('report-no-results');
    const rowCount = document.getElementById('report-row-count');
    const state    = activeState();
    const cols     = reportColumns();
    const sorted   = sortReportDevices(filterReportDevices(state.devices));

    if (sorted.length === 0) {
      noResult.classList.remove('hidden');
      table.style.display = 'none';
    } else {
      noResult.classList.add('hidden');
      table.style.display = '';
    }
    rowCount.textContent = state.minDays > 0
      ? `Showing ${sorted.length} of ${state.devices.length} offline devices (offline ${state.minDays}+ day${state.minDays === 1 ? '' : 's'})`
      : `Showing ${sorted.length} device${sorted.length === 1 ? '' : 's'}`;

    body.innerHTML = sorted.map((d) => `
      <tr>${cols.map((col) => `<td>${reportCellHtml(col, d)}</td>`).join('')}</tr>
    `).join('');

    // Hide columns that are blank on every row; they return as soon as one row has a value.
    // (Not for Profile & Policy Coverage, which draws its own table with its own columns.)
    const blank = new Set(sorted.length && activeReportId !== 'device-audit'
      ? cols.filter((col) => sorted.every((d) => reportCellBlank(col, d))).map((col) => col.key)
      : []);
    const same = blank.size === state.autoHidden.size && [...blank].every((k) => state.autoHidden.has(k));
    if (!same) {
      state.autoHidden = blank;
      renderReportColumnsList();
      applyReportColumnVisibility();
    }
  }

  function reportCellBlank(col, d) {
    const html = reportCellHtml(col, d);
    return html === '' || html === '—';
  }

  // A report column is hidden if the user hid it, or if it is blank everywhere
  // and the user hasn't explicitly turned it back on.
  function reportColumnHidden(state, key) {
    return state.hidden.has(key) || (state.autoHidden.has(key) && !state.touched.has(key));
  }

  // Rolls flagged devices up by Group so a systemic gap (e.g. a whole group
  // missing one policy) is visible as one line instead of N separate device rows.
  function renderGroupGaps() {
    const el = document.getElementById('report-group-gaps');
    if (!el) return;
    const gaps = (activeState().groupGaps || []).slice(0, 20);
    if (activeReportId !== 'device-audit' || !gaps.length) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }
    el.classList.remove('hidden');
    el.innerHTML = `
      <div style="font-weight:600;margin-bottom:6px;">Gaps by Group</div>
      <div style="display:flex;flex-direction:column;gap:4px;">
        ${gaps.map((g) => {
          const pct = g.totalInGroup ? Math.round((g.missingCount / g.totalInGroup) * 100) : 0;
          return `<div style="display:flex;align-items:center;gap:8px;">
            <span class="badge badge--compliance-fail">${esc(g.kind)}</span>
            <strong>${esc(g.name)}</strong>
            <span style="color:var(--text-muted,#888);">missing on ${g.missingCount}/${g.totalInGroup} (${pct}%) in <em>${esc(g.group)}</em></span>
          </div>`;
        }).join('')}
      </div>
    `;
  }

  async function fetchReport(id) {
    const profile = findProfile(id);
    if (!profile) return;
    const body = document.getElementById('report-table-body');
    body.innerHTML = `<tr class="table-placeholder"><td colspan="${reportColumns().length}">Loading report&hellip;</td></tr>`;
    try {
      const res  = await fetch(profile.endpoint);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      const state = activeState();
      state.devices = data.devices || [];
      state.groupGaps = data.groupGaps || [];
      state.coverage = data.coverage || [];
      state.totalDevices = data.totalDevices || 0;
      state.loaded  = true;
      state.lastUpdatedText = new Date().toLocaleTimeString();
      renderReportTable();
      renderGroupGaps();
      renderCoverageTable();
      if (activeTab === 'reporting') elLastUpdated.textContent = state.lastUpdatedText;
    } catch (e) {
      body.innerHTML = `<tr class="table-placeholder"><td colspan="${reportColumns().length}">Error: ${esc(e.message)}</td></tr>`;
    }
  }

  function loadReportIfNeeded() {
    if (activeState().loaded) return;
    fetchReport(activeReportId);
  }

  // Profile & Policy Coverage always shows the Coverage view; every other
  // report profile (Offline Duration, custom reports) shows the plain device
  // table. There's no user-facing toggle — it's determined by the profile.
  function updateReportViewToggle() {
    const isDeviceAudit = activeReportId === 'device-audit';
    document.getElementById('report-devices-view').classList.toggle('hidden', isDeviceAudit);
    document.getElementById('report-coverage-view').classList.toggle('hidden', !isDeviceAudit);
    const csvBtn = document.getElementById('report-csv-btn');
    csvBtn.title = isDeviceAudit ? 'Export coverage to CSV' : 'Export to CSV';
    csvBtn.textContent = 'Export CSV';
    if (isDeviceAudit) renderCoverageTable();
  }

  // Coverage rows track their own expand state per report profile so re-renders
  // (e.g. after a refresh) don't collapse whatever the user had open.
  function coverageExpandedSet() {
    const state = activeState();
    if (!state.coverageExpanded) state.coverageExpanded = new Set();
    return state.coverageExpanded;
  }

  // Tracks which out-of-scope group rows have their "has it anyway" device
  // list expanded, keyed separately from coverageExpandedSet() since a
  // profile's excluded-group rows nest inside its own expand state.
  function coverageExcludedExpandedSet() {
    const state = activeState();
    if (!state.coverageExcludedExpanded) state.coverageExcludedExpanded = new Set();
    return state.coverageExcludedExpanded;
  }

  // Tracks which in-scope group rows have their "has it assigned" device
  // list expanded — separate from coverageExcludedExpandedSet() (that one's
  // for out-of-scope group rows).
  function coverageActualExpandedSet() {
    const state = activeState();
    if (!state.coverageActualExpanded) state.coverageActualExpanded = new Set();
    return state.coverageActualExpanded;
  }

  // Renders a device-name list as a wrapping grid of small tags instead of
  // one long comma-separated string — the latter is unreadable once a group
  // has more than a handful of devices.
  function deviceTags(devices) {
    if (!devices || !devices.length) return '—';
    return `<div class="device-tag-list">${devices.map((d) => `<button type="button" class="device-tag" data-device-id="${esc(d.id)}" data-device-name="${esc(d.name)}" title="View device details">${esc(d.name)}</button>`).join('')}</div>`;
  }

  function renderCoverageTable() {
    const body = document.getElementById('report-coverage-table-body');
    const noResult = document.getElementById('report-coverage-no-results');
    const table = document.getElementById('report-coverage-table');
    if (!body) return;
    const coverage = [...(activeState().coverage || [])].sort((a, b) => b.totalMissing - a.totalMissing || (b.globalPct ?? -1) - (a.globalPct ?? -1));
    const expanded = coverageExpandedSet();
    const excludedExpanded = coverageExcludedExpandedSet();
    const actualExpanded = coverageActualExpandedSet();

    if (coverage.length === 0) {
      // This report takes several seconds to build, so say so instead of "none found".
      noResult.textContent = activeState().loaded ? 'No profiles or app policies found.' : 'Loading coverage…';
      noResult.classList.remove('hidden');
      table.style.display = 'none';
      body.innerHTML = '';
      return;
    }
    noResult.classList.add('hidden');
    table.style.display = '';

    body.innerHTML = coverage.map((c) => {
      const key = `${c.kind}||${c.name}`;
      const isOpen = expanded.has(key);
      const missingCell = c.isDriftUntargeted
        ? '<span class="badge badge--compliance-fail">Never targeted</span>'
        : (c.totalMissing > 0
          ? `<span class="badge badge--compliance-fail">${c.totalMissing}</span>`
          : '<span class="badge badge--compliance-ok">0</span>');

      // Groups arrive sorted group-first (see server.js), so consecutive rows
      // sharing a group are shown as one visual block: the group name prints
      // once and each row underneath shows just its distinct model.
      let lastDetailGroup = null;
      const detailRows = c.groups.map((g) => {
        const actKey = `${key}||${g.group}||${g.model}`;
        const actOpen = actualExpanded.has(actKey);
        const actualRow = g.actualCount
          ? `<tr class="coverage-detail-row ${actOpen ? '' : 'hidden'}" data-actual-detail="${esc(actKey)}">
              <td></td>
              <td colspan="6"><strong>Has it assigned:</strong>${deviceTags(g.actualDevices)}</td>
            </tr>`
          : '';
        const showGroup = g.group !== lastDetailGroup;
        lastDetailGroup = g.group;
        return `<tr>
          <td>${g.actualCount ? `<button type="button" class="coverage-expand-btn" data-actual-toggle="${esc(actKey)}" aria-expanded="${actOpen}">${actOpen ? '▾' : '▸'}</button>` : ''}</td>
          <td>${showGroup ? esc(g.group) : ''}</td>
          <td>${esc(g.model)}</td>
          <td>${g.actualCount}/${g.expectedCount || g.actualCount}</td>
          <td>${g.missingCount > 0 ? `<span class="badge badge--compliance-fail">${g.missingCount}</span>` : '0'}</td>
          <td>${deviceTags(g.missingDevices)}</td>
          <td>${deviceTags(g.extraDevices)}</td>
        </tr>
        ${actualRow}`;
      }).join('');

      let lastExcludedGroup = null;
      const excludedRows = (c.excludedGroups || []).map((g) => {
        const exKey = `${key}||${g.group}||${g.model}`;
        const exOpen = excludedExpanded.has(exKey);
        const hasItRow = g.extraCount
          ? `<tr class="coverage-detail-row ${exOpen ? '' : 'hidden'}" data-excluded-detail="${esc(exKey)}">
              <td></td>
              <td colspan="3"><strong>Has it despite being out of scope:</strong>${deviceTags(g.extraDevices)}</td>
            </tr>`
          : '';
        const showGroup = g.group !== lastExcludedGroup;
        lastExcludedGroup = g.group;
        return `<tr>
            <td>${g.extraCount ? `<button type="button" class="coverage-expand-btn" data-excluded-toggle="${esc(exKey)}" aria-expanded="${exOpen}">${exOpen ? '▾' : '▸'}</button>` : ''}</td>
            <td>${showGroup ? esc(g.group) : ''}</td>
            <td>${esc(g.model)}</td>
            <td>${g.count}</td>
            <td>${g.extraCount ? `<span class="badge badge--compliance-fail">${g.extraCount}</span>` : '—'}</td>
          </tr>
          ${hasItRow}`;
      }).join('');
      const excludedNote = c.totalExcluded > 0 || c.excludedGroups.length
        ? `<details class="coverage-note">
            <summary>Out of scope (${c.totalExcluded} across ${c.excludedGroups.length} group${c.excludedGroups.length === 1 ? '' : 's'})</summary>
            <div class="coverage-note-body">
              <table class="printer-table coverage-group-detail">
                <thead><tr><th></th><th>Group</th><th>Model</th><th>Out of Scope</th><th>Has It Anyway</th></tr></thead>
                <tbody>${excludedRows}</tbody>
              </table>
            </div>
          </details>`
        : '';
      const extraNote = c.totalExtra > 0
        ? `<p class="coverage-note-inline">Applied outside expected scope (${c.totalExtra}) — installed on devices MobiControl's targeting rule doesn't currently reach; not counted as a gap.</p>`
        : '';

      return `<tr class="coverage-row" data-coverage-key="${esc(key)}">
        <td><button type="button" class="coverage-expand-btn" data-coverage-toggle="${esc(key)}" aria-expanded="${isOpen}">${isOpen ? '▾' : '▸'}</button></td>
        <td>${esc(c.name)}</td>
        <td>${esc(c.kind)}</td>
        <td><span class="badge badge--platform-other">${esc(c.scope)}</span></td>
        <td>${c.totalActual}/${c.totalExpected} (${esc(c.scope)})</td>
        <td>${c.totalExpected}</td>
        <td>${missingCell}</td>
        <td>${c.globalPct === null ? '—' : `${c.globalPct}%`}</td>
      </tr>
      <tr class="coverage-detail-row ${isOpen ? '' : 'hidden'}" data-coverage-detail="${esc(key)}">
        <td></td>
        <td colspan="7">
          ${excludedNote}
          ${extraNote}
          ${c.groups.length ? `<table class="printer-table coverage-group-detail">
            <thead><tr><th></th><th>Group</th><th>Model</th><th>Has It / Expected</th><th>Missing</th><th>Missing Devices</th><th>Extra (Out of Scope)</th></tr></thead>
            <tbody>${detailRows}</tbody>
          </table>` : '<em>No devices in scope for this item.</em>'}
        </td>
      </tr>`;
    }).join('');

    body.querySelectorAll('[data-actual-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const actKey = btn.dataset.actualToggle;
        if (actualExpanded.has(actKey)) actualExpanded.delete(actKey); else actualExpanded.add(actKey);
        renderCoverageTable();
      });
    });
    body.querySelectorAll('[data-excluded-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const exKey = btn.dataset.excludedToggle;
        if (excludedExpanded.has(exKey)) excludedExpanded.delete(exKey); else excludedExpanded.add(exKey);
        renderCoverageTable();
      });
    });
    body.querySelectorAll('[data-coverage-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.coverageToggle;
        if (expanded.has(key)) expanded.delete(key); else expanded.add(key);
        renderCoverageTable();
      });
    });
    body.querySelectorAll('.device-tag[data-device-id]').forEach((tag) => {
      tag.addEventListener('click', () => openDeviceDetailModal(tag.dataset.deviceId, tag.dataset.deviceName));
    });
  }

  function exportCoverageCsv() {
    const coverage = [...(activeState().coverage || [])].sort((a, b) => b.totalMissing - a.totalMissing || (b.globalPct ?? -1) - (a.globalPct ?? -1));
    const headers = ['Name', 'Kind', 'Scope', 'Group', 'Model', 'Has It', 'Expected Here', 'Missing', 'Missing Devices', 'Extra (Out of Scope)', 'Extra Devices', '% of Expected', 'Config Drift', 'Excluded Count', 'Excluded Devices'];
    const rows = [];
    coverage.forEach((c) => {
      const pct = c.globalPct === null ? '' : c.globalPct;
      const excludedCount = c.totalExcluded || 0;
      const excludedDevices = (c.excludedGroups || []).flatMap((g) => g.devices).map((d) => d.name).join('; ');
      if (!c.groups.length) {
        rows.push([c.name, c.kind, c.scope, '', '', 0, 0, 0, '', 0, '', pct, c.isDriftUntargeted ? 'Yes' : 'No', excludedCount, excludedDevices]);
        return;
      }
      c.groups.forEach((g) => {
        rows.push([c.name, c.kind, c.scope, g.group, g.model, g.actualCount, g.expectedCount, g.missingCount, g.missingDevices.map((d) => d.name).join('; '), g.extraCount || 0, (g.extraDevices || []).map((d) => d.name).join('; '), pct, c.isDriftUntargeted ? 'Yes' : 'No', excludedCount, excludedDevices]);
      });
    });
    downloadCsvData(exportFileName('mobicontrol-coverage', []), headers, rows);
  }

  function renderReportColumnsList() {
    const list = document.getElementById('report-columns-list');
    if (!list) return;
    const state = activeState();
    list.innerHTML = activeColumnsConfig().map((col) => {
      const isHidden = reportColumnHidden(state, col.key);
      return `
        <label class="tab-dropdown-item" style="display:flex;align-items:center;gap:8px;padding:4px 8px;">
          <input type="checkbox" class="col-toggle" data-col="${col.key}" ${!isHidden ? 'checked' : ''} style="cursor:pointer;" />
          <span style="cursor:pointer;flex:1;">${col.label}</span>
        </label>
      `;
    }).join('');
    list.querySelectorAll('.col-toggle').forEach((cb) => {
      cb.addEventListener('change', () => {
        if (cb.checked) state.hidden.delete(cb.dataset.col);
        else state.hidden.add(cb.dataset.col);
        state.touched.add(cb.dataset.col);
        applyReportColumnVisibility();
      });
    });
  }

  function applyReportColumnVisibility() {
    const style = document.getElementById('report-col-visibility');
    if (style) style.remove();
    const state = activeState();
    const isCoverage = activeReportId === 'device-audit';
    const cols = activeColumnsConfig();
    // The coverage table has a leading expand-toggle column that isn't in
    // COVERAGE_COLUMNS, so every column index shifts right by one there.
    // Each expanded row embeds its own <table> (group/excluded breakdown)
    // inside a colspan cell — a plain descendant selector would reach into
    // those nested tables' headers too (same nth-child position, wrong
    // table), hiding a header with no matching data cell hidden underneath.
    // "> thead"/"> tbody" (direct-child) keeps this scoped to the outer
    // table only; .coverage-row further excludes the outer table's own
    // detail/excluded rows, which use a colspan layout, not one cell per column.
    const tableSel  = isCoverage ? '#report-coverage-table' : '#report-table';
    const headSel    = `${tableSel} > thead > tr > th`;
    const bodyRowSel = isCoverage ? `${tableSel} > tbody > tr.coverage-row` : `${tableSel} > tbody > tr`;
    const offset = isCoverage ? 1 : 0;
    const rules = cols
      .map((col, idx) => {
        if (!reportColumnHidden(state, col.key)) return null;
        const n = idx + 1 + offset;
        return `${headSel}:nth-child(${n}), ${bodyRowSel} > td:nth-child(${n}) { display: none; }`;
      })
      .filter(Boolean)
      .join('\n');
    if (!rules) return;
    const newStyle = document.createElement('style');
    newStyle.id = 'report-col-visibility';
    newStyle.textContent = rules;
    document.head.appendChild(newStyle);
  }

  async function loadReportViews() {
    const state = activeState();
    try {
      const res = await fetch(`/api/views/${reportViewScope()}`);
      const data = await res.json();
      state.views = data.views || [];
    } catch (_) {
      state.views = [];
    }
  }

  function applyReportView(view) {
    const minDaysPreset = document.getElementById('report-min-days-preset');
    const minDaysCustom = document.getElementById('report-min-days-custom');
    const state = activeState();

    if (view) {
      state.minDays  = Number(view.config.minDays) || 0;
      state.sortKey  = view.config.sortKey || state.sortKey;
      state.sortDir  = view.config.sortDir || 'desc';
      state.hidden   = new Set(view.config.hiddenCols || []);
      // A saved view's columns are shown exactly as saved, with no auto-hiding.
      state.touched  = new Set(activeColumnsConfig().map((c) => c.key));
      state.activeId = String(view.id);
    } else {
      state.minDays  = 0;
      state.sortKey  = activeReportId === 'offline-duration' ? 'offlineDurationMs' : 'name';
      state.sortDir  = 'desc';
      state.hidden   = new Set();
      state.touched  = new Set();
      state.activeId = null;
    }

    if (minDaysPreset) {
      const presetVal = String(state.minDays);
      const hasOption = [...minDaysPreset.options].some((o) => o.value === presetVal);
      if (hasOption) {
        minDaysPreset.value = presetVal;
        minDaysCustom.classList.add('hidden');
      } else {
        minDaysPreset.value = 'custom';
        minDaysCustom.value = state.minDays;
        minDaysCustom.classList.remove('hidden');
      }
    }

    renderReportColumnsList();
    applyReportColumnVisibility();
    renderReportViewsMenu();
    renderReportTable();
    document.getElementById('report-views-dropdown').classList.add('hidden');
  }

  async function saveReportView() {
    const name = window.prompt('Name this view:');
    if (!name || !name.trim()) return;
    const state = activeState();
    try {
      const res = await fetch(`/api/views/${reportViewScope()}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          config: {
            minDays: state.minDays,
            sortKey: state.sortKey,
            sortDir: state.sortDir,
            hiddenCols: [...state.hidden],
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save');
      await loadReportViews();
      renderReportViewsMenu();
    } catch (e) {
      alert('Could not save view: ' + e.message);
    }
  }

  function renderReportViewsMenu() {
    const list = document.getElementById('report-views-list');
    if (!list) return;
    const state = activeState();

    const activeView = state.views.find((v) => String(v.id) === state.activeId);
    const btn = document.getElementById('report-views-btn');
    if (btn) {
      btn.innerHTML = activeView
        ? `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#10b981;margin-right:4px;vertical-align:middle;"></span>View: ${esc(activeView.name)} <span class="tab-chevron">▾</span>`
        : `Views <span class="tab-chevron">▾</span>`;
    }

    const defaultRow = `
      <button type="button" class="tab-dropdown-item ${state.activeId === null ? 'tab-dropdown-item--active' : ''}" data-report-view-default>
        <span class="tab-dropdown-item-dot"></span>Default (all columns)
      </button>`;

    if (!state.views.length) {
      list.innerHTML = defaultRow + '<div class="tab-dropdown-empty">No saved views yet</div>';
    } else {
      list.innerHTML = defaultRow + state.views.map((v) => `
        <div class="tab-dropdown-view-row">
          <button type="button" class="tab-dropdown-item ${state.activeId === String(v.id) ? 'tab-dropdown-item--active' : ''}" data-report-view-id="${v.id}">
            <span class="tab-dropdown-item-dot"></span>${esc(v.name)}
          </button>
          <button type="button" class="tab-dropdown-view-delete" data-report-view-delete="${v.id}" title="Delete view">✕</button>
        </div>
      `).join('');
    }

    const defaultBtn = list.querySelector('[data-report-view-default]');
    if (defaultBtn) defaultBtn.addEventListener('click', () => applyReportView(null));

    list.querySelectorAll('[data-report-view-id]').forEach((btn2) => {
      btn2.addEventListener('click', () => {
        const view = state.views.find((v) => String(v.id) === btn2.dataset.reportViewId);
        if (view) applyReportView(view);
      });
    });

    list.querySelectorAll('[data-report-view-delete]').forEach((btn2) => {
      btn2.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn2.dataset.reportViewDelete;
        if (state.activeId === String(id)) state.activeId = null;
        try {
          await fetch(`/api/views/${reportViewScope()}/${id}`, { method: 'DELETE' });
          await loadReportViews();
          renderReportViewsMenu();
        } catch (_) {}
      });
    });

    const divider = document.createElement('div');
    divider.className = 'tab-dropdown-divider';
    list.appendChild(divider);

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'tab-dropdown-item';
    saveBtn.textContent = 'Save current view';
    saveBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      saveReportView();
    });
    list.appendChild(saveBtn);
  }

  // ─── Report profile sidebar ────────────────────────────────────────────────

  async function loadCustomReports() {
    try {
      const res  = await fetch('/api/custom-reports');
      const data = await res.json();
      customReports = data.reports || [];
    } catch (_) {
      customReports = [];
    }
  }

  function renderReportProfileList() {
    const list = document.getElementById('report-profile-items');
    if (!list) return;
    list.innerHTML = reportProfiles().map((p) => `
      <div class="report-profile-item ${p.id === activeReportId ? 'report-profile-item--active' : ''}" data-report-profile="${p.id}">
        <span class="report-profile-item-name">${esc(p.name)}</span>
        ${p.builtin ? '' : `<button type="button" class="report-profile-item-delete" data-report-profile-delete="${p.dbId}" title="Delete report">✕</button>`}
      </div>
    `).join('');

    list.querySelectorAll('[data-report-profile]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('[data-report-profile-delete]')) return;
        selectReportProfile(row.dataset.reportProfile);
      });
    });

    list.querySelectorAll('[data-report-profile-delete]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!window.confirm('Delete this report?')) return;
        const dbId = btn.dataset.reportProfileDelete;
        const deletedProfileId = `custom-${dbId}`;
        try {
          await fetch(`/api/custom-reports/${dbId}`, { method: 'DELETE' });
        } catch (_) {}
        reportState.delete(deletedProfileId);
        await loadCustomReports();
        if (activeReportId === deletedProfileId) {
          await selectReportProfile('offline-duration');
        } else {
          renderReportProfileList();
        }
      });
    });
  }

  async function selectReportProfile(id) {
    activeReportId = id;
    const profile = findProfile(id);
    document.getElementById('report-hint').textContent = profile ? profile.hint : '';
    document.getElementById('report-min-days-group').classList.toggle('hidden', id !== 'offline-duration');
    renderReportProfileList();
    renderReportTableHead();
    renderReportColumnsList();
    applyReportColumnVisibility();
    await loadReportViews();
    renderReportViewsMenu();
    updateReportViewToggle();
    loadReportIfNeeded();
    renderReportTable();
    renderGroupGaps();
    renderCoverageTable();

    const minDaysPreset = document.getElementById('report-min-days-preset');
    const minDaysCustom = document.getElementById('report-min-days-custom');
    const presetVal = String(activeState().minDays);
    const hasOption = [...minDaysPreset.options].some((o) => o.value === presetVal);
    if (hasOption) { minDaysPreset.value = presetVal; minDaysCustom.classList.add('hidden'); }
    else { minDaysPreset.value = 'custom'; minDaysCustom.value = activeState().minDays; minDaysCustom.classList.remove('hidden'); }
  }

  // ─── New Report builder modal ──────────────────────────────────────────────

  function renderReportBuilderColumns() {
    const box = document.getElementById('report-builder-columns');
    box.innerHTML = DEVICE_FIELDS.map((f) => `
      <label style="display:flex;align-items:center;gap:6px;font-weight:normal;font-size:0.82rem;">
        <input type="checkbox" class="report-builder-col" value="${f.key}" />
        ${esc(f.label)}
      </label>
    `).join('');
  }

  function addReportBuilderFilterRow() {
    const wrap = document.getElementById('report-builder-filters');
    const row = document.createElement('div');
    row.className = 'report-builder-filter-row';
    row.innerHTML = `
      <select class="filter-select report-builder-filter-field">
        ${DEVICE_FIELDS.map((f) => `<option value="${f.key}">${esc(f.label)}</option>`).join('')}
      </select>
      <select class="filter-select report-builder-filter-op">
        <option value="equals">Equals</option>
        <option value="contains">Contains</option>
        <option value="gt">Greater than</option>
        <option value="lt">Less than</option>
        <option value="isTrue">Is true</option>
        <option value="isFalse">Is false</option>
      </select>
      <input type="text" class="filter-select report-builder-filter-value" placeholder="Value" />
      <button type="button" class="report-profile-item-delete" title="Remove filter">✕</button>
    `;
    row.querySelector('.report-builder-filter-op').addEventListener('change', (e) => {
      const valInput = row.querySelector('.report-builder-filter-value');
      valInput.classList.toggle('hidden', ['isTrue', 'isFalse'].includes(e.target.value));
    });
    row.querySelector('button').addEventListener('click', () => row.remove());
    wrap.appendChild(row);
  }

  function openReportBuilder() {
    document.getElementById('report-builder-name').value = '';
    document.getElementById('report-builder-filters').innerHTML = '';
    renderReportBuilderColumns();
    document.getElementById('report-builder-modal').classList.remove('hidden');
  }

  function closeReportBuilder() {
    document.getElementById('report-builder-modal').classList.add('hidden');
  }

  async function submitReportBuilder() {
    const name = document.getElementById('report-builder-name').value.trim();
    if (!name) { alert('Enter a report name.'); return; }
    const columns = [...document.querySelectorAll('.report-builder-col:checked')].map((cb) => cb.value);
    if (!columns.length) { alert('Select at least one column.'); return; }
    const filters = [...document.querySelectorAll('.report-builder-filter-row')].map((row) => ({
      field: row.querySelector('.report-builder-filter-field').value,
      operator: row.querySelector('.report-builder-filter-op').value,
      value: row.querySelector('.report-builder-filter-value').value,
    }));

    try {
      const res = await fetch('/api/custom-reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, config: { columns, filters } }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save report');
      closeReportBuilder();
      await loadCustomReports();
      await selectReportProfile(`custom-${data.id}`);
    } catch (e) {
      alert('Could not save report: ' + e.message);
    }
  }

  function initReportingTab() {
    const csvBtn        = document.getElementById('report-csv-btn');
    const minDaysPreset = document.getElementById('report-min-days-preset');
    const minDaysCustom = document.getElementById('report-min-days-custom');

    // The scope note explains that Expected/Missing track MobiControl's live
    // targeting rule, not the whole fleet — easy to misread otherwise (see
    // "100% of Expected" on a profile only targeted at a handful of devices).
    // Dismissal persists across reloads via localStorage, same as other
    // per-browser preferences in this app (e.g. TECH_NAME_KEY).
    const SCOPE_NOTE_HIDDEN_KEY = 'coverageScopeNoteHidden';
    const scopeNote = document.getElementById('coverage-scope-note');
    const scopeNoteClose = document.getElementById('coverage-scope-note-close');
    const scopeNoteReopen = document.getElementById('coverage-scope-note-reopen');
    if (scopeNote && scopeNoteClose && scopeNoteReopen) {
      const applyScopeNoteVisibility = (hidden) => {
        scopeNote.classList.toggle('hidden', hidden);
        scopeNoteReopen.classList.toggle('hidden', !hidden);
      };
      applyScopeNoteVisibility(localStorage.getItem(SCOPE_NOTE_HIDDEN_KEY) === 'true');
      scopeNoteClose.addEventListener('click', () => {
        localStorage.setItem(SCOPE_NOTE_HIDDEN_KEY, 'true');
        applyScopeNoteVisibility(true);
      });
      scopeNoteReopen.addEventListener('click', () => {
        localStorage.removeItem(SCOPE_NOTE_HIDDEN_KEY);
        applyScopeNoteVisibility(false);
      });
    }

    const saveViewBtn = document.getElementById('report-save-view-btn');
    if (saveViewBtn) saveViewBtn.addEventListener('click', saveReportView);

    minDaysPreset.addEventListener('change', () => {
      const state = activeState();
      if (minDaysPreset.value === 'custom') {
        minDaysCustom.classList.remove('hidden');
        minDaysCustom.focus();
        state.minDays = Math.max(0, Number(minDaysCustom.value) || 0);
      } else {
        minDaysCustom.classList.add('hidden');
        state.minDays = Number(minDaysPreset.value) || 0;
      }
      renderReportTable();
    });

    minDaysCustom.addEventListener('input', () => {
      activeState().minDays = Math.max(0, Number(minDaysCustom.value) || 0);
      renderReportTable();
    });

    csvBtn.addEventListener('click', () => {
      if (activeReportId === 'device-audit') { exportCoverageCsv(); return; }
      // Exports what is on screen: the filtered rows, in the sort shown, with the columns ticked in Columns.
      const profile = findProfile(activeReportId);
      const state   = activeState();
      const cols    = reportColumns().filter((c) => !reportColumnHidden(state, c.key));
      const sorted  = sortReportDevices(filterReportDevices(state.devices));
      const base    = profile.builtin ? `mobicontrol-${profile.id}` : `mobicontrol-report-${profile.name}`;
      const filters = [activeReportId === 'offline-duration' && state.minDays > 0 ? `${state.minDays}-plus-days` : ''];
      downloadCsvData(exportFileName(base, filters), cols.map((c) => c.label), sorted.map((d) => cols.map((c) => reportCellPlain(c, d))));
    });

    document.getElementById('report-new-btn').addEventListener('click', openReportBuilder);
    document.getElementById('report-builder-cancel').addEventListener('click', closeReportBuilder);
    document.getElementById('report-builder-save').addEventListener('click', submitReportBuilder);
    document.getElementById('report-builder-add-filter').addEventListener('click', addReportBuilderFilterRow);

    loadCustomReports().then(() => selectReportProfile('offline-duration'));
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //   Init
  // ═══════════════════════════════════════════════════════════════════════════

  document.addEventListener('DOMContentLoaded', () => {
    elLastUpdated      = document.getElementById('last-updated');
    elCountdown        = document.getElementById('countdown');
    elRefreshBtn       = document.getElementById('refresh-btn');
    elRefreshIndicator = document.getElementById('refresh-indicator');
    elHeaderSubtitle   = document.getElementById('header-subtitle');

    // Tab buttons
    document.querySelectorAll('.tab-btn[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    initReportingTab();

    // MobiControl grouped dropdown (Devices / Advanced Settings)
    const groupBtn      = document.getElementById('mobicontrol-group-btn');
    const groupDropdown = document.getElementById('mobicontrol-dropdown');

    function closeMcDropdown() {
      groupDropdown.classList.add('hidden');
      groupBtn.setAttribute('aria-expanded', 'false');
    }
    function toggleMcDropdown() {
      const isOpen = !groupDropdown.classList.contains('hidden');
      if (isOpen) closeMcDropdown();
      else {
        groupDropdown.classList.remove('hidden');
        groupBtn.setAttribute('aria-expanded', 'true');
      }
    }

    groupBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleMcDropdown(); });

    groupDropdown.querySelectorAll('.tab-dropdown-item').forEach((item) => {
      item.addEventListener('click', () => {
        switchTab(item.dataset.tab);
        closeMcDropdown();
      });
    });

    document.querySelectorAll('[data-appmgmt-view]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.appmgmtView));
    });
    initDeviceLists();

    document.addEventListener('click', (e) => {
      if (!groupDropdown.classList.contains('hidden') && !groupDropdown.contains(e.target) && e.target !== groupBtn) {
        closeMcDropdown();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeMcDropdown();
    });

    // Global refresh button dispatches to active tab
    elRefreshBtn.addEventListener('click', () => {
      if (activeTab === 'connect')          refreshConnect();
      else if (activeTab === 'mobicontrol') refreshMc();
      else if (activeTab === 'advsettings') fetchMcAdvConfig();
      else if (activeTab === 'mcapps')      clearMcAppsCache().then(fetchMcApps);
      else if (activeTab === 'apppolicies') clearMcAppsCache().then(fetchAppPoliciesList);
      else if (activeTab === 'profiles')    fetchProfilesList();
      else if (activeTab === 'reporting')   fetchReport(activeReportId);
      else if (activeTab === 'ping')        triggerPingRun();
      else if (activeTab === 'portals')     triggerPortalsRun();
      // Forced: re-reads the fleet from SOTI, then the release list and comparison.
      else if (activeTab === 'zebraupdates') loadZebraFleet(true);
    });

    // The header and tab strip stay pinned, so sticky table headers sit just below them.
    const headerEl = document.querySelector('.header');
    const tabStripEl = document.querySelector('.tab-strip');
    const syncStickyOffsets = () => {
      const root = document.documentElement.style;
      root.setProperty('--header-h', headerEl.offsetHeight + 'px');
      root.setProperty('--sticky-top', (headerEl.offsetHeight + tabStripEl.offsetHeight) + 'px');
    };
    syncStickyOffsets();
    if (window.ResizeObserver) new ResizeObserver(syncStickyOffsets).observe(headerEl);
    window.addEventListener('resize', syncStickyOffsets);

    // Setup column dropdowns (connect, mobicontrol, portals, profiles, apppolicies, report only — mcapps uses setupDropdown in initMcApps)
    ['connect', 'mobicontrol', 'portals', 'profiles', 'apppolicies', 'report'].forEach((scope) => {
      const btn = document.getElementById(`${scope}-columns-btn`);
      if (btn) btn.addEventListener('click', (e) => { e.stopPropagation(); toggleColumnDropdown(scope); });
    });

    // Setup views dropdowns
    ['connect', 'mobicontrol', 'portals', 'profiles', 'apppolicies', 'report'].forEach((scope) => {
      const btn = document.getElementById(`${scope}-views-btn`);
      if (btn) btn.addEventListener('click', (e) => { e.stopPropagation(); toggleViewsDropdown(scope); });
    });

    // Close dropdowns when clicking elsewhere
    document.addEventListener('click', (e) => {
      ['connect', 'mobicontrol', 'portals', 'profiles', 'apppolicies', 'report'].forEach((scope) => {
        const dropdown = document.getElementById(`${scope}-columns-dropdown`);
        const btn = document.getElementById(`${scope}-columns-btn`);
        if (dropdown && !dropdown.classList.contains('hidden') && !dropdown.contains(e.target) && e.target !== btn) {
          dropdown.classList.add('hidden');
          btn.setAttribute('aria-expanded', 'false');
        }
      });
      ['connect', 'mobicontrol', 'portals', 'profiles', 'apppolicies', 'report'].forEach((scope) => {
        const dropdown = document.getElementById(`${scope}-views-dropdown`);
        const btn = document.getElementById(`${scope}-views-btn`);
        if (dropdown && !dropdown.classList.contains('hidden') && !dropdown.contains(e.target) && e.target !== btn) {
          dropdown.classList.add('hidden');
          btn.setAttribute('aria-expanded', 'false');
        }
      });
    });

    initConnect();
    initMobiControl();
    initMcAdvConfig();
    initMcApps();
    initMcAppLogsModal();
    initPolicyLogsModal();
    initDeviceCompareModal();
    initConfigViewerModal();
    initDeviceDetailModal();
    initDdExtra();
    initProfilesList();
    initAppPoliciesList();
    initZebraUpdates();
    initPing();
    initPortals();
  });

})();
