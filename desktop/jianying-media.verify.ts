import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { matchMedia } from './jianying-media.ts';

const dir = await mkdtemp(join(tmpdir(), 'jy-match-'));
try {
  const segments = ['v', 'a', 'a', 'b', 'c', 'd'].map((asset_id, i) => ({
    asset_id, id: String(i), kind: 'video', volume: 1, timeline_start_us: i, timeline_duration_us: 1, track_id: 'v',
  }));
  const names = ['ok.mp4', 'one.mp4', 'two.mp4', '../ok.mp4', 'unknown.mp4', ''];
  const files = names.slice(0, 3);
  const index = join(dir, 'key_value.json');
  assert.deepEqual(await matchMedia(dir, segments, files), []);
  await writeFile(index, JSON.stringify(Object.fromEntries(names.map((materialName, i) => [i, { materialName }]))));
  assert.deepEqual(await matchMedia(dir, segments, files), [['v', 'ok.mp4']]);
  await writeFile(index, '{');
  assert.deepEqual(await matchMedia(dir, segments, files), []);
  console.log('PASS · exact approved names only, ambiguous and missing metadata skipped');
} finally { await rm(dir, { recursive: true, force: true }); }
