// Only changed source media, graphics and text need the CLI. Timeline-only
// edits reuse the existing segment, its material and its copied local file.
import { createHash, randomUUID } from 'node:crypto';
import type { JianyingExportRequest, JianyingExportCaption, JianyingExportClip } from './jianying-export.ts';
import { clipTiming, isRetimable } from './jianying-export-timing.ts';

export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
type Range = { start: number; duration: number };
interface Segment {
  track_render_index?: number;
  id: string;
  raw_segment_id: string;
  material_id: string;
  extra_material_refs: string[];
  target_timerange: Range;
  source_timerange: Range;
  speed: number;
  volume: number;
  visible: boolean;
}
interface Track {
  id: string;
  type: string;
  flag: number;
  name: string;
  segments: Segment[];
}
interface Material {
  id: string;
  type: string;
  speed?: number;
  duration?: number;
  group_id?: string;
  path?: string;
}
export interface Draft {
  render_index_track_mode_on?: boolean;
  id: string;
  name: string;
  duration: number;
  fps: number;
  canvas_config: { width: number; height: number; ratio: string };
  tracks: Track[];
  materials: Record<string, Material[]>;
}
export interface Receipt {
  key: string;
  lane: string;
  hash: string;
  source: string;
  id: string;
  track: string;
}
type Row = { ref: Receipt; label: string; clip?: JianyingExportClip; cue?: JianyingExportCaption; bucket?: string };
function segmentIndex(doc?: Draft) {
  return new Map(doc?.tracks.flatMap((t) => t.segments.map((s) => [s.id, { s, t }] as const)));
}
export function planDelta(req: JianyingExportRequest, prior: Receipt[], previous?: Draft) {
  const old = new Map(prior.map((r) => [r.key, r]));
  const seen = new Set<string>();
  const rows: Row[] = [];
  const buckets = new Map<string, Row[]>();
  const segments = segmentIndex(previous);
  const materials = new Map(
    Object.values(previous?.materials ?? {})
      .flat()
      .map((m) => [m.id, m]),
  );
  const items: JianyingExportClip[] = [],
    captions: JianyingExportCaption[] = [];
  let changes = 0;
  function add(kind: string, index: number, clip?: JianyingExportClip, cue?: JianyingExportCaption) {
    const data = clip ?? cue!;
    const label = data.trackName || kind;
    const lane = JSON.stringify([kind, data.lane ?? label]);
    const key = JSON.stringify([kind, data.key ?? [lane, index]]);
    if (seen.has(key)) throw Error('片段标识重复，无法增量保存');
    seen.add(key);
    const before = old.get(key);
    const priorSegment = before && segments.get(before.id);
    if (before && (!priorSegment || priorSegment.t.id !== before.track)) throw Error('原有片段关联已失效');
    const hash = digest(JSON.stringify(data));
    const source = digest(
      JSON.stringify(clip ? [clip.kind, clip.src, clip.graphic] : [cue!.text, req.height! > req.width!]),
    );
    const row: Row = {
      ref: { key, lane, hash, source, id: before?.id ?? '', track: before?.track ?? '' },
      label,
      clip,
      cue,
    };
    rows.push(row);
    if (before?.hash === hash && before.source === source && req.fps === previous?.fps) return;
    changes++;
    if (before?.source === source && priorSegment) {
      const s = priorSegment.s;
      if (cue) {
        const start = Math.round(cue.startMs) * 1000,
          duration = Math.round(cue.endMs) * 1000 - start;
        if (duration <= 0) throw Error('字幕或文字时长无效');
        s.target_timerange = { start, duration };
        s.source_timerange.duration = duration;
        s.visible = !cue.hidden;
        return;
      }
      if (clip && clip.kind !== 'graphic') {
        const timing = clipTiming(clip, req.fps, null);
        if (!timing || timing.duration <= 0) throw Error('片段时长无效');
        const { start, duration, sourceStart, sourceDuration, rate } = timing;
        const length = materials.get(s.material_id)?.duration ?? 0;
        // A longer source window may require a fresh probe and a larger material.
        if (!isRetimable(clip.kind) || sourceStart + sourceDuration <= length) {
          s.target_timerange = { start, duration };
          s.source_timerange = { start: sourceStart, duration: sourceDuration };
          s.speed = rate;
          s.volume = Math.min(1, Math.max(0, clip.volume ?? 1));
          for (const id of s.extra_material_refs) {
            const m = materials.get(id);
            if (m?.type === 'speed') m.speed = rate;
          }
          return;
        }
      }
    }
    // Rendered graphics and regular media are submitted in separate passes.
    // A per-clip staging lane avoids relying on the CLI's insertion order.
    const bucket = 'ECC-' + digest(clip ? key : lane).slice(0, 24);
    row.bucket = bucket;
    const list = buckets.get(bucket) ?? [];
    list.push(row);
    buckets.set(bucket, list);
    if (clip) items.push({ ...clip, trackName: bucket });
    if (cue) captions.push({ ...cue, trackName: bucket });
  }
  for (const [i, c] of [...req.items]
    .sort((a, b) => (a.layer ?? 0) - (b.layer ?? 0) || a.startFrame - b.startFrame)
    .entries()) {
    add(c.kind === 'audio' ? 'audio' : 'video', i, c);
  }
  for (const [i, c] of (req.captions ?? []).entries()) {
    if (c.text?.trim() && c.endMs > c.startMs) add(c.kind === 'text' ? 'text' : 'subtitle', i, undefined, c);
  }
  changes += prior.filter((p) => !seen.has(p.key)).length;
  const canvas = previous?.canvas_config;
  if (previous && (req.fps !== previous.fps || req.width !== canvas?.width || req.height !== canvas?.height)) changes++;
  return { changes, items, captions, rows, buckets };
}

