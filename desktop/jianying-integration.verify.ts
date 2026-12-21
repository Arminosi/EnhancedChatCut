// Opt-in contract test. Only run against a disposable, supported plaintext fixture.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, readFile, readdir, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createJianyingService } from './jianying-service.ts';

const fixture = process.env.JY_TEST_FIXTURE;
if (!fixture) throw new Error('Set JY_TEST_FIXTURE to the test draft directory');
const source = resolve(fixture);
const original = await readFile(join(source, 'draft_content.json'));
JSON.parse(original.toString());
const root = await realpath(await mkdtemp(join(tmpdir(), 'ecc-test-')));
const library = join(root, 'com.lveditor.draft');
await mkdir(library);
const index = join(library,'root_meta_info.json');
await writeFile(index,'{"all_draft_store":[{"draft_name":"existing","id":9223372036854775806}],"draft_ids":1}');
let revealed = '';
let approved = false;
const host = {
  root, library,
  resources: process.env.JY_TEST_RESOURCES,
  async select() { return { source, media: root }; },
  async confirm() { return approved; },
  async importFile() { throw new Error('unexpected file import'); },
  async reveal(path: string) { revealed = path; },
};
try {
  const api = createJianyingService(host);
  const item = await api.select();
  assert(item);
  const { segments, revision } = item.snapshot;
  const title = segments.find(s => s.kind === 'text')!;
  const audio = segments.find(s => s.kind === 'extract_music' && !s.keyframes?.length && s.volume <= 1)!;
  assert(title && audio);
  const changes = [{ id: title.id, value: 'Bridge test' }, { id: audio.id, value: 0.35 }];
  await api.attach(item.token, 'test', 'tl', changes.map(({id}) => ({ segment:id, item:id, track:'v', start:0, length:1 })));
  assert.equal(await api.commit('test', revision, changes), null);
  assert.deepEqual(await readdir(library), ['root_meta_info.json']);
  approved = true;
  const updated = await api.commit('test', revision, changes);
  assert(updated?.last);
  assert(updated.publication?.name,updated.publication?.error);
  const copy = join(library,updated.publication.name);
  await api.reveal('test');
  assert.equal(revealed,copy);
  assert.deepEqual(await readFile(join(copy,'draft_content.json')),await readFile(join(root,item.token,'draft','draft_content.json')));
  const meta = JSON.parse(await readFile(join(copy,'draft_meta_info.json'),'utf8'));
  assert.equal(meta.draft_fold_path,copy);
  assert.equal(meta.draft_name,updated.publication.name);
  assert.notEqual(meta.draft_id,JSON.parse(await readFile(join(source,'draft_meta_info.json'),'utf8')).draft_id);
  const catalog = await readFile(index,'utf8');
  assert(catalog.includes('9223372036854775806'));
  assert.equal(JSON.parse(catalog).all_draft_store[0].draft_id,meta.draft_id);
  await writeFile(join(copy,'.locked'),'');
  const failed = await api.publish('test',updated.snapshot.revision);
  assert(failed?.publication?.error);
  await rm(join(copy,'.locked'));
  const retry = await api.publish('test',updated.snapshot.revision);
  assert.equal(retry?.publication?.error,undefined);
  assert.equal(retry?.publication?.name,updated.publication.name);
  assert.equal(updated.snapshot.segments.find(s => s.id === title.id)?.text, 'Bridge test');
  await assert.rejects(api.commit('test', revision, changes), /版本冲突/);
  const restored = await createJianyingService(host).rollback('test', updated.snapshot.revision);
  assert.deepEqual(restored?.snapshot.segments, segments);
  assert.equal(restored?.publication?.name,updated.publication.name);
  assert.equal(restored?.publication?.error,undefined);
  assert.deepEqual(await readFile(join(copy,'draft_content.json')),original);
  assert.equal(JSON.parse(await readFile(index,'utf8')).all_draft_store.length,2);
  await writeFile(join(copy,'draft_content.json'),'external edit');
  const conflict = await api.publish('test',restored!.snapshot.revision);
  assert(conflict?.publication?.error);
  assert.equal(await readFile(join(copy,'draft_content.json'),'utf8'),'external edit');
  assert.deepEqual(await readFile(join(root, item.token, 'draft', 'draft_content.json')), original);
  assert.deepEqual(await readFile(join(source, 'draft_content.json')), original);
  console.log('PASS · isolated fork, cancel, commit, stale revision, reopen, library sync, retry, rollback, conflict, byte equality');
} finally { await rm(root, { recursive: true, force: true }); }
