import {useState,useEffect,useRef} from 'react';
import {submitVoice} from '../generate/voice';
import type {ProjectDoc,TimelineItem} from '../editor/types';
import {retrack} from './track';
import {visualState,invalidRanges} from './reference';

const names:Record<string,string>={
  grade:'调色',corners:'圆角',shadow:'阴影',shadows:'文字阴影',stroke:'发光描边',animations:'动画',effect:'画面特效',
  mask:'蒙版',masks:'局部蒙版',runs:'文字样式',motionBlur:'运动模糊',tracking:'运动跟踪',size:'字号',
  width:'宽度',height:'高度',centerX:'水平中心',centerY:'垂直中心',feather:'羽化',roundCorner:'圆角',alpha:'透明度',
  angle:'角度',distance:'距离',ambiguity:'模糊',color:'颜色',diffuse:'扩散',rotation:'旋转',params:'参数',
  temperature:'色温',tone:'色调',saturation:'饱和度',natural_saturation:'自然饱和度',curves:'曲线',wheels:'色轮',
  luma:'亮度',red:'红',green:'绿',blue:'蓝',anchor:'锚点',left_control:'左控制柄',right_control:'右控制柄',
  start:'起点（微秒）',duration:'时长（微秒）',top_left:'左上',top_right:'右上',bottom_left:'左下',bottom_right:'右下',
  effects_adjust_blur:'模糊强度',effects_adjust_alpha:'发光透明度',effects_adjust_size:'大小',hue:'色相',
};
function NumericSettings({name,value,onEdit}:{name:string;value:unknown;onEdit:(v:unknown)=>void}){
  const label=names[name]??name;
  if(typeof value==='number')return <label className="jy-row">{label}
    <input type="number" step="any" style={{width:150}} key={value} defaultValue={value}
      onBlur={e=>{const n=e.target.valueAsNumber;if(Number.isFinite(n)&&n!==value)onEdit(n);}}/></label>;
  if(!value||typeof value!=='object'||!Object.keys(value).length)return null;
  const title='name' in value && typeof value.name==='string'?value.name:label;
  return <details style={{paddingLeft:10}}><summary>{title}</summary>
    {Object.entries(value).filter(([k])=>!['range','hsl_color_type','min_scale','points','gradient'].includes(k)).map(([k,v])=>
      <NumericSettings key={k} name={Array.isArray(value)?'第 '+(Number(k)+1)+' 项':k} value={v}
        onEdit={n=>{const copy=structuredClone(value);Reflect.set(copy,k,n);onEdit(copy);}}/>)}</details>;
}

