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

const nested = { ...snapshot, name:'nested', duration_us:2000000, tracks:[{id:'v',kind:'video'}], segments:[snapshot.segments[0]!] };
const layout = {
  main:{ ...nested, tracks:[{id:'v',kind:'video',muted:true},{id:'a',kind:'audio'},{id:'fx',kind:'effect'}],
    segments:[
      {...base,id:'seq',kind:'video',track_id:'v',child:'child',speed:1.25},
      {...base,id:'audio',kind:'text_to_audio',track_id:'a',volume:3.2,speed:1.1,asset_id:'wav'},
      {...base,id:'fx',kind:'video_effect',track_id:'fx',visible:false,effect:{name:'模糊',params:{}}},
    ]},
  children:{child:nested},
};
const full = buildProject(layout.main,new Map([
  ['a',{kind:'video',id:'m',name:'v.mp4',durationInFrames:100,src:'/media/uploads/v.mp4'}],
  ['wav',{kind:'audio',id:'sound',name:'s.wav',durationInFrames:100,src:'/media/uploads/s.wav'}],
]),layout);
assert.equal(full.skipped,0);
assert.equal(full.links.length,3);
const {migrateProjectDoc} = await import('../persist/projectStore');
const saved = migrateProjectDoc(JSON.parse(JSON.stringify(full.doc)))!;
const main = activeTimeline(saved);
assert.equal(saved.timelines.length,2);
assert.equal(main.items[0]!.timelineId,saved.timelines[1]!.id);
assert(main.tracks![main.items[0]!.track]!.muted);
assert.equal(main.items[1]!.playbackRate,1.1);
assert.equal(main.items[1]!.sourceGain,3.2);
assert(main.tracks![main.items[2]!.track]!.hidden);
assert.deepEqual(review(saved,{snapshot:layout.main,links:full.links,name:'test',timeline:main.id}),{changes:[],skipped:[]});
console.log('PASS · nested timeline, retime, source gain, mute, disabled effect, persistence');

const cues = {
  ...nested, tracks:[{id:'captions',kind:'text'}],
  segments:[0,1,2].map(n => ({...base,kind:'subtitle',id:'w'+n,track_id:'captions',text:'cue '+n,
    timeline_start_us:n*2000000, timeline_duration_us:1000000,visible:n!==1,
    placement:{transform:{x:0,y:-0.6+n*0.1}},style:{size:5}})),
};
const sub = buildProject(cues,new Map(),{main:cues,children:{}});
const subtitles = captionsOnTrack(activeTimeline(sub.doc),sub.links[0]!.track)!;
assert.equal(subtitles.styleOverride!.fontSize,0.05);
const {findCaptionPreviewTarget: captionPreviewTarget} = await import('../captions/captionPreviewTarget');
assert.equal(captionPreviewTarget(subtitles,[],25,1250),null);
assert.equal(captionPreviewTarget(subtitles,[],25,2200),null);
const last = captionPreviewTarget(subtitles,[],25,4200)!;
assert(Math.abs(last.layout!.offsetYRatio!-0.2)<1e-6);
assert.deepEqual(review(sub.doc,{snapshot:cues,links:sub.links,name:'sub',timeline:sub.doc.activeTimelineId}),{changes:[],skipped:[]});
console.log('PASS · varying caption positions, exact cue end and hidden cue');

const { snapshotClips, reviewAll } = await import('./sync');
const { visualState, invalidRanges } = await import('./reference');
const linked = {snapshot:layout.main,links:full.links,name:'test',timeline:main.id,clips:snapshotClips(saved)};
assert.equal(linked.clips.length,4);
assert.deepEqual(reviewAll(saved,linked),{changes:[],skipped:[]});
const original=visualState(saved,main);
main.items[1]!.volume=.75;
assert.deepEqual(invalidRanges(original,visualState(saved,main)),[]);
const child=saved.timelines[1]!.items[0]!;
child.startFrame+=1;
const changes=reviewAll(saved,linked).changes;
assert.equal(changes.length,2);
assert(Math.abs(Number(changes[0]!.edit!.fields.volume)-2.4)<1e-6);
assert.equal(changes[1]!.edit!.sequence,'child');
const dirty=invalidRanges(original,visualState(saved,main));
assert(dirty.length && dirty.every(r=>r.from===main.items[0]!.startFrame));
console.log('PASS · nested change, high gain and reference invalidation');

const { gradientCss, glyphs, textRuns, normalizeGradient } = await import('./gradient');
const gradient = { angle: 90, mode: 'all', color: [[1,1,1],[1,0,0]], percent:[.66,1], alpha:[1,.5] };
assert.equal(gradientCss(gradient), 'linear-gradient(180deg,#ffffffff 66%,#ff000080 100%)');
assert.deepEqual(glyphs('文字👩‍🚒e\u0301'), ['文','字','👩‍🚒','e\u0301']);
assert.deepEqual(normalizeGradient({color:gradient.color}).percent,[0,1]);
const titles = { ...nested, tracks:[{id:'titles',kind:'text'}], segments:[
  {...base,id:'title',track_id:'titles',kind:'text',text:'测试',runs:[{range:[0,2],gradient}]},
]};
const project = buildProject(titles,new Map(),{main:titles,children:{}});
const title = activeTimeline(project.doc).items[0]!;
const baseline = {snapshot:titles,links:project.links,name:'text',timeline:project.doc.activeTimelineId,clips:snapshotClips(project.doc)};
const custom = {...gradient,mode:'single',angle:-45,alpha:[.35,.75]};
title.props!.textGradients = {0:custom};
assert.deepEqual(textRuns(title)[0]!.gradient,custom);
assert.equal(title.jianying!.segment.runs![0]!.gradient!.mode,'all');
assert.deepEqual(reviewAll(project.doc,baseline).changes[0]!.edit!.fields.runs, JSON.parse(JSON.stringify(textRuns(title))));
title.props!.textGradients = {0:null};
title.props!.color = '#ff0000';
assert.deepEqual(textRuns(title)[0]!.color,[1,0,0]);
assert.equal(textRuns(title)[0]!.gradient,null);
console.log('PASS · editable gradient, opacity, direction, grapheme scope and writeback');