export function assemble(
  req: JianyingExportRequest,
  plan: ReturnType<typeof planDelta>,
  prior: Receipt[],
  previous?: Draft,
  staged?: Draft,
) {
  const doc = previous ?? staged!;
  const existing = segmentIndex(previous);
  const built = new Map<Row, { s: Segment; t: Track }>();
  for (const t of staged?.tracks ?? []) {
    const rows = plan.buckets.get(t.name);
    if (!rows || rows.length !== t.segments.length) throw Error('新写入的片段数量不一致');
    t.segments.forEach((s, i) => built.set(rows[i]!, { s, t }));
  }
  const tracks = new Map<string, Track>();
  const originals = new Map(previous?.tracks.map((t) => [t.id, t]));
  const lanes = new Map(prior.map((r) => [r.lane, r.track]));
  const groups = new Map<string, string>();
  const materials = new Map<string, Material>();
  for (const d of [previous, staged]) for (const m of Object.values(d?.materials ?? {}).flat()) materials.set(m.id, m);
  for (const p of prior) {
    const s = existing.get(p.id)?.s;
    const group = s && materials.get(s.material_id)?.group_id;
    if (group) groups.set(p.lane, group);
  }
  const refs = new Set<string>();
  for (const row of plan.rows) {
    const { ref } = row;
    const old = existing.get(ref.id);
    const fresh = built.get(row);
    const pair = row.bucket ? fresh : old;
    if (!pair) throw Error('无法回读新增片段，未保存');
    const { s, t } = pair;
    if (fresh && old) {
      s.id = old.s.id;
      s.raw_segment_id = old.s.raw_segment_id;
      if (row.cue) {
        const replacement = materials.get(s.material_id)!;
        replacement.id = s.material_id = old.s.material_id;
        materials.set(replacement.id, replacement);
      }
    }
    let track = tracks.get(ref.lane);
    if (!track) {
      const original = originals.get(lanes.get(ref.lane) ?? '');
      track = { ...(original ?? t), id: original?.id ?? (fresh ? t.id : randomUUID()), name: row.label, segments: [] };
      tracks.set(ref.lane, track);
    }
    const primary = materials.get(s.material_id);
    if (!primary || t.type !== track.type) throw Error('轨道或素材类型不匹配');
    if (row.cue) {
      const subtitle = row.cue.kind !== 'text';
      if (primary.type !== (subtitle ? 'subtitle' : 'text') || track.flag !== (subtitle ? 2 : 0))
        throw Error('字幕和标题轨道不匹配');
      if (subtitle) {
        primary.group_id = groups.get(ref.lane) ?? ((fresh && primary.group_id) || 'import_' + randomUUID().slice(0, 12));
        groups.set(ref.lane, primary.group_id);
      }
    }
    ref.id = s.id;
    ref.track = track.id;
    track.segments.push(s);
    for (const id of [s.material_id, ...s.extra_material_refs]) refs.add(id);
  }
  const layers = new Map(plan.rows.map(({ ref, clip, cue }) => [ref.lane, clip?.layer ?? cue?.layer ?? Infinity]));
  doc.tracks = [...tracks.entries()].sort(([a, x], [b, y]) =>
    Number(x.type === 'audio') - Number(y.type === 'audio') || layers.get(a)! - layers.get(b)!
  ).map(([, track]) => track);
  doc.render_index_track_mode_on = true;
  doc.tracks.forEach((t, index) => {
    t.segments.sort((a, b) => a.target_timerange.start - b.target_timerange.start);
    for (const segment of t.segments) segment.track_render_index = index;
  });
  if (new Set(doc.tracks.map((t) => t.id)).size !== tracks.size || segmentIndex(doc).size !== plan.rows.length)
    throw Error('片段或轨道标识冲突');
  for (const k of new Set([...Object.keys(doc.materials), ...Object.keys(staged?.materials ?? {})])) {
    const merged = [...(previous?.materials[k] ?? []), ...(staged?.materials[k] ?? [])];
    doc.materials[k] = [...new Map(merged.filter((m) => refs.has(m.id)).map((m) => [m.id, m])).values()];
  }
  doc.duration = doc.tracks.reduce(
    (end, t) => t.segments.reduce((last, { target_timerange: r }) => Math.max(last, r.start + r.duration), end),
    0,
  );
  doc.fps = req.fps;
  if (req.width && req.height && (doc.canvas_config.width !== req.width || doc.canvas_config.height !== req.height)) {
    doc.canvas_config = { ...doc.canvas_config, width: req.width, height: req.height, ratio: 'original' };
  }
  return doc;
}
