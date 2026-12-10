require('dotenv').config();
const express  = require('express');
const path     = require('path');
const Database = require('better-sqlite3');
const { exec } = require('child_process');
const net      = require('net');
const https    = require('https');
const http     = require('http');
const crypto   = require('crypto');
const fs       = require('fs');
const { computePrintActivity, DEFAULT_WINDOW_MS } = require('./lib/print-activity');

const app = express();
const PORT = process.env.PORT || 3000;

const BASE_URL = process.env.SOTI_BASE_URL;
const CLIENT_ID = process.env.SOTI_CLIENT_ID;
const CLIENT_SECRET = process.env.SOTI_CLIENT_SECRET;
const USERNAME = process.env.SOTI_USERNAME;
const PASSWORD = process.env.SOTI_PASSWORD;

// Fixed device-tag catalog for the MobiControl device list. Not user-editable
// yet (no admin panel exists) — add/rename tags here until one exists.
const DEVICE_TAGS = [
  { key: 'needs_repair',  label: 'Needs Repair',   color: '#ef4444' },
  { key: 'under_review',  label: 'Under Review',   color: '#f59e0b' },
  { key: 'loaner',        label: 'Loaner',         color: '#3b82f6' },
  { key: 'spare',         label: 'Spare',          color: '#8b5cf6' },
  { key: 'missing',       label: 'Missing / Lost', color: '#dc2626' },
  { key: 'awaiting_wipe', label: 'Awaiting Wipe',  color: '#64748b' },
  { key: 'retired',       label: 'Retired',        color: '#475569' },
];
const DEVICE_TAG_KEYS = new Set(DEVICE_TAGS.map((t) => t.key));

// ─── SQLite setup ─────────────────────────────────────────────────────────────

const db = new Database(path.join(__dirname, 'history.db'));

db.exec(`
  CREATE TABLE IF NOT EXISTS calibration_events (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id        INTEGER NOT NULL,
    device_name      TEXT    NOT NULL,
    triggered_at     TEXT    NOT NULL,
    void_count_before INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS device_void_state (
    device_id        INTEGER PRIMARY KEY,
    device_name      TEXT    NOT NULL,
    last_void_count  INTEGER NOT NULL,
    updated_at       TEXT    NOT NULL
  );
  CREATE TABLE IF NOT EXISTS reader_host_state (
    addr     TEXT PRIMARY KEY,
    label    TEXT    NOT NULL DEFAULT '',
    status   TEXT    NOT NULL DEFAULT 'idle',
    ever_up  INTEGER NOT NULL DEFAULT 0,
    history  TEXT    NOT NULL DEFAULT '[]',
    latency  INTEGER,
    checked  TEXT
  );
  CREATE TABLE IF NOT EXISTS reader_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS saved_views (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    scope      TEXT    NOT NULL,
    name       TEXT    NOT NULL,
    config     TEXT    NOT NULL,
    created_at TEXT    NOT NULL
  );
  CREATE TABLE IF NOT EXISTS label_activity_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id   INTEGER NOT NULL,
    device_name TEXT    NOT NULL,
    recorded_at TEXT    NOT NULL,
    void_delta  INTEGER NOT NULL DEFAULT 0,
    valid_delta INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS mc_device_notes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id   TEXT    NOT NULL,
    device_name TEXT    NOT NULL DEFAULT '',
    technician  TEXT    NOT NULL,
    note        TEXT    NOT NULL,
    created_at  TEXT    NOT NULL
  );
  CREATE TABLE IF NOT EXISTS custom_reports (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT    NOT NULL,
    config     TEXT    NOT NULL,
    created_at TEXT    NOT NULL
  );
  CREATE TABLE IF NOT EXISTS device_tags (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id   TEXT    NOT NULL,
    device_name TEXT    NOT NULL DEFAULT '',
    tag         TEXT    NOT NULL,
    tagged_by   TEXT    NOT NULL,
    created_at  TEXT    NOT NULL,
    UNIQUE(device_id, tag)
  );
  CREATE INDEX IF NOT EXISTS idx_cal_device ON calibration_events(device_id);
  CREATE INDEX IF NOT EXISTS idx_cal_time   ON calibration_events(triggered_at);
  CREATE INDEX IF NOT EXISTS idx_saved_views_scope ON saved_views(scope);
  CREATE INDEX IF NOT EXISTS idx_activity_device_time ON label_activity_events(device_id, recorded_at);
  CREATE INDEX IF NOT EXISTS idx_mc_notes_device ON mc_device_notes(device_id);
  CREATE INDEX IF NOT EXISTS idx_device_tags_device ON device_tags(device_id);
`);

// Migrate reader_host_state to add cached reader-API columns (firmware survives offline checks)
{
  const existingCols = db.prepare("PRAGMA table_info(reader_host_state)").all().map((c) => c.name);
  const addCol = (name, def) => {
    if (!existingCols.includes(name)) db.exec(`ALTER TABLE reader_host_state ADD COLUMN ${name} ${def}`);
  };
  addCol('firmware',        'TEXT');
  addCol('serial',          'TEXT');
  addCol('model',           'TEXT');
  addCol('antennas_total',  'INTEGER');
  addCol('antennas_active', 'INTEGER');
  addCol('temperature',     'REAL');
  addCol('api_seen_at',     'TEXT');
}

// Migrate device_void_state to track the valid-label counter too (for print-activity deltas)
{
  const cols = db.prepare("PRAGMA table_info(device_void_state)").all().map((c) => c.name);
  if (!cols.includes('last_valid_count')) {
    db.exec('ALTER TABLE device_void_state ADD COLUMN last_valid_count INTEGER');
  }
}

const stmt = {
  getVoidState:       db.prepare('SELECT * FROM device_void_state WHERE device_id = ?'),
  upsertVoidState:    db.prepare(`
    INSERT INTO device_void_state (device_id, device_name, last_void_count, last_valid_count, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(device_id) DO UPDATE SET
      device_name      = excluded.device_name,
      last_void_count  = excluded.last_void_count,
      last_valid_count = excluded.last_valid_count,
      updated_at       = excluded.updated_at
  `),
  insertCalibration:  db.prepare(`
    INSERT INTO calibration_events (device_id, device_name, triggered_at, void_count_before)
    VALUES (?, ?, ?, ?)
  `),
  getCalibrationCount: db.prepare('SELECT COUNT(*) as count FROM calibration_events WHERE device_id = ?'),
  getDeviceHistory:   db.prepare('SELECT * FROM calibration_events WHERE device_id = ? ORDER BY triggered_at DESC LIMIT 100'),
  getAllCalibrations:  db.prepare('SELECT * FROM calibration_events ORDER BY triggered_at DESC LIMIT 200'),
  insertActivity: db.prepare(`
    INSERT INTO label_activity_events (device_id, device_name, recorded_at, void_delta, valid_delta)
    VALUES (?, ?, ?, ?, ?)
  `),
  getLastActivity: db.prepare(`
    SELECT recorded_at, void_delta, valid_delta
    FROM label_activity_events
    WHERE device_id = ?
    ORDER BY recorded_at DESC, id DESC
    LIMIT 1
  `),
  getVoidsInWindow: db.prepare(`
    SELECT COALESCE(SUM(void_delta), 0) AS voids
    FROM label_activity_events
    WHERE device_id = ? AND recorded_at >= ?
  `),
  getLastVoidAt:  db.prepare('SELECT MAX(recorded_at) AS t FROM label_activity_events WHERE device_id = ? AND void_delta > 0'),
  getLastValidAt: db.prepare('SELECT MAX(recorded_at) AS t FROM label_activity_events WHERE device_id = ? AND valid_delta > 0'),
  getLastCalibrationAt: db.prepare('SELECT MAX(triggered_at) AS t FROM calibration_events WHERE device_id = ?'),
  pruneActivity:  db.prepare('DELETE FROM label_activity_events WHERE recorded_at < ?'),
  loadReaderState:    db.prepare('SELECT * FROM reader_host_state'),
  upsertReaderState:  db.prepare(`
    INSERT INTO reader_host_state (
      addr, label, status, ever_up, history, latency, checked,
      firmware, serial, model, antennas_total, antennas_active, temperature, api_seen_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(addr) DO UPDATE SET
      label           = excluded.label,
      status          = excluded.status,
      ever_up         = excluded.ever_up,
      history         = excluded.history,
      latency         = excluded.latency,
      checked         = excluded.checked,
      firmware        = excluded.firmware,
      serial          = excluded.serial,
      model           = excluded.model,
      antennas_total  = excluded.antennas_total,
      antennas_active = excluded.antennas_active,
      temperature     = excluded.temperature,
      api_seen_at     = excluded.api_seen_at
  `),
  getSetting:    db.prepare('SELECT value FROM reader_settings WHERE key = ?'),
  upsertSetting: db.prepare(`
    INSERT INTO reader_settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `),
  getMcDeviceNotes: db.prepare('SELECT * FROM mc_device_notes WHERE device_id = ? ORDER BY created_at DESC'),
  insertMcDeviceNote: db.prepare(`
    INSERT INTO mc_device_notes (device_id, device_name, technician, note, created_at)
    VALUES (?, ?, ?, ?, ?)
  `),
  getAllDeviceTags: db.prepare('SELECT device_id, tag FROM device_tags'),
  getDeviceTags:    db.prepare('SELECT * FROM device_tags WHERE device_id = ? ORDER BY created_at DESC'),
  insertDeviceTag:  db.prepare(`
    INSERT INTO device_tags (device_id, device_name, tag, tagged_by, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(device_id, tag) DO NOTHING
  `),
  deleteDeviceTag:  db.prepare('DELETE FROM device_tags WHERE device_id = ? AND tag = ?'),
};

// Keep 30 days of label activity history
stmt.pruneActivity.run(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString());

// Process one counter sample per device: detect void-counter resets (each
// reset = one completed RFID calibration) and record label activity deltas
// for print-activity detection. Must run exactly once per SOTI fetch.
const recordCounterSample = db.transaction((devices) => {
  const now = new Date().toISOString();
  for (const device of devices) {
    // Treat a non-numeric odometer reading the same as a missing one: skip
    // the device entirely rather than binding NaN (better-sqlite3 turns NaN
    // into NULL, which violates the NOT NULL columns and aborts the poll).
    if (device.voidCount === null || !Number.isFinite(device.voidCount)) continue;

    const prev = stmt.getVoidState.get(device.id);
    const current = device.voidCount;

    if (prev && prev.last_void_count > 0 && current === 0) {
      stmt.insertCalibration.run(device.id, device.name, now, prev.last_void_count);
      console.log(`[calibration] ${device.name}: void count reset ${prev.last_void_count} → 0`);
    }

    if (prev) {
      // Negative deltas are counter resets (calibration), not print activity.
      // Number.isFinite guards catch a NaN void/valid count so no event is
      // recorded for an unparseable sample.
      const voidDelta = Number.isFinite(current) && Number.isFinite(prev.last_void_count)
        ? Math.max(0, current - prev.last_void_count)
        : 0;
      const validDelta = device.validCount !== null && Number.isFinite(device.validCount)
        && prev.last_valid_count !== null && Number.isFinite(prev.last_valid_count)
        ? Math.max(0, device.validCount - prev.last_valid_count)
        : 0;
      if (voidDelta > 0 || validDelta > 0) {
        stmt.insertActivity.run(device.id, device.name, now, voidDelta, validDelta);
      }
    }

    stmt.upsertVoidState.run(device.id, device.name, current, device.validCount, now);
  }
});

// Compute the Print Activity verdict for one device from stored events.
function getPrintActivity(deviceId, hasCounters) {
  if (!hasCounters) return null;
  const nowMs = Date.now();
  const windowStart = new Date(nowMs - DEFAULT_WINDOW_MS).toISOString();
  return computePrintActivity({
    lastEvent:         stmt.getLastActivity.get(deviceId) || null,
    voidsInWindow:     stmt.getVoidsInWindow.get(deviceId, windowStart).voids,
    lastVoidAt:        stmt.getLastVoidAt.get(deviceId).t,
    lastValidAt:       stmt.getLastValidAt.get(deviceId).t,
    lastCalibrationAt: stmt.getLastCalibrationAt.get(deviceId).t,
    now: nowMs,
  });
}

// ─── Auth ─────────────────────────────────────────────────────────────────────

let tokenCache = { accessToken: null, expiresAt: null };

async function fetchToken() {
  const body = new URLSearchParams({
    grant_type: 'password',
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    username: USERNAME,
    password: PASSWORD,
  });

  const res = await fetch(`${BASE_URL}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Token fetch failed (${res.status}): ${text}`);
  }

  const data = await res.json();
  tokenCache.accessToken = data.access_token;
  tokenCache.expiresAt = Date.now() + (data.expires_in - 60) * 1000;
  console.log(`[auth] Token acquired, expires in ${data.expires_in}s`);
  return tokenCache.accessToken;
}

async function getToken() {
  if (tokenCache.accessToken && tokenCache.expiresAt && Date.now() < tokenCache.expiresAt) {
    return tokenCache.accessToken;
  }
  return await fetchToken();
}

// ─── Device processing ────────────────────────────────────────────────────────

function getProp(properties, id) {
  if (!Array.isArray(properties)) return null;
  const prop = properties.find((p) => p.id === id);
  return prop ? prop.value : null;
}

function resolveAlert(properties) {
  const type      = getProp(properties, 'Zebra-Alert#Type');
  const alertId   = getProp(properties, 'Zebra-Alert#Id');
  const timestamp = getProp(properties, 'Zebra-Alert#Timestamp');

  if (!type) return null;

  const isRealAlert =
    type === 'WARNING' ||
    (type === 'ALERT' &&
      alertId &&
      !alertId.endsWith('_CLEAR') &&
      alertId !== 'PQ JOB COMPLETED_SET');

  if (!isRealAlert) return null;
  return { type, id: alertId, timestamp };
}

function extractGroupLabel(deviceGroupPaths) {
  if (!Array.isArray(deviceGroupPaths) || deviceGroupPaths.length === 0) return 'Unknown';
  const p = deviceGroupPaths[0];
  const parts = p.split('/').filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : p;
}

function processDevice(raw) {
  const props   = raw.properties || [];
  const alert   = resolveAlert(props);
  const battery = getProp(props, 'Zebra-Battery#power-percent_full');

  const voidRaw  = getProp(props, 'Zebra-Odometer-RFID#odometer-rfid-void_resettable');
  const validRaw = getProp(props, 'Zebra-Odometer-RFID#odometer-rfid-valid_resettable');

  return {
    id:               raw.id,
    name:             raw.name || '',
    model:            getProp(props, 'base-module#model-id') || raw.deviceTypeName || '',
    group:            extractGroupLabel(raw.deviceGroupPaths),
    groupPath:        (raw.deviceGroupPaths && raw.deviceGroupPaths[0]) || '',
    ip:               raw.activeIpAddress || '',
    status:           raw.connectionStatus === 1 ? 'Online' : 'Offline',
    connectionStatus: raw.connectionStatus,
    lastSeen:         raw.lastSeenTime || null,
    firmware:         getProp(props, 'base-module#version') || '',
    battery:          battery !== null ? battery : null,
    hasAlert:         alert !== null,
    alert:            alert,
    serial:           getProp(props, 'GenericDeviceState#serial-number') || '',
    description:      raw.description || '',
    voidCount:        voidRaw  !== null ? parseInt(voidRaw,  10) : null,
    validCount:       validRaw !== null ? parseInt(validRaw, 10) : null,
  };
}

function sortDevices(devices) {
  return [...devices].sort((a, b) => {
    if (a.connectionStatus !== b.connectionStatus) return a.connectionStatus - b.connectionStatus;
    return a.name.localeCompare(b.name);
  });
}

// SOTI Connect returns at most 100 devices per call and reports the full count
// in the `total-count` response header. Paging is via ?skip=&take= on the query
// string (paging fields in the JSON body are ignored), so walk the pages.
async function fetchDevices() {
  const token = await getToken();
  const take = 100;
  const all = [];
  let skip = 0;

  while (true) {
    const res = await fetch(`${BASE_URL}/api/devices?skip=${skip}&take=${take}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Devices fetch failed (${res.status}): ${text}`);
    }

    const raw  = await res.json();
    const page = Array.isArray(raw) ? raw : [];
    all.push(...page);

    const total = parseInt(res.headers.get('total-count'), 10);
    if (page.length === 0) break;
    if (Number.isFinite(total) ? all.length >= total : page.length < take) break;
    skip += page.length;
  }

  return all;
}

// ─── SOTI Connect poller & cache ──────────────────────────────────────────────
// The server samples SOTI Connect on its own timer so void detection keeps
// working when nobody has the dashboard open. /api/devices serves this cache.

const CONNECT_POLL_MS      = 60 * 1000;
const CONNECT_CACHE_MAX_MS = 10 * 1000;

let connectCache    = { payload: null, fetchedAt: 0 };
let connectInFlight = null;

function refreshConnectDevices() {
  if (connectInFlight) return connectInFlight;
  connectInFlight = (async () => {
    const rawDevices = await fetchDevices();
    const processed  = rawDevices.map(processDevice);
    const sorted     = sortDevices(processed);

    recordCounterSample(sorted);

    const enriched = sorted.map((d) => ({
      ...d,
      calibrationCount: d.voidCount !== null
        ? stmt.getCalibrationCount.get(d.id).count
        : null,
      printActivity: getPrintActivity(d.id, d.voidCount !== null),
    }));

    const online  = enriched.filter((d) => d.connectionStatus === 1).length;
    const offline = enriched.filter((d) => d.connectionStatus !== 1).length;
    const alerts  = enriched.filter((d) => d.hasAlert).length;

    connectCache = {
      payload: {
        summary: { total: enriched.length, online, offline, alerts },
        devices: enriched,
        lastUpdated: new Date().toISOString(),
      },
      fetchedAt: Date.now(),
    };
    return connectCache.payload;
  })().finally(() => { connectInFlight = null; });
  return connectInFlight;
}

setInterval(() => {
  refreshConnectDevices().catch((err) => console.error('[connect-poll]', err.message));
}, CONNECT_POLL_MS);
refreshConnectDevices().catch((err) => console.error('[connect-poll] initial fetch:', err.message));

// ─── MobiControl ──────────────────────────────────────────────────────────────

const MC_BASE_URL      = process.env.MC_BASE_URL;
const MC_CLIENT_ID     = process.env.MC_CLIENT_ID;
const MC_CLIENT_SECRET = process.env.MC_CLIENT_SECRET;
const MC_USERNAME      = process.env.MC_USERNAME;
const MC_PASSWORD      = process.env.MC_PASSWORD;

let mcTokenCache = { accessToken: null, expiresAt: null };

