// Opt-in contract test. Only run against a disposable, supported plaintext fixture.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createJianyingService } from './jianying-service.ts';

const fixture = process.env.JY_TEST_FIXTURE;
if (!fixture) throw new Error('Set JY_TEST_FIXTURE to the test draft directory');
const source = resolve(fixture);
const original = await readFile(join(source, 'draft_content.json'));
JSON.parse(original.toString());
const root = await mkdtemp(join(tmpdir(), 'ecc-test-'));
let approved = false;
const host = {
  root,
  resources: process.env.JY_TEST_RESOURCES,
  async select() { return { source, media: root }; },
  async confirm() { return approved; },
  async importFile() { throw new Error('unexpected file import'); },
  async reveal() {},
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
  approved = true;
  const updated = await api.commit('test', revision, changes);
  assert(updated?.last);
  assert.equal(updated.snapshot.segments.find(s => s.id === title.id)?.text, 'Bridge test');
  await assert.rejects(api.commit('test', revision, changes), /版本冲突/);
  const restored = await createJianyingService(host).rollback('test', updated.snapshot.revision);
  assert.deepEqual(restored?.snapshot.segments, segments);
  assert.deepEqual(await readFile(join(root, item.token, 'draft', 'draft_content.json')), original);
  assert.deepEqual(await readFile(join(source, 'draft_content.json')), original);
  console.log('PASS · isolated fork, cancel, commit, stale revision, reopen, rollback, byte equality');
} finally { await rm(root, { recursive: true, force: true }); }
