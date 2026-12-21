import type { ProjectDoc,TimelineState } from '../editor/types';

interface Stamp { from:number; to:number; value:string }
export interface Reference {
  asset:string;
  enabled:boolean;
  original:Record<string,Stamp>;
}
// Invalidate both the old and new intervals of a moved clip. A nested edit
// invalidates its containing sequence; sound always comes from the live edit.
export function visualState(doc:ProjectDoc,root:TimelineState):Record<string,Stamp> {
  const result:Record<string,Stamp>={};
  const value=(o:unknown)=>JSON.stringify(o,(key,v)=>{
    if(key==='sourceRevision'||key==='sourceFilename'||key==='sourceContentHash')return;
    if(key==='frames' && Array.isArray(v) && typeof v[0]?.[1]==='string')
      return [v.length,v[0][0],v.at(-1)[0]];
    if(v && typeof v==='object' && !Array.isArray(v))
      return Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]]));
    return v;
  });
  const children=new Map(doc.timelines.map(t=>[t.id,t]));
  function capture(t:TimelineState,depth:number):Record<string,Stamp>{
    if(depth>16)throw Error('子时间线嵌套过深');
    const rows:Record<string,Stamp>=Object.create(null);
    const global=(key:string,o:unknown)=>{ rows[key]={from:0,to:Number.MAX_SAFE_INTEGER,value:value(o)}; };
    const order=t.trackOrder?.filter(id=>t.tracks?.[id]?.kind!=='audio');
    global('canvas',[t.width,t.height,t.fps,t.fit??'contain',order,t.transitions??[],t.watermark?.enabled?t.watermark:null,t.captionsHidden??false,t.fxDefs]);
    for(const [id,track] of Object.entries(t.tracks??{})){
      if(track?.kind==='audio')continue;
      if(track?.hidden)global('hidden:'+id,true);
      const c=track?.captions;
      if(!c)continue;
      const {words,wordOverrides,cueOffsets,jianyingCues,...config}=c;
      global('captions:'+id,config);
      words?.forEach((w,i)=>{
        rows['caption:'+id+':'+w.id]={from:Math.floor(w.start*t.fps/1000),to:Math.ceil(w.end*t.fps/1000),
          value:value([w,wordOverrides?.[i],cueOffsets?.[w.id??''],jianyingCues?.[w.id??'']])};
      });
    }
    for(const item of t.items){
      if(item.kind==='audio')continue;
      const {volume,sourceGain,...visual}=item;
      const child=item.timelineId && children.get(item.timelineId);
      rows['clip:'+item.id]={from:item.startFrame,to:item.startFrame+item.durationInFrames,
        value:value([visual,child?capture(child,depth+1):null])};
    }
    return rows;
  }
  Object.assign(result,capture(root,0));
  return result;
}
export function invalidRanges(original:Reference['original'],current:Reference['original']){
  const ranges:Stamp[]=[];
  for(const k of new Set([...Object.keys(original),...Object.keys(current)])){
    const a=original[k],b=current[k];
    if(a?.value!==b?.value){ if(a)ranges.push(a); if(b)ranges.push(b); }
  }
  return ranges;
}
