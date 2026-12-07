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
  schema_version: 1,
  enabled: false,
  section_label: 'MORE FROM MOCKBIRD',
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

test('toggle_switch flips enabled without altering existing items', () => {
  const live = applySpotlightUpdate(BASE_MANIFEST, {
    mode: 'toggle_switch',
    enabled: 'true',
  });
  assert.equal(live.enabled, true);
  assert.equal(live.items.length, 1);
  assert.equal(live.items[0].id, 'mockbird_playables');

  const hidden = applySpotlightUpdate(live, {
    mode: 'toggle_switch',
    enabled: 'false',
  });
  assert.equal(hidden.enabled, false);
});

test('upsert_app adds new item with pipe-separated highlights and enforces max 3 items', () => {
  const oneAdded = applySpotlightUpdate(BASE_MANIFEST, {
    mode: 'upsert_app',
    enabled: 'true',
    item_id: 'mockbird_notes',
    title: 'MOCKBIRD Notes',
    highlights: 'Fast sync | Offline ready',
    external_url: 'https://play.google.com/store/apps/details?id=com.mockbird.notes',
  });
  assert.equal(oneAdded.items.length, 2);
  assert.deepEqual(oneAdded.items[1].highlights, ['Fast sync', 'Offline ready']);

  const twoAdded = applySpotlightUpdate(oneAdded, {
    mode: 'upsert_app',
    item_id: 'third_app',
    title: 'Third App',
    action_type: 'external_url',
    external_url: 'https://abhinab01.github.io/',
  });
  assert.equal(twoAdded.items.length, 3);

  assert.throws(() => {
    applySpotlightUpdate(twoAdded, {
      mode: 'upsert_app',
      item_id: 'fourth_app',
      title: 'Fourth App',
    });
  }, /maximum of 3 items/i);
});

test('remove_item removes by id and https-only URL validation rejects insecure schemes', () => {
  const removed = applySpotlightUpdate(BASE_MANIFEST, {
    mode: 'remove_item',
    item_id: 'mockbird_playables',
  });
  assert.equal(removed.items.length, 0);

  assert.equal(isSafeHttpsUrl('https://play.google.com/store/apps/details?id=com.mockbirdplayables.app'), true);
  assert.equal(isSafeHttpsUrl('http://example.com'), false);
  assert.equal(isSafeHttpsUrl('javascript:alert(1)'), false);

  assert.throws(() => {
    applySpotlightUpdate(BASE_MANIFEST, {
      mode: 'upsert_app',
      item_id: 'mockbird_playables',
      external_url: 'http://insecure.example.com',
    });
  }, /https:\/\//i);
});

test('validateManifest checks schema_version and runFromEnv writes updated file', () => {
  assert.throws(() => validateManifest({ ...BASE_MANIFEST, schema_version: 2 }), /schema_version/i);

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
  const saved = JSON.parse(fs.readFileSync(tmpFile, 'utf8'));
  assert.equal(saved.enabled, true);
});
