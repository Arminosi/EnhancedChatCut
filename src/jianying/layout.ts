import { mediaKind, type Layout, type Link, type Segment, type SequenceData } from '../../shared/jianying';
import { CURRENT_PROJECT_VERSION } from '../../shared/project-version';
import type { MediaAsset, ProjectDoc, Timeline, TimelineItem, TrackFlags, KeyframeProp } from '../editor/types';
import { validateSequenceGraph } from '../editor/sequenceGraph';

const uid = (prefix: string) => prefix + '_' + crypto.randomUUID();
function color(rgb?: number[]) {
  return rgb?.length === 3 ? '#' + rgb.map(c => Math.round(c * 255).toString(16).padStart(2,'0')).join('') : '#ffffff';
}

function appearance(s: Segment, frame: (us:number) => number): Pick<TimelineItem,'transform'|'keyframes'> {
  const p = s.placement;
  const {x = 1, y = 1} = p?.scale ?? {};
  const transform: TimelineItem['transform'] = {
    ...(x === y ? {scale:x} : {scaleX:x, scaleY:y}),
    x: (p?.transform?.x ?? 0) * 50, y: (p?.transform?.y ?? 0) * -50,
    rotation: p?.rotation ?? 0, opacity: (p?.alpha ?? 1) * (s.style?.alpha ?? 1),
  };
  const m = s.mask;
  if (m?.name === '矩形' && m.width && m.height && !m.rotation) {
    const cx = (1 + (m.centerX ?? 0))/2, cy = (1 - (m.centerY ?? 0))/2;
    transform.crop = { left: Math.max(0,cx-m.width/2), right: Math.max(0,1-cx-m.width/2),
      top: Math.max(0,cy-m.height/2), bottom: Math.max(0,1-cy-m.height/2) };
  }
  const channels: Record<string,[KeyframeProp, number]> = {
    KFTypePositionX:['x',50], KFTypePositionY:['y',-50], KFTypeRotation:['rotation',1],
    KFTypeScaleX:['scale',1], KFTypeAlpha:['opacity',1],
  };
  const keyframes: TimelineItem['keyframes'] = {};
  for (const k of s.keyframes ?? []) {
    const channel = channels[k.property_type];
    if (!channel || !k.keyframe_list?.length) continue;
    const [prop,factor] = channel;
    keyframes[prop] = k.keyframe_list.map((v,i,list) => {
      const next = list[i+1];
      const a = v.right_control, b = next?.left_control;
      const dt = (next?.time_offset ?? 0) - (v.time_offset ?? 0);
      const dv = (next?.values[0] ?? 0) - v.values[0]!;
      const clamp = (x:number) => Math.min(1,Math.max(0,x));
      const easing: [number,number,number,number] | undefined =
        dt > 0 && dv && (v.curveType || next?.curveType) && (a || b)
          ? [clamp((a?.x ?? 0)/dt),(a?.y ?? 0)/dv,clamp(1+(b?.x ?? 0)/dt),1+(b?.y ?? 0)/dv] : undefined;
      return {frame:frame(v.time_offset ?? 0),value:v.values[0]! * factor,...(easing ? {easing} : {})};
    });
  }
  return { transform, ...(Object.keys(keyframes).length ? {keyframes} : {}) };
}

