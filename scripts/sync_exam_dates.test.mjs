import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyExpiredRollover,
  buildBingNewsRssUrl,
  evaluateCandidatesFromText,
  nextMonotonicRevision,
  parseDatesFromText,
  parseRssItems,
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

  const { syncLog } = await runSync({
    dryRun: true,
    nowDate: new Date('2026-12-05T00:00:00Z'),
    fetcher: mockFetcher,
    sleepFn: async () => {},
    rssPaceMs: 0,
    rss429BackoffMs: 0,
  });

  assert.equal(syncLog.total_exams, 26);
  assert.ok(!syncLog.errors.some((e) => e.examKey === 'CAT'), 'rss_only CAT should not trigger empty-shell error');
  assert.ok(syncLog.errors.some((e) => e.examKey === 'IBPS_PO' && e.error.includes('Empty/JS-rendered shell')));
});

test('URL response cache deduplicates shared official URLs and Bing News RSS fallback recovers from Google 429', async () => {
  const fetchCounts = new Map();
  const sleepCalls = [];
  const validHtml = '<html><body><main>' + 'Official examination portal update notice. '.repeat(10) + '</main></body></html>';
  const bingXml = `<?xml version="1.0" encoding="utf-8"?>
    <rss version="2.0"><channel>
      <item>
        <title>SBI PO Preliminary Examination Scheduled on 24 January 2027</title>
        <link>http://www.bing.com/news/apiclick.aspx?url=https%3A%2F%2Fexample.com%2Fsbi-po</link>
        <description>State Bank of India Probationary Officers Preliminary exam date confirmed for 24 January 2027.</description>
        <pubDate>Sun, 29 Nov 2026 08:00:00 GMT</pubDate>
      </item>
    </channel></rss>`;

  const parsedBing = parseRssItems(bingXml);
  assert.equal(parsedBing.length, 1);
  assert.equal(parsedBing[0].pubDate, 'Sun, 29 Nov 2026 08:00:00 GMT');
  assert.match(parsedBing[0].text, /24 January 2027/);

  const bingUrl = buildBingNewsRssUrl('https://news.google.com/rss/search?q=%22SBI+PO%22+prelims+exam+date+site:sbi.co.in+OR+site:pib.gov.in&hl=en-IN');
  assert.equal(
    bingUrl,
    'https://www.bing.com/news/search?q=%22SBI%20PO%22%20prelims%20exam%20date&format=rss&mkt=en-IN',
  );

  const mockFetcher = async (url) => {
    fetchCounts.set(url, (fetchCounts.get(url) || 0) + 1);
    if (url.includes('news.google.com/rss')) {
      return {
        ok: false,
        status: 429,
        headers: { get: (k) => (k.toLowerCase() === 'retry-after' ? '2' : 'text/html') },
        text: async () => 'Too Many Requests',
      };
    }
    if (url.includes('bing.com/news/search') && url.includes('SBI%20PO') && url.includes('prelims')) {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/rss+xml' },
        text: async () => bingXml,
      };
    }
    if (url.includes('bing.com/news/search')) {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/rss+xml' },
        text: async () => '<rss><channel></channel></rss>',
      };
    }
    if (url.includes('.pdf')) {
      const minimalPdf = `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer << /Size 4 /Root 1 0 R >>\nstartxref\n190\n%%EOF`;
      const pdfBuf = Buffer.from(minimalPdf, 'utf8');
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/pdf' },
        arrayBuffer: async () => pdfBuf.buffer.slice(pdfBuf.byteOffset, pdfBuf.byteOffset + pdfBuf.byteLength),
      };
    }
    if (url.includes('ssc.gov.in/api/')) {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify({ statusCode: '200', data: [{ headline: 'General SSC Advisory' }] }),
      };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'text/html' },
      text: async () => validHtml,
    };
  };

  const { syncLog } = await runSync({
    dryRun: true,
    nowDate: new Date('2026-11-29T00:00:00Z'),
    fetcher: mockFetcher,
    sleepFn: async (ms) => {
      sleepCalls.push(ms);
    },
    rssPaceMs: 0,
    rss429BackoffMs: 4000,
  });

  // Shared official URLs must be fetched only once across all 22 exams
  assert.equal(fetchCounts.get('https://opportunities.rbi.org.in/Scripts/vacancies.aspx'), 1);
  assert.equal(fetchCounts.get('https://www.sebi.gov.in/sebiweb/about/AboutAction.do?doVacancies=yes'), 1);
  assert.equal(fetchCounts.get('https://www.ibps.in/index.php/crp-po-mt/'), 1);
  assert.equal(fetchCounts.get('https://www.upsc.gov.in/uploads/2026/06/Calendar-Year-2027-Engl-200526.pdf'), 1);

  // Retry-After: 2s -> 2000ms backoff respected before Bing fallback
  assert.ok(sleepCalls.includes(2000));
  assert.equal(syncLog.errors.length, 0);
  assert.equal(syncLog.healthy_sources, 26);
  assert.ok(
    syncLog.pending_review.some((p) => p.examKey === 'SBI_PO_PRELIMS' && p.detectedDate === '2027-01-24'),
    'Expected SBI_PO_PRELIMS candidate parsed from Bing News RSS fallback',
  );
});

