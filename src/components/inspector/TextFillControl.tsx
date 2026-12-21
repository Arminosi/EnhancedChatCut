import { useState, type CSSProperties } from 'react';
import type { TextGradient } from '../../../shared/jianying';
import type { TimelineItem } from '../../editor/types';
import { channels, gradientCss, hex, normalizeGradient, textRuns } from '../../jianying/gradient';
import { theme } from '../../theme';

const row: CSSProperties = { display: 'flex', gap: 6, alignItems: 'center', justifyContent: 'space-between' };
const field: CSSProperties = { background: theme.bg, color: theme.text, border: '1px solid ' + theme.borderLight,
  borderRadius: 4, padding: 4, minWidth: 0 };
const numberStyle: CSSProperties = { ...field, width: 58, boxSizing: 'border-box' };

export function TextFillControl({ item, onPropChange }: {
  item: TimelineItem; onPropChange: (key: string, value: unknown) => void;
}) {
  const [selected, select] = useState(0);
  const [last, remember] = useState<Record<number, TextGradient>>({});
  const runs = textRuns(item);
  const index = Math.min(selected, runs.length - 1);
  const run = runs[index];
  const p = item.props ?? {};
  const color = index && run.color ? hex(run.color) : String(p.color ?? '#ffffff');
  const gradient = run.gradient;
  const g = normalizeGradient(gradient ?? last[index] ?? item.jianying?.segment.runs?.[index]?.gradient ??
    { angle: 90, color: [channels(color), [0.25, 0.55, 1]] });
  function set(value: TextGradient | null) {
    if (!value && gradient) remember(prev=>({...prev,[index]:gradient}));
    onPropChange('textGradients', { ...(p.textGradients as object), [index]: value });
  }
  function stop(i: number, key: 'alpha'|'percent', value: number) {
    const low = key === 'percent' ? g.percent[i-1] ?? 0 : 0;
    const high = key === 'percent' ? g.percent[i+1] ?? 1 : 1;
    if (!Number.isFinite(value)) return;
    set({ ...g, [key]: g[key].map((v, j) => j === i ? Math.max(low, Math.min(high, value / 100)) : v) });
  }
  return <div style={{display:'grid',gap:8,fontSize:11,color:theme.textDim}}>
    {runs.length > 1 && <label style={row}>样式区间
      <select style={{...field,maxWidth:'65%'}} value={index} onChange={e=>select(+e.target.value)}>
        {runs.map((r,i)=><option key={i} value={i}>{String(p.text??'').slice(r.range?.[0], r.range?.[1])}</option>)}
      </select>
    </label>}
    <label style={row}>文字填充
      <select style={field} value={gradient?'gradient':'solid'} onChange={e=>set(e.target.value==='solid'?null:g)}>
        <option value="solid">纯色</option><option value="gradient">渐变</option>
      </select>
    </label>
    {!gradient ? <label style={row}>颜色
      <input type="color" value={color} onChange={e=>{
        if (!index) onPropChange('color',e.target.value);
        else onPropChange('textRunColors',{...(p.textRunColors as object),[index]:e.target.value});
      }}/>
    </label> : <>
      <div style={{height:26,borderRadius:5,background:'repeating-conic-gradient(#434750 0 25%,#22252a 0 50%) 0 0 / 12px 12px'}}>
        <div style={{height:'100%',borderRadius:5,background:gradientCss(g)}}/>
      </div>
      <label style={row}>渐变范围
        <select style={field} value={g.mode==='all'?'all':'single'} onChange={e=>set({...g,mode:e.target.value})}>
          <option value="all">整体</option><option value="single">逐字</option>
        </select>
      </label>
      <div style={row}><span>方向</span>
        <input aria-label="渐变方向" style={{flex:1,minWidth:36}} type="range" min={-180} max={180}
          value={Math.abs(g.angle)<=180 ? g.angle : ((g.angle%360)+540)%360-180} onChange={e=>set({...g,angle:+e.target.value})}/>
        <input style={numberStyle} aria-label="渐变角度" type="number" value={g.angle}
          onChange={e=>set({...g,angle:+e.target.value%360})}/>°
      </div>
      <div style={{...row,display:'grid',gridTemplateColumns:'1fr 60px 64px'}}>
        <span>色标</span><span>位置 %</span><span>不透明度 %</span>
        {g.color.map((c,i)=><div key={i} style={{display:'contents'}}>
          <input aria-label={'色标 '+(i+1)} type="color" value={hex(c)} style={{width:'100%',minWidth:24}}
            onChange={e=>set({...g,color:g.color.map((v,j)=>j===i?channels(e.target.value):v)})}/>
          {(['percent','alpha'] as const).map(k=><input key={k} style={numberStyle} type="number"
            min={0} max={100} step={0.1} aria-label={(k==='alpha'?'不透明度 ':'位置 ')+(i+1)}
            value={Math.round(g[k][i]*1000)/10} onChange={e=>stop(i,k,e.target.valueAsNumber)}/>)}
        </div>)}
      </div>
      <button type="button" style={field} onClick={()=>set({...g, color:[...g.color].reverse(),
        alpha:[...g.alpha].reverse(), percent:[...g.percent].reverse().map(v=>1-v)})}>反转渐变</button>
    </>}
  </div>;
}