export function buildLayout(layout: Layout, assets: Map<string, MediaAsset>) {
  const ids = new Map(Object.keys(layout.children).map(k => [k,uid('tl')]));
  const links: Link[] = [];
  let skipped = 0;
  function sequence(data: SequenceData, id: string, order: number): Timeline {
    const {fps,canvas,segments} = data;
    if (![fps,canvas?.width,canvas?.height].every(n => Number.isFinite(n) && n > 0))
      throw new Error('草稿缺少有效画幅或帧率');
    const frame = (us: number) => Math.round(us * fps / 1e6);
    const tracks: Record<string,TrackFlags> = {};
    const lanes = {video: [] as string[], audio: [] as string[]};
    const items: TimelineItem[] = [];
    // Split mixed source tracks for editing while keeping the native track ID
    // on both lanes so a writeback never converts a subtitle to a title.
    const groups = data.tracks.flatMap(t => {
      const rows = segments.filter(s => s.track_id === t.id);
      const cues = rows.filter(s => s.kind === 'subtitle');
      return cues.length && cues.length !== rows.length
        ? [{t, rows: cues}, {t, rows: rows.filter(s => s.kind !== 'subtitle')}]
        : [{t, rows}];
    });
    for (const {t, rows} of groups) {
      const track = uid('track');
      const kind = t.kind === 'audio' ? 'audio' : rows.length && rows.every(s => s.kind === 'subtitle') ? 'caption' : 'video';
      lanes[kind === 'audio' ? 'audio' : 'video'].push(track);
      const hidden = !!rows.length && rows.every(s => s.visible === false);
      const name = t.name || ({audio:'音频',text:'文字',effect:'特效'} as Record<string,string>)[t.kind] || '画面';
      const flags = tracks[track] = {kind, name: kind === 'caption' ? t.name || '剪映字幕' : name,
        muted: !!t.muted, hidden: kind !== 'caption' && hidden, jianyingTrackId: t.id} as TrackFlags;
      if (kind === 'caption') {
        const first = rows[0]!;
        const pos = first.placement?.transform;
        const jianyingCues: Record<string,Segment> = {};
        const cueOffsets: Record<string,{x:number;y:number}> = {};
        flags.captions = {
          cueOffsets, jianyingCues,
          enabled:!hidden, template:'plain', pacing:'word',
          styleOverride:{fontSize:(first.style?.size ?? 5)/100, color:color(first.style?.color)},
          layout:{anchor:'center',offsetXRatio:(pos?.x ?? 0)/2,offsetYRatio:-(pos?.y ?? 0)/2},
          wordOverrides:Object.fromEntries(rows.flatMap((s,i) => !hidden && s.visible === false ? [[i,{hidden:true}]] : [])),
          words: rows.map(s => {
            const start = s.timeline_start_us/1000, end = (s.timeline_start_us+s.timeline_duration_us)/1000;
            const item = uid('word');
            jianyingCues[item] = s;
            const at = s.placement?.transform;
            cueOffsets[item] = {x:((at?.x ?? 0)-(pos?.x ?? 0))/2, y:((pos?.y ?? 0)-(at?.y ?? 0))/2};
            if (!order) links.push({segment:s.id,item,track,start,length:end-start,hidden:s.visible === false});
            return {id:item,start,end,text:s.text ?? ''};
          }),
        };
        continue;
      }
      for (const s of rows) {
        const start = frame(s.timeline_start_us);
        const length = frame(s.timeline_start_us+s.timeline_duration_us)-start;
        if (start < 0 || length < 1) throw new Error('片段时间超出当前帧率可表达的范围');
        const item = uid('item');
        const srcIn = frame(s.source_range?.start ?? 0);
        const rate = s.speed ?? 1;
        const common = {id:item,track,startFrame:start,durationInFrames:length,
          jianying:{segment:s, disabled: !hidden && s.visible === false}};
        const link: Link = {segment:s.id,item,track,start,length};
        // The editor fader is limited to 200%. Preserve louder source levels as input gain.
        const playback = {srcInFrame:srcIn, playbackRate:rate, volume:s.volume > 2 ? 1 : s.volume,
          ...(s.volume > 2 ? {sourceGain:s.volume} : {})};
        if (s.child) {
          const child = layout.children[s.child], childId = ids.get(s.child);
          if (!child || !childId) throw new Error('复合片段缺少子时间线');
          items.push({...common,...playback,...appearance(s,frame),kind:'sequence',timelineId:childId,
            name:child.name, width:child.canvas.width,height:child.canvas.height});
          Object.assign(link,{childId,srcIn,rate});
        } else if (s.kind === 'text' || s.kind === 'subtitle') {
          items.push({...common,...appearance(s,frame),kind:'text',name:'剪映标题',props:{
            text:s.text ?? '',fontSize:Math.round((s.style?.size ?? 5)*canvas.height/100),
            letterSpacing:(s.letterSpacing??0)*(s.style?.size??5)*canvas.height/100,
            color:color(s.style?.color),fontWeight:s.style?.bold || s.runs?.[0]?.font?.includes('粗体') ? 700 : 400,
            fontStyle:s.runs?.[0]?.italic ? 'italic':'normal',
            fontFamily:s.runs?.[0]?.font?.includes('微软雅黑') ? 'Microsoft YaHei' : s.runs?.[0]?.font,
            gradient:s.style?.gradient?.map(color),
          }});
        } else if (s.effect) {
          items.push({...common,kind:'solid',name:s.effect.name,props:{color:'transparent'}});
          link.effect = true;
        } else {
          const processed = s.derivative ? assets.get(s.derivative) : undefined;
          const asset = processed ?? assets.get(s.asset_id), type = mediaKind(s.kind);
          if (!type || !asset || type !== asset.kind) { skipped++; continue; }
          items.push({...common,...playback,kind:type,name:asset.name,src:asset.src,
            sourceAssetId:asset.id,sourceFilename:asset.sourceFilename,sourceContentHash:asset.sourceContentHash,
            width:asset.width,height:asset.height,...(type === 'audio' ? {
              fadeInFrames:frame(s.audio_fade?.fade_in_duration ?? 0),fadeOutFrames:frame(s.audio_fade?.fade_out_duration ?? 0),
            } : appearance(s,frame))});
          Object.assign(link,{asset:asset.id,srcIn,rate});
        }
        if (!order) links.push(link);
      }
    }
    return {id,order,name:order ? data.name + ' · ' + order : '剪映 · 活动时间线', fps,
      width:canvas.width,height:canvas.height,items,tracks,selectedId:null,
      trackOrder:[...lanes.video.reverse(),...lanes.audio]};
  }
  const activeTimelineId = uid('tl');
  const doc: ProjectDoc = {version:CURRENT_PROJECT_VERSION,assets:[...new Set(assets.values())],mediaFolders:[],activeTimelineId,
    timelines:[sequence(layout.main,activeTimelineId,0),...Object.entries(layout.children).map(([k,t],i)=>sequence(t,ids.get(k)!,i+1))]};
  validateSequenceGraph(doc);
  if (!links.length) throw new Error('没有可导入的片段，请匹配素材或检查时间线');
  return {doc,links,skipped};
}