async function fetchMcToken() {
  const body = new URLSearchParams({
    grant_type:    'password',
    client_id:     MC_CLIENT_ID,
    client_secret: MC_CLIENT_SECRET,
    username:      MC_USERNAME,
    password:      MC_PASSWORD,
  });
  const res = await fetch(`${MC_BASE_URL}/MobiControl/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`MC token fetch failed (${res.status}): ${text}`);
  }
  const data = await res.json();
  mcTokenCache.accessToken = data.access_token;
  mcTokenCache.expiresAt = Date.now() + ((data.expires_in || 3600) - 60) * 1000;
  console.log(`[mc-auth] Token acquired, expires in ${data.expires_in}s`);
  return mcTokenCache.accessToken;
}

async function getMcToken() {
  if (mcTokenCache.accessToken && mcTokenCache.expiresAt && Date.now() < mcTokenCache.expiresAt) {
    return mcTokenCache.accessToken;
  }
  return fetchMcToken();
}

function coerce(obj, ...keys) {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  }
  return null;
}

function processMcDevice(raw) {
  const id          = raw.DeviceId || '';
  const name        = raw.DeviceName || raw.PersonalizedName || '';
  const platform    = raw.Family || raw.Platform || '';
  const osVersion   = raw.OSVersion || '';
  // OEMVersion carries the actual device firmware/build string (e.g. Zebra "14-32-12.00-UG-U06-STD-HEL-04");
  // OSVersion is just the Android major version and isn't specific enough to track firmware updates.
  const firmware    = raw.OEMVersion || '';
  const serial      = raw.HardwareSerialNumber || raw.MobileSerialNumber || '';
  const ip          = raw.VpnIp || raw.HostName || '';
  const groupPath   = raw.Path || '';
  const lastCheckIn = raw.LastCheckInTime || null;
  const enrolled    = raw.EnrollmentTime || null;
  const agentVer    = raw.AgentVersion || '';
  const battery     = raw.BatteryStatus ?? null;
  const isOnline    = raw.IsAgentOnline === true;

  // Model: prefer "Manufacturer Model", fall back to either alone. Zebra's
  // manufacturer string is dropped since nearly every scan gun in the fleet
  // is Zebra — repeating "Zebra Technologies" on every row just wastes column
  // width without adding information; the model number alone identifies it.
  const manufacturer = /^zebra technologies$/i.test((raw.Manufacturer || '').trim()) ? '' : raw.Manufacturer;
  const model = [manufacturer, raw.Model].filter(Boolean).join(' ') || '';

  // User: LastLoggedOnUser may be a string, object, or null
  let userName = '';
  if (typeof raw.LastLoggedOnUser === 'string') {
    userName = raw.LastLoggedOnUser;
  } else if (raw.LastLoggedOnUser && typeof raw.LastLoggedOnUser === 'object') {
    userName = raw.LastLoggedOnUser.UserName || raw.LastLoggedOnUser.Email || '';
  }

  // Compliance
  let complianceStr = 'Unknown';
  if (raw.CompliancePolicyStatus) {
    // API returns "Compliant", "NonCompliant", "PendingEvaluation", etc.
    complianceStr = raw.CompliancePolicyStatus === 'NonCompliant' ? 'Non-Compliant' : raw.CompliancePolicyStatus;
  } else if (typeof raw.ComplianceStatus === 'boolean') {
    complianceStr = raw.ComplianceStatus ? 'Compliant' : 'Non-Compliant';
  }

  const groupParts = groupPath ? groupPath.split(/[/\\]/).filter(Boolean) : [];
  const group      = groupParts.length > 0 ? groupParts[groupParts.length - 1] : 'Unknown';

  return {
    id,
    name,
    platform,
    model,
    osVersion,
    firmware,
    serial,
    ip,
    group,
    groupPath,
    lastCheckIn,
    enrolled,
    agentVersion: agentVer,
    userName,
    battery: battery !== null ? Number(battery) : null,
    compliance: complianceStr,
    isOnline,
    status: isOnline ? 'Online' : 'Offline',
  };
}

async function fetchAllMcDevices() {
  const token = await getMcToken();
  const all = [];
  const take = 500;
  let skip = 0;

  while (true) {
    const res = await fetch(
      `${MC_BASE_URL}/MobiControl/api/devices?skip=${skip}&take=${take}`,
      { headers: { Authorization: `Bearer ${token}`, 'Accept-Language': 'en-US' } }
    );
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`MC devices fetch failed (${res.status}): ${text}`);
    }
    const raw  = await res.json();
    const page = Array.isArray(raw) ? raw : (raw.items || raw.devices || raw.data || []);
    all.push(...page);
    if (page.length < take) break;
    skip += take;
  }
  return all;
}

// ─── Ping Dashboard ───────────────────────────────────────────────────────────

let xlsx; // lazy-loaded after npm install

const PING_CHECK_PORTS   = [443, 5084];
const READER_ENDPOINTS   = ['/cloud/version', '/cloud/status', '/api/v1/config/readerConfig', '/api/v1/readerInfo', '/api/v1/status'];

const DEFAULT_PING_HOSTS = [
  { addr: '10.180.1.251', label: 'Inventory Joey #1 (Now 53)' },
  { addr: '10.180.1.252', label: 'Inventory Joey #2 (Now 52)' },
  { addr: '10.180.1.253', label: 'Inventory Joey #3' },
  { addr: '10.180.2.23',  label: 'OF Joey #11' },
  { addr: '10.180.2.1',   label: 'OF Joey #12' },
  { addr: '10.180.2.3',   label: 'OF Joey #14' },
  { addr: '10.180.2.5',   label: 'OF Joey #16' },
  { addr: '10.180.0.200', label: 'OF Joey #17' },
  { addr: '10.180.2.28',  label: 'OF Joey #18' },
  { addr: '10.180.2.7',   label: 'OF Joey #19' },
  { addr: '10.180.2.9',   label: 'OF Joey #20' },
  { addr: '10.180.2.10',  label: 'OF Joey #21' },
  { addr: '10.180.0.174', label: 'OF Joey #22' },
  { addr: '10.180.1.0',   label: 'OF Joey #23' },
  { addr: '10.180.2.12',  label: 'OF Joey #24' },
  { addr: '10.180.2.13',  label: 'OF Joey #25' },
  { addr: '10.180.2.14',  label: 'OF Joey #26' },
  { addr: '10.180.2.15',  label: 'OF Joey #27' },
  { addr: '10.180.2.25',  label: 'OF Joey #28' },
  { addr: '10.180.2.17',  label: 'OF Joey #29' },
  { addr: '10.180.2.18',  label: 'OF Joey #30' },
  { addr: '10.180.2.19',  label: 'OF Joey #31' },
  { addr: '10.180.2.20',  label: 'OF Joey #32' },
  { addr: '10.180.2.21',  label: 'OF Joey #33' },
  { addr: '10.180.2.24',  label: 'OF Joey #34' },
  { addr: '10.180.1.254', label: 'OF Joey #35 (Formally unmarked Joey #1)' },
  { addr: '10.180.2.26',  label: 'OF Joey #40' },
  { addr: '10.180.2.27',  label: 'Facilities RFID Reader' },
];

const pingState = {
  hosts:          DEFAULT_PING_HOSTS.map((h, i) => newPingHost(i + 1, h.addr, h.label)),
  nextId:         DEFAULT_PING_HOSTS.length + 1,
  autoInterval:   5,
  autoEnabled:    true,
  excelPath:      null,
  nextRunAt:      null,
  running:        false,
  autoTimer:      null,
  apiCredentials: { username: 'admin', password: 'change01' },
};

// Restore persisted credentials and reader state from DB
(function restoreReaderSettings() {
  const u = stmt.getSetting.get('api_username');
  const p = stmt.getSetting.get('api_password');
  if (u) pingState.apiCredentials.username = u.value;
  if (p) pingState.apiCredentials.password = p.value;
})();

(function restoreReaderState() {
  const savedRows = stmt.loadReaderState.all();
  const savedMap  = Object.fromEntries(savedRows.map(r => [r.addr, r]));
  for (const h of pingState.hosts) {
    const saved = savedMap[h.addr];
    if (!saved) continue;
    h.status  = saved.status === 'pending' ? 'idle' : saved.status;
    h.ever_up = !!saved.ever_up;
    h.history = JSON.parse(saved.history || '[]');
    h.latency = saved.latency != null ? saved.latency : null;
    h.checked = saved.checked || null;
    h.api     = cachedApiFromRow(saved);
  }
})();

// Rebuild an `api` object from a persisted DB row — used on startup so firmware/serial/etc.
// from the last successful reader-API check survive a server restart.
function cachedApiFromRow(saved) {
  const hasCached = !!(saved.firmware || saved.model || saved.serial || saved.antennas_total != null);
  if (!hasCached) return {};
  return {
    reachable:       false,
    auth_error:      false,
    firmware:        saved.firmware || null,
    serial:          saved.serial || null,
    model:           saved.model || null,
    antennas_total:  saved.antennas_total != null ? saved.antennas_total : null,
    antennas_active: saved.antennas_active != null ? saved.antennas_active : null,
    temperature:     saved.temperature != null ? saved.temperature : null,
    stale:           true,
    lastSeenAt:      saved.api_seen_at || null,
  };
}

// Merge a fresh reader-API result with the previously cached one — keep last-known
// firmware/serial/model/antennas/temperature across offline checks instead of
// blanking them out, but always reflect the current reachable/auth_error state.
function mergeApiResult(prevApi, freshApi) {
  const merged = { ...freshApi };
  const cachedFields = ['firmware', 'serial', 'model', 'antennas_total', 'antennas_active', 'temperature'];
  for (const f of cachedFields) {
    if (merged[f] == null && prevApi && prevApi[f] != null) merged[f] = prevApi[f];
  }
  const hasCached = cachedFields.some((f) => merged[f] != null);
  merged.stale      = !freshApi.reachable && hasCached;
  merged.lastSeenAt = freshApi.reachable ? new Date().toISOString() : ((prevApi && prevApi.lastSeenAt) || null);
  return merged;
}

function pingHost(addr) {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    const cmd   = isWin ? `ping -n 1 -w 3000 ${addr}` : `ping -c 1 -W 3 ${addr}`;
    exec(cmd, { timeout: 6000 }, (err, stdout = '') => {
      if (!stdout && err) return resolve({ up: false, latency: null });
      if (isWin) {
        if (!stdout.toUpperCase().includes('TTL=')) return resolve({ up: false, latency: null });
        const m = stdout.match(/time[=<](\d+)\s*ms/i);
        resolve({ up: true, latency: m ? parseInt(m[1]) : null });
      } else {
        if (err) return resolve({ up: false, latency: null });
        const m = stdout.match(/time[=<]([\d.]+)\s*ms/i);
        resolve({ up: true, latency: m ? Math.round(parseFloat(m[1])) : null });
      }
    });
  });
}

function checkTcpPort(addr, port) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    sock.setTimeout(3000);
    sock.connect(port, addr, () => { sock.destroy(); resolve(true); });
    sock.on('error',   () => { sock.destroy(); resolve(false); });
    sock.on('timeout', () => { sock.destroy(); resolve(false); });
  });
}

async function checkAllPorts(addr) {
  const results = await Promise.all(PING_CHECK_PORTS.map(p => checkTcpPort(addr, p)));
  return Object.fromEntries(PING_CHECK_PORTS.map((p, i) => [String(p), results[i]]));
}

function md5hex(str) { return crypto.createHash('md5').update(str).digest('hex'); }

function buildDigestAuth(method, uri, username, password, wwwAuth) {
  const realm     = wwwAuth.match(/realm="([^"]+)"/)?.[1]    || '';
  const nonce     = wwwAuth.match(/nonce="([^"]+)"/)?.[1]    || '';
  const qop       = wwwAuth.match(/qop="?([^",\s]+)/)?.[1]   || '';
  const opaque    = wwwAuth.match(/opaque="([^"]+)"/)?.[1]   || '';
  const algorithm = wwwAuth.match(/algorithm=([^\s,]+)/i)?.[1] || 'MD5';
  const nc        = '00000001';
  const cnonce    = crypto.randomBytes(8).toString('hex');
  let ha1 = md5hex(`${username}:${realm}:${password}`);
  if (algorithm.toUpperCase() === 'MD5-SESS')
    ha1 = md5hex(`${ha1}:${nonce}:${cnonce}`);
  const ha2  = md5hex(`${method}:${uri}`);
  const resp = qop === 'auth' || qop === 'auth-int'
    ? md5hex(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`)
    : md5hex(`${ha1}:${nonce}:${ha2}`);
  let h = `Digest username="${username}", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${resp}"`;
  if (qop)    h += `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"`;
  if (opaque) h += `, opaque="${opaque}"`;
  return h;
}

function rawHttpGet(url, headers) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http;
    const req = mod.get(url, { rejectUnauthorized: false, headers, timeout: 5000 }, (res) => {
      let body = '';
      res.on('data', d => body += d);
      res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
  });
}

function rawHttpPost(url, body, headers) {
  return new Promise((resolve, reject) => {
    const mod    = url.startsWith('https') ? https : http;
    const u      = new URL(url);
    const opts   = {
      hostname: u.hostname, port: u.port || (url.startsWith('https') ? 443 : 80),
      path: u.pathname + u.search, method: 'POST',
      headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
      rejectUnauthorized: false,
    };
    const req = mod.request(opts, (res) => {
      let data = '';
      res.on('data', d => data += d);
      res.on('end', () => resolve({ status: res.statusCode, body: data, headers: res.headers }));
    });
    req.on('error', reject);
    req.setTimeout(5000, () => { req.destroy(); reject(new Error('timeout')); });
    req.write(body);
    req.end();
  });
}

