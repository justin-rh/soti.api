'use strict';

const fs = require('fs');
const zlib = require('zlib');
const crypto = require('crypto');

// Zebra build IDs look like 14-41-13.00-UG-U06(-STD-HEL-04).
const BUILD_RE = /(\d{2})-(\d{2})-(\d{2})\.(\d{2})-([A-Z]{2})-U(\d+)/;

function parseBuildId(str) {
  const m = BUILD_RE.exec(String(str || ''));
  if (!m) return null;
  return {
    id: m[0],
    android: Number(m[1]),
    major: Number(m[2]),
    minor: Number(m[3]),
    sub: Number(m[4]),
    track: m[5],
    patch: Number(m[6]),
  };
}

function compareBuilds(a, b) {
  const pa = typeof a === 'string' ? parseBuildId(a) : a;
  const pb = typeof b === 'string' ? parseBuildId(b) : b;
  if (!pa || !pb) return 0;
  for (const k of ['android', 'major', 'minor', 'sub', 'patch']) {
    if (pa[k] !== pb[k]) return pa[k] < pb[k] ? -1 : 1;
  }
  return 0;
}

const PAGE_HEADER_RE = /^\s*ZEBRA TECHNOLOGIES \d+\s*$/;
const SECTION_RE = /^\s*LifeGuard Update (\d{2}-\d{2}-\d{2}\.\d{2}-[A-Z]{2}-U\d+)\s*$/;
const END_RE = /^\s*(Version Information|Known Constraints|Important Links|Addendum)\s*$/;
const SUBHEAD_RE = /^\s*o\s+(New Features|Resolved Issues|Usage Notes)\s*$/;
const CONSTRAINTS_RE = /^\s*Known Constraints\s*$/;
const CONSTRAINTS_END_RE = /^\s*(Important Links|Addendum|Version Information|Device Compatibility)\s*$/;

// Splits a block of bullet text ("o ..." / "• ..." / "▪ ...") into items, joining wrapped lines.
function splitItems(lines) {
  const items = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const bullet = /^(o|•|▪|➢)\s+(.*)$/.exec(line);
    if (bullet) items.push(bullet[2].trim());
    else if (items.length) items[items.length - 1] += ' ' + line;
    else items.push(line);
  }
  return items
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s && !/^none$/i.test(s));
}

// Zebra's "Known Constraints" list: the build's known issues/limitations.
function parseKnownConstraints(lines) {
  const start = lines.findIndex((l) => CONSTRAINTS_RE.test(l));
  if (start < 0) return [];
  const block = [];
  for (const line of lines.slice(start + 1)) {
    if (CONSTRAINTS_END_RE.test(line)) break;
    block.push(line);
  }
  return splitItems(block);
}

function parseReleaseNotes(text) {
  const lines = String(text || '').split(/\r?\n/).filter((l) => !PAGE_HEADER_RE.test(l));
  const joined = lines.join('\n');

  const titleMatch = /(\d{2}-\d{2}-\d{2}\.\d{2}-[A-Z]{2}-U\d+-STD-[A-Z]{3}-\d{2}) Release/.exec(joined);
  const bulletinMatch = /Compliant up to Android Security Bulletin of ([^.\n]+)\./i.exec(joined);
  const modelsMatch = /covers ([\s\S]+?) family\s+of\s+products/i.exec(joined);

  const sections = [];
  let current = null;
  let bucket = null;
  for (const line of lines) {
    if (END_RE.test(line)) break;
    const sec = SECTION_RE.exec(line);
    if (sec) {
      current = { build: sec[1], summary: '', raw: { pre: [], 'New Features': [], 'Resolved Issues': [], 'Usage Notes': [] } };
      bucket = 'pre';
      sections.push(current);
      continue;
    }
    if (!current) continue;
    const sub = SUBHEAD_RE.exec(line);
    if (sub) { bucket = sub[1]; continue; }
    current.raw[bucket].push(line);
  }

  for (const s of sections) {
    const pre = splitItems(s.raw.pre);
    s.summary = pre.find((p) => /contains/i.test(p)) || pre[0] || '';
    s.newFeatures = splitItems(s.raw['New Features']);
    s.resolvedIssues = splitItems(s.raw['Resolved Issues']);
    s.usageNotes = splitItems(s.raw['Usage Notes']);
    delete s.raw;
  }

  return {
    build: titleMatch ? titleMatch[1] : null,
    securityBulletin: bulletinMatch ? bulletinMatch[1].trim() : null,
    models: modelsMatch ? modelsMatch[1].replace(/\s+/g, ' ').trim() : null,
    knownConstraints: parseKnownConstraints(lines),
    sections,
  };
}

