import { reviewAll } from './sync';
import { buildLayout } from './layout';
import { type Layout, mediaKind, operation, type Binding, type Change, type Link, type Snapshot } from '../../shared/jianying';
import { applyWordOverrides, resolveCaptionProjection } from '../captions/resolve';
import { makeDraft } from '../editor/store';
import { activeTimeline, captionTrackEntries, type MediaAsset, type ProjectDoc } from '../editor/types';
import { docFromTimeline } from '../persist/projectStore';

export function buildProject(source: Snapshot, assets: Map<string, MediaAsset>, layout?: Layout) {
  if (layout) return buildLayout(layout,assets);
  const { fps, canvas, segments } = source;
  if (![fps, canvas?.width, canvas?.height].every(n => Number.isFinite(n) && n > 0))
    throw new Error('草稿缺少有效画幅或帧率');
  const frame = (us: number) => Math.round(us * fps / 1_000_000);
  const draft = makeDraft(docFromTimeline({
    width: canvas.width, height: canvas.height, fps, items: [], selectedId: null,
    tracks: { track_v1: { kind: 'video' } }, trackOrder: ['track_v1'],
  }, '剪映 · 活动时间线'));
  const { commands } = draft;
  for (const asset of assets.values()) commands.addAsset(asset);
  const links: Link[] = [];
  let firstVideo = true;
  const tracks = new Map<string, string>();
  const names = new Map(source.tracks.map(t => [t.id, t.name]));
  const captions = new Map<string, { id: string; start: number; end: number; text: string; segment: string }[]>();
  for (const s of segments) {
    const start = frame(s.timeline_start_us);
    const length = frame(s.timeline_start_us + s.timeline_duration_us) - start;
    if (s.kind === 'subtitle') {
      const words = captions.get(s.track_id) ?? [];
      words.push({ id: crypto.randomUUID(), segment: s.id, text: s.text ?? '',
        start: s.timeline_start_us / 1000, end: (s.timeline_start_us + s.timeline_duration_us) / 1000 });
      captions.set(s.track_id, words);
      continue;
    }
    const asset = assets.get(s.asset_id);
    if (s.kind !== 'text' && (!asset || mediaKind(s.kind) !== asset.kind)) continue;
    if (length < 1 || start < 0) continue;
    const family = asset?.kind === 'audio' ? 'audio' : 'video';
    const key = family + '/' + s.track_id;
    let track = tracks.get(key);
    if (!track) {
      const name = names.get(s.track_id) || (s.kind === 'text' ? '标题' : family === 'audio' ? '音频' : '画面');
      if (firstVideo && family === 'video') {
        firstVideo = false;
        track = draft.getState().trackOrder![0]!;
        commands.updateTrack(track, { name });
      } else track = commands.createTrack(family, { name });
      tracks.set(key, track);
    }
    const at = { track, startFrame: start, durationInFrames: length, ripple: false };
    if (s.kind === 'text') {
      const item = commands.addTextClip({ ...at, text: s.text, name: '剪映标题' });
      links.push({ segment: s.id, item, track, start, length });
    } else if (asset) {
      const srcIn = frame(s.source_range?.start ?? 0);
      if (asset.kind !== 'image' && s.source_range &&
          Math.abs(frame(s.source_range.duration) - length) > 1) continue;
      if (asset.kind !== 'image' && srcIn + length > asset.durationInFrames + 1)
        throw new Error(asset.name + ' 时长不足，请重新匹配素材');
      const item = commands.addMediaItem({ ...asset, durationInFrames: length }, { ...at, srcInFrame: srcIn });
      if (asset.kind !== 'image') commands.setItemVolume(item, Math.min(1, Math.max(0, s.volume)));
      links.push({ segment: s.id, item, track, start, length, asset: asset.id, srcIn });
    }
  }
  const placed = new Map(draft.getState().items.map(i => [i.id, i]));
  for (const l of links) {
    const i = placed.get(l.item);
    if (!i || i.startFrame !== l.start || i.durationInFrames !== l.length || i.track !== l.track ||
        (l.asset && (i.srcInFrame ?? 0) !== l.srcIn)) throw new Error('时间线位置发生偏移，已停止导入');
  }
  for (const [key, rows] of captions) {
    const track = commands.createCaptionTrack({
      enabled: true, pacing: 'word', template: 'plain',
      words: rows.map(({id, start, end, text}) => ({ id, start, end, text })),
    }, { name: names.get(key) || '剪映字幕' });
    for (const r of rows) links.push({ segment: r.segment, item: r.id, track, start: r.start, length: r.end - r.start });
  }
  if (!links.length) throw new Error('没有可导入的片段，请匹配素材或检查时间线');
  return { doc: draft.getDoc(), links, skipped: segments.length - links.length };
}