// Login candidates for Zebra RFID readers (FXR90 / CloudConnect)
const LOGIN_CANDIDATES = [
  // Zebra CloudConnect — GET with HTTP Basic auth header (confirmed working on FXR90)
  { path: '/cloud/localRestLogin', method: 'get',
    authFn: (u, p) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64') },
  // Zebra CloudConnect — form-encoded (most common)
  { path: '/cloud/localRestLogin', method: 'post', ct: 'application/x-www-form-urlencoded',
    bodyFn: (u, p) => `username=${encodeURIComponent(u)}&password=${encodeURIComponent(p)}` },
  // Zebra CloudConnect — JSON variant
  { path: '/cloud/localRestLogin', method: 'post', ct: 'application/json',
    bodyFn: (u, p) => JSON.stringify({ username: u, password: p }) },
  // Zebra CloudConnect — Basic auth header on the POST, empty body
  { path: '/cloud/localRestLogin', method: 'post', ct: 'application/json', bodyFn: () => '',
    authFn: (u, p) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64') },
  // Standard REST login paths — JSON
  { path: '/api/v1/auth/login',  method: 'post', ct: 'application/json', bodyFn: (u, p) => JSON.stringify({ username: u, password: p }) },
  { path: '/api/v1/login',       method: 'post', ct: 'application/json', bodyFn: (u, p) => JSON.stringify({ username: u, password: p }) },
  { path: '/api/v1/user/login',  method: 'post', ct: 'application/json', bodyFn: (u, p) => JSON.stringify({ username: u, password: p }) },
];

async function tryTokenLogin(scheme, addr, username, password) {
  for (const c of LOGIN_CANDIDATES) {
    const url  = `${scheme}://${addr}${c.path}`;
    const hdrs = { Accept: 'application/json' };
    if (c.ct)     hdrs['Content-Type']  = c.ct;
    if (c.authFn) hdrs['Authorization'] = c.authFn(username, password);
    try {
      const r = c.method === 'get'
        ? await rawHttpGet(url, hdrs)
        : await rawHttpPost(url, c.bodyFn(username, password), hdrs);
      if (r.status === 200) {
        try {
          const data = JSON.parse(r.body);
          // Zebra CloudConnect returns { code: 0, message: "<jwt>" } on success
          const token = data.token || data.access_token || data.authToken || data.sessionToken || data.bearerToken
            || (data.code === 0 && typeof data.message === 'string' ? data.message : null);
          if (token) return { type: 'bearer', value: `Bearer ${token}` };
        } catch (_) {}
        const setCookie = r.headers['set-cookie'];
        if (setCookie) {
          const cookieVal = (Array.isArray(setCookie) ? setCookie[0] : setCookie).split(';')[0].trim();
          if (cookieVal) return { type: 'cookie', value: cookieVal };
        }
      }
    } catch (_) {}
  }
  return null;
}

function parseZebraBody(data, out) {
  const cfg  = data.readerConfig || data;
  const info = cfg.readerInfo || cfg.reader || data.readerInfo || {};

  // Merge across endpoints — only overwrite a field when this body actually has it,
  // since /cloud/status and /cloud/version each carry a different subset.
  const firmware = info.firmwareVersion || info.firmware || cfg.firmwareVersion || data.firmwareVersion
    || data.readerApplication || null;
  if (firmware) out.firmware = firmware;

  const serial = info.serialNumber || info.serial || cfg.serialNumber || data.serialNumber || null;
  if (serial) out.serial = serial;

  const model = info.model || info.name || cfg.model || data.model || null;
  if (model) out.model = model;

  const temp = cfg.temperature ?? info.temperature ?? data.temperature;
  if (temp != null) {
    const t = parseFloat(temp);
    if (!Number.isNaN(t)) out.temperature = t;
  }

  // Zebra CloudConnect /cloud/status returns antennas as an object keyed by antenna
  // number (e.g. { "1": "connected", "2": "disconnected" }), not an array.
  const antsRaw = cfg.antennas || cfg.antennaConfigurations || data.antennas;
  if (Array.isArray(antsRaw) && antsRaw.length) {
    out.antennas_total  = antsRaw.length;
    out.antennas_active = antsRaw.filter(a => a.status === 'connected' || a.isEnabled === true || a.enabled === true).length || null;
  } else if (antsRaw && typeof antsRaw === 'object') {
    const values = Object.values(antsRaw);
    if (values.length) {
      out.antennas_total  = values.length;
      out.antennas_active = values.filter(v => v === 'connected').length || null;
    }
  }
}

async function fetchReaderApi(addr) {
  const { username, password } = pingState.apiCredentials;
  const out = {
    reachable: false, auth_error: false,
    firmware: null, serial: null, model: null,
    antennas_total: null, antennas_active: null, temperature: null,
  };
  for (const scheme of ['https', 'http']) {
    // Try token/session login first
    const session = await tryTokenLogin(scheme, addr, username, password);
    let gotData = false;

    // Query every known endpoint and merge — different endpoints carry different
    // fields (e.g. /cloud/version has firmware, /cloud/status has antennas/temp).
    for (const endpoint of READER_ENDPOINTS) {
      const url = `${scheme}://${addr}${endpoint}`;
      // Build request headers based on auth method available
      const headers = { Accept: 'application/json' };
      if (session && session.type === 'bearer') headers['Authorization'] = session.value;
      else if (session && session.type === 'cookie') headers['Cookie'] = session.value;
      else headers['Authorization'] = 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64');

      try {
        let res = await rawHttpGet(url, headers);

        // If token auth failed, fall back to HTTP Basic / Digest
        if (res.status === 401 && session) {
          headers['Authorization'] = 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64');
          delete headers['Cookie'];
          res = await rawHttpGet(url, headers);
        }

        if (res.status === 401) {
          const wwwAuth = res.headers['www-authenticate'] || '';
          if (wwwAuth.toLowerCase().includes('digest')) {
            const dig = buildDigestAuth('GET', endpoint, username, password, wwwAuth);
            res = await rawHttpGet(url, { Authorization: dig, Accept: 'application/json' });
          }
          if (res.status === 401) { out.reachable = true; if (!gotData) out.auth_error = true; continue; }
        }

        if (res.status === 200) {
          out.reachable  = true;
          out.auth_error = false;
          gotData = true;
          try { parseZebraBody(JSON.parse(res.body), out); } catch(_) {}
        }
      } catch(_) { break; }
    }

    if (out.reachable) return out;
  }
  return out;
}

function newPingHost(id, addr, label = '') {
  return {
    id, addr, label,
    status: 'idle', latency: null, checked: null,
    history: [], ever_up: false,
    ports: Object.fromEntries(PING_CHECK_PORTS.map(p => [String(p), null])),
    api: {},
  };
}

async function checkSingleHost(hid) {
  const h = pingState.hosts.find(x => x.id === hid);
  if (!h) return;
  h.status = 'pending';
  const [{ up, latency }, ports] = await Promise.all([pingHost(h.addr), checkAllPorts(h.addr)]);
  const freshApi = ports['443'] ? await fetchReaderApi(h.addr) : { reachable: false };
  const target = pingState.hosts.find(x => x.id === hid);
  if (!target) return;
  target.status  = up ? 'up' : 'down';
  target.latency = latency;
  target.checked = new Date().toLocaleTimeString('en-US', { hour12: false });
  target.history = [...target.history, up ? 'up' : 'down'].slice(-10);
  if (up) target.ever_up = true;
  target.ports   = ports;
  target.api     = mergeApiResult(target.api, freshApi);
  stmt.upsertReaderState.run(
    target.addr, target.label || '', target.status,
    target.ever_up ? 1 : 0, JSON.stringify(target.history),
    target.latency, target.checked,
    target.api.firmware || null, target.api.serial || null, target.api.model || null,
    target.api.antennas_total != null ? target.api.antennas_total : null,
    target.api.antennas_active != null ? target.api.antennas_active : null,
    target.api.temperature != null ? target.api.temperature : null,
    target.api.lastSeenAt || null
  );
}

async function runAllPingHosts() {
  if (pingState.running) return;
  pingState.running = true;
  try {
    await Promise.all(pingState.hosts.map(h => checkSingleHost(h.id)));
    if (pingState.excelPath) await savePingExcel().catch(e => console.error('[ping excel save]', e.message));
  } finally {
    pingState.running = false;
    schedulePingRun();
  }
}

function schedulePingRun() {
  if (pingState.autoTimer) clearTimeout(pingState.autoTimer);
  if (!pingState.autoEnabled) { pingState.nextRunAt = null; return; }
  const ms = pingState.autoInterval * 60 * 1000;
  pingState.nextRunAt = Date.now() + ms;
  pingState.autoTimer = setTimeout(() => runAllPingHosts(), ms);
}

function getXlsx() {
  if (!xlsx) xlsx = require('xlsx');
  return xlsx;
}

function loadPingExcel(filePath) {
  const X   = getXlsx();
  const wb  = X.readFile(filePath);
  const ws  = wb.Sheets[wb.SheetNames[0]];
  const rows = X.utils.sheet_to_json(ws, { header: 1 });
  if (!rows.length) return 0;
  const header = rows[0].map(v => String(v || '').trim().toLowerCase());
  let ipCol = header.findIndex(h => ['ip','address','host','ip address','hostname'].includes(h));
  if (ipCol < 0) ipCol = 0;
  const nameCol = header.findIndex(h => h === 'name');
  let added = 0;
  for (let i = 1; i < rows.length; i++) {
    const addr = String(rows[i][ipCol] || '').trim();
    if (!addr) continue;
    if (pingState.hosts.some(h => h.addr === addr)) continue;
    const label = nameCol >= 0 ? String(rows[i][nameCol] || '').trim() : '';
    pingState.hosts.push(newPingHost(pingState.nextId++, addr, label));
    added++;
  }
  pingState.excelPath = filePath;
  return added;
}

async function savePingExcel() {
  if (!pingState.excelPath || !fs.existsSync(pingState.excelPath)) return;
  const X    = getXlsx();
  const wb   = X.readFile(pingState.excelPath);
  const ws   = wb.Sheets[wb.SheetNames[0]];
  const rows = X.utils.sheet_to_json(ws, { header: 1 });
  if (!rows.length) return;
  const header = rows[0].map(v => String(v || '').trim().toLowerCase());
  let ipCol = header.findIndex(h => ['ip','address','host','ip address','hostname'].includes(h));
  if (ipCol < 0) ipCol = 0;
  let sCol = header.findIndex(h => ['status','ping status'].includes(h));
  let lCol = header.findIndex(h => ['latency','latency (ms)','ms'].includes(h));
  let cCol = header.findIndex(h => ['last checked','checked','timestamp'].includes(h));
  if (sCol < 0) { sCol = rows[0].length; rows[0].push('Status'); }
  if (lCol < 0) { lCol = rows[0].length; rows[0].push('Latency (ms)'); }
  if (cCol < 0) { cCol = rows[0].length; rows[0].push('Last Checked'); }
  const hostMap = Object.fromEntries(pingState.hosts.map(h => [h.addr, h]));
  for (let i = 1; i < rows.length; i++) {
    const addr = String(rows[i][ipCol] || '').trim();
    const h = hostMap[addr];
    if (h) {
      rows[i][sCol] = h.status;
      rows[i][lCol] = h.latency;
      rows[i][cCol] = h.checked || '';
    }
  }
  const newWs = X.utils.aoa_to_sheet(rows);
  wb.Sheets[wb.SheetNames[0]] = newWs;
  X.writeFile(wb, pingState.excelPath);
}

// ─── Express ──────────────────────────────────────────────────────────────────

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/config', (req, res) => {
  res.json({
    simplePrintUrl:    process.env.SIMPLE_PRINT_URL    || '',
    pingDashboardUrl:  process.env.PING_DASHBOARD_URL  || 'http://localhost:5000',
  });
});