// Sections strictly newer than `fromBuild` and not newer than `toBuild` (if given).
function sectionsBetween(sections, fromBuild, toBuild) {
  return (sections || []).filter((s) =>
    (!fromBuild || compareBuilds(s.build, fromBuild) > 0) &&
    (!toBuild || compareBuilds(s.build, toBuild) <= 0));
}

function matchKnownIssues(sections, knownIssues) {
  const matches = [];
  for (const issue of knownIssues || []) {
    const keywords = (issue.keywords || []).map((k) => String(k).trim().toLowerCase()).filter(Boolean);
    if (!keywords.length) continue;
    for (const s of sections || []) {
      for (const [kind, list] of [['Resolved Issues', s.resolvedIssues], ['New Features', s.newFeatures]]) {
        for (const item of list || []) {
          const lower = item.toLowerCase();
          const hit = keywords.find((k) => lower.includes(k));
          if (hit) matches.push({ issueId: issue.id, issueTitle: issue.title, build: s.build, kind, keyword: hit, item });
        }
      }
    }
  }
  return matches;
}

// Compares two Known Constraints lists: what the newer build no longer lists (fixed),
// what it adds (new), and what carries over (still open).
function diffConstraints(fromList, toList) {
  const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const fromSet = new Set((fromList || []).map(norm));
  const toSet = new Set((toList || []).map(norm));
  return {
    fixed: (fromList || []).filter((c) => !toSet.has(norm(c))),
    added: (toList || []).filter((c) => !fromSet.has(norm(c))),
    stillOpen: (toList || []).filter((c) => fromSet.has(norm(c))),
  };
}

// Newest parseable build running on each model: { model: build }.
function targetsByModel(devices) {
  const targets = {};
  for (const d of devices || []) {
    if (!parseBuildId(d.build)) continue;
    if (!targets[d.model] || compareBuilds(d.build, targets[d.model]) > 0) targets[d.model] = d.build;
  }
  return targets;
}

// Reads zebra.com's support-page download feed into LifeGuard releases:
// [{ build (short id), releaseDate, models, releaseNotesUrl }].
function parseDownloadFeed(feed) {
  const root = Array.isArray(feed) ? feed[0] : feed;
  const out = [];
  for (const item of (root && root.Download) || []) {
    if (item.categoryType !== 'Operating System') continue;
    const m = /^\s*LifeGuard Update\s+(\S+)/.exec(item.assetShortDisplayTitle || '');
    const id = m && parseBuildId(m[1]);
    if (!id) continue;
    let notes = null;
    for (const v of item.versionDownloadReferences || []) {
      const hrefs = [...String(v.helpfulLinksInformation || '').matchAll(/href="([^"]+?\.pdf)"/gi)]
        .map((x) => x[1].replace(/&amp;/g, '&'));
      notes = hrefs.find((h) => h.includes(id.id)) || notes;
    }
    if (notes && notes.startsWith('/')) notes = 'https://www.zebra.com' + notes;
    out.push({
      build: id.id,
      releaseDate: item.releaseDate || null,
      models: Array.isArray(item.productModel) ? item.productModel : [],
      releaseNotesUrl: notes,
    });
  }
  return out;
}

// One LifeGuard section per build across several releases' notes, newest build first.
// Pass the notes newest release first: the first copy of a section wins.
function collectSections(parsedList) {
  const byBuild = new Map();
  for (const parsed of parsedList || []) {
    for (const s of (parsed && parsed.sections) || []) {
      if (!byBuild.has(s.build)) byBuild.set(s.build, s);
    }
  }
  return [...byBuild.values()].sort((a, b) => compareBuilds(b.build, a.build));
}

// ─── Minimal ZIP reader (central directory only; enough for OTA metadata) ──────