export interface Review extends Change {
  before: string | number;
  label: string;
}
export function review(doc: ProjectDoc, binding: Binding) {
  if(binding.clips)return reviewAll(doc,binding);
  const tl = activeTimeline(doc);
  const changes: Review[] = [];
  const skipped: string[] = [];
  const source = new Map(binding.snapshot.segments.map(s => [s.id, s]));
  const items = new Map(tl.items.map(i => [i.id, i]));
  const cues = new Map<string, {start:number; end:number; text:string; track:string}>();
  for (const { id, captions } of captionTrackEntries(tl)) {
    if (!captions) continue;
    const p = resolveCaptionProjection(captions, tl.items, tl.fps);
    const { words } = applyWordOverrides(p.words, p.indices, captions.wordOverrides, p.wordRefs);
    for (const w of words) if (w.id) cues.set(w.id, { ...w, track: id });
  }
  const linked = new Set(binding.links.map(l => l.item));
  if (tl.items.some(i => !linked.has(i.id)) || [...cues.keys()].some(k => !linked.has(k)))
    skipped.push('新增片段只保存在本地');
  if (tl.id !== binding.timeline || tl.fps !== binding.snapshot.fps)
    return { changes, skipped: ['请切回导入时的时间线和帧率'] };
  for (const link of binding.links) {
    const s = source.get(link.segment)!;
    const op = operation(s);
    const title = s.kind === 'text';
    const subtitle = s.kind === 'subtitle';
    const label = (s.timeline_start_us / 1e6).toFixed(2) + 's · ' + (title ? '标题' : subtitle ? '字幕' : '音量');
    const cue = cues.get(link.item);
    const item = items.get(link.item);
    if (link.effect || (link.hidden && subtitle && !cue)) continue;
    const intact = subtitle
      ? cue && cue.track === link.track && cue.start === link.start && cue.end - cue.start === link.length
      : item && item.track === link.track && item.startFrame === link.start && item.durationInFrames === link.length &&
        (title ? item.kind === 'text' : (link.childId ? item.timelineId === link.childId : item.sourceAssetId === link.asset) && (item.srcInFrame ?? 0) === link.srcIn &&
          (item.playbackRate ?? 1) === (link.rate ?? 1));
    if (!intact) { skipped.push(label + ' · 片段已移动、替换、删除或变速'); continue; }
    if (s.kind === 'photo') continue;
    const before = title || subtitle ? s.text ?? '' : s.volume;
    const value = subtitle ? cue?.text : title ? item?.props?.text : (item?.volume ?? 1) * (item?.sourceGain ?? 1);
    if (value === before) continue;
    if (!op || (typeof value !== 'string' && typeof value !== 'number') ||
        (typeof value === 'string' && !value.trim()) || (typeof value === 'number' && !(value >= 0 && value <= 1))) {
      skipped.push(label + ' · 受保护或超出支持范围');
      continue;
    }
    changes.push({ id: s.id, before, value, label });
  }
  return { changes, skipped };
}
