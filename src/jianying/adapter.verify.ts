import assert from 'node:assert/strict';
import { buildProject, review } from './adapter';
import type { Snapshot } from '../../shared/jianying';
import { activeTimeline, captionsOnTrack } from '../editor/types';

const base = { timeline_start_us: 500000, timeline_duration_us: 1500000, asset_id: 'a', volume: 0.5 };
const snapshot: Snapshot = {
  session_id: 's', revision: 'r', fps: 25, canvas: { width: 1920, height: 1080 }, tracks: [],
  segments: [
    { ...base, id: 'v', kind: 'video', track_id: 'v', source_range: {start: 1000000, duration: 1500000} },
    { ...base, id: 't', kind: 'text', track_id: 't', asset_id: 'b', text: 'Hello' },
    { ...base, id: 'c', kind: 'subtitle', track_id: 'c', asset_id: 'c', text: 'Hi', origin: 'imported' },
  ],
};
const {doc, links} = buildProject(snapshot, new Map([['a', {
  kind:'video', id:'m', name:'v.mp4', durationInFrames:100, src:'/media/uploads/v.mp4',
}]]));
const binding = { snapshot, links, name: 'test', timeline: doc.activeTimelineId };
assert.equal(links.length, 3);
assert.equal(links[0].start, 13);
assert.equal(links[0].length, 37);
assert.equal(links[0].srcIn, 25);
assert.deepEqual(review(doc, binding), {changes:[], skipped:[]});
const tl = activeTimeline(doc);
tl.items.find(i=>i.kind==='video')!.volume = 0.2;
tl.items.find(i=>i.kind==='text')!.props!.text = 'New';
captionsOnTrack(tl, links[2].track)!.wordOverrides = {0:{text:'Hello'}};
assert.deepEqual(review(doc,binding).changes.map(c=>c.value), [0.2,'New','Hello']);
snapshot.segments[2].origin = 'recognized';
tl.items.find(i=>i.kind==='video')!.startFrame += 1;
assert.deepEqual(review(doc,binding).changes.map(c=>c.value), ['New']);
console.log('PASS · alignment, identity, caption overrides, no-op, field whitelist, retime guard');

// Caption identity must survive a page boundary, a reload and a sparse edit.
const bulk = buildProject({
  ...snapshot,
  segments: Array.from({ length: 121 }, (_, n) => ({
    ...base, id: 'line-' + n, timeline_start_us: n * 2000000, kind: 'subtitle',
    track_id: 'captions', text: 'Line ' + n, origin: 'imported',
  })),
}, new Map());
const copy = JSON.parse(JSON.stringify(bulk.doc));
assert.equal(bulk.links.length, 121);
const lane = captionsOnTrack(activeTimeline(copy), bulk.links[120].track)!;
assert.equal(lane.words?.[120].text, 'Line 120');
assert.equal(lane.words?.[120].id, bulk.links[120].item);
console.log('PASS · 121 cue identities persisted');
