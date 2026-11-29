import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const SCHEDULE_PATH = path.join(ROOT_DIR, 'ota', 'exam_schedule.json');
const SOURCES_PATH = path.join(__dirname, 'exam_sources.json');
const SYNC_LOG_PATH = path.join(ROOT_DIR, 'ota', 'sync_log.json');

const REQUEST_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,application/pdf,*/*;q=0.8',
  'Accept-Language': 'en-IN,en-US;q=0.9,en;q=0.8',
};

const MONTHS = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const POSITIVE_DATE_CUES = [
  'preliminary', 'prelims', 'tier-i', 'tier i', 'tier 1',
  'phase-i', 'phase i', 'phase 1', 'exam date', 'examination',
  'scheduled on', 'scheduled for', 'conducted on', 'test date', 'cbt',
];

const NEGATIVE_KEYWORDS = [
  'apply', 'application', 'registration', 'last date', 'last date for',
  'closing date', 'notification date', 'date of notification',
  'apply online', 'fee payment', 'admit card', 'call letter',
  'result', 'scorecard', 'cut off', 'cutoff', 'interview',
  'mains', 'phase-ii', 'phase ii', 'phase 2', 'tier-ii', 'tier ii', 'tier 2',
];

export function stripHtml(html) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatIsoDate(year, month, day) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function formatUtcIsoDate(nowDate = new Date()) {
  return formatIsoDate(
    nowDate.getUTCFullYear(),
    nowDate.getUTCMonth() + 1,
    nowDate.getUTCDate(),
  );
}

export function addDaysIso(isoDate, days) {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return null;
  const [y, m, d] = isoDate.split('-').map(Number);
  const next = new Date(Date.UTC(y, m - 1, d) + days * 86400000);
  return formatUtcIsoDate(next);
}

export function rollExpiredLabel(label, expiredYear, promotedYear) {
  const text = String(label || '');
  if (!expiredYear || !promotedYear || expiredYear === promotedYear) return text;
  const escaped = expiredYear.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`\\b${escaped}\\b`, 'g'), promotedYear);
}

export function isDateInValidWindow(isoDate, nowDate = new Date()) {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return false;
  const [y, m, d] = isoDate.split('-').map(Number);
  const target = Date.UTC(y, m - 1, d);
  const today = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate());
  const maxDate = today + 450 * 86400000;
  return target >= today && target <= maxDate;
}

export function parseDatesFromText(text, nowDate = new Date()) {
  const results = [];
  const src = String(text);

  const patterns = [
    // Multi-day or single: "14 & 15 March 2027", "29 November 2026", "29th Nov 2026"
    {
      re: /\b(\d{1,2})(?:st|nd|rd|th)?(?:\s*(?:&|and|,|-|to)\s*\d{1,2}(?:st|nd|rd|th)?)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s*,?\s*(20\d{2})\b/gi,
      extract: (m) => formatIsoDate(m[3], MONTHS[m[2].toLowerCase()], m[1]),
    },
    // "Nov 29, 2026" or "November 29, 2026"
    {
      re: /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?\s*,?\s*(20\d{2})\b/gi,
      extract: (m) => formatIsoDate(m[3], MONTHS[m[1].toLowerCase()], m[2]),
    },
    // "2026-11-29"
    {
      re: /\b(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/g,
      extract: (m) => formatIsoDate(m[1], m[2], m[3]),
    },
    // "29.11.2026" or "29/11/2026"
    {
      re: /\b(0?[1-9]|[12]\d|3[01])[./](0?[1-9]|1[0-2])[./](20\d{2})\b/g,
      extract: (m) => formatIsoDate(m[3], m[2], m[1]),
    },
  ];

  for (const { re, extract } of patterns) {
    let match;
    while ((match = re.exec(src)) !== null) {
      const iso = extract(match);
      if (iso && isDateInValidWindow(iso, nowDate)) {
        results.push({
          date: iso,
          index: match.index,
          raw: match[0],
        });
      }
    }
  }
  return results;
}

export function evaluateCandidatesFromText({
  examKey,
  text,
  sourceUrl,
  sourceType = 'official',
  includePatterns = [],
  excludePatterns = [],
  dateBeforeRegex = null,
  dateAfterRegex = null,
  nowDate = new Date(),
}) {
  const candidates = parseDatesFromText(text, nowDate);
  const scored = [];
  const beforeRe = dateBeforeRegex ? new RegExp(dateBeforeRegex, 'i') : null;
  const afterRe = dateAfterRegex ? new RegExp(dateAfterRegex, 'i') : null;

  for (const cand of candidates) {
    if (beforeRe) {
      const prefix = text.slice(Math.max(0, cand.index - 120), cand.index);
      if (!beforeRe.test(prefix)) continue;
    }
    if (afterRe) {
      const suffix = text.slice(
        cand.index + cand.raw.length,
        Math.min(text.length, cand.index + cand.raw.length + 80),
      );
      if (!afterRe.test(suffix)) continue;
    }

    const start140 = Math.max(0, cand.index - 140);
    const end140 = Math.min(text.length, cand.index + cand.raw.length + 140);
    const window140 = text.slice(start140, end140);
    const lower140 = window140.toLowerCase();

    // Sentence-bounded negative keyword check within +-140 chars so adjacent sentences don't poison valid exam dates
    const preWindow = text.slice(start140, cand.index);
    const postWindow = text.slice(cand.index + cand.raw.length, end140);
    const preClause = preWindow.split(/[.\n;]/).pop() || '';
    const postClause = postWindow.split(/[.\n;]/)[0] || '';
    const localClauseLower = `${preClause} ${cand.raw} ${postClause}`.toLowerCase();

    const start240 = Math.max(0, cand.index - 240);
    const end240 = Math.min(text.length, cand.index + cand.raw.length + 240);
    const lower240 = text.slice(start240, end240).toLowerCase();

    const hasNegative =
      NEGATIVE_KEYWORDS.some((kw) => localClauseLower.includes(kw)) ||
      excludePatterns.some((kw) => localClauseLower.includes(kw.toLowerCase()));

    if (hasNegative) continue;

    const hasPositiveCue = POSITIVE_DATE_CUES.some((kw) => lower140.includes(kw));
    const hasIdentityCue =
      includePatterns.length === 0 ||
      includePatterns.some((pat) => lower240.includes(pat.toLowerCase()));

    if (!hasPositiveCue || !hasIdentityCue) continue;

    const confidence = sourceType === 'official' ? 'high' : 'medium';
    scored.push({
      examKey,
      detectedDate: cand.date,
      sourceUrl,
      snippet: window140.trim().slice(0, 220),
      confidence,
    });
  }

  return scored;
}

export function nextMonotonicRevision(currentRevision, nowDate = new Date()) {
  const y = nowDate.getUTCFullYear();
  const m = String(nowDate.getUTCMonth() + 1).padStart(2, '0');
  const d = String(nowDate.getUTCDate()).padStart(2, '0');
  const todayRev = Number(`${y}${m}${d}01`);
  return Math.max((Number(currentRevision) || 0) + 1, todayRev);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parseRetryAfterMs(headerValue, fallbackMs = 4000) {
  if (!headerValue) return fallbackMs;
  const trimmed = String(headerValue).trim();
  const secs = Number(trimmed);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(Math.max(secs * 1000, 1000), 30000);
  }
  const targetMs = Date.parse(trimmed);
  if (!Number.isNaN(targetMs)) {
    return Math.min(Math.max(targetMs - Date.now(), 1000), 30000);
  }
  return fallbackMs;
}

export function buildBingNewsRssUrl(googleRssUrl) {
  const parsed = new URL(googleRssUrl);
  const rawQuery = parsed.searchParams.get('q') || '';
  const cleanedQuery = rawQuery
    .replace(/\bsite:\S+/gi, ' ')
    .replace(/(?:\s+\b(?:OR|AND)\b)+(?=\s*(?:\)|$))/gi, '')
    .replace(/\(\s*\b(?:OR|AND)\b\s+/gi, '(')
    .replace(/\b(?:OR|AND)\b(?:\s+\b(?:OR|AND)\b)+/gi, (m) => m.split(/\s+/)[0])
    .replace(/\(\s*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `https://www.bing.com/news/search?q=${encodeURIComponent(cleanedQuery)}&format=rss&mkt=en-IN`;
}

async function fetchWithTimeout(url, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: REQUEST_HEADERS,
    });
  } finally {
    clearTimeout(timer);
  }
}

function nodeHttpGetWithTimeout(url, timeoutMs = 20000, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const transport = parsed.protocol === 'http:' ? http : https;
    const req = transport.request(
      parsed,
      { method: 'GET', headers: REQUEST_HEADERS, timeout: timeoutMs },
      (res) => {
        const status = res.statusCode || 0;
        const location = res.headers.location;
        if ([301, 302, 303, 307, 308].includes(status) && location && redirectsLeft > 0) {
          res.resume();
          const nextUrl = new URL(location, parsed).toString();
          nodeHttpGetWithTimeout(nextUrl, timeoutMs, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const headerMap = new Map(
            Object.entries(res.headers).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v.join(', ') : String(v || '')]),
          );
          resolve({
            ok: status >= 200 && status < 300,
            status,
            headers: {
              get(name) {
                return headerMap.get(String(name).toLowerCase()) || null;
              },
            },
            async text() {
              return buf.toString('utf8');
            },
            async arrayBuffer() {
              return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
            },
          });
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    req.end();
  });
}

async function fetchWithRetry(url, { timeoutMs = 20000, retries = 1, backoffMs = 1500 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetchWithTimeout(url, timeoutMs);
      if (res.ok || res.status < 500 || attempt === retries) {
        return res;
      }
      lastError = new Error(`HTTP ${res.status}`);
    } catch (err) {
      // Some Indian govt/banking WAFs reject undici HTTP/2 ALPN with ERR_SSL_UNEXPECTED_MESSAGE;
      // fall back to node:https HTTP/1.1 while preserving full TLS certificate verification.
      try {
        const res = await nodeHttpGetWithTimeout(url, timeoutMs);
        if (res.ok || res.status < 500 || attempt === retries) {
          return res;
        }
        lastError = new Error(`HTTP ${res.status}`);
      } catch (fallbackErr) {
        lastError = fallbackErr?.cause?.code
          ? new Error(`${fallbackErr.message} (${fallbackErr.cause.code})`)
          : fallbackErr;
      }
      if (attempt === retries) {
        throw lastError || err;
      }
    }
    await sleep(backoffMs);
  }
  throw lastError;
}

async function materializeResponse(res) {
  const contentType = (res.headers?.get?.('content-type') || '').toLowerCase();
  const retryAfter = res.headers?.get?.('retry-after') || null;
  const buf = typeof res.arrayBuffer === 'function'
    ? Buffer.from(await res.arrayBuffer())
    : Buffer.from(await res.text(), 'utf8');
  return {
    ok: res.ok,
    status: res.status,
    headers: {
      get(name) {
        const lower = String(name).toLowerCase();
        if (lower === 'content-type') return contentType;
        if (lower === 'retry-after') return retryAfter;
        return res.headers?.get?.(name) || null;
      },
    },
    async text() {
      return buf.toString('utf8');
    },
    async arrayBuffer() {
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    },
  };
}

async function extractTextFromResponse(res, typeHint) {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (typeHint === 'pdf' || contentType.includes('application/pdf')) {
    const buf = new Uint8Array(await res.arrayBuffer());
    const { extractText } = await import('unpdf');
    const result = await extractText(buf, { mergePages: true });
    return String(result.text || '').replace(/\s+/g, ' ').trim();
  }
  const rawBody = await res.text();
  if (typeHint === 'json' || contentType.includes('application/json')) {
    try {
      const parsed = JSON.parse(rawBody);
      if (Array.isArray(parsed?.data)) {
        return parsed.data
          .map((item) => stripHtml(`${item.headline || item.title || ''} ${item.desc || item.content || ''}`))
          .filter(Boolean)
          .join('. ');
      }
      return stripHtml(JSON.stringify(parsed));
    } catch {
      return stripHtml(rawBody);
    }
  }
  return stripHtml(rawBody);
}

export function parseRssItems(xml) {
  const items = [];
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = itemRe.exec(xml)) !== null) {
    const block = m[1];
    const title = (block.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/<!\[CDATA\[|\]\]>/g, '');
    const link = (block.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i)?.[1] || '').replace(/<!\[CDATA\[|\]\]>/g, '').trim();
    const desc = (block.match(/<description\b[^>]*>([\s\S]*?)<\/description>/i)?.[1] || '').replace(/<!\[CDATA\[|\]\]>/g, '');
    const pubDate = (block.match(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1] || '').replace(/<!\[CDATA\[|\]\]>/g, '').trim();
    items.push({
      text: stripHtml(`${title} ${desc}`),
      link,
      pubDate,
    });
  }
  return items;
}

export function applyExpiredRollover({ examKey, currentEntry, nowDate = new Date() }) {
  const todayIso = formatUtcIsoDate(nowDate);
  if (
    !currentEntry?.official_date ||
    currentEntry.official_date >= todayIso ||
    !currentEntry.next_cycle_date
  ) {
    return null;
  }

  const previousDate = currentEntry.official_date;
  const promotedDate = currentEntry.next_cycle_date;
  const newNextCycle = addDaysIso(promotedDate, 364);
  const expiredYear = previousDate.slice(0, 4);
  const promotedYear = promotedDate.slice(0, 4);

  currentEntry.official_date = promotedDate;
  currentEntry.next_cycle_date = newNextCycle;
  currentEntry.is_confirmed = false;
  if (typeof currentEntry.label === 'string') {
    currentEntry.label = rollExpiredLabel(currentEntry.label, expiredYear, promotedYear);
  }

  return { examKey, from: previousDate, to: promotedDate };
}

export async function runSync({
  dryRun = false,
  nowDate = new Date(),
  fetcher = fetchWithRetry,
  sleepFn = sleep,
  rssPaceMs = 1500,
  rss429BackoffMs = 4000,
} = {}) {
  const schedule = JSON.parse(fs.readFileSync(SCHEDULE_PATH, 'utf8'));
  const sources = JSON.parse(fs.readFileSync(SOURCES_PATH, 'utf8'));

  const responseCache = new Map();
  const rssResolvedCache = new Map();
  let lastGoogleRssAt = 0;

  async function cachedFetch(url) {
    if (responseCache.has(url)) {
      const entry = responseCache.get(url);
      if (entry.error) throw entry.error;
      return entry.response;
    }
    try {
      const raw = await fetcher(url);
      const response = await materializeResponse(raw);
      responseCache.set(url, { response });
      return response;
    } catch (error) {
      responseCache.set(url, { error });
      throw error;
    }
  }

  async function paceGoogleRss() {
    if (lastGoogleRssAt > 0 && rssPaceMs > 0) {
      const elapsed = Date.now() - lastGoogleRssAt;
      if (elapsed < rssPaceMs) {
        await sleepFn(rssPaceMs - elapsed);
      }
    }
  }

  async function fetchRssFeed(rssUrl) {
    if (rssResolvedCache.has(rssUrl)) {
      const cached = rssResolvedCache.get(rssUrl);
      if (cached.error) throw cached.error;
      return cached;
    }

    if (!rssUrl.includes('news.google.com/rss')) {
      const res = await cachedFetch(rssUrl);
      const result = { res, effectiveUrl: rssUrl };
      rssResolvedCache.set(rssUrl, result);
      return result;
    }

    try {
      await paceGoogleRss();
      let res = await materializeResponse(await fetcher(rssUrl));
      lastGoogleRssAt = Date.now();

      if (res.status === 429) {
        const waitMs = parseRetryAfterMs(res.headers.get('retry-after'), rss429BackoffMs);
        await sleepFn(waitMs);
        res = await materializeResponse(await fetcher(rssUrl));
        lastGoogleRssAt = Date.now();
      }

      if (res.status === 429) {
        const bingUrl = buildBingNewsRssUrl(rssUrl);
        const bingRes = await cachedFetch(bingUrl);
        const result = { res: bingRes, effectiveUrl: bingUrl };
        rssResolvedCache.set(rssUrl, result);
        return result;
      }

      const result = { res, effectiveUrl: rssUrl };
      rssResolvedCache.set(rssUrl, result);
      return result;
    } catch (error) {
      rssResolvedCache.set(rssUrl, { error });
      throw error;
    }
  }

  const examEntries = Object.entries(schedule.exams || {});
  const autoUpdated = [];
  const rolledOver = [];
  const pendingReview = [];
  const errors = [];
  let healthySources = 0;
  let scheduleMutated = false;

  for (const [examKey, currentEntry] of examEntries) {
    const cfg = sources[examKey];
    if (!cfg) {
      errors.push({ examKey, url: '', error: 'Unconfigured in exam_sources.json' });
      const rollover = applyExpiredRollover({ examKey, currentEntry, nowDate });
      if (rollover) {
        rolledOver.push(rollover);
        scheduleMutated = true;
      }
      continue;
    }
    if (cfg.rolling === true) {
      healthySources++;
      continue;
    }

    let foundHigh = null;
    let foundMedium = null;
    let examHasError = false;

    // Step A: Official URLs (skip when exam is explicitly marked rss_only)
    if (cfg.rss_only !== true) {
      for (const src of cfg.official_urls || []) {
        try {
          const res = await cachedFetch(src.url);
          if (!res.ok) {
            errors.push({ examKey, url: src.url, error: `HTTP ${res.status}` });
            examHasError = true;
            continue;
          }
          const text = await extractTextFromResponse(res, src.type);
          if (src.type !== 'pdf' && src.type !== 'json' && src.rss_only !== true && text.length < 150) {
            errors.push({ examKey, url: src.url, error: `Empty/JS-rendered shell (textLen=${text.length})` });
            examHasError = true;
            continue;
          }
          const cands = evaluateCandidatesFromText({
            examKey,
            text,
            sourceUrl: src.url,
            sourceType: 'official',
            includePatterns: src.include_patterns || [],
            excludePatterns: src.exclude_patterns || [],
            dateBeforeRegex: src.date_before_regex || null,
            dateAfterRegex: src.date_after_regex || null,
            nowDate,
          });
          if (cands.length > 0) {
            foundHigh = cands[0];
            break;
          }
        } catch (err) {
          errors.push({ examKey, url: src.url, error: err?.message || String(err) });
          examHasError = true;
        }
      }
    }

    // Step C: RSS Fallback if no high-confidence match
    if (!foundHigh && cfg.rss_fallback_query) {
      let currentRssUrl = cfg.rss_fallback_query;
      try {
        const { res, effectiveUrl } = await fetchRssFeed(cfg.rss_fallback_query);
        currentRssUrl = effectiveUrl;
        if (res.ok) {
          const xml = await res.text();
          const items = parseRssItems(xml);
          for (const item of items) {
            const cands = evaluateCandidatesFromText({
              examKey,
              text: item.text,
              sourceUrl: item.link || effectiveUrl,
              sourceType: 'rss',
              includePatterns: cfg.official_urls?.[0]?.include_patterns || [],
              excludePatterns: cfg.official_urls?.[0]?.exclude_patterns || [],
              nowDate,
            });
            if (cands.length > 0) {
              foundMedium = cands[0];
              break;
            }
          }
        } else {
          errors.push({ examKey, url: effectiveUrl, error: `RSS HTTP ${res.status}` });
          examHasError = true;
        }
      } catch (err) {
        errors.push({ examKey, url: currentRssUrl, error: err?.message || String(err) });
        examHasError = true;
      }
    }

    if (!examHasError) {
      healthySources++;
    }

    if (foundHigh) {
      const dateChanged = currentEntry.official_date !== foundHigh.detectedDate;
      const confirmedUpgraded = currentEntry.is_confirmed !== true;
      if (dateChanged || confirmedUpgraded) {
        autoUpdated.push({
          examKey,
          previousDate: currentEntry.official_date,
          newDate: foundHigh.detectedDate,
          sourceUrl: foundHigh.sourceUrl,
          snippet: foundHigh.snippet,
        });
        currentEntry.official_date = foundHigh.detectedDate;
        currentEntry.is_confirmed = true;
        scheduleMutated = true;
      }
    } else {
      const rollover = applyExpiredRollover({ examKey, currentEntry, nowDate });
      if (rollover) {
        rolledOver.push(rollover);
        scheduleMutated = true;
      } else if (foundMedium && foundMedium.detectedDate !== currentEntry.official_date) {
        pendingReview.push(foundMedium);
      }
    }
  }

  if (scheduleMutated) {
    schedule.revision = nextMonotonicRevision(schedule.revision, nowDate);
    schedule.updated_at = nowDate.toISOString();
    if (!dryRun) {
      fs.writeFileSync(SCHEDULE_PATH, JSON.stringify(schedule, null, 2) + '\n', 'utf8');
    }
  }

  const syncLog = {
    last_run_utc: nowDate.toISOString(),
    revision: schedule.revision,
    total_exams: examEntries.length,
    healthy_sources: healthySources,
    rolled_over: rolledOver,
    auto_updated: autoUpdated,
    pending_review: pendingReview,
    errors,
  };

  if (!dryRun) {
    fs.writeFileSync(SYNC_LOG_PATH, JSON.stringify(syncLog, null, 2) + '\n', 'utf8');
  }

  return { schedule, syncLog, scheduleMutated };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const dryRun = process.argv.includes('--dry-run');
  const asOfFlag = process.argv.find((arg) => arg.startsWith('--as-of='));
  let nowDate = new Date();
  if (asOfFlag) {
    if (!dryRun) {
      console.error('Error: --as-of=YYYY-MM-DD may only be used with --dry-run.');
      process.exit(1);
    }
    const asOfDate = asOfFlag.slice('--as-of='.length).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(asOfDate) || Number.isNaN(Date.parse(`${asOfDate}T00:00:00Z`))) {
      console.error(`Error: invalid --as-of date "${asOfDate}". Expected YYYY-MM-DD.`);
      process.exit(1);
    }
    nowDate = new Date(`${asOfDate}T00:00:00Z`);
  }

  const { schedule, syncLog, scheduleMutated } = await runSync({ dryRun, nowDate });
  console.log(
    `[OTA Sync${dryRun ? ' DRY-RUN' : ''}] as_of=${formatUtcIsoDate(nowDate)} rev=${syncLog.revision} mutated=${scheduleMutated} healthy=${syncLog.healthy_sources}/${syncLog.total_exams} auto_updated=${syncLog.auto_updated.length} rolled_over=${syncLog.rolled_over.length} pending_review=${syncLog.pending_review.length} errors=${syncLog.errors.length}`,
  );
  if (syncLog.rolled_over.length > 0) {
    const details = syncLog.rolled_over.map((r) => ({
      ...r,
      next_cycle_date: schedule.exams?.[r.examKey]?.next_cycle_date,
      is_confirmed: schedule.exams?.[r.examKey]?.is_confirmed,
      label: schedule.exams?.[r.examKey]?.label,
    }));
    console.log('Rolled Over:', JSON.stringify(details, null, 2));
  }
  if (syncLog.auto_updated.length > 0) {
    console.log('Auto Updated:', JSON.stringify(syncLog.auto_updated, null, 2));
  }
  if (syncLog.pending_review.length > 0) {
    console.log('Pending Review:', JSON.stringify(syncLog.pending_review, null, 2));
  }
  if (syncLog.errors.length > 0) {
    console.log('Errors/Fallbacks:', JSON.stringify(syncLog.errors, null, 2));
  }
}
