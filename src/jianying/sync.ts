import type {Binding,ClipState,Edit,Segment} from '../../shared/jianying';
import {timelineTrackIds,trackKind,type ProjectDoc,type TimelineItem} from '../editor/types';
import { textRuns } from './gradient';
import type {Review} from './adapter';

function fields(i:TimelineItem,height:number){
  const s=i.jianying?.segment;
  const p=i.transform;
  const style=i.kind==='text'?{size:Number(i.props?.fontSize??54)*100/height,color:i.props?.color,
    italic:i.props?.fontStyle==='italic',bold:Number(i.props?.fontWeight??400)>=600}:undefined;
  return {
    ...(i.kind==='text'?{text:i.props?.text,style}:{}),
    ...(i.kind==='video'||i.kind==='audio'||i.kind==='sequence'?{
      volume:(i.volume??1)*(i.sourceGain??1),rate:i.playbackRate??1,srcIn:i.srcInFrame??0}:{}),
    ...(p?{placement:{x:p.x??0,y:p.y??0,rotation:p.rotation??0,sx:p.scaleX??p.scale??1,sy:p.scaleY??p.scale??1,
      opacity:(p.opacity??1)/(s?.style?.alpha||1)}}:{}),
    keyframes:i.keyframes??{},
    ...Object.fromEntries((['shadow','tracking','stroke','grade','animations','effect','mask','motionBlur','corners','runs'] as const)
      .filter(k=>s?.[k]!==undefined).map(k=>[k,k==='runs'?textRuns(i):s![k]])),
  };
}
export function snapshotClips(doc:ProjectDoc,prior:ClipState[]=[]){
  const result:ClipState[]=[];
  const byItem=new Map(prior.map(s=>[s.item,s]));
  const sequences=new Map<string,string>([[doc.timelines[0].id,'main']]);
  for(const t of doc.timelines)for(const item of t.items)if(item.timelineId && item.jianying?.segment.child)
    sequences.set(item.timelineId,item.jianying.segment.child);
  for(const t of doc.timelines){
    const sequence=prior.find(s=>s.timeline===t.id)?.sequence??sequences.get(t.id);
    if(!sequence)continue;
    const us=(frame:number)=>Math.round(frame*1e6/t.fps);
    for(const i of t.items){
      const s=i.jianying?.segment, before=byItem.get(i.id);
      const track=t.tracks?.[i.track];
      const type=i.kind==='text' && s?.kind==='subtitle' ? 'subtitle' : i.kind;
      result.push({item:i.id,timeline:t.id,sequence,id:before?.id??s?.id??'',type,
        asset:i.sourceAssetId,material:s?.asset_id, fps:t.fps,
        fields:{...fields(i,t.height),track:track?.jianyingTrackId,start:us(i.startFrame),
          length:us(i.startFrame+i.durationInFrames)-us(i.startFrame),
          visible:!track?.hidden&&!i.jianying?.disabled}});
    }
    for(const track of Object.values(t.tracks??{})){
      const c=track?.captions;
      if(!c?.jianyingCues)continue;
      c.words?.forEach((w,i)=>{
        if(!w.id)return;
        const s:Segment|undefined=c.jianyingCues![w.id];
        const override=c.wordOverrides?.[i];
        result.push({item:w.id,timeline:t.id,sequence,id:byItem.get(w.id)?.id??s?.id??'',type:'subtitle',fps:t.fps,
          fields:{text:override?.text??w.text,words:s?.words,track:track?.jianyingTrackId,visible:c.enabled!==false&&!track?.hidden&&!override?.hidden,
            start:Math.round((w.start+(override?.timingOffsetMs??0))*1000),length:Math.round((w.end-w.start)*1000)}});
      });
    }
  }
  return JSON.parse(JSON.stringify(result)) as ClipState[];
}

