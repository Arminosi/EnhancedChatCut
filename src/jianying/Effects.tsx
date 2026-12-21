import { glyphs, gradientCss, textRuns } from './gradient';
import { Fragment, useId, useMemo, type CSSProperties, type ReactNode } from 'react';
import { AbsoluteFill } from 'remotion';
import type { Grade, MaskRect, TextRun } from '../../shared/jianying';
import type { TimelineItem } from '../editor/types';
import { easeProgress } from '../editor/keyframes';

const unit = (x:number) => Math.max(0,Math.min(1,x));
const rgb = (c:number[] = [0,0,0],a=1) => 'rgba('+c.slice(0,3).map(v=>Math.round(unit(v)*255)).join(',')+','+unit(a)+')';
const angle = (a=0) => a*Math.PI/180;
export function typography(run:TextRun,size:number):CSSProperties {
  const g=run.gradient;
  return {
    textShadow:run.shadows?.map(s=>{
      const distance=(s.distance??0)*size/54;
      return [Math.cos(angle(s.angle))*distance+'px',-Math.sin(angle(s.angle))*distance+'px',
        (s.diffuse??0)*size*3+'px',rgb(s.color,s.alpha)].join(' ');
    }).join(',') || 'none',
    ...(g?.color?.length ? {backgroundImage:gradientCss(g),backgroundClip:'text',
      WebkitBackgroundClip:'text',WebkitTextFillColor:'transparent'} : {}),
  };
}

export function TitleRuns({item,frame,fps}:{item:TimelineItem;frame:number;fps:number}) {
  const text=String(item.props?.text??'');
  const type=item.jianying?.segment.animations?.find(a=>a.name==='预览打字' && a.duration>0);
  const runs=textRuns(item);
  const size=Number(item.props?.fontSize??54);
  const progress=type?unit((frame*1e6/fps-(type.start??0))/type.duration):1;
  const count=type ? glyphs(text).length : 0;
  const reveal=progress<1?progress*count:Infinity;
  const caret=progress<1?Math.round(reveal):-1;
  let offset=0;
  return <>{runs.map((run,i)=>{
    const [from,to]=runs.length===1?[0,text.length]:run.range??[0,text.length];
    const content=text.slice(from,i===runs.length-1?text.length:to);
    const px=size*(item.jianying?.segment.fixedWidth || !item.jianying ? 1 : .965)*(run.size??5)/(runs[0]?.size??5);
    const gradient=run.gradient;
    const single=gradient?.mode && gradient.mode!=='all';
    const italic = run.italic || item.props?.fontStyle==='italic';
    const style:CSSProperties={fontSize:px,
      color:i && run.color?rgb(run.color):undefined,
      fontStyle:i && run.italic?'italic':undefined,fontWeight:i && run.bold?700:undefined};
    const paint=typography(run,px);
    if(!gradient && !item.jianying)delete paint.textShadow;
    // Use one box around the complete run, including wrapped lines. Keep italic
    // overhang inside the clipped background without changing the advance.
    const box:CSSProperties=gradient?{display:'inline-block',maxWidth:'100%',verticalAlign:'baseline',
      ...(item.jianying?{backgroundSize:'100% calc(100% + .32em)',backgroundPosition:'center'}:{}),
      ...(italic?{paddingInline:'.12em',marginInline:'-.12em',
        ...(item.jianying?{transform:'translate(-.055em,.025em)'}:{})}:{})}:{};
    // Hidden glyphs reserve layout but do not clip the parent gradient.
    // This keeps a whole-run gradient stationary during a typewriter reveal.
    const letters=single || type ? glyphs(content) : [];
    const parts=letters.length ? letters.map((ch,j)=>{
      const at=offset++;
      if(ch==='\n')return ch;
      const cursor = (end:boolean) => <span aria-hidden style={{position:'absolute',top:'.14em',
        left:end?'100%':0,width:'.07em',height:'1em',backgroundImage:gradient?gradientCss(gradient):undefined,
        backgroundColor:gradient?undefined:'currentColor'}}/>;
      return <span key={j} style={{position:'relative'}}>
        {at===caret && cursor(false)}
        <span style={{...(single?{...paint,...box}:{}),visibility:at>=caret && caret>=0?'hidden':undefined}}>{ch}</span>
        {caret===count && at===count-1 && cursor(true)}
      </span>;
    }):content;
    return <span key={i} style={{...style,...(!single?{...paint,...box}:{})}}>{parts}</span>;
  })}</>;
}

export function LocalBlur({masks,blur,width,height}:{masks?:MaskRect[];blur:number;width:number;height:number}) {
  const id='blur'+useId().replace(/[^a-z0-9]/gi,'');
  const backdropFilter='blur('+Math.max(0,blur)+'px)';
  if (!masks?.length) return <AbsoluteFill style={{backdropFilter}}/>;
  return <>
    <svg width="0" height="0" style={{position:'absolute'}}><defs>
      <mask maskUnits="userSpaceOnUse" id={id} x="0" y="0" width={width} height={height}>
        {masks.map((m,i)=>{
          const w=(m.width??1)*width,h=(m.height??1)*height;
          const x=(1+(m.centerX??0))*width/2,y=(1-(m.centerY??0))*height/2;
          return <rect key={i} x={x-w/2} y={y-h/2} width={w} height={h} fill="white"
            rx={(m.roundCorner??0)*Math.min(w,h)/2} transform={'rotate('+(m.rotation??0)+' '+x+' '+y+')'}
            style={{filter:'blur('+Math.max(0,(m.feather??0)*Math.min(w,h)*.25)+'px)'}}/>;
        })}
      </mask>
    </defs></svg>
    <AbsoluteFill style={{backdropFilter,maskImage:'url(#'+id+')'}}/>
  </>;
}