export function Tools({doc,apply}:{doc:ProjectDoc;apply:(d:ProjectDoc)=>void}){
  const [status,setStatus]=useState('');
  const [busy,setBusy]=useState(false);
  const [text,setText]=useState('');
  const [pick,setPick]=useState('');
  const [word,setWord]=useState('');
  const controller=useRef<AbortController|null>(null);
  const latest=useRef(doc);
  latest.current=doc;
  useEffect(()=>()=>controller.current?.abort(),[]);
  const root=doc.timelines.find(t=>t.jianyingReference);
  const ref=root?.jianyingReference;
  const layers=doc.timelines.flatMap(t=>t.items.filter(item=>item.jianying).map(item=>({t,item})));
  const voices=layers.filter(l=>l.item.jianying?.segment.voice);
  const voice=voices.find(l=>l.item.id===pick)??voices[0];
  const caps=doc.timelines.flatMap(t=>Object.entries(t.tracks??{}).filter(([,tr])=>tr?.captions?.jianyingCues)
    .map(([id,tr])=>({t,id,c:tr!.captions!})));
  const tracks=layers.filter(l=>l.item.jianying?.segment.tracking);
  const current=layers.find(l=>l.t.id===doc.activeTimelineId && l.item.id===l.t.selectedId);
  const change=(fn:(copy:ProjectDoc)=>void)=>{
    const copy=structuredClone(doc);fn(copy);apply(copy);
  };
  const update=(id:string,fn:(item:TimelineItem)=>void)=>change(copy=>fn(copy.timelines.flatMap(t=>t.items).find(i=>i.id===id)!));
  async function run(fn:()=>Promise<void>){
    setBusy(true);setStatus('正在处理…');
    try{await fn();setStatus('处理完成，可撤销。');}catch(e){setStatus(String(e));}finally{setBusy(false);}
  }
  const editable=current?.item.jianying?.segment;
  return <details><summary>剪映画面、字幕、配音与运动跟踪</summary>
    {ref && root && <label className="jy-row"><input type="checkbox" checked={ref.enabled}
      onChange={()=>change(d=>{d.timelines.find(t=>t.id===root.id)!.jianyingReference!.enabled=!ref.enabled;})}/>
      复用剪映成片 · {doc.assets.find(a=>a.id===ref.asset)?.name} · {invalidRanges(ref.original,visualState(doc,root)).length?'已修改区间使用轨道渲染':'画面未修改'}</label>}
    <p>已读取 {layers.filter(l=>l.item.jianying?.segment.brush?.frames?.length).length} 段画笔遮罩 ·
      {layers.reduce((n,l)=>n+(l.item.jianying?.segment.effect?.masks?.length??0),0)} 个局部蒙版</p>
    {editable && current && <details key={current.item.id}><summary>当前片段 · {current.item.name} · 原效果参数</summary>
      {(['grade','corners','shadow','stroke','animations','effect','mask','runs','motionBlur'] as const).map(key=>{
        const original=editable[key];
        if(original==null)return null;
        return <NumericSettings key={key} name={key} value={original} onEdit={next=>update(current.item.id,item=>{
          Reflect.set(item.jianying!.segment,key,next);
          const m=item.jianying!.segment.mask;
          if(key==='mask'&&m?.width&&m.height&&item.transform){
            const cx=(1+(m.centerX??0))/2,cy=(1-(m.centerY??0))/2;
            item.transform.crop={left:Math.max(0,cx-m.width/2),right:Math.max(0,1-cx-m.width/2),
              top:Math.max(0,cy-m.height/2),bottom:Math.max(0,1-cy-m.height/2)};
          }
        })}/>;
      })}
    </details>}
    {caps.map(({t,id,c})=>{
      const cue=c.words?.find(w=>w.id===word)??c.words?.[0];
      const info=c.jianyingCues?.[cue?.id??'']?.words;
      return <div key={id}><label className="jy-row"><input type="checkbox" checked={!!c.highlightWords}
        onChange={()=>change(d=>{d.timelines.find(l=>l.id===t.id)!.tracks![id]!.captions!.highlightWords=!c.highlightWords;})}/>
        逐词高亮 · {c.words?.length} 句</label>
        <select value={cue?.id} onChange={e=>setWord(e.target.value)}>{c.words?.map(w=><option key={w.id} value={w.id}>{w.text}</option>)}</select>
        {info?.text?.map((v,i)=><div key={i} className="jy-row"><span>{v}</span>
          {(['start_time','end_time'] as const).map(k=><label key={k}>{k==='start_time'?'起':'止'} ms
            <input type="number" style={{width:80}} value={info[k][i]} min={0} onChange={e=>{
              const value=e.target.valueAsNumber;
              if(!Number.isFinite(value)||value<0||!cue?.id)return;
              change(d=>{d.timelines.find(l=>l.id===t.id)!.tracks![id]!.captions!.jianyingCues![cue.id!]!.words![k][i]=value;});
            }}/></label>)}</div>)}</div>;
    })}
    {voice && <details><summary>原配音 · {voices.length} 段</summary>
      <select aria-label="配音片段" value={voice.item.id} onChange={e=>setPick(e.target.value)}>{voices.map(({t,item})=>
        <option key={item.id} value={item.id}>{(item.startFrame/t.fps).toFixed(2)}s · {item.jianying?.segment.voice?.tone_type}</option>)}</select>
      <p>默认复用原音频。重新生成会把下方文字与音色 ID 发给已配置的豆包服务，可能收费。剪映专属音色需要账号支持。</p>
      <textarea placeholder="输入本段配音文案" value={text} onChange={e=>setText(e.target.value)}/>
      <button disabled={busy||!text.trim()} onClick={()=>run(async()=>{
        const voiceId=voice.item.jianying?.segment.voice?.tone_speaker;
        if(!voiceId)throw Error('缺少音色 ID');
        const asset=await submitVoice({provider:'doubao',voiceId,text},voice.t);
        if(latest.current!==doc) throw Error('时间线已变化，请重新核对配音');
        const rate=(asset.durationInFrames??0)/voice.item.durationInFrames;
        if(rate<.25||rate>4)throw Error('生成时长与片段相差过大');
        change(d=>{
          d.assets.push(asset);
          const item=d.timelines.find(t=>t.id===voice.t.id)!.items.find(i=>i.id===voice.item.id)!;
          Object.assign(item,{sourceAssetId:asset.id,src:asset.src,name:asset.name,srcInFrame:0,playbackRate:rate,
            sourceFilename:asset.sourceFilename,sourceContentHash:asset.sourceContentHash});
          item.props={...item.props,voiceText:text};
        });
      })}>按原音色生成并替换本段</button></details>}
    {tracks.map(({t,item})=><details key={item.id}><summary>{t.name} · 跟踪区域</summary>
      {(['center_x','center_y','width','height'] as const).map(k=><label className="jy-row" key={k}>{({center_x:'水平中心',center_y:'垂直中心',width:'宽度',height:'高度'})[k]}
        <input type="number" min={k.startsWith('center')?-1:.01} max="1" step=".01" value={item.jianying!.segment.tracking![k]}
          onChange={e=>{const v=e.target.valueAsNumber;if(Number.isFinite(v))update(item.id,i=>{i.jianying!.segment.tracking![k]=v;});}}/></label>)}
      <button disabled={busy} onClick={()=>run(async()=>{
        const video=t.items.find(i=>i.kind==='video'&&i.startFrame<=item.startFrame&&i.startFrame+i.durationInFrames>=item.startFrame+item.durationInFrames);
        if(!video)throw Error('没有覆盖该区域的视频');
        controller.current=new AbortController();
        const frames=await retrack(t,item,video,controller.current.signal);
        if(latest.current!==doc)throw Error('时间线已变化，请重新跟踪');
        update(item.id,i=>{i.keyframes=frames;});
      })}>本地重新跟踪并替换位置关键帧</button>
      {busy&&<button onClick={()=>controller.current?.abort()}>停止</button>}</details>)}
    {status && <p>{status}</p>}
  </details>;
}
