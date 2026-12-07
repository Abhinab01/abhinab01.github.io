import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applySpotlightUpdate,
  isSafeHttpsUrl,
  runFromEnv,
  validateManifest,
} from './update_drawer_spotlight.mjs';

const BASE_MANIFEST = {
  schema_version: 2,
  enabled: false,
  section_label: 'MORE FROM MOCKBIRD',
  max_visible_in_drawer: 3,
  refresh_ttl_hours: 12,
  items: [
    {
      id: 'mockbird_playables',
      title: 'MOCKBIRD Playables',
      subtitle: 'Now live on Google Play',
      badge: 'LIVE',
      emoji: '🎮',
      accent_hex: '#F59E0B',
      action_type: 'rich_sheet',
      sheet_title: 'MOCKBIRD Playables',
      sheet_body: 'Take a sharp break.',
      highlights: ['Offline', 'Zero subscriptions'],
      cta_label: 'Get on Google Play',
      external_url: 'https://play.google.com/store/apps/details?id=com.mockbirdplayables.app',
    },
  ],
};

test('toggle_switch flips enabled and preserves schema_version 1 & 2', () => {
  const live = applySpotlightUpdate(BASE_MANIFEST, {
    mode: 'toggle_switch',
    enabled: 'true',
  });
  assert.equal(live.enabled, true);
  assert.equal(live.schema_version, 2);

  const v1 = validateManifest({ ...BASE_MANIFEST, schema_version: 1 });
  assert.equal(v1.schema_version, 1);
});

test('upsert_app adds items up to 20 and rejects > 20', () => {
  let m = BASE_MANIFEST;
  for (let i = 2; i <= 20; i++) {
    m = applySpotlightUpdate(m, {
      mode: 'upsert_app',
      item_id: `app_${i}`,
      title: `App ${i}`,
      external_url: 'https://abhinab01.github.io/',
    });
  }
  assert.equal(m.items.length, 20);

  assert.throws(() => {
    applySpotlightUpdate(m, {
      mode: 'upsert_app',
      item_id: 'app_21',
      title: 'App 21',
    });
  }, /maximum of 20 items/i);
});

test('validates https across external_url, image_url, platform_urls, secondary_actions, and catalog_items', () => {
  assert.equal(isSafeHttpsUrl('https://play.google.com/store/apps/details?id=com.mockbirdplayables.app'), true);
  assert.equal(isSafeHttpsUrl('http://example.com'), false);

  assert.throws(() => {
    validateManifest({
      ...BASE_MANIFEST,
      items: [{ id: 'x', title: 'X', image_url: 'http://bad.example.com/a.png' }],
    });
  }, /image_url/i);

  assert.throws(() => {
    validateManifest({
      ...BASE_MANIFEST,
      items: [{ id: 'x', title: 'X', platform_urls: { android: 'http://bad.example.com' } }],
    });
  }, /platform_urls\.android/i);

  assert.throws(() => {
    validateManifest({
      ...BASE_MANIFEST,
      items: [{
        id: 'x',
        title: 'X',
        secondary_actions: [{ label: 'More', action_type: 'external_url', external_url: 'javascript:alert(1)' }],
      }],
    });
  }, /secondary_actions\[0\]\.external_url/i);

  assert.throws(() => {
    validateManifest({
      ...BASE_MANIFEST,
      items: [{
        id: 'hub',
        title: 'Hub',
        action_type: 'catalog_sheet',
        catalog_items: [{ id: 'sub', title: 'Sub', external_url: 'http://insecure.test' }],
      }],
    });
  }, /catalog_items\[0\]\.external_url/i);
});

test('validateManifest checks schema_version and runFromEnv writes updated file', () => {
  assert.throws(() => validateManifest({ ...BASE_MANIFEST, schema_version: 3 }), /schema_version/i);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spotlight-'));
  const tmpFile = path.join(tmpDir, 'drawer_spotlight.json');
  fs.writeFileSync(tmpFile, JSON.stringify(BASE_MANIFEST, null, 2));

  const out = runFromEnv({
    manifestPath: tmpFile,
    env: {
      SPOTLIGHT_MODE: 'toggle_switch',
      SPOTLIGHT_ENABLED: 'true',
      SPOTLIGHT_SECTION_LABEL: 'FEATURED APPS',
    },
  });
  assert.equal(out.enabled, true);
  assert.equal(out.section_label, 'FEATURED APPS');
});