const equal=(x:unknown,y:unknown)=>JSON.stringify(x)===JSON.stringify(y);
export function reviewAll(doc:ProjectDoc,binding:Binding){
  const changes:Review[]=[],skipped:string[]=[];
  const before=binding.clips!;
  const now=snapshotClips(doc,before);
  for (const t of doc.timelines) {
    const sequence = before.find(c => c.timeline === t.id)?.sequence;
    if (!sequence || (!t.manualTrackOrder && !binding.orders?.[sequence])) continue;
    const ids = timelineTrackIds(t);
    const ordered = [...ids.filter(id => trackKind(t,id) !== 'audio').reverse(),
      ...ids.filter(id => trackKind(t,id) === 'audio')];
    const native = ordered.flatMap(id => t.tracks?.[id]?.jianyingTrackId ?? []);
    const trackOrder = native.filter((id, i) => id !== native[i-1]);
    if (new Set(trackOrder).size !== trackOrder.length) {
      skipped.push(t.name+' · 同一剪映轨道拆出的字幕和文字须保持相邻');
      continue;
    }
    const prior = binding.orders?.[sequence]?.filter(id => trackOrder.includes(id));
    if (trackOrder.length > 1 && !equal(prior, trackOrder)) {
      changes.push({id:'tracks:'+sequence,label:t.name+' · 轨道层级',before:'原层级',value:'调整轨道顺序',
        edit:{sequence,id:'tracks',fields:{trackOrder}}});
    }
  }
  const previous=new Map(before.map(b=>[b.item,b]));
  const current=new Map(now.map(b=>[b.item,b]));
  const display=(c:ClipState)=> (doc.timelines.find(t=>t.id===c.timeline)?.name??'已移除')+' · '+
    (Number(c.fields.start)/1e6).toFixed(2)+'s · '+c.type;
  for(const c of before)if(!current.has(c.item)){
    if(!doc.timelines.some(t=>t.id===c.timeline)){skipped.push(display(c)+' · 时间线已移除');continue;}
    changes.push({id:c.item,label:display(c),before:'原片段',value:'删除',
      edit:{id:c.id,sequence:c.sequence,fields:{},remove:true}});
  }
  for(const c of now){
    const b=previous.get(c.item);
    const label=display(c);
    const template=b??before.find(r=>r.sequence===c.sequence && r.id===c.id)??
      before.find(r=>r.sequence===c.sequence && r.type===c.type && (c.type==='text'||c.type==='subtitle'||r.asset===c.asset));
    if(template && c.type!==template.type && [c.type,template.type].includes('subtitle')){
      skipped.push(label+' · 字幕和普通文字不能互换'); continue;
    }
    if(!template||c.fps!==template.fps||c.timeline!==template.timeline||!c.fields.track){
      skipped.push(label+' · 需要同一时间线内的原轨道和素材'); continue;
    }
    const delta:Record<string,unknown>={};
    for(const [key,v] of Object.entries(c.fields))if(!equal(v,template.fields[key]))delta[key]=v;
    if(c.asset!==template.asset){
      const target=before.find(r=>r.sequence===c.sequence && r.type===c.type && r.asset===c.asset);
      if(!target?.material){skipped.push(label+' · 替换文件未登记在此剪映序列');continue;}
      delta.asset=target.material;
      c.material=target.material;
    } else c.material=template.material;
    if(b && !Object.keys(delta).length)continue;
    if(delta.keyframes){
      const k={...delta.keyframes} as Record<string,unknown>;
      delta.keyframes=k;
      const previousKeys=template.fields.keyframes as Record<string,unknown>;
      for(const prop of Object.keys(template.fields.keyframes??{}))if(!(prop in k)) k[prop]=[];
      else if(equal(previousKeys[prop],k[prop]))delete k[prop];
    }
    if(delta.srcIn!==undefined)delta.srcIn=Math.round(Number(delta.srcIn)*1e6/c.fps);
    if(delta.style && (delta.style as {color:string}).color===(template.fields.style as {color:string})?.color)
      delta.style={...delta.style,color:undefined};
    // Reconstruct microsecond boundaries from original adjacent cuts.
    if(delta.start!==undefined || delta.length!==undefined){
      const left=Number(c.fields.start),right=left+Number(c.fields.length);
      const snap=(time:number)=>{
        const candidates=now.filter(r=>r.timeline===c.timeline && r.fields.track===c.fields.track && r.item!==c.item);
        for(const r of candidates){
          const base=previous.get(r.item);
          if(!base || !equal(base.fields.start,r.fields.start)||!equal(base.fields.length,r.fields.length))continue;
          if(time===r.fields.start)return base.exactStart??time;
          if(time===Number(r.fields.start)+Number(r.fields.length))return base.exactEnd??time;
        }
        return time;
      };
      c.exactStart=delta.start===undefined?(template.exactStart??left):snap(left);
      c.exactEnd=snap(right);
      delta.start=c.exactStart;delta.length=c.exactEnd-c.exactStart;
    } else {c.exactStart=template.exactStart;c.exactEnd=template.exactEnd;}
    const edit:Edit={id:b?.id??('ecc_'+c.item),sequence:c.sequence,fields:delta,...(!b?{clone:template.id}:{})};
    c.id=edit.id;
    const keys=Object.keys(delta);
    const brief=keys.length===1 && ['text','volume'].includes(keys[0]);
    changes.push({id:c.item,label,before:brief?template.fields[keys[0]] as string|number:b?'原片段':'新增',
      value:brief?delta[keys[0]] as string|number:keys.join('、')||'复制',edit,after:c});
  }
  return {changes,skipped};
}
