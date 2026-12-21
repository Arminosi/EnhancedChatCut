import { easeProgress } from './keyframes';
import { Surface } from '../jianying/Effects';
import { useId, type ReactNode } from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import type { TimelineItem } from './types';
import { zoomAt } from './zoom';
import { appearanceAt } from './clipFade';

export function ClipWrapper({ item, frameOffset = 0, hiddenByCaptions = false, children }: {
  item: TimelineItem;
  frameOffset?: number;
  hiddenByCaptions?: boolean;
  children: (borderRadius: number) => ReactNode;
}) {
  const frame = useCurrentFrame() + frameOffset;
  const { width, height, fps } = useVideoConfig();
  const appearance = appearanceAt(item, frame, hiddenByCaptions, { width, height });
  let foreground = children(appearance.borderRadius);
  if (item.zoom) {
    const zoom = zoomAt(item.zoom, frame, item.durationInFrames);
    foreground = (
      <AbsoluteFill style={{ transform: `scale(${zoom.magnification})`, transformOrigin: `${zoom.focalX * 100}% ${zoom.focalY * 100}%` }}>
        {foreground}
      </AbsoluteFill>
    );
  }
  const filterId = 'motion'+useId().replace(/[^a-z0-9]/gi,'');
  const seg=item.jianying?.segment;
  let horizontal=0;
  for (const anim of seg?.animations ?? []) {
    if (!(anim.duration > 0) || anim.name==='预览打字' && seg?.runs?.length) continue;
    const start=anim.start??(anim.type==='out'?Math.max(0,item.durationInFrames*1e6/fps-anim.duration):0);
    const progress = Math.min(1,Math.max(0,(frame*1e6/fps-start)/anim.duration));
    const visible = anim.type === 'out' ? 1-progress : progress;
    if (visible === 1) continue;
    const amount = 1-visible, name=anim.name;
    const ramp = (a:number,b:number) => {
      const p=Math.max(0,Math.min(1,(visible-a)/(b-a)));
      return p*p*(3-2*p);
    };
    // These presets combine a short fade with a longer movement or blur.
    let opacity=1, filter, transform;
    if (name==='向下滑动') {
      const slide = easeProgress(visible, [.395, .588, .57, 1]);
      transform='translateY('+((slide-1)*50)+'%)';
      opacity=Math.min(1,visible*4.5);
    } else if (name==='黑夜划过') {
      opacity=ramp(.2,.785);
      filter='brightness('+(1-.4*Math.sin(opacity*Math.PI))+')';
    } else if (name==='模糊过曝') {
      const flash=(1-ramp(0,.45))**2;
      opacity=Math.min(1,visible*15);
      filter='blur('+flash*height*.018+'px) brightness('+(1+flash*1.7)+')';
    } else if (name==='横向模糊') {
      horizontal=amount**2*width*.055;
    } else if (name==='划水') {
      horizontal=amount**4*width*.085;
      filter='brightness('+(1+amount**4*1.25)+')';
    } else if (name==='黑屏骤现') {
      filter='brightness('+ramp(.39,.82)+')';
    } else if (name==='展开') {
      filter='blur('+amount**5*height*.035+'px) brightness('+(1+amount**5*1.5)+')';
    } else {
      opacity=visible;
      if(name.includes('模糊')) filter='blur('+amount**3*height*.023+'px)';
    }
    foreground = <AbsoluteFill style={{opacity,filter,transform}}>{foreground}</AbsoluteFill>;
  }
  if(horizontal) foreground=<>
    <svg width="0" height="0"><defs><filter id={filterId}>
      <feGaussianBlur stdDeviation={horizontal+' 0'}/>
    </filter></defs></svg>
    <AbsoluteFill style={{filter:'url(#'+filterId+')'}}>{foreground}</AbsoluteFill>
  </>;
  const points = item.jianying?.segment.mask?.points;
  if (points && points.length >= 3) {
    const polygon = points.map(({x,y}) => (1+x)*50 + '% ' + (1-y)*50 + '%').join(',');
    foreground = <AbsoluteFill style={{clipPath:'polygon(' + polygon + ')'}}>{foreground}</AbsoluteFill>;
  }
  const { clipPath, ...rest } = appearance.foregroundStyle;
  if(seg){
    const round=seg.mask?.roundCorner;
    if(clipPath) foreground=<AbsoluteFill style={{clipPath:round && clipPath.startsWith('inset(')?
      clipPath.slice(0,-1)+' round '+round*height/2+'px)':clipPath}}>{foreground}</AbsoluteFill>;
    foreground=<Surface item={item} frame={frame} fps={fps} height={height}>{foreground}</Surface>;
  }
  return (
    <AbsoluteFill
      style={{
        opacity: appearance.opacity,
        ...rest,
        clipPath:seg?undefined:clipPath,
      }}
    >
      {foreground}
    </AbsoluteFill>
  );
}