function readAt(fd, length, position) {
  const buf = Buffer.alloc(length);
  const n = fs.readSync(fd, buf, 0, length, position);
  return buf.subarray(0, n);
}

function listZipEntries(fd, size) {
  const tailLen = Math.min(size, 65557);
  const tail = readAt(fd, tailLen, size - tailLen);
  const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('Not a zip file (no end-of-central-directory record)');
  let count = tail.readUInt16LE(eocd + 10);
  let cdSize = tail.readUInt32LE(eocd + 12);
  let cdOffset = tail.readUInt32LE(eocd + 16);

  if (cdOffset === 0xffffffff || count === 0xffff) {
    const loc = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x06, 0x07]));
    if (loc < 0) throw new Error('ZIP64 locator missing');
    const z64Offset = Number(tail.readBigUInt64LE(loc + 8));
    const z64 = readAt(fd, 56, z64Offset);
    count = Number(z64.readBigUInt64LE(32));
    cdSize = Number(z64.readBigUInt64LE(40));
    cdOffset = Number(z64.readBigUInt64LE(48));
  }

  const cd = readAt(fd, cdSize, cdOffset);
  const entries = [];
  let p = 0;
  for (let i = 0; i < count && p + 46 <= cd.length; i++) {
    if (cd.readUInt32LE(p) !== 0x02014b50) break;
    const method = cd.readUInt16LE(p + 10);
    let compSize = cd.readUInt32LE(p + 20);
    let uncompSize = cd.readUInt32LE(p + 24);
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    let localOffset = cd.readUInt32LE(p + 42);
    const name = cd.toString('utf8', p + 46, p + 46 + nameLen);
    const extra = cd.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen);
    for (let e = 0; e + 4 <= extra.length;) {
      const id = extra.readUInt16LE(e);
      const len = extra.readUInt16LE(e + 2);
      if (id === 0x0001) {
        let q = e + 4;
        if (uncompSize === 0xffffffff) { uncompSize = Number(extra.readBigUInt64LE(q)); q += 8; }
        if (compSize === 0xffffffff)   { compSize = Number(extra.readBigUInt64LE(q)); q += 8; }
        if (localOffset === 0xffffffff) { localOffset = Number(extra.readBigUInt64LE(q)); }
      }
      e += 4 + len;
    }
    entries.push({ name, method, compSize, uncompSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readZipEntry(fd, entry) {
  if (entry.uncompSize > 5 * 1024 * 1024) throw new Error(`Entry too large to read: ${entry.name}`);
  const local = readAt(fd, 30, entry.localOffset);
  const dataStart = entry.localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
  const data = readAt(fd, entry.compSize, dataStart);
  if (entry.method === 0) return data;
  if (entry.method === 8) return zlib.inflateRawSync(data);
  throw new Error(`Unsupported compression method ${entry.method} for ${entry.name}`);
}

function parseOtaMetadata(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

function inspectOtaZip(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const entries = listZipEntries(fd, size);
    const metaEntry = entries.find((e) => e.name === 'META-INF/com/android/metadata');
    const manifestEntry = entries.find((e) => /DeviceManifest\.xml$/.test(e.name));
    const meta = metaEntry ? parseOtaMetadata(readZipEntry(fd, metaEntry).toString('utf8')) : {};
    let models = [];
    if (manifestEntry) {
      const xml = readZipEntry(fd, manifestEntry).toString('utf8');
      const m = /<ro\.product\.model value="([^"]*)"/.exec(xml);
      if (m) models = m[1].split(',').map((s) => s.trim()).filter(Boolean);
    }
    return {
      size,
      buildId: meta['zebra-buildID'] || null,
      securityPatch: meta['post-security-patch-level'] || null,
      otaType: meta['ota-type'] || null,
      downgradeAllowed: meta['ota-downgrade'] === 'yes',
      models,
      entryNames: entries.map((e) => e.name),
    };
  } finally {
    fs.closeSync(fd);
  }
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(filePath)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex').toUpperCase()));
  });
}

module.exports = {
  parseBuildId,
  compareBuilds,
  parseReleaseNotes,
  sectionsBetween,
  matchKnownIssues,
  diffConstraints,
  targetsByModel,
  parseDownloadFeed,
  collectSections,
  inspectOtaZip,
  sha256File,
};