app.get('/api/devices', async (req, res) => {
  try {
    if (Date.now() - connectCache.fetchedAt > CONNECT_CACHE_MAX_MS) {
      try {
        await refreshConnectDevices();
      } catch (err) {
        // SOTI unreachable: serve the previous snapshot if we have one.
        if (!connectCache.payload) throw err;
        console.error('[/api/devices] refresh failed, serving cached data:', err.message);
      }
    }
    res.json(connectCache.payload);
  } catch (err) {
    console.error('[/api/devices]', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/history/:deviceId', (req, res) => {
  const deviceId = parseInt(req.params.deviceId, 10);
  if (isNaN(deviceId)) return res.status(400).json({ error: 'invalid deviceId' });
  res.json(stmt.getDeviceHistory.all(deviceId));
});

app.get('/api/calibrations', (req, res) => {
  res.json(stmt.getAllCalibrations.all());
});

app.post('/api/devices/:id/action', async (req, res) => {
  const deviceId = parseInt(req.params.id, 10);
  const { actionId, inputs } = req.body;

  if (!actionId) return res.status(400).json({ error: 'actionId required' });

  try {
    const token = await getToken();
    const response = await fetch(`${BASE_URL}/api/devices/actions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceIds: [deviceId],
        inputAction: { Id: actionId, Inputs: inputs || {} },
      }),
    });

    const text = await response.text();
    if (!response.ok) return res.status(response.status).json({ error: text });
    res.json({ ok: true, result: text ? JSON.parse(text) : null });
  } catch (err) {
    console.error('[/api/devices/:id/action]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Technician-authored troubleshooting notes for a device (e.g. "pulled from
// production for battery review"). Kept local to soti.api since MobiControl
// has no equivalent field, so this is the only record of why a device is out.
app.get('/api/mc/devices/:id/notes', (req, res) => {
  try {
    const notes = stmt.getMcDeviceNotes.all(req.params.id);
    res.json({ notes });
  } catch (err) {
    console.error('[/api/mc/devices/:id/notes GET]', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/mc/devices/:id/notes', (req, res) => {
  const { technician, note, deviceName } = req.body || {};
  if (!technician || !technician.trim()) return res.status(400).json({ error: 'technician is required' });
  if (!note || !note.trim()) return res.status(400).json({ error: 'note is required' });
  try {
    const createdAt = new Date().toISOString();
    stmt.insertMcDeviceNote.run(req.params.id, deviceName || '', technician.trim(), note.trim(), createdAt);
    const notes = stmt.getMcDeviceNotes.all(req.params.id);
    res.json({ notes });
  } catch (err) {
    console.error('[/api/mc/devices/:id/notes POST]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Fixed status tags (Needs Repair, Loaner, etc.) a technician can put on a
// device. No admin panel yet, so the catalog above is the only place to add
// or rename one for now.
app.get('/api/mc/tags', (req, res) => {
  res.json({ tags: DEVICE_TAGS });
});

app.get('/api/mc/devices/:id/tags', (req, res) => {
  try {
    const tags = stmt.getDeviceTags.all(req.params.id);
    res.json({ tags });
  } catch (err) {
    console.error('[/api/mc/devices/:id/tags GET]', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/mc/devices/:id/tags', (req, res) => {
  const { tag, taggedBy, deviceName } = req.body || {};
  if (!tag || !DEVICE_TAG_KEYS.has(tag)) return res.status(400).json({ error: 'Unknown tag' });
  if (!taggedBy || !taggedBy.trim()) return res.status(400).json({ error: 'taggedBy is required' });
  try {
    stmt.insertDeviceTag.run(req.params.id, deviceName || '', tag, taggedBy.trim(), new Date().toISOString());
    const tags = stmt.getDeviceTags.all(req.params.id);
    res.json({ tags });
  } catch (err) {
    console.error('[/api/mc/devices/:id/tags POST]', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/mc/devices/:id/tags/:tag', (req, res) => {
  try {
    stmt.deleteDeviceTag.run(req.params.id, req.params.tag);
    const tags = stmt.getDeviceTags.all(req.params.id);
    res.json({ tags });
  } catch (err) {
    console.error('[/api/mc/devices/:id/tags DELETE]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Full per-device detail (memory/storage, battery, antivirus, enrollment/security
// state, Exchange status, etc.) plus custom attributes — much richer than the
// bulk /devices list, fetched lazily only when a device row is expanded.
app.get('/api/mc/devices/:id/detail', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  try {
    const token = await getMcToken();
    const [detailRes, attrsRes] = await Promise.all([
      fetch(`${MC_BASE_URL}/MobiControl/api/devices/${encodeURIComponent(req.params.id)}`,
        { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } }),
      fetch(`${MC_BASE_URL}/MobiControl/api/devices/${encodeURIComponent(req.params.id)}/customattributes`,
        { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } }),
    ]);
    if (!detailRes.ok) {
      const text = await detailRes.text();
      return res.status(detailRes.status).json({ error: `MC device detail fetch failed (${detailRes.status}): ${text}` });
    }
    const detail = await detailRes.json();
    const customAttributes = attrsRes.ok ? await attrsRes.json() : [];
    res.json({ detail, customAttributes, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/devices/:id/detail]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Extra per-device lists for the device detail view, read straight from
// MobiControl: everything installed on the device (not only what a policy put
// there), its compliance policies and its file sync policies. Read-only.
const MC_DEVICE_EXTRA_KINDS = ['installedApplications', 'compliancePolicies', 'fileSyncPolicies'];
app.get('/api/mc/devices/:id/extra/:kind', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  if (!MC_DEVICE_EXTRA_KINDS.includes(req.params.kind)) {
    return res.status(404).json({ error: `Unknown device list: ${req.params.kind}` });
  }
  try {
    const token = await getMcToken();
    const mcRes = await fetch(
      `${MC_BASE_URL}/MobiControl/api/devices/${encodeURIComponent(req.params.id)}/${req.params.kind}`,
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } });
    const text = await mcRes.text();
    if (!mcRes.ok) return res.status(mcRes.status).json({ error: `MC ${req.params.kind} fetch failed (${mcRes.status}): ${text}` });
    const items = text ? JSON.parse(text) : [];
    res.json({ items: Array.isArray(items) ? items : [], lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/devices/:id/extra/:kind]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// A device's event log for the last N days, newest first, with the count of
// rows per severity. MobiControl refuses the call without at least one severity
// and one log source, so the sources come from the summary. Read-only.
const MC_LOG_SEVERITIES = ['Information', 'Warning', 'Error'];
app.get('/api/mc/devices/:id/logs', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 7, 1), 90);
  const take = Math.min(Math.max(parseInt(req.query.take, 10) || 100, 1), 500);
  const skip = Math.max(parseInt(req.query.skip, 10) || 0, 0);
  const severities = String(req.query.severities || '').split(',').filter((s) => MC_LOG_SEVERITIES.includes(s));
  if (!severities.length) return res.status(400).json({ error: 'Pick at least one severity (Information, Warning, Error).' });
  try {
    const token   = await getMcToken();
    const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' };
    const id      = encodeURIComponent(req.params.id);
    const range   = new URLSearchParams({
      startDate: new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString(),
      endDate:   new Date().toISOString(),
    });

    const sumRes = await fetch(`${MC_BASE_URL}/MobiControl/api/logs/summary/device/${id}?${range}`, { headers });
    if (!sumRes.ok) {
      const text = await sumRes.text();
      return res.status(sumRes.status).json({ error: `MC device log summary fetch failed (${sumRes.status}): ${text}` });
    }
    const summaryRaw = await sumRes.json();
    const summary = (Array.isArray(summaryRaw) ? summaryRaw : [])
      .map((s) => ({ severity: s.EventSeverity, source: s.LogSource, count: s.Count }));
    const sources = [...new Set(summary.map((s) => s.source).filter(Boolean))];
    // Nothing logged in the range: no sources to ask for, so no rows either.
    if (!sources.length) return res.json({ items: [], summary, days, hasMore: false, lastUpdated: new Date().toISOString() });

    const params = new URLSearchParams(range);
    severities.forEach((s) => params.append('logSeverities', s));
    sources.forEach((s) => params.append('logSources', s));
    params.set('order', '-Timestamp');
    params.set('skip', skip);
    params.set('take', take);
    const logRes = await fetch(`${MC_BASE_URL}/MobiControl/api/logs/device/${id}?${params}`, { headers });
    const text = await logRes.text();
    if (!logRes.ok) return res.status(logRes.status).json({ error: `MC device logs fetch failed (${logRes.status}): ${text}` });
    const items = text ? JSON.parse(text) : [];
    res.json({ items, summary, days, hasMore: items.length === take, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/devices/:id/logs]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Scripts that have run on a device (newest first) with the success and
// failure counts. View-only: nothing here sends a script.
app.get('/api/mc/devices/:id/scripts', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  try {
    const token   = await getMcToken();
    const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' };
    const base    = `${MC_BASE_URL}/MobiControl/api/devices/${encodeURIComponent(req.params.id)}/scriptStatus`;
    const [listRes, countRes] = await Promise.all([
      fetch(`${base}?orderBy=CreatedDate&orderByDesc=true&take=100`, { headers }),
      fetch(`${base}/executionStatus`, { headers }),
    ]);
    if (!listRes.ok) {
      const text = await listRes.text();
      return res.status(listRes.status).json({ error: `MC script history fetch failed (${listRes.status}): ${text}` });
    }
    const items  = await listRes.json();
    const counts = countRes.ok ? await countRes.json() : null;
    res.json({
      items: Array.isArray(items) ? items : [],
      counts: counts ? { failed: counts.FailureCount || 0, succeeded: counts.SuccessCount || 0 } : null,
      lastUpdated: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[/api/mc/devices/:id/scripts]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// The script that was sent in one run ("content"), or what it printed ("output").
app.get('/api/mc/devices/:id/scripts/:execId/:what', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  const part = { content: 'scriptContent', output: 'scriptOutput' }[req.params.what];
  if (!part) return res.status(404).json({ error: `Unknown script part: ${req.params.what}` });
  try {
    const token = await getMcToken();
    const mcRes = await fetch(
      `${MC_BASE_URL}/MobiControl/api/devices/${encodeURIComponent(req.params.id)}/scriptStatus/${encodeURIComponent(req.params.execId)}/${part}`,
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } });
    const text = await mcRes.text();
    if (!mcRes.ok) return res.status(mcRes.status).json({ error: `MC ${part} fetch failed (${mcRes.status}): ${text}` });
    let content = '';
    try { content = (JSON.parse(text) || {}).Content || ''; } catch (_) { content = text; }
    res.json({ content });
  } catch (err) {
    console.error('[/api/mc/devices/:id/scripts/:execId/:what]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Bulk profile list — powers the "browse all profiles" view. This is the true
// system-wide catalog (unlike /profiles/digests, which only returns profiles
// whose assignment applies to a specific device group path).
app.get('/api/mc/profiles', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  try {
    const token = await getMcToken();
    const all = [];
    const take = 200;
    let skip = 0;
    while (true) {
      const r = await fetch(
        `${MC_BASE_URL}/MobiControl/api/profiles?skip=${skip}&take=${take}`,
        { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } }
      );
      if (!r.ok) {
        const text = await r.text();
        throw new Error(`MC profiles list fetch failed (${r.status}): ${text}`);
      }
      const raw  = await r.json();
      const page = Array.isArray(raw) ? raw : (raw.items || raw.data || []);
      all.push(...page);
      if (page.length < take) break;
      skip += take;
    }
    all.sort((a, b) => (a.Name || '').localeCompare(b.Name || ''));
    res.json({ profiles: all, total: all.length, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/profiles]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Per-device profile install status — the key diagnostic signal for telling apart
// "MobiControl pushed a bad config" (a payload/package shows a failed Status) vs
// a hardware/manufacturer issue (everything shows Installed/fine).
app.get('/api/mc/devices/:id/profiles', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  try {
    const token = await getMcToken();
    const r = await fetch(
      `${MC_BASE_URL}/MobiControl/api/devices/${encodeURIComponent(req.params.id)}/profiles`,
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } }
    );
    if (!r.ok) {
      const text = await r.text();
      return res.status(r.status).json({ error: `MC device profiles fetch failed (${r.status}): ${text}` });
    }
    const profiles = await r.json();
    res.json({ profiles, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/devices/:id/profiles]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Per-device app policy assignment — mirrors the profiles endpoint above but for
// app policies, used by the device audit report to flag devices with none applied.
app.get('/api/mc/devices/:id/appPolicies', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  try {
    const token = await getMcToken();
    const r = await fetch(
      `${MC_BASE_URL}/MobiControl/api/devices/${encodeURIComponent(req.params.id)}/appPolicies`,
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } }
    );
    if (!r.ok) {
      const text = await r.text();
      return res.status(r.status).json({ error: `MC device app policies fetch failed (${r.status}): ${text}` });
    }
    const appPolicies = await r.json();
    res.json({ appPolicies, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/devices/:id/appPolicies]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Profile payloads (its actual configurations, e.g. Wi-Fi, VPN, restrictions) —
// what the profile *does*, independent of any specific device's install status.
app.get('/api/mc/profiles/:id/payloads', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  try {
    const token = await getMcToken();
    const r = await fetch(
      `${MC_BASE_URL}/MobiControl/api/profiles/${encodeURIComponent(req.params.id)}/payloads`,
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } }
    );
    if (!r.ok) {
      const text = await r.text();
      return res.status(r.status).json({ error: `MC profile payloads fetch failed (${r.status}): ${text}` });
    }
    const payloadInfo = await r.json();
    res.json({ payloadInfo, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/profiles/:id/payloads]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Full profile detail — used when drilling in from a device's profile list to see
// what a profile actually is (not just its per-device install status).
app.get('/api/mc/profiles/:id', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  try {
    const token = await getMcToken();
    const r = await fetch(
      `${MC_BASE_URL}/MobiControl/api/profiles/${encodeURIComponent(req.params.id)}`,
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } }
    );
    if (!r.ok) {
      const text = await r.text();
      return res.status(r.status).json({ error: `MC profile fetch failed (${r.status}): ${text}` });
    }
    const profile = await r.json();
    res.json({ profile, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/profiles/:id]', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/mc/profiles/:id/versions', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  try {
    const token = await getMcToken();
    const r = await fetch(
      `${MC_BASE_URL}/MobiControl/api/profiles/${encodeURIComponent(req.params.id)}/versions`,
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } }
    );
    if (!r.ok) {
      const text = await r.text();
      return res.status(r.status).json({ error: `MC profile versions fetch failed (${r.status}): ${text}` });
    }
    const versions = await r.json();
    res.json({ versions, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/profiles/:id/versions]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Profile event logs — the key diagnostic trail for a failed config push (Error
// severity entries here point directly at what MobiControl did to the device).
app.get('/api/mc/profiles/:id/logs', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  try {
    const token = await getMcToken();
    const r = await fetch(
      `${MC_BASE_URL}/MobiControl/api/profiles/${encodeURIComponent(req.params.id)}/logs?Take=100`,
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } }
    );
    if (!r.ok) {
      const text = await r.text();
      return res.status(r.status).json({ error: `MC profile logs fetch failed (${r.status}): ${text}` });
    }
    const raw  = await r.json();
    const logs = Array.isArray(raw) ? raw : (raw.items || raw.data || []);
    logs.sort((a, b) => new Date(b.Timestamp) - new Date(a.Timestamp));
    res.json({ logs, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/profiles/:id/logs]', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/mc/devices', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  try {
    const raw     = await fetchAllMcDevices();
    const devices = raw.map(processMcDevice);
    devices.sort((a, b) => {
      if (a.isOnline !== b.isOnline) return a.isOnline ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    const tagsByDevice = new Map();
    for (const row of stmt.getAllDeviceTags.all()) {
      if (!tagsByDevice.has(row.device_id)) tagsByDevice.set(row.device_id, []);
      tagsByDevice.get(row.device_id).push(row.tag);
    }
    devices.forEach((d) => { d.tags = tagsByDevice.get(String(d.id)) || []; });
    const online       = devices.filter((d) => d.isOnline).length;
    const offline      = devices.filter((d) => !d.isOnline).length;
    const nonCompliant = devices.filter((d) => d.compliance && d.compliance.toLowerCase().includes('non')).length;
    res.json({
      summary: { total: devices.length, online, offline, nonCompliant },
      devices,
      lastUpdated: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[/api/mc/devices]', err.message);
    res.status(500).json({ error: err.message });
  }
});

function formatDuration(ms) {
  if (ms == null || Number.isNaN(ms) || ms < 0) return 'Unknown';
  const minutes = Math.floor(ms / 60000);
  const days    = Math.floor(minutes / 1440);
  const hours   = Math.floor((minutes % 1440) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  return `${minutes}m`;
}

// Shared device dataset for the Reporting tab — used by the built-in Offline
// Duration report and by all user-created custom reports.
async function getReportableDevices() {
  const raw = await fetchAllMcDevices();
  const now = Date.now();
  const all = raw.map(processMcDevice);

  // Same physical device can end up with two MobiControl records (e.g. re-enrolled
  // after a factory reset) — count serial occurrences across ALL devices (not just
  // offline ones) so a duplicate is flagged even if only one side is offline.
  const serialCounts = new Map();
  all.forEach((d) => {
    if (!d.serial) return;
    serialCounts.set(d.serial, (serialCounts.get(d.serial) || 0) + 1);
  });

  return all.map((d) => {
    const offlineDurationMs = !d.isOnline && d.lastCheckIn ? now - new Date(d.lastCheckIn).getTime() : null;
    return {
      id: d.id,
      name: d.name,
      serial: d.serial,
      group: d.group,
      enrollmentTime: d.enrolled,
      lastCheckIn: d.lastCheckIn,
      isOnline: d.isOnline,
      compliance: d.compliance,
      offlineDurationMs,
      offlineDurationLabel: formatDuration(offlineDurationMs),
      isDuplicateSerial: !!d.serial && serialCounts.get(d.serial) > 1,
    };
  });
}

app.get('/api/reports/offline-duration', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  try {
    const devices = (await getReportableDevices())
      .filter((d) => !d.isOnline)
      .sort((a, b) => (b.offlineDurationMs ?? -1) - (a.offlineDurationMs ?? -1));

    res.json({ devices, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/reports/offline-duration]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Runs a limited number of async jobs concurrently instead of all at once, so a
// device audit over ~200 devices doesn't fire 400 simultaneous MC API calls.
async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function runNext() {
    const i = next++;
    if (i >= items.length) return;
    results[i] = await worker(items[i], i);
    await runNext();
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, runNext));
  return results;
}

// Fetches a profile's or app policy's real targeting rule (which group(s) it should
// apply to, plus any per-device overrides) via the /assignment sub-resource. Same
// shape for both resource kinds, confirmed live against MC_BASE_URL for profiles.
async function fetchAssignmentRule(token, kind, refId, name, family, qualification) {
  const path = kind === 'profile'
    ? `/MobiControl/api/profiles/${encodeURIComponent(refId)}/assignment`
    : `/MobiControl/api/appManagement/policies/${encodeURIComponent(refId)}/assignment`;
  const res = await fetch(`${MC_BASE_URL}${path}`,
    { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } });
  if (!res.ok) return null; // skip items we can't read rather than failing the whole audit
  const asg = await res.json();
  if (!asg) return null; // unassigned/draft items return HTTP 200 with a null body
  return {
    refId,
    name,
    family, // 'AndroidPlus' | 'Apple' — must match device.platform or it's never expected
    qualification, // e.g. 'AppleIOS' vs 'AppleMACUser'/'AppleMACDevice' — Apple covers both iOS and macOS
    targetGroups: (asg.TargetDeviceGroups || []).map((g) => ({ path: g.DeviceGroupPath || '', excluded: !!g.Excluded })),
    targetDevices: (asg.TargetDevices || []).map((d) => ({ deviceId: d.DeviceId, excluded: !!d.Excluded })),
  };
}

// Apple's DeviceFamily lumps iPhones/iPads and Macs together, so a device also
// needs an iOS-vs-macOS bucket (derived from its model string) to compare against
// a profile/policy's DeviceFamilyQualification (AppleIOS vs AppleMACUser/Device).
function appleSubFamily(device) {
  if (device.platform !== 'Apple') return null;
  return /\bmac/i.test(device.model || '') ? 'mac' : 'ios';
}

// Resolves whether a device is actually expected to have a given profile/policy,
// using MobiControl's real targeting semantics: platform must match first (a Mac
// profile can never apply to an Android scanner even if the group path matches);
// then an explicit per-device override (TargetDevices) always wins; otherwise the
// MOST SPECIFIC matching group path (longest prefix of the device's group path)
// decides, since a child group can be excluded from a broader parent assignment.
function isExpected(rule, device) {
  if (rule.family && device.platform && rule.family !== device.platform) return false;
  if (rule.family === 'Apple' && rule.qualification) {
    // Profiles use DeviceFamilyQualification ("AppleMACUser"/"AppleMACDevice"/"AppleIOS");
    // app policies use Kind ("AppleMac"/"AppleIos") — both handled by the same regex test.
    const wantsMac = /mac/i.test(rule.qualification);
    const wantsIos = /ios/i.test(rule.qualification);
    const deviceSub = appleSubFamily(device);
    if (wantsMac && deviceSub !== 'mac') return false;
    if (wantsIos && deviceSub !== 'ios') return false;
  }

  const deviceOverride = rule.targetDevices.find((td) => td.deviceId === device.id);
  if (deviceOverride) return !deviceOverride.excluded;

  const groupPath = device.groupPath || '';
  let best = null;
  for (const g of rule.targetGroups) {
    if (!g.path) continue;
    const matches = groupPath === g.path || groupPath.startsWith(g.path + '\\') || groupPath.startsWith(g.path + '/');
    if (!matches) continue;
    if (!best || g.path.length > best.path.length) best = g;
  }
  return best ? !best.excluded : false;
}

// Human-readable platform scope for a coverage row, so a profile/policy that only
// ever applies to (say) Android devices doesn't read as "missing" on Apple ones —
// it was simply never meant to reach them.
function scopeLabel(rule) {
  if (rule.family === 'AndroidPlus') return 'Android';
  if (rule.family === 'Apple') {
    const wantsMac = /mac/i.test(rule.qualification || '');
    const wantsIos = /ios/i.test(rule.qualification || '');
    if (wantsMac && !wantsIos) return 'Apple (macOS)';
    if (wantsIos && !wantsMac) return 'Apple (iOS)';
    return 'Apple (iOS + macOS)';
  }
  return 'All platforms';
}

// Device audit — compares each device's ACTUAL profiles/app policies against what
// MobiControl's real targeting rules say it SHOULD have (via /assignment), so gaps
// name the specific missing profile/policy instead of a bare yes/no flag. Also
// flags devices offline beyond the staleness threshold.
app.get('/api/reports/device-audit', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  try {
    const staleDays = Number(req.query.staleDays) > 0 ? Number(req.query.staleDays) : 7;
    const staleMs = staleDays * 24 * 60 * 60 * 1000;

    const token = await getMcToken();
    const rawDevices = await fetchAllMcDevices();
    const devices = rawDevices.map(processMcDevice);
    const now = Date.now();
    devices.forEach((d) => {
      d.offlineDurationMs = !d.isOnline && d.lastCheckIn ? now - new Date(d.lastCheckIn).getTime() : null;
      d.offlineDurationLabel = formatDuration(d.offlineDurationMs);
    });

    // Bulk-fetch every profile and app policy, then resolve each one's real
    // targeting rule. This is the "baseline" — small (tens of items), unlike the
    // per-device loop below, so full concurrency is fine.
    const [profilesRaw, androidPolicies, applePolicies] = await Promise.all([
      (async () => {
        const all = [];
        let skip = 0;
        const take = 200;
        while (true) {
          const r = await fetch(`${MC_BASE_URL}/MobiControl/api/profiles?skip=${skip}&take=${take}`,
            { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } });
          if (!r.ok) throw new Error(`MC profiles list fetch failed (${r.status}): ${await r.text()}`);
          const raw = await r.json();
          const page = Array.isArray(raw) ? raw : (raw.items || raw.data || []);
          all.push(...page);
          if (page.length < take) break;
          skip += take;
        }
        return all;
      })(),
      fetchAllAndroidAppPolicies(),
      fetchAllApplePolicies(),
    ]);
    // Tag each policy with the family it was fetched under (the list split is the
    // source of truth for platform — policies have no DeviceFamily field of their own).
    androidPolicies.forEach((p) => { p._family = 'AndroidPlus'; });
    applePolicies.forEach((p) => { p._family = 'Apple'; });
    const policiesRaw = [...androidPolicies, ...applePolicies];

    const [profileRules, policyRules] = await Promise.all([
      runWithConcurrency(profilesRaw, 8, (p) => fetchAssignmentRule(token, 'profile', p.ReferenceId, p.Name, p.DeviceFamily, p.DeviceFamilyQualification)),
      runWithConcurrency(policiesRaw, 8, (p) => fetchAssignmentRule(token, 'policy', p.ReferenceId, p.Name, p._family, p.Kind)),
    ]);
    const validProfileRules = profileRules.filter(Boolean);
    const validPolicyRules = policyRules.filter(Boolean);

    const audited = await runWithConcurrency(devices, 8, async (d) => {
      const [profilesRes, policiesRes] = await Promise.all([
        fetch(`${MC_BASE_URL}/MobiControl/api/devices/${encodeURIComponent(d.id)}/profiles`,
          { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } }),
        fetch(`${MC_BASE_URL}/MobiControl/api/devices/${encodeURIComponent(d.id)}/appPolicies`,
          { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } }),
      ]);

      let actualProfiles = [];
      let actualPolicies = [];
      let fetchError = null;
      if (profilesRes.ok) actualProfiles = await profilesRes.json();
      else fetchError = `profiles ${profilesRes.status}`;
      if (policiesRes.ok) actualPolicies = await policiesRes.json();
      else fetchError = fetchError ? `${fetchError}, appPolicies ${policiesRes.status}` : `appPolicies ${policiesRes.status}`;

      const actualProfileIds = new Set((Array.isArray(actualProfiles) ? actualProfiles : []).map((p) => p.ReferenceId));
      const actualPolicyIds = new Set((Array.isArray(actualPolicies) ? actualPolicies : []).map((p) => p.ReferenceId));

      const missingProfiles = validProfileRules
        .filter((rule) => isExpected(rule, d) && !actualProfileIds.has(rule.refId))
        .map((rule) => rule.name);
      const missingAppPolicies = validPolicyRules
        .filter((rule) => isExpected(rule, d) && !actualPolicyIds.has(rule.refId))
        .map((rule) => rule.name);

      const isStale = !d.isOnline && d.offlineDurationMs !== null && d.offlineDurationMs > staleMs;

      return {
        id: d.id,
        name: d.name,
        group: d.group,
        groupPath: d.groupPath,
        model: d.model,
        isOnline: d.isOnline,
        lastCheckIn: d.lastCheckIn,
        offlineDurationLabel: d.offlineDurationLabel,
        missingProfiles,
        missingAppPolicies,
        isStale,
        fetchError,
        actualProfileIds,
        actualPolicyIds,
      };
    });

    const flagged = audited.filter((d) => d.missingProfiles.length || d.missingAppPolicies.length || d.isStale || d.fetchError);

    // Per-group rollup so patterns (a whole group missing the same item) are
    // visible at a glance instead of only as a flat per-device list.
    const groupGapCounts = new Map(); // "group||kind||name" -> count
    flagged.forEach((d) => {
      d.missingProfiles.forEach((name) => {
        const key = `${d.group}||Profile||${name}`;
        groupGapCounts.set(key, (groupGapCounts.get(key) || 0) + 1);
      });
      d.missingAppPolicies.forEach((name) => {
        const key = `${d.group}||App Policy||${name}`;
        groupGapCounts.set(key, (groupGapCounts.get(key) || 0) + 1);
      });
    });
    const groupTotals = new Map();
    devices.forEach((d) => groupTotals.set(d.group, (groupTotals.get(d.group) || 0) + 1));
    const groupGaps = [...groupGapCounts.entries()]
      .map(([key, count]) => {
        const [group, kind, name] = key.split('||');
        return { group, kind, name, missingCount: count, totalInGroup: groupTotals.get(group) || 0 };
      })
      .sort((a, b) => b.missingCount - a.missingCount);

    // Coverage: for every profile/app policy with a real targeting rule, how many
    // devices ACTUALLY have it vs. how many are expected to, broken down per group
    // down to the device level — so "missing" means a device MobiControl's own
    // targeting rule expects to have it, but doesn't (not just "this group has
    // fewer than that group"). Groups a rule was never meant to reach (e.g. a
    // non-RFID scan gun model excluded from an RFID profile) simply never appear
    // in expectedDevices for that group, so they're correctly absent from gaps.
    // A rule that expects it nowhere and is actually installed nowhere is config
    // drift — defined in MobiControl but never deployed to anything.
    const deviceById = new Map(devices.map((d) => [d.id, d]));
    // Staging devices aren't in production use yet, so they'd skew both the
    // numerator and denominator of coverage math with gaps that aren't real.
    // Matched on the leaf group name (same value shown in the group column),
    // not groupPath, since "Master Electronics - Staging" is itself a leaf
    // group name rather than a full MobiControl tree path.
    const STAGING_GROUP_NAME = 'Master Electronics - Staging';
    const coverageAudited = audited.filter((d) => d.group !== STAGING_GROUP_NAME);
    function buildCoverage(rules, kind, idKey) {
      return rules.map((rule) => {
        // Keyed by group+model, not just group — some rules target specific
        // device models within a physical group (e.g. one scan gun model but
        // not another), so lumping every model together under one group row
        // would hide that split.
        // Keyed by group+model so every device lands in exactly one row: a
        // group+model with at least one expected device is an in-scope row
        // (`groups`), everything else is an out-of-scope row (`excludedGroups`).
        // Previously a group+model with zero expected devices but one stray
        // "has it anyway" device produced a phantom 0/0 row in `groups` AND a
        // separate entry in `excludedGroups` for its other devices — same
        // group, split across two tables.
        const groupMap = new Map(); // "group||model" -> { model, actualDevices, missingDevices, extraDevices, excludedDevices, expectedCount }
        let totalActual = 0; // devices that have it AND are expected to (real coverage numerator)
        let totalExpected = 0;
        let totalExtra = 0; // has it but out of scope for this rule — not a gap, just a surprise install
        let totalExcluded = 0; // out of scope and doesn't have it — not relevant to this rule at all
        coverageAudited.forEach((d) => {
          const model = d.model || 'Unknown';
          const groupKey = `${d.group}||${model}`;
          const has = d[idKey].has(rule.refId);
          const expected = isExpected(rule, deviceById.get(d.id) || d);
          if (expected) totalExpected += 1;
          if (has && expected) totalActual += 1;
          if (has && !expected) totalExtra += 1;
          if (!has && !expected) totalExcluded += 1;
          if (!groupMap.has(groupKey)) groupMap.set(groupKey, { group: d.group, model, actualDevices: [], missingDevices: [], extraDevices: [], excludedDevices: [], expectedCount: 0 });
          const g = groupMap.get(groupKey);
          // { id, name } instead of a bare name so the UI can link each
          // device tag to /api/mc/devices/{id} for a detail popup.
          const deviceRef = { id: d.id, name: d.name };
          if (expected) {
            g.expectedCount += 1;
            if (has) g.actualDevices.push(deviceRef); else g.missingDevices.push(deviceRef);
          } else if (has) {
            g.extraDevices.push(deviceRef);
          } else {
            g.excludedDevices.push(deviceRef);
          }
        });
        const allGroupRows = [...groupMap.values()];
        const groups = allGroupRows
          .filter((g) => g.expectedCount > 0)
          .map((g) => ({
            group: g.group,
            model: g.model,
            actualCount: g.actualDevices.length,
            expectedCount: g.expectedCount,
            missingCount: g.missingDevices.length,
            extraCount: g.extraDevices.length,
            actualDevices: g.actualDevices,
            missingDevices: g.missingDevices,
            extraDevices: g.extraDevices,
          }))
          // Sorted by group first (not worst-missing-first) so the UI can display
          // every model for a group as one contiguous block instead of repeating
          // the group name once per model.
          .sort((a, b) => a.group.localeCompare(b.group) || b.missingCount - a.missingCount || a.model.localeCompare(b.model));
        const excludedGroups = allGroupRows
          .filter((g) => g.expectedCount === 0)
          .map((g) => ({
            group: g.group,
            model: g.model,
            count: g.excludedDevices.length,
            devices: g.excludedDevices,
            extraCount: g.extraDevices.length,
            extraDevices: g.extraDevices,
          }))
          // Same group-first ordering as `groups` above, for the same reason.
          .sort((a, b) => a.group.localeCompare(b.group) || b.count - a.count || a.model.localeCompare(b.model));
        return {
          name: rule.name,
          kind,
          scope: scopeLabel(rule),
          totalActual,
          totalExpected,
          totalExtra,
          totalMissing: groups.reduce((sum, g) => sum + g.missingCount, 0),
          globalPct: totalExpected ? Math.round((totalActual / totalExpected) * 100) : (totalActual || totalExtra ? null : 0),
          groups,
          totalExcluded,
          excludedGroups,
          isDriftUntargeted: totalExpected === 0 && totalActual === 0 && totalExtra === 0,
        };
      });
    }
    const coverage = [
      ...buildCoverage(validProfileRules, 'Profile', 'actualProfileIds'),
      ...buildCoverage(validPolicyRules, 'App Policy', 'actualPolicyIds'),
    ];

    res.json({
      devices: flagged.map(({ actualProfileIds, actualPolicyIds, ...d }) => d),
      groupGaps,
      coverage,
      totalDevices: devices.length,
      flaggedCount: flagged.length,
      staleDays,
      lastUpdated: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[/api/reports/device-audit]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── Custom reports (user-created report profiles) ─────────────────────────

function applyReportFilters(devices, filters) {
  if (!Array.isArray(filters) || !filters.length) return devices;
  return devices.filter((d) => filters.every((f) => {
    const val = d[f.field];
    switch (f.operator) {
      case 'equals':       return String(val ?? '').toLowerCase() === String(f.value ?? '').toLowerCase();
      case 'contains':     return String(val ?? '').toLowerCase().includes(String(f.value ?? '').toLowerCase());
      case 'gt':           return Number(val) > Number(f.value);
      case 'lt':           return Number(val) < Number(f.value);
      case 'isTrue':       return !!val;
      case 'isFalse':      return !val;
      default:             return true;
    }
  }));
}

app.get('/api/custom-reports', (req, res) => {
  const rows = db.prepare('SELECT id, name, config, created_at FROM custom_reports ORDER BY created_at').all();
  res.json({ reports: rows.map((r) => ({ id: r.id, name: r.name, config: JSON.parse(r.config), createdAt: r.created_at })) });
});

app.post('/api/custom-reports', (req, res) => {
  const { name, config } = req.body || {};
  if (!name || !name.trim()) return res.status(400).json({ error: 'name is required' });
  if (!config || typeof config !== 'object') return res.status(400).json({ error: 'config is required' });
  const info = db.prepare('INSERT INTO custom_reports (name, config, created_at) VALUES (?, ?, ?)')
    .run(name.trim(), JSON.stringify(config), new Date().toISOString());
  res.json({ id: info.lastInsertRowid });
});

app.put('/api/custom-reports/:id', (req, res) => {
  const { name, config } = req.body || {};
  if (!name || !name.trim()) return res.status(400).json({ error: 'name is required' });
  if (!config || typeof config !== 'object') return res.status(400).json({ error: 'config is required' });
  db.prepare('UPDATE custom_reports SET name = ?, config = ? WHERE id = ?')
    .run(name.trim(), JSON.stringify(config), req.params.id);
  res.json({ ok: true });
});

app.delete('/api/custom-reports/:id', (req, res) => {
  db.prepare('DELETE FROM custom_reports WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

app.get('/api/custom-reports/:id/data', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  const row = db.prepare('SELECT config FROM custom_reports WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Report not found' });
  try {
    const config  = JSON.parse(row.config);
    const devices = applyReportFilters(await getReportableDevices(), config.filters);
    res.json({ devices, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/custom-reports/:id/data]', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/mc/devicegroups/advanced-config', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  const groupPath = req.query.path;
  if (!groupPath) return res.status(400).json({ error: 'path query param required' });

  try {
    const token = await getMcToken();
    // SOTI docs: path must be double URL-encoded for direct API calls (Swagger UI encodes once itself).
    const encodedPath = encodeURIComponent(encodeURIComponent(groupPath));
    const mcRes = await fetch(`${MC_BASE_URL}/MobiControl/api/devicegroups/${encodedPath}/advancedSettings`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' },
    });
    const text = await mcRes.text();
    if (!mcRes.ok) return res.status(mcRes.status).json({ error: text });
    res.json(text ? JSON.parse(text) : null);
  } catch (err) {
    console.error('[/api/mc/devicegroups/advanced-config]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// MobiControl's bulk enterprise apps endpoint returns one row per uploaded
// version of an app, not deduped — e.g. an app with 7 historical uploads shows
// up 7 times, each with a different ReferenceId. Only the highest version's
// ReferenceId typically has an active policy attached, so clicking an old
// version's row causes "invalid reference" errors on applied-to/logs lookups.
// Dedup by AppPackageId, keeping the highest version, to match how Google Play
// apps are already deduped.
function compareVersions(a, b) {
  const pa = String(a || '0').split('.').map(Number);
  const pb = String(b || '0').split('.').map(Number);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

async function fetchAllMcEnterpriseApps() {
  const token = await getMcToken();
  const all = [];
  const take = 200;
  let skip = 0;

  while (true) {
    const res = await fetch(
      `${MC_BASE_URL}/MobiControl/api/appManagement/android/apps/enterprise?skip=${skip}&take=${take}`,
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } }
    );
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`MC enterprise apps fetch failed (${res.status}): ${text}`);
    }
    const raw  = await res.json();
    const page = Array.isArray(raw) ? raw : (raw.items || raw.data || []);
    all.push(...page);
    if (page.length < take) break;
    skip += take;
  }

  const byPackageId = new Map();
  for (const app of all) {
    if (!app.AppPackageId) continue;
    const existing = byPackageId.get(app.AppPackageId);
    if (!existing || compareVersions(app.AppVersion, existing.AppVersion) > 0) {
      byPackageId.set(app.AppPackageId, app);
    }
  }
  return [...byPackageId.values()];
}

app.get('/api/mc/apps/enterprise', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  try {
    const apps = await fetchAllMcEnterpriseApps();
    apps.sort((a, b) => (a.AppName || '').localeCompare(b.AppName || ''));
    res.json({ apps, total: apps.length, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/apps/enterprise]', err.message);
    res.status(500).json({ error: err.message });
  }
});

async function fetchAllMcIosEnterpriseApps() {
  const token = await getMcToken();
  const res = await fetch(
    `${MC_BASE_URL}/MobiControl/api/appManagement/apple/iOS/apps/enterprise`,
    { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } }
  );
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`MC iOS enterprise apps fetch failed (${res.status}): ${text}`);
  }
  const raw = await res.json();
  const apps = Array.isArray(raw) ? raw : (raw.items || raw.data || []);
  // Normalize iOS field names (Name/ApplicationIdOrUrl/IconUrl/ApplicationOrigin)
  // to match the Android enterprise app shape (AppName/AppPackageId/AppIconUrl/
  // AppOriginType) so downstream sorting/rendering doesn't need to special-case platform.
  return apps.map(a => ({
    ...a,
    AppName: a.Name,
    AppPackageId: a.ApplicationIdOrUrl,
    AppIconUrl: a.IconUrl,
    AppOriginType: a.ApplicationOrigin,
  }));
}

app.get('/api/mc/apps/ios-enterprise', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  try {
    const apps = await fetchAllMcIosEnterpriseApps();
    apps.sort((a, b) => (a.AppName || '').localeCompare(b.AppName || ''));
    res.json({ apps, total: apps.length, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/apps/ios-enterprise]', err.message);
    res.status(500).json({ error: err.message });
  }
});

async function fetchAllMcMacEnterpriseApps() {
  const token = await getMcToken();
  const res = await fetch(
    `${MC_BASE_URL}/MobiControl/api/appManagement/apple/macOS/apps/enterprise`,
    { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } }
  );
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`MC macOS enterprise apps fetch failed (${res.status}): ${text}`);
  }
  const raw = await res.json();
  const apps = Array.isArray(raw) ? raw : (raw.items || raw.data || []);
  // Normalize macOS field names (Name/ApplicationIdOrUrl/IconUrl/ApplicationOrigin)
  // to match the Android enterprise app shape, same as the iOS enterprise normalization above.
  return apps.map(a => ({
    ...a,
    AppName: a.Name,
    AppPackageId: a.ApplicationIdOrUrl,
    AppIconUrl: a.IconUrl,
    AppOriginType: a.ApplicationOrigin,
  }));
}

app.get('/api/mc/apps/macos-enterprise', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  try {
    const apps = await fetchAllMcMacEnterpriseApps();
    apps.sort((a, b) => (a.AppName || '').localeCompare(b.AppName || ''));
    res.json({ apps, total: apps.length, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/apps/macos-enterprise]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Proxies the raw icon image bytes for a macOS enterprise app icon.
app.get('/api/mc/apps/macos-enterprise/:referenceId/icon', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).end();
  }
  try {
    const token = await getMcToken();
    const mcRes = await fetch(
      `${MC_BASE_URL}/MobiControl/api/appManagement/apple/common/apps/${encodeURIComponent(req.params.referenceId)}/icon?applicationKind=MacEnterprise`,
      { headers: { Authorization: `Bearer ${token}`, 'Accept-Language': 'en-US' } }
    );
    if (!mcRes.ok) return res.status(mcRes.status).end();
    const buf = Buffer.from(await mcRes.arrayBuffer());
    res.set('Content-Type', mcRes.headers.get('content-type') || 'image/png');
    res.set('Cache-Control', 'public, max-age=86400');
    res.send(buf);
  } catch (err) {
    console.error('[/api/mc/apps/macos-enterprise/:referenceId/icon]', err.message);
    res.status(500).end();
  }
});

// Proxies the raw icon image bytes for an iOS enterprise app icon, mirroring the
// Android enterprise icon proxy so the bearer token never has to reach the browser.
app.get('/api/mc/apps/ios-enterprise/:referenceId/icon', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).end();
  }
  try {
    const token = await getMcToken();
    const mcRes = await fetch(
      `${MC_BASE_URL}/MobiControl/api/appManagement/apple/common/apps/${encodeURIComponent(req.params.referenceId)}/icon?applicationKind=IosEnterprise`,
      { headers: { Authorization: `Bearer ${token}`, 'Accept-Language': 'en-US' } }
    );
    if (!mcRes.ok) return res.status(mcRes.status).end();
    const buf = Buffer.from(await mcRes.arrayBuffer());
    res.set('Content-Type', mcRes.headers.get('content-type') || 'image/png');
    res.set('Cache-Control', 'public, max-age=86400');
    res.send(buf);
  } catch (err) {
    console.error('[/api/mc/apps/ios-enterprise/:referenceId/icon]', err.message);
    res.status(500).end();
  }
});

// Apple App Store apps aren't listed anywhere globally either — only per Apple
// (iOS) app management policy — so this mirrors fetchAllMcPlayStoreApps: walk
// every "Apple" family policy's app list and dedup by StrongId (the app's
// bundle identifier), normalizing fields to match the Android enterprise shape.
function fetchAllApplePolicies() {
  return mcAppsCached('policies:apple', fetchAllApplePoliciesLive);
}

async function fetchAllApplePoliciesLive() {
  const token = await getMcToken();
  const all = [];
  const take = 200;
  let skip = 0;

  while (true) {
    const res = await fetch(
      `${MC_BASE_URL}/MobiControl/api/appManagement/policies?families=Apple&skip=${skip}&take=${take}`,
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } }
    );
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`MC Apple app policies fetch failed (${res.status}): ${text}`);
    }
    const raw  = await res.json();
    const page = Array.isArray(raw) ? raw : (raw.items || raw.data || []);
    all.push(...page);
    if (page.length < take) break;
    skip += take;
  }
  return all;
}

// Apple policies are split by Kind: AppleIOS policies only answer on the
// apple/iOS/... endpoint and AppleMac policies only on apple/macOS/... (the other
// one returns 403). Returns the parsed app list, or null if it can't be read.
// When kind is unknown (e.g. a bare policy id), try iOS first, then macOS.
function fetchApplePolicyApps(token, referenceId, kind) {
  const families = kind === 'AppleMac' ? ['macOS'] : kind === 'AppleIOS' ? ['iOS'] : ['iOS', 'macOS'];
  return mcAppsCached(`apple-apps:${referenceId}:${families.join('+')}`, async () => {
    for (const fam of families) {
      const raw = await mcGetJsonOrNull(`/appManagement/apple/${fam}/policies/${encodeURIComponent(referenceId)}/apps`, token);
      if (raw) return raw;
    }
    return null;
  });
}

async function fetchAllMcAppleStoreApps() {
  const token = await getMcToken();
  const policies = await fetchAllApplePolicies();
  const byBundleId = new Map();

  for (const policy of policies) {
    const raw = await fetchApplePolicyApps(token, policy.ReferenceId, policy.Kind);
    if (!raw) continue; // skip policies we can't read rather than failing the whole catalog
    const list = raw.AppleStoreApplications || [];
    list.forEach((entry) => {
      const meta = entry.ApplicationMetadata;
      if (!meta || !meta.StrongId || byBundleId.has(meta.StrongId)) return;
      byBundleId.set(meta.StrongId, {
        AppName: meta.Name,
        AppVersion: meta.Version,
        AppAuthor: meta.Seller,
        AppPackageId: meta.StrongId,
        AppOriginType: 'AppleAppStore',
        ReferenceId: meta.ReferenceId,
        _appleIconReferenceId: meta.ReferenceId,
      });
    });
  }
  return [...byBundleId.values()];
}

// Same active-status concept as the Android/Google Play lookups below, but for
// Apple (iOS) family policies. One per-policy call returns both AppleStoreApplications
// and EnterpriseApplications, so this covers both apple-appstore and ios-enterprise apps.
app.get('/api/mc/apps/apple/active-status', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  try {
    const token = await getMcToken();
    const policies = await fetchAllApplePolicies();
    const candidates = policies.filter((p) => (p.Apps || 0) > 0);
    const statuses = {}; // appId -> { active, policies: [{referenceId, name, status}] }

    const recordEntry = (appId, policy) => {
      if (!appId) return;
      if (!statuses[appId]) statuses[appId] = { active: false, policies: [] };
      statuses[appId].policies.push({ referenceId: policy.ReferenceId, name: policy.Name, status: policy.Status });
      if (policy.Status === 'Assigned') statuses[appId].active = true;
    };

    for (const policy of candidates) {
      const raw = await fetchApplePolicyApps(token, policy.ReferenceId, policy.Kind);
      if (!raw) continue; // skip policies we can't read rather than failing the whole lookup

      (raw.AppleStoreApplications || []).forEach((entry) => {
        const meta = entry.ApplicationMetadata;
        recordEntry(meta && meta.ReferenceId, policy);
      });
      (raw.EnterpriseApplications || []).forEach((entry) => {
        recordEntry(entry.ReferenceId || (entry.ApplicationMetadata && entry.ApplicationMetadata.ReferenceId), policy);
      });
    }

    res.json({ statuses, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/apps/apple/active-status]', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/mc/apps/apple-appstore', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  try {
    const apps = await fetchAllMcAppleStoreApps();
    apps.sort((a, b) => (a.AppName || '').localeCompare(b.AppName || ''));
    res.json({ apps, total: apps.length, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/apps/apple-appstore]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Proxies the raw icon image bytes for an Apple App Store app icon, mirroring the
// enterprise icon proxy so the bearer token never has to reach the browser.
app.get('/api/mc/apps/apple/:referenceId/icon', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).end();
  }
  try {
    const token = await getMcToken();
    const mcRes = await fetch(
      `${MC_BASE_URL}/MobiControl/api/appManagement/apple/common/apps/${encodeURIComponent(req.params.referenceId)}/icon?applicationKind=AppleStore`,
      { headers: { Authorization: `Bearer ${token}`, 'Accept-Language': 'en-US' } }
    );
    if (!mcRes.ok) return res.status(mcRes.status).end();
    const buf = Buffer.from(await mcRes.arrayBuffer());
    res.set('Content-Type', mcRes.headers.get('content-type') || 'image/png');
    res.set('Cache-Control', 'public, max-age=86400');
    res.send(buf);
  } catch (err) {
    console.error('[/api/mc/apps/apple/:referenceId/icon]', err.message);
    res.status(500).end();
  }
});

// Google Play Store apps aren't listed anywhere globally — only per Android app
// management policy — so this walks every policy's Play Store app list and dedups
// by AppPackageId, keeping the first (richest) copy of each and merging which
// policies reference it (used for the active-status/applied-to lookups below).
async function fetchAllMcPlayStoreApps() {
  const token = await getMcToken();
  const policies = await fetchAllAndroidAppPolicies();
  const byPackageId = new Map();

  for (const policy of policies) {
    const raw = await fetchAndroidPolicyApps(token, policy.ReferenceId, 'googlePlayStore');
    if (!raw) continue; // skip policies we can't read rather than failing the whole catalog
    const list = Array.isArray(raw) ? raw : (raw.items || raw.data || []);
    list.forEach((a) => {
      if (!a.AppPackageId) return;
      if (!byPackageId.has(a.AppPackageId)) byPackageId.set(a.AppPackageId, a);
    });
  }
  return [...byPackageId.values()];
}

// Joins AppPermissions (PermissionId + Allow/Deny state) with AvailableAppPermissions
// (Name/Description, keyed by ExternalPermissionId) so each per-policy config can
// show human-readable permission names alongside their per-policy Allow/Deny state.
function mergeAppPermissions(item) {
  const available = item.AvailableAppPermissions || [];
  const states     = item.AppPermissions || [];
  return states.map((s) => {
    const info = available.find((a) => a.ExternalPermissionId === s.PermissionId);
    return {
      name: (info && info.Name) || s.PermissionId,
      description: info && info.Description,
      state: s.AppPermissionState,
    };
  });
}

// Android Enterprise apps can also be configured differently per policy — same
// concept as the Google Play per-policy configs endpoint above.
app.get('/api/mc/apps/enterprise/:appId/configs', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  const appId = req.params.appId;

  try {
    const token = await getMcToken();
    const policies = await fetchAllAndroidAppPolicies();
    const configs = [];

    for (const policy of policies) {
      const raw = await fetchAndroidPolicyApps(token, policy.ReferenceId, 'enterprise');
      if (!raw) continue;
      const list = Array.isArray(raw) ? raw : (raw.items || raw.data || []);
      const match = list.find((a) => a.ReferenceId === appId || a.AppPackageId === appId);
      if (!match) continue;

      configs.push({
        policyReferenceId: policy.ReferenceId,
        policyName: policy.Name,
        policyStatus: policy.Status,
        appConfiguration: match.AppConfiguration || null,
        appConfigurationSchema: match.AppConfigurationSchema || null,
        permissions: mergeAppPermissions(match),
      });
    }

    res.json({ configs, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/apps/enterprise/:appId/configs]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Apple (iOS enterprise + App Store) applied-to lookup — mirrors the Android
// enterprise/Google Play versions above, but walks Apple-family policies instead.
app.get('/api/mc/apps/apple/:appId/applied-to', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  const appId = req.params.appId;

  try {
    const token = await getMcToken();
    const policies = await fetchAllApplePolicies();

    const matchedPolicies = [];
    for (const policy of policies) {
      const raw = await fetchApplePolicyApps(token, policy.ReferenceId, policy.Kind);
      if (!raw) continue;
      const storeMatch = (raw.AppleStoreApplications || []).some((entry) =>
        entry.ApplicationMetadata && entry.ApplicationMetadata.ReferenceId === appId);
      const entMatch = (raw.EnterpriseApplications || []).some((entry) =>
        entry.ReferenceId === appId || (entry.ApplicationMetadata && entry.ApplicationMetadata.ReferenceId === appId));
      if (storeMatch || entMatch) matchedPolicies.push(policy);
    }

    const groupsMap = new Map();
    const devices = [];
    for (const policy of matchedPolicies) {
      const asg = await fetchPolicyAssignment(token, policy.ReferenceId);
      if (!asg) continue;

      (asg.TargetDeviceGroups || []).forEach((g) => {
        if (!g.DeviceGroupPath) return;
        // Keyed by path+policy (not just path) — multiple policies can legitimately
        // target the same group path, and each one needs its own visible entry rather
        // than silently overwriting/hiding one another.
        const key = `${g.DeviceGroupPath}::${policy.ReferenceId}`;
        if (!groupsMap.has(key) || groupsMap.get(key).excluded) {
          groupsMap.set(key, {
            path: g.DeviceGroupPath,
            excluded: !!g.Excluded,
            policyReferenceId: policy.ReferenceId,
            policyName: policy.Name || '',
          });
        }
      });
      (asg.TargetDevices || []).forEach((d) => {
        devices.push({
          deviceId:   d.DeviceId,
          deviceName: d.DeviceName || '',
          parentPath: d.ParentPath || '',
          excluded:   !!d.Excluded,
          policyName: policy.Name || '',
          policyReferenceId: policy.ReferenceId,
        });
      });
    }

    res.json({
      policies: matchedPolicies.map((p) => ({ referenceId: p.ReferenceId, name: p.Name, status: p.Status })),
      groups:   [...groupsMap.values()],
      devices,
      lastUpdated: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[/api/mc/apps/apple/:appId/applied-to]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Apple (iOS enterprise + App Store) per-policy configs — one call per policy
// returns both AppleStoreApplications and EnterpriseApplications, so this checks
// both arrays for a matching app.
app.get('/api/mc/apps/apple/:appId/configs', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  const appId = req.params.appId;

  try {
    const token = await getMcToken();
    const policies = await fetchAllApplePolicies();
    const candidates = policies.filter((p) => (p.Apps || 0) > 0);
    const configs = [];

    for (const policy of candidates) {
      const raw = await fetchApplePolicyApps(token, policy.ReferenceId, policy.Kind);
      if (!raw) continue;

      const storeMatch = (raw.AppleStoreApplications || []).find((entry) =>
        entry.ApplicationMetadata && entry.ApplicationMetadata.ReferenceId === appId);
      const entMatch = (raw.EnterpriseApplications || []).find((entry) =>
        entry.ReferenceId === appId || (entry.ApplicationMetadata && entry.ApplicationMetadata.ReferenceId === appId));
      const match = storeMatch || entMatch;
      if (!match) continue;

      const cfg = match.ApplicationConfiguration || {};
      configs.push({
        policyReferenceId: policy.ReferenceId,
        policyName: policy.Name,
        policyStatus: policy.Status,
        appConfiguration: cfg.AppConfiguration || null,
        appConfigurationSchema: null,
      });
    }

    res.json({ configs, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/apps/apple/:appId/configs]', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/mc/apps/googleplay', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  try {
    const apps = await fetchAllMcPlayStoreApps();
    apps.sort((a, b) => (a.AppName || '').localeCompare(b.AppName || ''));
    res.json({ apps, total: apps.length, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/apps/googleplay]', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/mc/apps/googleplay/active-status', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  try {
    const token = await getMcToken();
    const policies = await fetchAllAndroidAppPolicies();
    const statuses = {}; // appPackageId -> { active, policies: [{referenceId, name, status}] }

    for (const policy of policies) {
      const raw = await fetchAndroidPolicyApps(token, policy.ReferenceId, 'googlePlayStore');
      if (!raw) continue;
      const list = Array.isArray(raw) ? raw : (raw.items || raw.data || []);

      list.forEach((a) => {
        if (!a.AppPackageId) return;
        if (!statuses[a.AppPackageId]) statuses[a.AppPackageId] = { active: false, policies: [] };
        statuses[a.AppPackageId].policies.push({ referenceId: policy.ReferenceId, name: policy.Name, status: policy.Status });
        if (policy.Status === 'Assigned') statuses[a.AppPackageId].active = true;
      });
    }

    res.json({ statuses, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/apps/googleplay/active-status]', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/mc/apps/googleplay/:appPackageId/applied-to', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  const appPackageId = req.params.appPackageId;

  try {
    const token = await getMcToken();
    const policies = await fetchAllAndroidAppPolicies();

    const matchedPolicies = [];
    for (const policy of policies) {
      const raw = await fetchAndroidPolicyApps(token, policy.ReferenceId, 'googlePlayStore');
      if (!raw) continue;
      const list = Array.isArray(raw) ? raw : (raw.items || raw.data || []);
      if (list.some((a) => a.AppPackageId === appPackageId)) matchedPolicies.push(policy);
    }

    const groupsMap = new Map();
    const devices = [];
    for (const policy of matchedPolicies) {
      const asg = await fetchPolicyAssignment(token, policy.ReferenceId);
      if (!asg) continue;

      (asg.TargetDeviceGroups || []).forEach((g) => {
        if (!g.DeviceGroupPath) return;
        // Keyed by path+policy (not just path) — multiple policies can legitimately
        // target the same group path, and each one needs its own visible entry rather
        // than silently overwriting/hiding one another.
        const key = `${g.DeviceGroupPath}::${policy.ReferenceId}`;
        if (!groupsMap.has(key) || groupsMap.get(key).excluded) {
          groupsMap.set(key, {
            path: g.DeviceGroupPath,
            excluded: !!g.Excluded,
            policyReferenceId: policy.ReferenceId,
            policyName: policy.Name || '',
          });
        }
      });
      (asg.TargetDevices || []).forEach((d) => {
        devices.push({
          deviceId:   d.DeviceId,
          deviceName: d.DeviceName || '',
          parentPath: d.ParentPath || '',
          excluded:   !!d.Excluded,
          policyName: policy.Name || '',
          policyReferenceId: policy.ReferenceId,
        });
      });
    }

    res.json({
      policies: matchedPolicies.map((p) => ({ referenceId: p.ReferenceId, name: p.Name, status: p.Status })),
      groups:   [...groupsMap.values()],
      devices,
      lastUpdated: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[/api/mc/apps/googleplay/:appPackageId/applied-to]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// A Google Play app can be configured differently by each app management policy
// that includes it — the catalog only shows one (first-seen) config, which can
// mismatch the specific policy someone is troubleshooting. This walks every policy
// and returns the app's config as configured by each one individually.
app.get('/api/mc/apps/googleplay/:appPackageId/configs', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  const appPackageId = req.params.appPackageId;

  try {
    const token = await getMcToken();
    const policies = await fetchAllAndroidAppPolicies();
    const configs = [];

    for (const policy of policies) {
      const raw = await fetchAndroidPolicyApps(token, policy.ReferenceId, 'googlePlayStore');
      if (!raw) continue;
      const list = Array.isArray(raw) ? raw : (raw.items || raw.data || []);
      const match = list.find((a) => a.AppPackageId === appPackageId);
      if (!match) continue;

      configs.push({
        policyReferenceId: policy.ReferenceId,
        policyName: policy.Name,
        policyStatus: policy.Status,
        appConfiguration: match.AppConfiguration || null,
        appConfigurationSchema: match.AppConfigurationSchema || null,
        permissions: mergeAppPermissions(match),
      });
    }

    res.json({ configs, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/apps/googleplay/:appPackageId/configs]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Proxies the raw icon image bytes so <img src="/api/mc/apps/enterprise/:id/icon">
// can be used directly in the browser without exposing the MC bearer token client-side.
app.get('/api/mc/apps/enterprise/:referenceId/icon', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).end();
  }
  try {
    const token = await getMcToken();
    const mcRes = await fetch(
      `${MC_BASE_URL}/MobiControl/api/appManagement/android/apps/enterprise/${encodeURIComponent(req.params.referenceId)}/icon`,
      { headers: { Authorization: `Bearer ${token}`, 'Accept-Language': 'en-US' } }
    );
    if (!mcRes.ok) return res.status(mcRes.status).end();
    const buf = Buffer.from(await mcRes.arrayBuffer());
    res.set('Content-Type', mcRes.headers.get('content-type') || 'image/png');
    res.set('Cache-Control', 'public, max-age=86400');
    res.send(buf);
  } catch (err) {
    console.error('[/api/mc/apps/enterprise/:referenceId/icon]', err.message);
    res.status(500).end();
  }
});

// ─── App management read cache ───────────────────────────────────────────────
// The Apps and App Policies tabs (and their per-app drill-downs) walk the same
// policy lists, per-policy app lists and assignments over and over. Cache those
// reads briefly; concurrent callers share one in-flight request. Errors and
// unreadable (null) results aren't cached. Callers get a copy, so mutating a
// result (e.g. Device Audit tagging _family) can't leak into the cache.
const MC_APPS_CACHE_TTL_MS = 5 * 60 * 1000;
const mcAppsCache = new Map(); // key -> { promise, expiresAt }

function mcAppsCached(key, fn) {
  let hit = mcAppsCache.get(key);
  if (!hit || Date.now() >= hit.expiresAt) {
    const promise = fn().then(
      (v) => { if (v == null && mcAppsCache.get(key) === entry) mcAppsCache.delete(key); return v; },
      (err) => { if (mcAppsCache.get(key) === entry) mcAppsCache.delete(key); throw err; },
    );
    const entry = { promise, expiresAt: Date.now() + MC_APPS_CACHE_TTL_MS };
    mcAppsCache.set(key, entry);
    hit = entry;
  }
  return hit.promise.then((v) => (v == null ? v : structuredClone(v)));
}

async function mcGetJsonOrNull(path, token) {
  const res = await fetch(`${MC_BASE_URL}/MobiControl/api${path}`,
    { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } });
  if (!res.ok) return null;
  return res.json(); // may itself be null (e.g. /assignment on an unassigned policy)
}

// source: 'enterprise' | 'googlePlayStore'. Returns the raw response or null if unreadable.
function fetchAndroidPolicyApps(token, referenceId, source) {
  return mcAppsCached(`android-apps:${referenceId}:${source}`, () =>
    mcGetJsonOrNull(`/appManagement/android/policies/${encodeURIComponent(referenceId)}/apps/${source}`, token));
}

function fetchPolicyAssignment(token, referenceId) {
  return mcAppsCached(`assignment:${referenceId}`, () =>
    mcGetJsonOrNull(`/appManagement/policies/${encodeURIComponent(referenceId)}/assignment`, token));
}

app.post('/api/mc/apps/cache/clear', (req, res) => {
  mcAppsCache.clear();
  res.json({ ok: true });
});

function fetchAllAndroidAppPolicies() {
  return mcAppsCached('policies:android', fetchAllAndroidAppPoliciesLive);
}

async function fetchAllAndroidAppPoliciesLive() {
  const token = await getMcToken();
  const all = [];
  const take = 200;
  let skip = 0;

  while (true) {
    const res = await fetch(
      `${MC_BASE_URL}/MobiControl/api/appManagement/policies?families=Android&skip=${skip}&take=${take}`,
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } }
    );
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`MC app policies fetch failed (${res.status}): ${text}`);
    }
    const raw  = await res.json();
    const page = Array.isArray(raw) ? raw : (raw.items || raw.data || []);
    all.push(...page);
    if (page.length < take) break;
    skip += take;
  }
  return all;
}

// Given an app's ReferenceId/AppPackageId, finds which Android App Management Policies
// include it, then resolves each matching policy's device group / device assignment.
app.get('/api/mc/apps/enterprise/:appId/applied-to', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  const appId = req.params.appId;

  try {
    const token = await getMcToken();
    const policies = await fetchAllAndroidAppPolicies();
    const candidates = policies.filter((p) => (p.Apps || 0) > 0);

    const matchedPolicies = [];
    for (const policy of candidates) {
      const raw = await fetchAndroidPolicyApps(token, policy.ReferenceId, 'enterprise');
      if (!raw) continue; // skip policies we can't read rather than failing the whole lookup
      const list = Array.isArray(raw) ? raw : (raw.items || raw.data || []);
      const found = list.some((a) => a.ReferenceId === appId || a.AppPackageId === appId);
      if (found) matchedPolicies.push(policy);
    }

    const groupsMap = new Map(); // DeviceGroupPath -> { path, excluded }
    const devices = [];
    for (const policy of matchedPolicies) {
      const asg = await fetchPolicyAssignment(token, policy.ReferenceId);
      if (!asg) continue;

      (asg.TargetDeviceGroups || []).forEach((g) => {
        if (!g.DeviceGroupPath) return;
        // Keyed by path+policy (not just path) — multiple policies can legitimately
        // target the same group path, and each one needs its own visible entry rather
        // than silently overwriting/hiding one another.
        const key = `${g.DeviceGroupPath}::${policy.ReferenceId}`;
        if (!groupsMap.has(key) || groupsMap.get(key).excluded) {
          groupsMap.set(key, {
            path: g.DeviceGroupPath,
            excluded: !!g.Excluded,
            policyReferenceId: policy.ReferenceId,
            policyName: policy.Name || '',
          });
        }
      });
      (asg.TargetDevices || []).forEach((d) => {
        devices.push({
          deviceId:   d.DeviceId,
          deviceName: d.DeviceName || '',
          parentPath: d.ParentPath || '',
          excluded:   !!d.Excluded,
          policyName: policy.Name || '',
          policyReferenceId: policy.ReferenceId,
        });
      });
    }

    res.json({
      policies: matchedPolicies.map((p) => ({ referenceId: p.ReferenceId, name: p.Name, status: p.Status })),
      groups:   [...groupsMap.values()],
      devices,
      lastUpdated: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[/api/mc/apps/enterprise/:appId/applied-to]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// One-pass version of the applied-to lookup, computed for every app at once instead of
// one appId at a time: walks each Android policy's app list once and marks every app it
// contains with that policy's Status, so "active" just means "in >=1 Assigned policy".
// Skips the per-policy /assignment call entirely since Status alone is enough here.
app.get('/api/mc/apps/enterprise/active-status', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  try {
    const token = await getMcToken();
    const policies = await fetchAllAndroidAppPolicies();
    const candidates = policies.filter((p) => (p.Apps || 0) > 0);

    const statuses = {}; // appId -> { active, policies: [{referenceId, name, status}] }

    for (const policy of candidates) {
      const raw = await fetchAndroidPolicyApps(token, policy.ReferenceId, 'enterprise');
      if (!raw) continue; // skip policies we can't read rather than failing the whole lookup
      const list = Array.isArray(raw) ? raw : (raw.items || raw.data || []);

      list.forEach((a) => {
        const appId = a.ReferenceId || a.AppPackageId;
        if (!appId) return;
        if (!statuses[appId]) statuses[appId] = { active: false, policies: [] };
        statuses[appId].policies.push({ referenceId: policy.ReferenceId, name: policy.Name, status: policy.Status });
        if (policy.Status === 'Assigned') statuses[appId].active = true;
      });
    }

    res.json({ statuses, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/apps/enterprise/active-status]', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/mc/apps/enterprise/:appId/logs', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  const { deviceId, ruleReferenceId, startDate, endDate, severities, skip, take } = req.query;
  if (!deviceId || !ruleReferenceId || !startDate || !endDate) {
    return res.status(400).json({ error: 'deviceId, ruleReferenceId, startDate, and endDate are required' });
  }
  try {
    const token = await getMcToken();
    const params = new URLSearchParams({ deviceId, ruleReferenceId, startDate, endDate });
    if (skip) params.set('Skip', skip);
    if (take) params.set('Take', take);
    const sevList = Array.isArray(severities) ? severities : (severities ? [severities] : []);
    sevList.forEach((s) => params.append('severities', s));

    const url = `${MC_BASE_URL}/MobiControl/api/appManagement/android/apps/enterprise/${encodeURIComponent(req.params.appId)}/appFeedbackDetails?${params.toString()}`;
    const mcRes = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } });
    const text = await mcRes.text();
    if (!mcRes.ok) return res.status(mcRes.status).json({ error: text });
    res.json({ logs: text ? JSON.parse(text) : [] });
  } catch (err) {
    console.error('[/api/mc/apps/enterprise/:appId/logs]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Bulk app policy list — every Android + Apple app management policy, powering a
// standalone "App Policies" browsing area (independent of drilling into an app first).
app.get('/api/mc/apps/policies', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  try {
    const [android, apple] = await Promise.all([fetchAllAndroidAppPolicies(), fetchAllApplePolicies()]);
    const policies = [...android, ...apple];
    policies.sort((a, b) => (a.Name || '').localeCompare(b.Name || ''));
    res.json({ policies, total: policies.length, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/apps/policies]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Apps pushed by a specific policy — family-specific since Android and Apple
// policies expose their app lists via different endpoint shapes.
app.get('/api/mc/apps/policies/:id/apps', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  const family = req.query.family;
  if (family !== 'Android' && family !== 'Apple') {
    return res.status(400).json({ error: 'family query param (Android or Apple) is required' });
  }
  try {
    const token = await getMcToken();
    const apps = [];

    if (family === 'Android') {
      const [entRaw, playRaw] = await Promise.all([
        fetchAndroidPolicyApps(token, req.params.id, 'enterprise'),
        fetchAndroidPolicyApps(token, req.params.id, 'googlePlayStore'),
      ]);
      if (entRaw) {
        (Array.isArray(entRaw) ? entRaw : (entRaw.items || entRaw.data || [])).forEach((a) =>
          apps.push({ name: a.AppName, packageId: a.AppPackageId, version: a.AppVersion, source: 'Enterprise', referenceId: a.ReferenceId }));
      }
      if (playRaw) {
        (Array.isArray(playRaw) ? playRaw : (playRaw.items || playRaw.data || [])).forEach((a) =>
          apps.push({ name: a.AppName, packageId: a.AppPackageId, version: a.AppVersion, source: 'GooglePlayStore' }));
      }
    } else {
      const raw = await fetchApplePolicyApps(token, req.params.id);
      if (raw) {
        (raw.AppleStoreApplications || []).forEach((entry) => {
          const meta = entry.ApplicationMetadata || {};
          apps.push({ name: meta.Name, packageId: meta.StrongId, version: meta.Version, source: 'AppleAppStore', referenceId: meta.ReferenceId });
        });
        (raw.EnterpriseApplications || []).forEach((entry) => {
          const meta = entry.ApplicationMetadata || entry;
          // macOS policy entries come back with Name: null — fall back to the bundle id.
          apps.push({ name: meta.Name || meta.StrongId, packageId: meta.StrongId || meta.ApplicationIdOrUrl, version: meta.Version, source: 'Enterprise', referenceId: meta.ReferenceId || entry.ReferenceId });
        });
      }
    }

    res.json({ apps, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/apps/policies/:id/apps]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Group/device assignment for a specific policy — simpler than the app-level
// applied-to endpoints since we already know exactly which policy to check.
app.get('/api/mc/apps/policies/:id/applied-to', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  try {
    const token = await getMcToken();
    // null = unassigned/draft policy (MC returns a JSON null body) or unreadable — show as no targets.
    const asg = (await fetchPolicyAssignment(token, req.params.id)) || {};
    const groups = (asg.TargetDeviceGroups || []).filter((g) => !g.Excluded).map((g) => g.DeviceGroupPath);
    const devices = (asg.TargetDevices || []).filter((d) => !d.Excluded).map((d) => ({
      deviceId: d.DeviceId, deviceName: d.DeviceName || '', parentPath: d.ParentPath || '',
    }));
    res.json({ groups, devices, lastUpdated: new Date().toISOString() });
  } catch (err) {
    console.error('[/api/mc/apps/policies/:id/applied-to]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Full app management policy log — everything MobiControl logged for this policy
// across ALL devices, not scoped to a single device like appFeedbackDetails above.
app.get('/api/mc/apps/policies/:policyReferenceId/logs', async (req, res) => {
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    return res.status(503).json({ error: 'MobiControl credentials not fully configured in .env (need MC_CLIENT_ID, MC_CLIENT_SECRET, MC_USERNAME, MC_PASSWORD)' });
  }
  const { startDate, endDate, logSeverities, skip, take } = req.query;
  if (!startDate || !endDate) {
    return res.status(400).json({ error: 'startDate and endDate are required' });
  }
  try {
    const token = await getMcToken();
    const params = new URLSearchParams({ startDate, endDate, orderByDesc: 'true' });
    if (skip) params.set('skip', skip);
    if (take) params.set('take', take);
    const sevList = Array.isArray(logSeverities) ? logSeverities : (logSeverities ? [logSeverities] : []);
    sevList.forEach((s) => params.append('logSeverities', s));

    const url = `${MC_BASE_URL}/MobiControl/api/appManagement/policies/${encodeURIComponent(req.params.policyReferenceId)}/logs?${params.toString()}`;
    const mcRes = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Accept-Language': 'en-US' } });
    const text = await mcRes.text();
    if (!mcRes.ok) return res.status(mcRes.status).json({ error: text });
    res.json({ logs: text ? JSON.parse(text) : [] });
  } catch (err) {
    console.error('[/api/mc/apps/policies/:policyReferenceId/logs]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── Saved Views (shared across all users hitting this server) ────────────────

app.get('/api/views/:scope', (req, res) => {
  const rows = db.prepare('SELECT id, name, config, created_at FROM saved_views WHERE scope = ? ORDER BY name COLLATE NOCASE')
    .all(req.params.scope);
  res.json({ views: rows.map((r) => ({ id: r.id, name: r.name, config: JSON.parse(r.config), createdAt: r.created_at })) });
});

app.post('/api/views/:scope', (req, res) => {
  const { name, config } = req.body || {};
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'name is required' });
  if (!config || typeof config !== 'object') return res.status(400).json({ error: 'config is required' });
  const info = db.prepare('INSERT INTO saved_views (scope, name, config, created_at) VALUES (?, ?, ?, ?)')
    .run(req.params.scope, String(name).trim(), JSON.stringify(config), new Date().toISOString());
  res.json({ id: info.lastInsertRowid });
});

app.delete('/api/views/:scope/:id', (req, res) => {
  db.prepare('DELETE FROM saved_views WHERE scope = ? AND id = ?').run(req.params.scope, req.params.id);
  res.json({ ok: true });
});

// ─── Ping Routes ──────────────────────────────────────────────────────────────

app.get('/api/ping/hosts', (req, res) => {
  const secsLeft = pingState.nextRunAt
    ? Math.max(0, Math.floor((pingState.nextRunAt - Date.now()) / 1000))
    : null;
  res.json({
    hosts:         pingState.hosts,
    auto_enabled:  pingState.autoEnabled,
    auto_interval: pingState.autoInterval,
    excel_path:    pingState.excelPath,
    next_run_in:   secsLeft,
  });
});

app.post('/api/ping/run', (req, res) => {
  runAllPingHosts();
  res.json({ ok: true });
});

app.post('/api/ping/run/:id', (req, res) => {
  const id = parseInt(req.params.id);
  if (!pingState.hosts.find(h => h.id === id)) return res.status(404).json({ error: 'not found' });
  checkSingleHost(id);
  res.json({ ok: true });
});

app.post('/api/ping/hosts/add', (req, res) => {
  const addr = (req.body.addr || '').trim();
  if (!addr) return res.status(400).json({ error: 'empty' });
  if (pingState.hosts.some(h => h.addr === addr)) return res.status(409).json({ error: 'duplicate' });
  pingState.hosts.push(newPingHost(pingState.nextId++, addr));
  res.json({ ok: true });
});

app.delete('/api/ping/hosts/:id', (req, res) => {
  const id = parseInt(req.params.id);
  pingState.hosts = pingState.hosts.filter(h => h.id !== id);
  res.json({ ok: true });
});

app.post('/api/ping/excel/load', (req, res) => {
  const filePath = (req.body.path || '').trim();
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: `File not found: ${filePath}` });
  try {
    const added = loadPingExcel(filePath);
    res.json({ ok: true, added });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/ping/excel/save', async (req, res) => {
  try {
    await savePingExcel();
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/ping/settings', (req, res) => {
  const { auto_enabled, auto_interval, api_username, api_password } = req.body;
  if (auto_enabled  !== undefined) pingState.autoEnabled  = Boolean(auto_enabled);
  if (auto_interval !== undefined) pingState.autoInterval = parseInt(auto_interval) || 5;
  if (api_username  !== undefined) {
    pingState.apiCredentials.username = api_username;
    stmt.upsertSetting.run('api_username', api_username);
  }
  if (api_password  !== undefined) {
    pingState.apiCredentials.password = api_password;
    stmt.upsertSetting.run('api_password', api_password);
  }
  schedulePingRun();
  res.json({ ok: true });
});

app.get('/api/ping/probe-debug/:addr', async (req, res) => {
  const username = req.query.username || pingState.apiCredentials.username;
  const password = req.query.password || pingState.apiCredentials.password;
  const addr     = req.params.addr;
  const passwordHint = password.length > 2 ? password[0] + '*'.repeat(password.length - 2) + password.slice(-1) : '**';
  const output  = { addr, username, passwordHint, discovery: [], loginAttempts: [], probeResults: [] };

  // Discovery: GET various paths with no auth to see what's exposed
  const discoverPaths = ['/', '/cloud/', '/api/', '/api/v1/', '/cloud/localRestLogin',
    '/api/v1/readerInfo', '/api/v1/status', '/api/v1/mgmt/readerInfo', '/api/v1/mgmt/status',
    '/api/v1/reader/info', '/api/v1/reader/status', '/data/readerinfo.json'];
  for (const p of discoverPaths) {
    const url = `https://${addr}${p}`;
    try {
      const r = await rawHttpGet(url, { Accept: 'application/json, text/html' });
      output.discovery.push({ path: p, status: r.status, contentType: r.headers['content-type'] || null, bodySnippet: r.body.slice(0, 150) });
    } catch (e) { output.discovery.push({ path: p, error: e.message }); }
  }

  for (const scheme of ['https', 'http']) {
    const loginResults = [];
    const basicHdr = 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64');
    // All body/header variants + query-param variant
    const attempts = [
      { label: 'POST form-encoded',   method: 'post', url: `${scheme}://${addr}/cloud/localRestLogin`, body: `username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`, ct: 'application/x-www-form-urlencoded' },
      { label: 'POST JSON',           method: 'post', url: `${scheme}://${addr}/cloud/localRestLogin`, body: JSON.stringify({ username, password }), ct: 'application/json' },
      { label: 'POST Basic header',   method: 'post', url: `${scheme}://${addr}/cloud/localRestLogin`, body: '', ct: 'application/json', auth: basicHdr },
      { label: 'POST query params',   method: 'post', url: `${scheme}://${addr}/cloud/localRestLogin?username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`, body: '', ct: 'application/json' },
      { label: 'GET query params',    method: 'get',  url: `${scheme}://${addr}/cloud/localRestLogin?username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}` },
      { label: 'GET Basic header',    method: 'get',  url: `${scheme}://${addr}/cloud/localRestLogin`, auth: basicHdr },
    ];
    for (const a of attempts) {
      try {
        let r;
        const hdrs = { Accept: 'application/json' };
        if (a.auth) hdrs['Authorization'] = a.auth;
        if (a.method === 'post') { hdrs['Content-Type'] = a.ct; r = await rawHttpPost(a.url, a.body, hdrs); }
        else                     { r = await rawHttpGet(a.url, hdrs); }
        loginResults.push({ label: a.label, status: r.status, bodySnippet: r.body.slice(0, 200), setCookie: r.headers['set-cookie'] || null });
      } catch (e) { loginResults.push({ label: a.label, error: e.message }); }
    }
    output.loginAttempts.push({ scheme, results: loginResults });
    if (scheme === 'http') break; // HTTP always fails (port 80 closed), skip for brevity
  }

  res.json(output);
});

app.get('/api/ping/export/csv', (req, res) => {
  const lines = ['Host,Name,Status,Latency (ms),Last Checked,Port 443,Port 5084,Firmware,Serial,Model,Antennas,Temp (C),History'];
  for (const h of pingState.hosts) {
    const p  = h.ports || {};
    const a  = h.api   || {};
    const ps = port => p[String(port)] === true ? 'open' : p[String(port)] === false ? 'closed' : '';
    const ants = a.antennas_total != null
      ? (a.antennas_active != null ? `${a.antennas_active}/${a.antennas_total}` : String(a.antennas_total))
      : '';
    lines.push([
      h.addr, h.label || '', h.status,
      h.latency != null ? h.latency : '', h.checked || '',
      ps(443), ps(5084),
      a.firmware || '', a.serial || '', a.model || '',
      ants, a.temperature != null ? a.temperature : '',
      h.history.join(' '),
    ].join(','));
  }
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename=ping_results.csv');
  res.send(lines.join('\n'));
});

// ─── Portals ────────────────────────────────────────────────────────────────

function newPortal(id, url, label, location) {
  return { id, url, label, location: location || '', status: 'idle', httpCode: null, latency: null, checked: null, history: [], ever_up: false };
}

const DEFAULT_PORTALS = [
  { url: 'https://10.180.2.81/', label: 'Portal #1',  location: '' },
  { url: 'https://10.180.2.82/', label: 'Portal #2',  location: '' },
  { url: 'https://10.180.2.83/', label: 'Portal #3',  location: '' },
  { url: 'https://10.180.2.84/', label: 'Portal #4',  location: '' },
  { url: 'https://10.180.2.85/', label: 'Portal #5',  location: '' },
  { url: 'https://10.180.0.150', label: 'Portal #6',  location: 'Autostore - West' },
  { url: 'https://10.180.2.50',  label: 'Portal #7',  location: 'Autostore - East' },
  { url: 'https://10.180.1.218', label: 'Portal #8',  location: 'K1 - North' },
  { url: 'https://10.180.2.89',  label: 'Portal #9',  location: 'K1 - South' },
  { url: 'https://10.180.2.64',  label: 'Portal #10', location: 'WH4' },
];

const portalState = {
  portals:      DEFAULT_PORTALS.map((p, i) => newPortal(i + 1, p.url, p.label, p.location)),
  autoInterval: 5,
  autoEnabled:  true,
  nextRunAt:    null,
  running:      false,
  autoTimer:    null,
};

function checkSinglePortal(pid) {
  const p = portalState.portals.find(x => x.id === pid);
  if (!p) return Promise.resolve();
  p.status = 'pending';
  const start = Date.now();
  return new Promise((resolve) => {
    const mod = p.url.startsWith('https') ? https : http;
    const req = mod.get(p.url, { rejectUnauthorized: false }, (res) => {
      res.resume();
      p.httpCode = res.statusCode;
      p.latency  = Date.now() - start;
      p.status   = res.statusCode < 500 ? 'up' : 'down';
      p.ever_up  = p.ever_up || p.status === 'up';
      p.checked  = new Date().toLocaleTimeString();
      p.history  = [...(p.history || []).slice(-9), p.status === 'up' ? 'up' : 'dn'];
      resolve();
    });
    req.on('error', () => {
      p.status   = 'down';
      p.httpCode = null;
      p.latency  = null;
      p.checked  = new Date().toLocaleTimeString();
      p.history  = [...(p.history || []).slice(-9), 'dn'];
      resolve();
    });
    req.setTimeout(8000, () => req.destroy());
  });
}

async function runAllPortals() {
  if (portalState.running) return;
  portalState.running = true;
  try {
    await Promise.all(portalState.portals.map(p => checkSinglePortal(p.id)));
  } finally {
    portalState.running = false;
    schedulePortalRun();
  }
}

function schedulePortalRun() {
  if (portalState.autoTimer) clearTimeout(portalState.autoTimer);
  if (!portalState.autoEnabled) { portalState.nextRunAt = null; return; }
  const ms = portalState.autoInterval * 60 * 1000;
  portalState.nextRunAt = Date.now() + ms;
  portalState.autoTimer = setTimeout(() => runAllPortals(), ms);
}

app.get('/api/portals', (req, res) => {
  const nextRunIn = portalState.nextRunAt
    ? Math.max(0, Math.round((portalState.nextRunAt - Date.now()) / 1000)) : null;
  res.json({
    portals:       portalState.portals,
    auto_enabled:  portalState.autoEnabled,
    auto_interval: portalState.autoInterval,
    next_run_in:   nextRunIn,
  });
});

app.post('/api/portals/run', (req, res) => {
  res.json({ ok: true });
  runAllPortals();
});

app.post('/api/portals/run/:id', (req, res) => {
  const pid = parseInt(req.params.id);
  res.json({ ok: true });
  checkSinglePortal(pid);
});

app.post('/api/portals/settings', (req, res) => {
  const { auto_enabled, auto_interval } = req.body;
  if (typeof auto_enabled  === 'boolean') portalState.autoEnabled  = auto_enabled;
  if (typeof auto_interval === 'number')  portalState.autoInterval = auto_interval;
  schedulePortalRun();
  res.json({ ok: true });
});

// Start auto-schedulers
schedulePingRun();
schedulePortalRun();

// ─── Zebra Updates (LifeGuard OS release tracking) ───────────────────────────

const zebra = require('./lib/zebra-updates');

const ZEBRA_STORE_PATH    = path.join(__dirname, 'data', 'zebra-updates.json');
const ZEBRA_NOTES_BASE    = 'https://www.zebra.com/content/dam/support-dam/en/documentation/unrestricted/release-notes';
const ZEBRA_CATALOG_PATH  = path.join(__dirname, 'data', 'zebra-catalog.json');
const ZEBRA_CATALOG_TTL_MS = 6 * 60 * 60 * 1000;
const ZEBRA_HTTP_HEADERS  = { 'User-Agent': 'Mozilla/5.0 soti-dashboard', Accept: 'application/json, */*' };
const ZEBRA_SUPPORT_PATH  = '/us/en/support-downloads/mobile-computers/handheld';
// SOTI model name -> Zebra's support page and the model name Zebra uses in its download feed.
// A fleet model missing here still shows in the tab, just without a "latest from Zebra" lookup.
const ZEBRA_MODEL_PAGES = {
  MC3300x: { feedModel: 'MC3300x', slug: 'mc3300x' },
  MC93:    { feedModel: 'MC9300',  slug: 'mc9300' },
};
const ZEBRA_FULL_BUILD_RE = /^\d{2}-\d{2}-\d{2}\.\d{2}-[A-Z]{2}-U\d+(-STD-[A-Z]{3}-\d{2})?$/;

const ZEBRA_DEFAULT_STORE = {
  // Last known target; replaced automatically by the newest build running on any Zebra gun.
  currentTarget: '14-41-13.00-UG-U06-STD-HEL-04',
  // Our own issues to watch for in release notes (not edited from the tab).
  knownIssues: [
    { id: 'scan-intermittent', title: 'Intermittent scanner failure', keywords: ['stop scanning', 'scanning intermittently', 'datawedge'] },
    { id: 'os-update-loop', title: 'OS update re-installs after it already installed', keywords: ['osupdate', 'os update'] },
  ],
  releases: [
    { build: '14-41-13.00-UG-U06-STD-HEL-04', releaseNotesUrl: `${ZEBRA_NOTES_BASE}/0001/HE_FULL_UPDATE_14-41-13.00-UG-U06-STD-HEL-04.pdf`, addedAt: null, parsed: null },
  ],
};

function loadZebraStore() {
  try {
    return JSON.parse(fs.readFileSync(ZEBRA_STORE_PATH, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('[zebra] store unreadable, using defaults:', err.message);
    return JSON.parse(JSON.stringify(ZEBRA_DEFAULT_STORE));
  }
}

function saveZebraStore(store) {
  fs.mkdirSync(path.dirname(ZEBRA_STORE_PATH), { recursive: true });
  fs.writeFileSync(ZEBRA_STORE_PATH, JSON.stringify(store, null, 2));
}

function normalizeZebraBuild(input) {
  const s = String(input || '').trim();
  if (!ZEBRA_FULL_BUILD_RE.test(s)) return null;
  return /-STD-/.test(s) ? s : `${s}-STD-HEL-04`;
}

function isZebraNotesUrl(u) {
  try {
    const url = new URL(u);
    return url.protocol === 'https:' && url.hostname === 'www.zebra.com' && url.pathname.toLowerCase().endsWith('.pdf');
  } catch { return false; }
}

async function fetchZebraNotes(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 soti-dashboard' } });
  if (!res.ok) throw new Error(`Release notes fetch failed (${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 30 * 1024 * 1024) throw new Error('Release notes PDF too large');
  if (buf.subarray(0, 4).toString() !== '%PDF') throw new Error('Release notes URL did not return a PDF');
  const pdfParse = require('pdf-parse/lib/pdf-parse.js');
  const { text } = await pdfParse(buf);
  return { ...zebra.parseReleaseNotes(text), fetchedAt: new Date().toISOString() };
}

async function parseZebraRelease(release) {
  const candidates = release.releaseNotesUrl
    ? [release.releaseNotesUrl]
    : ['/0002', '/0001', ''].map((dir) => `${ZEBRA_NOTES_BASE}${dir}/HE_FULL_UPDATE_${release.build}.pdf`);
  let lastErr;
  for (const url of candidates) {
    try {
      release.parsed = await fetchZebraNotes(url);
      release.releaseNotesUrl = url;
      return release;
    } catch (err) { lastErr = err; }
  }
  throw lastErr;
}

// Zebra fleet from SOTI, cached briefly so the state and fleet calls share one pull.
const ZEBRA_FLEET_TTL_MS = 5 * 60 * 1000;
let zebraFleetCache = null;

async function getZebraFleet(force) {
  if (!force && zebraFleetCache && Date.now() - zebraFleetCache.at < ZEBRA_FLEET_TTL_MS) return zebraFleetCache;
  if (!MC_BASE_URL || !MC_CLIENT_ID || !MC_CLIENT_SECRET || !MC_USERNAME || !MC_PASSWORD) {
    throw new Error('MobiControl credentials not fully configured in .env');
  }
  // Filter on the raw manufacturer: processMcDevice drops "Zebra Technologies" from the model text.
  const devices = (await fetchAllMcDevices())
    .filter((raw) => /zebra/i.test(raw.Manufacturer || ''))
    .map(processMcDevice)
    .map((d) => ({
      name: d.name,
      model: d.model.replace(/^\s*Zebra Technologies\s*/i, '').trim(),
      build: d.firmware,
      // Last two levels of the SOTI group path, e.g. "Inbound\Stocking".
      group: String(d.groupPath || d.group || '').split('\\').filter(Boolean).slice(-2).join('\\'),
      groupPath: String(d.groupPath || d.group || '').replace(/^\\+/, ''),
      serial: d.serial,
      androidVersion: d.osVersion,
      lastCheckIn: d.lastCheckIn,
      isOnline: d.isOnline,
    }));
  let target = null;
  for (const d of devices) {
    if (zebra.parseBuildId(d.build) && (!target || zebra.compareBuilds(d.build, target) > 0)) target = d.build;
  }
  // Each model's own target: the newest build running on any gun of that model.
  zebraFleetCache = { at: Date.now(), devices, target, targets: zebra.targetsByModel(devices) };
  return zebraFleetCache;
}

// Target = newest build on any gun. Keeps the store in step and lists that build as a release.
async function syncZebraTarget(store) {
  let fleet = null;
  try { fleet = await getZebraFleet(); } catch (err) { console.error('[zebra] fleet unavailable, using last known target:', err.message); }
  if (!fleet || !fleet.target) return { store, fleet, targetSource: 'last known' };
  let changed = false;
  if (store.currentTarget !== fleet.target) { store.currentTarget = fleet.target; changed = true; }
  if (!store.releases.some((r) => r.build === fleet.target)) {
    const release = { build: fleet.target, releaseNotesUrl: null, addedAt: new Date().toISOString(), parsed: null };
    try { await parseZebraRelease(release); } catch (err) { console.error(`[zebra] notes for ${fleet.target}:`, err.message); }
    store.releases.push(release);
    changed = true;
  }
  if (changed) saveZebraStore(store);
  return { store, fleet, targetSource: 'fleet' };
}

app.get('/api/zebra/state', async (req, res) => {
  const { store, targetSource } = await syncZebraTarget(loadZebraStore());
  const baseline = normalizeZebraBuild(req.query.baseline) || store.currentTarget;
  const targetRelease = store.releases.find((r) => r.build === store.currentTarget);
  const targetConstraints = targetRelease && targetRelease.parsed ? targetRelease.parsed.knownConstraints : null;
  const sorted = store.releases.slice().sort((a, b) => zebra.compareBuilds(b.build, a.build));
  const constraintsOf = (r) => (r && r.parsed && Array.isArray(r.parsed.knownConstraints) ? r.parsed.knownConstraints : null);
  const releases = sorted
    .map((r, i) => {
      const sections = r.parsed ? zebra.sectionsBetween(r.parsed.sections, baseline, r.build) : [];
      const constraints = constraintsOf(r);
      // This hotfix's own LifeGuard section, and the update it follows (notes list newest first).
      const own = r.parsed ? r.parsed.sections.find((s) => zebra.compareBuilds(s.build, r.build) === 0) || null : null;
      const prevSection = r.parsed ? r.parsed.sections.find((s) => zebra.compareBuilds(s.build, r.build) < 0) : null;
      // Known issues compared with the next older release in the list whose notes have been read.
      const prevListed = sorted.slice(i + 1).find((p) => constraintsOf(p));
      return {
        ownUpdate: own,
        previousUpdate: prevSection ? prevSection.build : null,
        previousListed: prevListed ? prevListed.build : null,
        constraintsVsPrevious: constraints && prevListed ? zebra.diffConstraints(constraintsOf(prevListed), constraints) : null,
        build: r.build,
        releaseNotesUrl: r.releaseNotesUrl,
        releaseDate: r.releaseDate || null,
        source: r.source || 'manual',
        addedAt: r.addedAt,
        parsed: r.parsed ? { securityBulletin: r.parsed.securityBulletin, models: r.parsed.models, fetchedAt: r.parsed.fetchedAt } : null,
        vsTarget: zebra.compareBuilds(r.build, store.currentTarget),
        vsBaseline: zebra.compareBuilds(r.build, baseline),
        sinceBaseline: sections,
        matches: zebra.matchKnownIssues(sections, store.knownIssues),
        knownConstraints: constraints,
        constraintsVsTarget: constraints && targetConstraints ? zebra.diffConstraints(targetConstraints, constraints) : null,
      };
    });
  res.json({ currentTarget: store.currentTarget, targetSource, baseline, knownIssues: store.knownIssues, releases });
});

app.get('/api/zebra/fleet-builds', async (req, res) => {
  try {
    const fleet = await getZebraFleet(req.query.refresh === '1');
    const { store } = await syncZebraTarget(loadZebraStore());
    // Status is measured against the device's own model target, not one fleet-wide build.
    const targetOf = (model) => fleet.targets[model] || null;
    const vs = (build, model) => (zebra.parseBuildId(build) && targetOf(model) ? zebra.compareBuilds(build, targetOf(model)) : null);
    const groups = new Map();
    for (const d of fleet.devices) {
      const key = `${d.build}|${d.model}`;
      if (!groups.has(key)) groups.set(key, { build: d.build, model: d.model, total: 0 });
      groups.get(key).total++;
    }
    const builds = [...groups.values()]
      .map((g) => ({ ...g, vsTarget: vs(g.build, g.model) }))
      .sort((a, b) => zebra.compareBuilds(b.build, a.build) || a.model.localeCompare(b.model));
    const devices = fleet.devices
      .map((d) => ({ ...d, target: targetOf(d.model), vsTarget: vs(d.build, d.model) }))
      .sort((a, b) => (Date.parse(b.lastCheckIn) || 0) - (Date.parse(a.lastCheckIn) || 0));
    res.json({ total: fleet.devices.length, target: store.currentTarget, targets: fleet.targets, builds, devices, lastUpdated: new Date(fleet.at).toISOString() });
  } catch (err) {
    console.error('[/api/zebra/fleet-builds]', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/zebra/releases', async (req, res) => {
  const build = normalizeZebraBuild(req.body && req.body.build);
  if (!build) return res.status(400).json({ error: 'Build must look like 14-41-13.00-UG-U06 or 14-41-13.00-UG-U06-STD-HEL-04' });
  const url = req.body.releaseNotesUrl ? String(req.body.releaseNotesUrl).trim() : '';
  if (url && !isZebraNotesUrl(url)) return res.status(400).json({ error: 'Release notes URL must be an https://www.zebra.com/...pdf link' });

  const store = loadZebraStore();
  if (store.releases.some((r) => r.build === build)) return res.status(409).json({ error: `${build} is already listed` });
  const release = { build, releaseNotesUrl: url || null, addedAt: new Date().toISOString(), parsed: null };
  try {
    await parseZebraRelease(release);
  } catch (err) {
    return res.status(502).json({ error: `Could not read release notes for ${build}: ${err.message}. Paste the release-notes PDF link from Zebra and try again.` });
  }
  store.releases.push(release);
  saveZebraStore(store);
  res.json({ ok: true, build });
});

app.post('/api/zebra/releases/:build/refresh', async (req, res) => {
  const store = loadZebraStore();
  const release = store.releases.find((r) => r.build === req.params.build);
  if (!release) return res.status(404).json({ error: 'Release not found' });
  try {
    await parseZebraRelease(release);
    saveZebraStore(store);
    res.json({ ok: true });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.delete('/api/zebra/releases/:build', (req, res) => {
  const store = loadZebraStore();
  const before = store.releases.length;
  store.releases = store.releases.filter((r) => r.build !== req.params.build);
  if (store.releases.length === before) return res.status(404).json({ error: 'Release not found' });
  saveZebraStore(store);
  res.json({ ok: true });
});

// ─── Latest from Zebra (read-only lookup of zebra.com's public download feed) ──

const zebraShortId = (build) => (zebra.parseBuildId(build) || {}).id || null;

async function fetchZebraFeed(slug) {
  const pagePath = `/content/zebra1${ZEBRA_SUPPORT_PATH}/${slug}`;
  const url = `https://www.zebra.com/content/servlet/supportdownload/downloadsearch?pagePath=${encodeURIComponent(pagePath)}`;
  const res = await fetch(url, {
    headers: { ...ZEBRA_HTTP_HEADERS, Referer: `https://www.zebra.com${ZEBRA_SUPPORT_PATH}/${slug}.html` },
    signal: AbortSignal.timeout(45000),
  });
  if (!res.ok) throw new Error(`zebra.com returned ${res.status}`);
  const releases = zebra.parseDownloadFeed(await res.json());
  if (!releases.length) throw new Error('zebra.com returned no LifeGuard releases');
  return releases;
}

let zebraCatalog = null; // { checkedAt, releases: [{ build, releaseDate, releaseNotesUrl, models }], errors }

function loadZebraCatalog() {
  if (zebraCatalog) return zebraCatalog;
  try { zebraCatalog = JSON.parse(fs.readFileSync(ZEBRA_CATALOG_PATH, 'utf8')); }
  catch { zebraCatalog = { checkedAt: null, releases: [], errors: [] }; }
  return zebraCatalog;
}

// Releases Zebra has published for the fleet's models. Cached on disk so the last good
// answer still shows when zebra.com is unreachable.
async function getZebraCatalog(force, fleet) {
  const current = loadZebraCatalog();
  const fresh = current.checkedAt && Date.now() - Date.parse(current.checkedAt) < ZEBRA_CATALOG_TTL_MS;
  if (!force && fresh) return current;

  // Only releases on the fleet's own track (GMS vs non-GMS), e.g. "UG" -> G.
  const sample = zebra.parseBuildId(fleet.target);
  const wantTrack = sample ? sample.track[1] : 'G';
  const models = [...new Set(fleet.devices.map((d) => d.model))].filter((m) => ZEBRA_MODEL_PAGES[m]);
  const byBuild = new Map();
  const errors = [];
  const add = (r, model) => {
    if (!byBuild.has(r.build)) byBuild.set(r.build, { build: r.build, releaseDate: r.releaseDate, releaseNotesUrl: r.releaseNotesUrl, models: [] });
    const entry = byBuild.get(r.build);
    if (!entry.models.includes(model)) entry.models.push(model);
    if (!entry.releaseNotesUrl && r.releaseNotesUrl) entry.releaseNotesUrl = r.releaseNotesUrl;
  };
  await Promise.all(models.map(async (model) => {
    const { feedModel, slug } = ZEBRA_MODEL_PAGES[model];
    try {
      for (const r of await fetchZebraFeed(slug)) {
        if (zebra.parseBuildId(r.build).track[1] === wantTrack && r.models.includes(feedModel)) add(r, model);
      }
    } catch (err) {
      console.error(`[zebra] latest-release lookup for ${model}:`, err.message);
      errors.push({ model, message: err.message });
      // Keep what we last knew for this model.
      for (const old of current.releases) if (old.models.includes(model)) add(old, model);
    }
  }));
  const allFailed = models.length > 0 && errors.length === models.length;
  zebraCatalog = {
    checkedAt: allFailed ? current.checkedAt : new Date().toISOString(),
    lastAttemptAt: new Date().toISOString(),
    releases: [...byBuild.values()].sort((a, b) => zebra.compareBuilds(b.build, a.build)),
    errors,
  };
  try {
    fs.mkdirSync(path.dirname(ZEBRA_CATALOG_PATH), { recursive: true });
    fs.writeFileSync(ZEBRA_CATALOG_PATH, JSON.stringify(zebraCatalog, null, 2));
  } catch (err) { console.error('[zebra] could not save catalog:', err.message); }
  if (!allFailed) await syncZebraCatalogReleases(zebraCatalog, fleet);
  return zebraCatalog;
}

// Lists every Zebra release from the oldest fleet build onward and reads its notes,
// so each version's fixes and known issues are available without adding it by hand.
async function syncZebraCatalogReleases(catalog, fleet) {
  const store = loadZebraStore();
  // Start from the oldest fleet build on the targets' Android version. A straggler on an
  // older Android version would otherwise drag in every release for that version too.
  const androids = Object.values(fleet.targets).map((b) => zebra.parseBuildId(b).android);
  const android = androids.length ? Math.min(...androids) : null;
  let oldest = null;
  for (const d of fleet.devices) {
    const id = zebra.parseBuildId(d.build);
    if (id && id.android === android && (!oldest || zebra.compareBuilds(d.build, oldest) < 0)) oldest = d.build;
  }
  const tooOld = (build) => !oldest || zebra.compareBuilds(build, oldest) < 0;
  const before = store.releases.length;
  store.releases = store.releases.filter((r) => !(r.source === 'zebra.com' && tooOld(r.build)));
  let changed = store.releases.length !== before;
  for (const c of catalog.releases) {
    if (tooOld(c.build)) continue;
    let r = store.releases.find((x) => zebraShortId(x.build) === c.build);
    if (!r) {
      const fromUrl = /HE_FULL_UPDATE_(.+?)\.pdf$/i.exec(c.releaseNotesUrl || '');
      const build = (fromUrl && normalizeZebraBuild(fromUrl[1])) || normalizeZebraBuild(c.build);
      if (!build) continue;
      r = { build, releaseNotesUrl: null, addedAt: new Date().toISOString(), parsed: null };
      store.releases.push(r);
      changed = true;
    }
    if (r.source !== 'zebra.com') { r.source = 'zebra.com'; changed = true; }
    if (c.releaseDate && r.releaseDate !== c.releaseDate) { r.releaseDate = c.releaseDate; changed = true; }
    if (!r.releaseNotesUrl && c.releaseNotesUrl && isZebraNotesUrl(c.releaseNotesUrl)) { r.releaseNotesUrl = c.releaseNotesUrl; changed = true; }
  }
  const pending = store.releases.filter((r) => !r.parsed);
  const worker = async () => {
    for (let r = pending.shift(); r; r = pending.shift()) {
      try { await parseZebraRelease(r); changed = true; }
      catch (err) { console.error(`[zebra] notes for ${r.build}:`, err.message); }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  if (changed) saveZebraStore(store);
}

app.get('/api/zebra/latest', async (req, res) => {
  try {
    const fleet = await getZebraFleet();
    const catalog = await getZebraCatalog(req.query.refresh === '1', fleet);
    const models = [...new Set(fleet.devices.map((d) => d.model))].sort().map((model) => {
      const page = ZEBRA_MODEL_PAGES[model];
      const target = fleet.targets[model] || null;
      const published = catalog.releases.filter((r) => r.models.includes(model));
      const pick = (r) => ({ build: r.build, releaseDate: r.releaseDate, releaseNotesUrl: r.releaseNotesUrl });
      return {
        model,
        devices: fleet.devices.filter((d) => d.model === model).length,
        target,
        supported: !!page,
        pageUrl: page ? `https://www.zebra.com${ZEBRA_SUPPORT_PATH}/${page.slug}.html` : null,
        latest: published.length ? pick(published[0]) : null,
        newer: target ? published.filter((r) => zebra.compareBuilds(r.build, target) > 0).map(pick) : [],
      };
    });
    res.json({ checkedAt: catalog.checkedAt, lastAttemptAt: catalog.lastAttemptAt || null, errors: catalog.errors || [], models });
  } catch (err) {
    console.error('[/api/zebra/latest]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Everything that changed between two builds, in either order.
app.get('/api/zebra/compare', (req, res) => {
  const a = zebraShortId(req.query.from);
  const b = zebraShortId(req.query.to);
  if (!a || !b) return res.status(400).json({ error: 'Pick two builds to compare' });
  const [from, to] = zebra.compareBuilds(a, b) <= 0 ? [a, b] : [b, a];
  const store = loadZebraStore();
  const newestFirst = store.releases.slice().sort((x, y) => zebra.compareBuilds(y.build, x.build));
  const sections = zebra.collectSections(newestFirst.filter((r) => r.parsed).map((r) => r.parsed));
  const updates = zebra.sectionsBetween(sections, from, to);
  const inRange = (build) => zebra.compareBuilds(build, from) > 0 && zebra.compareBuilds(build, to) <= 0;
  const have = new Set(updates.map((s) => s.build));
  const side = (id) => {
    const r = store.releases.find((x) => zebraShortId(x.build) === id);
    return {
      build: id,
      listed: !!r,
      releaseDate: (r && r.releaseDate) || null,
      releaseNotesUrl: (r && r.releaseNotesUrl) || null,
      securityBulletin: (r && r.parsed && r.parsed.securityBulletin) || null,
      knownConstraints: r && r.parsed && Array.isArray(r.parsed.knownConstraints) ? r.parsed.knownConstraints : null,
    };
  };
  const fromSide = side(from);
  const toSide = side(to);
  res.json({
    from: fromSide,
    to: toSide,
    same: from === to,
    updates,
    matches: zebra.matchKnownIssues(updates, store.knownIssues),
    constraintsDiff: fromSide.knownConstraints && toSide.knownConstraints
      ? zebra.diffConstraints(fromSide.knownConstraints, toSide.knownConstraints) : null,
    // Builds Zebra published in this range whose changes we could not read.
    missing: [...new Set([
      ...loadZebraCatalog().releases.map((r) => r.build),
      ...store.releases.map((r) => zebraShortId(r.build)),
    ])].filter((id) => id && inRange(id) && !have.has(id)),
  });
});


app.listen(PORT, () => {
  console.log(`SOTI Dashboard running at http://localhost:${PORT}`);
});