function curve(points:NonNullable<Grade['curves']>[string] | undefined,x:number) {
  if(!points?.length) return x;
  const i=points.findIndex(p=>p.anchor.x>=x);
  if(i<1)return points[i<0?points.length-1:0].anchor.y;
  const a=points[i-1],b=points[i],dx=b.anchor.x-a.anchor.x,dy=b.anchor.y-a.anchor.y;
  if(!dx||!dy)return b.anchor.y;
  const p=a.right_control??a.anchor,q=b.left_control??b.anchor;
  return a.anchor.y+dy*easeProgress((x-a.anchor.x)/dx,[unit((p.x-a.anchor.x)/dx),(p.y-a.anchor.y)/dy,
    unit((q.x-a.anchor.x)/dx),(q.y-a.anchor.y)/dy]);
}
export function tables(grade:Grade) {
  return ['red','green','blue'].map((channel,index)=>{
    const same=JSON.stringify(grade.curves?.luma)===JSON.stringify(grade.curves?.[channel]);
    const temp=grade.temperature??0,tone=grade.tone??0;
    const bias=([temp,-tone,-temp][index]+tone*.35)*.18;
    const wheel=(k:string)=>((grade.wheels?.[k]?.[channel]??0)+(grade.wheels?.[k]?.luma??0))*.2;
    return Array.from({length:256},(_,i)=>{
      const x=curve(same?undefined:grade.curves?.[channel],curve(grade.curves?.luma,i/255));
      return unit(Math.pow(unit(x+wheel('lift')*(1-x)),Math.exp(-wheel('gamma')))*(1+wheel('gain'))+
        wheel('offset')+bias).toFixed(5);
    }).join(' ');
  });
}
function nearest(frames:[number,string][],us:number) {
  let l=0,h=frames.length-1;
  while(l<h){const m=(l+h)>>1;if(frames[m][0]<us)l=m+1;else h=m;}
  return frames[l>0 && us-frames[l-1][0]<frames[l][0]-us?l-1:l][1];
}
export function Surface({item,frame,fps,height,children}:{item:TimelineItem;frame:number;fps:number;height:number;children:ReactNode}){
  const s=item.jianying!.segment;
  const id='grade'+useId().replace(/[^a-z0-9]/gi,'');
  const grade=s.grade;
  const lut=useMemo(()=>grade?tables(grade):null,[grade]);
  const sh=s.shadow, stroke=s.stroke, frames=s.brush?.frames;
  const us=((item.srcInFrame??0)+frame*(item.playbackRate??1))*1e6/fps;
  const maskImage=frames?.length?'url(data:image/png;base64,'+nearest(frames,us)+')':undefined;
  const corners=s.corners;
  const radius=corners?['top_left','top_right','bottom_right','bottom_left'].map(k=>(corners[k]??0)*height/2+'px').join(' '):undefined;
  const fx:string[]=[];
  if(stroke) {
    const glow=rgb(stroke.color,stroke.effects_adjust_alpha);
    fx.push('drop-shadow(0 0 '+height*stroke.effects_adjust_size*.12+'px '+glow+')');
  }
  if(sh && /^#[0-9a-f]{6}$/i.test(sh.color)){
    const d=sh.distance*height;
    fx.push('drop-shadow('+Math.cos(angle(sh.angle))*d+'px '+(-Math.sin(angle(sh.angle))*d)+'px '+
      sh.ambiguity*height*.5+'px '+sh.color+Math.round(unit(sh.alpha)*255).toString(16).padStart(2,'0')+')');
  }
  return <AbsoluteFill style={{filter:fx.join(' ')||undefined}}>
    {lut && grade && <svg width="0" height="0" style={{position:'absolute'}}><defs>
      <filter id={id} colorInterpolationFilters="sRGB">
        <feComponentTransfer>
          <feFuncR type="table" tableValues={lut[0]}/><feFuncG type="table" tableValues={lut[1]}/><feFuncB type="table" tableValues={lut[2]}/>
        </feComponentTransfer>
        <feColorMatrix result="base" type="saturate" values={String(1+(grade.saturation??0)+(grade.natural_saturation??0)*.6)}/>
        {grade.hsl?.map((adjust,i)=>{
          const hue=[0,0,30,60,120,180,240,275,320][adjust.hsl_color_type]??0;
          const name='step'+i, input=i?'step'+(i-1):'base';
          const weights=[0,120,240].map(h=>Math.cos(angle(hue-h))*2);
          return <Fragment key={name}>
            <feColorMatrix in={input} values={'0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  '+weights.join(' ')+' 0 0'} result={name+'Mask'}/>
            <feColorMatrix in={input} type="hueRotate" values={String(adjust.hue??0)}/>
            <feColorMatrix type="saturate" values={String(1+(adjust.saturation??0)/100)}/>
            <feComposite in2={name+'Mask'} operator="in"/><feComposite in2={input} operator="over" result={name}/>
          </Fragment>;
        })}
      </filter>
    </defs></svg>}
    <AbsoluteFill style={{maskImage,maskSize:'100% 100%',borderRadius:radius,overflow:radius?'hidden':undefined,
      filter:lut?'url(#'+id+')':undefined}}>{children}</AbsoluteFill>
  </AbsoluteFill>;
}
