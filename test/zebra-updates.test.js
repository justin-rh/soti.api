'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseBuildId, compareBuilds, parseReleaseNotes, sectionsBetween, matchKnownIssues, diffConstraints,
} = require('../lib/zebra-updates');

const NOTES = `
ZEBRA TECHNOLOGIES 1
Release Notes – Zebra Android 14
14-41-13.00-UG-U06-STD-HEL-04 Release (GMS)
Highlights
This Android 14 GMS release covers MC20, MC9300,
MC3300x & WT6300 family
of products.
Security Updates
This build is Compliant up to Android Security Bulletin of July 05, 2026.
LifeGuard Update 14-41-13.00-UG-U06
➢ LifeGuard Update 14-41-13.00-UG-U06 contains security updates.
o New Features
o None
o Resolved Issues
o None
o Usage Notes
o None
LifeGuard Update 14-41-13.00-UG-U00
➢ LifeGuard Update 14-41-13.00-UG-U00 contains security updates and bug fixes.
o New Features
o Scanner Framework
o Added support for GS1 Digital Link barcodes, turning GTINs into web-enabled
identifiers.
ZEBRA TECHNOLOGIES 5
o Resolved Issues
o SPR-59352 - Resolved an issue wherein Apps would stop scanning intermittently.
o SPR-59486 - Resolved an issue wherein double trigger feature was not
working with RS6100.
o Usage Notes
o None
LifeGuard Update 14-32-12.00-UG-U06
➢ LifeGuard Update 14-32-12.00-UG-U06 contains security updates.
o New Features
o None
o Resolved Issues
o SPR-1 - Old fix.
o Usage Notes
o None
Version Information
LifeGuard Update 99-99-99.00-UG-U99
Known Constraints
o Dessert Upgrade to A14 will have Enterprise reset because of Encryption change from FDE to
FBE.
o This software does not support Mifare ultralight 64 bytes/512-bit NFC card
Important Links
o Not a constraint
`;

test('parseBuildId extracts parts from full and short ids', () => {
  const b = parseBuildId('14-41-13.00-UG-U06-STD-HEL-04');
  assert.deepEqual(b, { id: '14-41-13.00-UG-U06', android: 14, major: 41, minor: 13, sub: 0, track: 'UG', patch: 6 });
  assert.equal(parseBuildId('not a build'), null);
});

test('compareBuilds orders by release then LifeGuard patch', () => {
  assert.equal(compareBuilds('14-32-12.00-UG-U06', '14-41-13.00-UG-U03'), -1);
  assert.equal(compareBuilds('14-41-13.00-UG-U03', '14-41-13.00-UG-U06'), -1);
  assert.equal(compareBuilds('14-41-13.00-UG-U06-STD-HEL-04', '14-41-13.00-UG-U06'), 0);
  assert.equal(compareBuilds('14-41-13.00-UG-U06', '14-23-05.00-UG-U00'), 1);
});

test('parseReleaseNotes reads header, bulletin, models and sections', () => {
  const r = parseReleaseNotes(NOTES);
  assert.equal(r.build, '14-41-13.00-UG-U06-STD-HEL-04');
  assert.equal(r.securityBulletin, 'July 05, 2026');
  assert.match(r.models, /MC9300/);
  assert.deepEqual(r.sections.map((s) => s.build), ['14-41-13.00-UG-U06', '14-41-13.00-UG-U00', '14-32-12.00-UG-U06']);

  const u06 = r.sections[0];
  assert.match(u06.summary, /contains security updates/);
  assert.deepEqual(u06.resolvedIssues, []);

  const u00 = r.sections[1];
  assert.equal(u00.resolvedIssues.length, 2);
  assert.equal(u00.resolvedIssues[1], 'SPR-59486 - Resolved an issue wherein double trigger feature was not working with RS6100.');
  assert.ok(u00.newFeatures.some((f) => f.includes('web-enabled identifiers')));
});

test('sectionsBetween keeps only updates newer than the fleet build', () => {
  const { sections } = parseReleaseNotes(NOTES);
  const between = sectionsBetween(sections, '14-32-12.00-UG-U06-STD-HEL-04', '14-41-13.00-UG-U06');
  assert.deepEqual(between.map((s) => s.build), ['14-41-13.00-UG-U06', '14-41-13.00-UG-U00']);
});

test('matchKnownIssues finds keyword hits, case-insensitive', () => {
  const { sections } = parseReleaseNotes(NOTES);
  const matches = matchKnownIssues(sections, [
    { id: 'scan', title: 'Intermittent scan failure', keywords: ['Stop Scanning'] },
    { id: 'none', title: 'No keywords', keywords: [] },
  ]);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].issueId, 'scan');
  assert.equal(matches[0].build, '14-41-13.00-UG-U00');
  assert.equal(matches[0].kind, 'Resolved Issues');
});

test('parseReleaseNotes reads Known Constraints and diffConstraints compares builds', () => {
  const { knownConstraints } = parseReleaseNotes(NOTES);
  assert.deepEqual(knownConstraints, [
    'Dessert Upgrade to A14 will have Enterprise reset because of Encryption change from FDE to FBE.',
    'This software does not support Mifare ultralight 64 bytes/512-bit NFC card',
  ]);
  const d = diffConstraints(knownConstraints, [knownConstraints[1], 'New limitation']);
  assert.deepEqual(d.fixed, [knownConstraints[0]]);
  assert.deepEqual(d.added, ['New limitation']);
  assert.deepEqual(d.stillOpen, [knownConstraints[1]]);
});
