import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MANIFEST_PATH = path.resolve(__dirname, '../ota/drawer_spotlight.json');

export function isSafeHttpsUrl(url) {
  if (url === undefined || url === null) return true;
  const trimmed = String(url).trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('Manifest must be a JSON object.');
  }
  if (manifest.schema_version !== 1) {
    throw new Error(`schema_version must be 1 (got ${manifest.schema_version}).`);
  }
  if (typeof manifest.enabled !== 'boolean') {
    throw new Error('enabled must be a boolean.');
  }
  if (!Array.isArray(manifest.items)) {
    throw new Error('items must be an array.');
  }
  if (manifest.items.length > 3) {
    throw new Error(`At most 3 spotlight items allowed (got ${manifest.items.length}).`);
  }
  for (const [idx, item] of manifest.items.entries()) {
    if (!item || typeof item !== 'object') {
      throw new Error(`items[${idx}] must be an object.`);
    }
    if (!String(item.id ?? '').trim()) {
      throw new Error(`items[${idx}].id is required.`);
    }
    if (!String(item.title ?? '').trim()) {
      throw new Error(`items[${idx}].title is required.`);
    }
    if (item.external_url && !isSafeHttpsUrl(item.external_url)) {
      throw new Error(`items[${idx}].external_url must be a valid https:// URL.`);
    }
    if (item.expires_at && Number.isNaN(Date.parse(item.expires_at))) {
      throw new Error(`items[${idx}].expires_at must be a valid ISO-8601 date.`);
    }
  }
  return manifest;
}

export function applySpotlightUpdate(currentManifest, opts = {}) {
  const next = {
    schema_version: 1,
    enabled: Boolean(currentManifest?.enabled),
    ...(currentManifest?.section_label ? { section_label: String(currentManifest.section_label) } : {}),
    items: Array.isArray(currentManifest?.items)
      ? currentManifest.items.map((it) => ({ ...it }))
      : [],
  };

  const mode = (opts.mode || 'toggle_switch').trim();
  if (opts.enabled !== undefined && opts.enabled !== '') {
    next.enabled = opts.enabled === true || String(opts.enabled).toLowerCase() === 'true';
  }
  if (opts.section_label !== undefined && String(opts.section_label).trim() !== '') {
    next.section_label = String(opts.section_label).trim();
  }

  if (mode === 'toggle_switch') {
    return validateManifest(next);
  }

  const itemId = String(opts.item_id ?? '').trim();
  if (!itemId) {
    throw new Error('item_id is required for upsert_app / remove_item.');
  }

  if (mode === 'remove_item') {
    next.items = next.items.filter((it) => it.id !== itemId);
    return validateManifest(next);
  }

  if (mode === 'upsert_app') {
    const existingIdx = next.items.findIndex((it) => it.id === itemId);
    const base = existingIdx >= 0 ? { ...next.items[existingIdx] } : { id: itemId };

    const strFields = [
      'title',
      'subtitle',
      'badge',
      'emoji',
      'accent_hex',
      'action_type',
      'sheet_title',
      'sheet_body',
      'cta_label',
      'external_url',
      'internal_route',
      'expires_at',
    ];
    for (const f of strFields) {
      if (opts[f] !== undefined && String(opts[f]).trim() !== '') {
        base[f] = String(opts[f]).trim();
      }
    }
    if (!base.action_type) base.action_type = 'rich_sheet';

    if (opts.highlights !== undefined && String(opts.highlights).trim() !== '') {
      base.highlights = String(opts.highlights)
        .split('|')
        .map((s) => s.trim())
        .filter(Boolean);
    }

    if (existingIdx >= 0) {
      next.items[existingIdx] = base;
    } else {
      if (next.items.length >= 3) {
        throw new Error('Cannot add item: already at maximum of 3 items.');
      }
      next.items.push(base);
    }
    return validateManifest(next);
  }

  throw new Error(`Unsupported mode: ${mode}`);
}

export function runFromEnv({
  manifestPath = DEFAULT_MANIFEST_PATH,
  env = process.env,
} = {}) {
  const raw = fs.readFileSync(manifestPath, 'utf8');
  const current = JSON.parse(raw);
  const updated = applySpotlightUpdate(current, {
    mode: env.SPOTLIGHT_MODE || 'toggle_switch',
    enabled: env.SPOTLIGHT_ENABLED,
    section_label: env.SPOTLIGHT_SECTION_LABEL,
    item_id: env.SPOTLIGHT_ITEM_ID,
    title: env.SPOTLIGHT_TITLE,
    subtitle: env.SPOTLIGHT_SUBTITLE,
    badge: env.SPOTLIGHT_BADGE,
    emoji: env.SPOTLIGHT_EMOJI,
    accent_hex: env.SPOTLIGHT_ACCENT_HEX,
    action_type: env.SPOTLIGHT_ACTION_TYPE,
    sheet_title: env.SPOTLIGHT_SHEET_TITLE,
    sheet_body: env.SPOTLIGHT_SHEET_BODY,
    highlights: env.SPOTLIGHT_HIGHLIGHTS,
    cta_label: env.SPOTLIGHT_CTA_LABEL,
    external_url: env.SPOTLIGHT_EXTERNAL_URL,
    internal_route: env.SPOTLIGHT_INTERNAL_ROUTE,
    expires_at: env.SPOTLIGHT_EXPIRES_AT,
  });
  fs.writeFileSync(manifestPath, JSON.stringify(updated, null, 2) + '\n', 'utf8');
  return updated;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = runFromEnv();
  console.log(
    `Updated drawer_spotlight.json: enabled=${result.enabled}, items=${result.items.length}`
  );
}
