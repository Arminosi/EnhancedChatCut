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
  let horizontal=0,vertical=0;
  for (const anim of seg?.animations ?? []) {
    if (!(anim.duration > 0) || anim.name==='预览打字' && seg?.runs?.length) continue;
    const start=anim.start??(anim.type==='out'?Math.max(0,item.durationInFrames*1e6/fps-anim.duration):0);
    const progress = Math.min(1,Math.max(0,(frame*1e6/fps-start)/anim.duration));
    const visible = anim.type === 'out' ? 1-progress : progress;
    if (visible === 1) continue;
    const amount = 1-visible, name=anim.name;
    if(name==='横向模糊') horizontal=amount*width*.055;
    foreground = <AbsoluteFill style={{
      clipPath: name==='展开' ? 'inset(0 '+amount*50+'%)' : name==='划水' ?
        'polygon(0 0,'+(visible*130-30)+'% 0,'+visible*130+'% 100%,0 100%)' : undefined,
      maskImage:name==='黑夜划过'?'linear-gradient(110deg,black '+(visible*135-35)+'%,transparent '+visible*135+'%)':undefined,
      opacity:['展开','划水','黑夜划过'].includes(name)?1:name==='黑屏骤现'?Math.min(1,visible*5):visible,
      filter: name==='黑屏骤现'?'brightness('+visible*visible+')': name.includes('模糊') && name!=='横向模糊' ?
        'blur(' + amount**3*height*.023 + 'px) brightness(' + (name.includes('过曝') ? 1+amount*3 : 1) + ')' : undefined,
      transform:name==='向下滑动'?'translateY('+(-amount*amount*100)+'%)':undefined,
    }}>{foreground}</AbsoluteFill>;
  }
  if (seg?.motionBlur && item.kind!=='sequence') {
    horizontal+=seg.motionBlur*width*.012;
    vertical=seg.motionBlur*height*.006;
  }
  if(horizontal) foreground=<>
    <svg width="0" height="0"><defs><filter id={filterId}>
      <feGaussianBlur stdDeviation={horizontal+' '+vertical}/>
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
