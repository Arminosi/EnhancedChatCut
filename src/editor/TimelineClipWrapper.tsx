import type { ReactNode } from 'react';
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
  for (const anim of item.jianying?.segment.animations ?? []) {
    if (!(anim.duration > 0)) continue;
    const progress = Math.min(1,Math.max(0,(frame*1e6/fps-(anim.start ?? 0))/anim.duration));
    const visible = anim.type === 'out' ? 1-progress : progress;
    if (visible === 1) continue;
    const amount = 1-visible;
    const reveal = ['预览打字','展开','黑夜划过','划水'].includes(anim.name);
    foreground = <AbsoluteFill style={{
      clipPath: reveal ? 'inset(0 ' + (amount*100) + '% 0 0)' : undefined,
      opacity: reveal ? 1 : visible,
      filter: anim.name.includes('模糊') ? 'blur(' + amount*24 + 'px) brightness(' +
        (anim.name.includes('过曝') ? 1+amount*3 : 1) + ')' : undefined,
      transform: anim.name === '向下滑动' ? 'translateY(' + (-amount*100) + '%)' : undefined,
    }}>{foreground}</AbsoluteFill>;
  }
  const points = item.jianying?.segment.mask?.points;
  if (points && points.length >= 3) {
    const polygon = points.map(({x,y}) => (1+x)*50 + '% ' + (1-y)*50 + '%').join(',');
    foreground = <AbsoluteFill style={{clipPath:'polygon(' + polygon + ')'}}>{foreground}</AbsoluteFill>;
  }
  const { clipPath, ...rest } = appearance.foregroundStyle;
  return (
    <AbsoluteFill
      style={{
        opacity: appearance.opacity,
        ...rest,
        clipPath,
      }}
    >
      {foreground}
    </AbsoluteFill>
  );
}