const mixed = { ...cues, duration_us: 6000000, segments: [
  ...cues.segments, { ...titles.segments[0]!, asset_id: 'title-asset', track_id: 'captions' },
]};
const split = buildProject(mixed, new Map(), {main:mixed, children:{}});
const states = snapshotClips(split.doc);
assert.deepEqual(states.map(s => s.type).sort(), ['subtitle','subtitle','subtitle','text']);
assert(states.every(s => s.fields.track === 'captions'));
const { jianyingDraftPayload } = await import('../export/jianyingDraftRequest');
const exported = jianyingDraftPayload(split.doc).captions;
assert.deepEqual(exported.map(c => [c.text, c.kind ?? 'subtitle', !!c.hidden]), [
  ['cue 0','subtitle',false], ['测试','text',false],
  ['cue 1','subtitle',true], ['cue 2','subtitle',false],
]);
assert.notEqual(exported[0]!.trackName, exported[1]!.trackName);
console.log('PASS · mixed native track, hidden subtitle, distinct title and caption exports');

const { nativeBinding, saveNative } = await import('./incremental');
const { jianyingExportBody } = await import('../agent/tools/jianying-export-tool');
const native = { snapshot:mixed, clips:states, links:split.links, name:'mixed', timeline:split.doc.activeTimelineId };
const published = { ...native, publication: { name:'mixed copy' } };
const operations:string[] = [];
const api = {
  async publish() { operations.push('publish'); return published; },
  async commit(_id:string, version:string, edits:import('../../shared/jianying').Change[]) {
    assert.equal(version, mixed.revision);
    assert.equal(edits.length,1);
    assert.equal(edits[0].edit!.fields.text,'增量字幕');
    operations.push('commit');
    return published;
  },
} as unknown as import('../../shared/jianying').JianyingApi;
await assert.rejects(nativeBinding('missing',split.doc),/工作副本关联/);
assert.throws(()=>jianyingExportBody({}, {getDoc:()=>split.doc} as import('../agent/context').AgentContext),/增量提交/);
assert.equal((await saveNative('id',split.doc,native,api)).mode,'created');
assert.equal((await saveNative('id',split.doc,published,api)).mode,'unchanged');
const caption = Object.values(activeTimeline(split.doc).tracks!).find(track=>track?.captions)!.captions!;
caption.words![0].text = '增量字幕';
assert.equal((await saveNative('id',split.doc,published,api)).changes,1);
assert.deepEqual(operations,['publish','commit']);
console.log('PASS · imported draft export shares native commit path, no-op and detached draft protection');

{
  const { reduce } = await import('../editor/reducerTimeline');
  const { JIANYING_LANE, resizeManualCue, updateManualCue } = await import('../captions/manualCaptions');
  const main = { ...cues, tracks: [{id:'bottom',kind:'text'}, ...cues.tracks, {id:'top',kind:'text'}],
    segments: [...cues.segments, ...['bottom','top'].map(id => ({
      ...base, id, track_id:id, kind:'text', text:id, asset_id:id,
    }))] };
  const {doc, links} = buildProject(main,new Map(),{main,children:{}});
  const tl = activeTimeline(doc);
  const orders = {main: main.tracks.map(t => t.id)};
  const link = {snapshot:main,links,name:'layers',timeline:tl.id,clips:snapshotClips(doc),orders};
  const [upper, track, lower] = tl.trackOrder!;
  const captions = captionsOnTrack(tl,track)!;
  assert.equal(captions.words!.length,3);
  const action = {type:'track.update' as const,track,patch:{layer:2}};
  const locked = reduce(tl,{...action,patch:{locked:true}});
  assert.equal(reduce(locked,action),locked);
  Object.assign(tl,reduce(tl,{...action,patch:{rowHeight:70}}));
  assert.equal(reviewAll(doc,link).changes.length,0);
  Object.assign(tl,reduce(tl,action));
  assert.deepEqual(tl.trackOrder,[upper,lower,track]);
  assert.equal(tl.tracks![track]!.rowHeight,70);
  const delta = reviewAll(doc,link).changes;
  assert.equal(delta.length,1);
  assert.deepEqual(delta[0].edit!.fields.trackOrder,['captions','bottom','top']);
  const saved = {...link, orders:{main:['captions','bottom','top']}};
  assert.equal(reviewAll(doc,saved).changes.length,0);
  const payload = jianyingDraftPayload(doc,'test');
  assert(payload.captions.every(c => c.kind === 'text' ? c.layer! > 0 : c.layer === 0));
  const trimmed = resizeManualCue(captions,JIANYING_LANE,0,'end',-200)!;
  assert.equal(trimmed.words![0].end,800);
  const moved = updateManualCue(captions,JIANYING_LANE,0,'cue 0',6000,7000)!;
  assert.equal(moved.wordOverrides![0].hidden,true);
  assert.equal(moved.words![2].id,captions.words![0].id);
  Object.assign(captions,moved);
  assert.equal(reviewAll(doc,saved).changes.length,1);
  console.log('PASS · interleaved subtitle stacking, lock, resize, trim and stable cue identity');
}
