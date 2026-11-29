import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyExpiredRollover,
  evaluateCandidatesFromText,
  nextMonotonicRevision,
  parseDatesFromText,
  rollExpiredLabel,
  runSync,
} from './sync_exam_dates.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NOW = new Date('2026-11-26T00:00:00Z');

test('Extracts 2026-11-29 from CAT announcement and rejects registration/admit-card dates', () => {
  const sampleCat = `
    IIM CAT 2026 Official Notification:
    Last date to apply: 15 October 2026.
    Admit card: 12 November 2026.
    The Common Admission Test (CAT 2026) examination will be conducted on 29 November 2026 across 3 slots.
  `;
  const cands = evaluateCandidatesFromText({
    examKey: 'CAT',
    text: sampleCat,
    sourceUrl: 'https://iimcat.ac.in/',
    sourceType: 'official',
    includePatterns: ['CAT', 'Common Admission Test'],
    excludePatterns: ['admit card'],
    nowDate: NOW,
  });

  assert.equal(cands.length, 1);
  assert.equal(cands[0].detectedDate, '2026-11-29');
  assert.equal(cands[0].confidence, 'high');
});

test('Extracts 2027-05-24 from UPSC calendar and rejects Mains exam date', () => {
  const sampleUpsc = `
    UPSC Annual Calendar 2027:
    Civil Services (Preliminary) Examination 2027 scheduled on 24 May 2027.
    Last date for submission of application: 10 March 2027.
    Civil Services Mains exam: 20 June 2027.
  `;
  const cands = evaluateCandidatesFromText({
    examKey: 'CSAT',
    text: sampleUpsc,
    sourceUrl: 'https://upsc.gov.in/examinations/exam-calendar',
    sourceType: 'official',
    includePatterns: ['Civil Services (Preliminary)'],
    excludePatterns: ['Mains'],
    nowDate: NOW,
  });

  assert.equal(cands.length, 1);
  assert.equal(cands[0].detectedDate, '2027-05-24');
  assert.equal(cands[0].confidence, 'high');
});

test('Parses multi-day ranges and takes first exam day', () => {
  const dates = parseDatesFromText('IBPS Clerk Prelims scheduled on 14 & 15 March 2027', NOW);
  assert.equal(dates.length, 1);
  assert.equal(dates[0].date, '2027-03-14');
});

test('Monotonic revision bump advances cleanly and retired exams (GMAT/GRE) are excluded from exam_sources', () => {
  const rev1 = nextMonotonicRevision(1, NOW);
  assert.equal(rev1, 2026112601);
  const rev2 = nextMonotonicRevision(2026112601, NOW);
  assert.equal(rev2, 2026112602);

  const sources = JSON.parse(fs.readFileSync(path.join(__dirname, 'exam_sources.json'), 'utf8'));
  const schedule = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'ota', 'exam_schedule.json'), 'utf8'));
  assert.equal(sources.GMAT, undefined);
  assert.equal(sources.GRE, undefined);
  for (const key of Object.keys(schedule.exams || {})) {
    assert.ok(sources[key], `Missing exam_sources.json entry for ${key}`);
  }
});

test('Expired-date rollover promotes next_cycle_date, adds +364d, clears confirmation, and increments label year', () => {
  const catEntry = {
    official_date: '2026-11-29',
    next_cycle_date: '2027-11-28',
    label: 'CAT 2026 (Expected)',
    is_confirmed: true,
    directive: 'Drill L3 sets.',
  };
  const rollover = applyExpiredRollover({
    examKey: 'CAT',
    currentEntry: catEntry,
    nowDate: new Date('2026-11-30T00:00:00Z'),
  });

  assert.deepEqual(rollover, { examKey: 'CAT', from: '2026-11-29', to: '2027-11-28' });
  assert.equal(catEntry.official_date, '2027-11-28');
  assert.equal(catEntry.next_cycle_date, '2028-11-26');
  assert.equal(catEntry.is_confirmed, false);
  assert.equal(catEntry.label, 'CAT 2027 (Expected)');
  assert.equal(rollExpiredLabel('CAT 2026 (Expected)', '2026', '2027'), 'CAT 2027 (Expected)');
});

test('dateBeforeRegex and dateAfterRegex ignore adjacent rows and notification dates in UPSC calendar', () => {
  const upscTable = '4. CBI (DSP) LDCE 16.12.2026 05.01.2027 27.02.2027 (Saturday) 2 DAY 7. N.D.A. & N.A. Examination (I), 2027 02.12.2026 22.12.2026 11.04.2027 (Sunday) 1 DAY';
  const cands = evaluateCandidatesFromText({
    examKey: 'NDA',
    text: upscTable,
    sourceUrl: 'https://www.upsc.gov.in/uploads/2026/06/Calendar-Year-2027-Engl-200526.pdf',
    sourceType: 'official',
    includePatterns: ['N.D.A. & N.A. Examination (I)'],
    excludePatterns: ['SSB', 'Result', '(II)'],
    dateBeforeRegex: 'N\\.D\\.A\\.\\s*&\\s*N\\.A\\.\\s*Examination\\s*\\(I\\).{0,50}$',
    dateAfterRegex: '^\\s*\\((?:Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\\)',
    nowDate: NOW,
  });

  assert.equal(cands.length, 1);
  assert.equal(cands[0].detectedDate, '2027-04-11');
});

test('Dry-run flags empty HTML shells while respecting rss_only sources', async () => {
  const mockFetcher = async (url) => {
    if (url.includes('news.google.com')) {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/xml' },
        text: async () => '<rss><channel></channel></rss>',
      };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'text/html' },
      text: async () => '<html><body><div id="app"></div></body></html>',
    };
  };

  const { syncLog, scheduleMutated } = await runSync({
    dryRun: true,
    nowDate: new Date('2026-11-30T00:00:00Z'),
    fetcher: mockFetcher,
  });

  assert.equal(scheduleMutated, true);
  assert.equal(syncLog.total_exams, 22);
  assert.ok(syncLog.rolled_over.some((r) => r.examKey === 'CAT' && r.from === '2026-11-29' && r.to === '2027-11-28'));
  assert.ok(!syncLog.errors.some((e) => e.examKey === 'CAT'), 'rss_only CAT should not trigger empty-shell error');
  assert.ok(syncLog.errors.some((e) => e.examKey === 'IBPS_PO' && e.error.includes('Empty/JS-rendered shell')));
});