test('JEE_MAIN_MATHS & JEE_ADVANCED_MATHS are configured at top of exam_schedule.json and exam_sources.json with confirmed 2027 dates', async () => {
  const sources = JSON.parse(fs.readFileSync(path.join(__dirname, 'exam_sources.json'), 'utf8'));
  const schedule = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'ota', 'exam_schedule.json'), 'utf8'));

  const examKeys = Object.keys(schedule.exams || {});
  assert.equal(examKeys[0], 'JEE_MAIN_MATHS');
  assert.equal(examKeys[1], 'JEE_ADVANCED_MATHS');
  assert.equal(examKeys[2], 'CAT');

  assert.equal(schedule.exams.JEE_MAIN_MATHS.official_date, '2027-01-20');
  assert.equal(schedule.exams.JEE_MAIN_MATHS.next_cycle_date, '2027-04-02');
  assert.equal(schedule.exams.JEE_MAIN_MATHS.is_confirmed, true);
  assert.equal(schedule.exams.JEE_MAIN_MATHS.source_url, 'https://jeemain.nta.nic.in/');

  assert.equal(schedule.exams.JEE_ADVANCED_MATHS.official_date, '2027-05-23');
  assert.equal(schedule.exams.JEE_ADVANCED_MATHS.next_cycle_date, '2028-05-21');
  assert.equal(schedule.exams.JEE_ADVANCED_MATHS.is_confirmed, true);
  assert.equal(schedule.exams.JEE_ADVANCED_MATHS.source_url, 'https://jeeadv.ac.in/');

  assert.equal(sources.JEE_MAIN_MATHS.official_urls[0].url, 'https://jeemain.nta.nic.in/');
  assert.equal(sources.JEE_ADVANCED_MATHS.official_urls[0].url, 'https://jeeadv.ac.in/');

  // Confirmed 2027 dates are preserved when portals have no conflicting date
  const validHtml = '<html><body><main>' + 'NTA JEE Main and IIT Delhi JEE Advanced official portal notice. '.repeat(6) + '</main></body></html>';
  const mockFetcher = async (url) => {
    if (url.includes('.pdf')) {
      const minimalPdf = `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer << /Size 4 /Root 1 0 R >>\nstartxref\n190\n%%EOF`;
      const pdfBuf = Buffer.from(minimalPdf, 'utf8');
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/pdf' },
        arrayBuffer: async () => pdfBuf.buffer.slice(pdfBuf.byteOffset, pdfBuf.byteOffset + pdfBuf.byteLength),
      };
    }
    if (url.includes('news.google.com')) {
      return { ok: true, status: 200, headers: { get: () => 'application/xml' }, text: async () => '<rss><channel></channel></rss>' };
    }
    return { ok: true, status: 200, headers: { get: () => 'text/html' }, text: async () => validHtml };
  };

  const { schedule: postSchedule, syncLog } = await runSync({
    dryRun: true,
    nowDate: new Date('2026-12-05T00:00:00Z'),
    fetcher: mockFetcher,
    sleepFn: async () => {},
    rssPaceMs: 0,
    rss429BackoffMs: 0,
  });

  assert.equal(syncLog.total_exams, 26);
  assert.equal(syncLog.healthy_sources, 26);
  assert.equal(postSchedule.exams.JEE_MAIN_MATHS.official_date, '2027-01-20');
  assert.equal(postSchedule.exams.JEE_ADVANCED_MATHS.official_date, '2027-05-23');
});
