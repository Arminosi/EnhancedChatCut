import assert from 'node:assert/strict';
import { mkdir, realpath, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bridgeRuntime } from './jianying-client.ts';
import { matchMedia, referenceMedia } from './jianying-media.ts';

// Desktop builds must use their own helper even if a stale shell override exists.
const original = process.env.JYBRIDGE_BIN;
try {
  process.env.JYBRIDGE_BIN = '/external/stale/jybridge';
  const resources = join(tmpdir(), 'A Test.app', 'Contents', 'Resources');
  const runtime = bridgeRuntime(resources);
  assert.equal(runtime.command, join(resources, 'jianying-bridge', process.platform === 'win32' ? 'jybridge.exe' : 'jybridge'));
  assert(runtime.tools.PATH?.includes(join(resources, 'app.asar.unpacked', 'node_modules', 'ffmpeg-static')));
  assert.equal(bridgeRuntime().command, process.env.JYBRIDGE_BIN);
} finally {
  if (original === undefined) delete process.env.JYBRIDGE_BIN;
  else process.env.JYBRIDGE_BIN = original;
}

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
  const root = await realpath(dir);
  const copy = join(root,'work');
  await mkdir(copy);
  await writeFile(join(copy,'ok.mp4'),'');
  await writeFile(join(root,'other.mp4'),'');
  const testLayout = () => ({
    main:{name:'test',canvas:{width:1,height:1},duration_us:1,fps:30,tracks:[],
      segments:['##_draftpath_placeholder_id_##/ok.mp4',join(root,'other.mp4'),'../other.mp4'].map(
        (media_path,i) => ({...segments[0]!,asset_id:String(i),media_path}))},children:{},
  });
  const paths = new Map<string,string>();
  const denied = testLayout();
  assert.deepEqual(await referenceMedia(denied,join(root,'original'),copy,paths,async () => false),[['0','ok.mp4']]);
  assert(!JSON.stringify(denied).includes('media_path'));
  assert.deepEqual(await referenceMedia(testLayout(),join(root,'original'),copy,paths,async files => {
    assert.deepEqual(files,[join(root,'other.mp4')]); return true;
  }),[['0','ok.mp4'],['1','other.mp4']]);
  console.log('PASS · exact approved names only, ambiguous and missing metadata skipped');
} finally { await rm(dir, { recursive: true, force: true }); }
