// Real filesystem, deterministic CLI stub. No user profile or draft library.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { draftStatus, saveJianyingDraft } from './jianying-save.ts';

const base = await realpath(await mkdtemp(join(tmpdir(), 'ecc-deltas-')));
const draftsDir = join(base, 'com.lveditor.draft');
const calls: string[] = [];
let fail = false;
async function run(args: string[]) {
  const [op, arg] = args;
  calls.push(op);
  const folder = op === 'init' ? join(args[args.indexOf('--drafts') + 1], arg) : arg;
  async function mirror(d: unknown) {
    for (const file of ['draft_content.json', 'draft_info.json']) await writeFile(join(folder, file), JSON.stringify(d));
  }
  if (op === 'init') {
    await mkdir(folder);
    const id = randomUUID();
    await writeFile(join(folder, 'draft_meta_info.json'), JSON.stringify({ draft_id: id }));
    await mirror({ id, tracks: [], materials: { texts: [] }, fps: 30, canvas_config: { width: 1280, height: 720 } });
    return { ok: true, draft_path: folder };
  }
  assert.equal(op, 'import-srt');
  if (fail) return { ok: false, error: 'simulated failure' };
  const d = JSON.parse(await readFile(join(folder, 'draft_content.json'), 'utf8'));
  const text = (await readFile(args[2], 'utf8')).trim().split('\n')[2];
  const id = randomUUID(),
    material_id = randomUUID();
  const range = { start: 0, duration: 1e6 };
  const s = { id, material_id, extra_material_refs: [], target_timerange: range, source_timerange: range };
  d.tracks.push({ id: randomUUID(), name: args[args.indexOf('--track-name') + 1], type: 'text', segments: [s], flag: 0 });
  d.materials.texts.push({ id: material_id, type: 'text', content: text });
  await mirror(d);
  return { ok: true, first: s, last: s };
}
try {
  await mkdir(draftsDir);
  const index = join(draftsDir, 'root_meta_info.json');
  await writeFile(index, '{"all_draft_store":[{"remote_id":9223372036854775806}]}');
  await mkdir(join(draftsDir, '测试'));
  const opts = { stateDir: join(base, 'profile'), run };
  const cue = { layer: 0, key: 'cue', lane: 'c', trackName: '同名', text: '字幕', startMs: 0, endMs: 1000 };
  const title = { ...cue, layer: 1, key: 'title', kind: 'text' as const, text: '标题' };
  const req = {
    projectId: 'p',
    timelineId: 't',
    draftsDir,
    draftName: '测试',
    fps: 30,
    width: 1280,
    height: 720,
    items: [],
    captions: [cue, title],
  };
  const save = () => saveJianyingDraft(req, opts);
  const first = await save();
  assert(first.ok, first.error);
  assert.equal(first.draftName, '测试 (2)');
  assert.equal(first.mode, 'created');
  const folder = first.draftPath;
  const path = join(folder, 'draft_content.json');
  const load = async () => {
    const contents = await readFile(path, 'utf8');
    assert.equal(contents, await readFile(join(folder, 'draft_info.json'), 'utf8'));
    assert((await readFile(index, 'utf8')).includes('9223372036854775806'));
    return JSON.parse(contents);
  };
  const original = await load();
  assert.equal((await draftStatus(req, opts))?.draftPath, folder);
  assert.equal(await draftStatus({ ...req, timelineId: 'other' }, opts), null);
  const stamp = (await stat(path)).mtimeMs;
  calls.length = 0;
  assert.equal((await save()).mode, 'unchanged');
  assert.equal((await stat(path)).mtimeMs, stamp);
  assert.deepEqual(calls, []);
  cue.text = '新字幕';
  fail = true;
  assert.equal((await save()).ok, false);
  assert.deepEqual(await load(), original);
  fail = false;
  calls.length = 0;
  req.draftName = '改名后仍沿用同一份';
  const next = await save();
  assert.equal(next.changes, 1);
  assert.equal(next.draftPath, folder);
  assert.deepEqual(calls, ['import-srt']);
  const edited = await load();
  assert.equal(edited.id, original.id);
  assert.deepEqual(edited.tracks, original.tracks);
  assert.equal(edited.materials.texts[0].type, 'subtitle');
  assert.equal(edited.materials.texts[0].group_id, original.materials.texts[0].group_id);
  assert.equal(edited.materials.texts[0].content, '新字幕');
  assert.deepEqual(edited.materials.texts[1], original.materials.texts[1]);
  calls.length = 0;
  cue.layer = 2;
  assert.equal((await save()).changes, 1);
  assert.deepEqual(calls, []);
  const reordered = await load();
  assert.equal(reordered.render_index_track_mode_on, true);
  assert.deepEqual(reordered.tracks.map((t: {id:string}) => t.id), [original.tracks[1].id, original.tracks[0].id]);
  assert.equal(reordered.tracks[1].segments[0].track_render_index, 1);
  assert.equal(reordered.tracks[1].flag, original.tracks[0].flag);
  req.captions.pop();
  cue.startMs = 400;
  assert.equal((await save()).changes, 2);
  assert.deepEqual(calls, []);
  const trimmed = await load();
  assert.equal(trimmed.tracks.length, 1);
  assert.equal(trimmed.tracks[0].segments[0].target_timerange.start, 400000);
  const lock = join(folder, '.locked');
  await writeFile(lock, '');
  assert.equal((await save()).ok, false);
  await rm(lock);
  await writeFile(path, 'external edit');
  assert.equal((await save()).ok, false);
  assert.equal(await readFile(path, 'utf8'), 'external edit');
  console.log('PASS · initial link, no-op, delta, identity, failed save, delete, lock and external conflicts');
} finally {
  await rm(base, { recursive: true, force: true });
}
