import type { ComponentProps } from 'react';
import { timelineTrackIds, type ProjectDoc } from '../../editor/types';
import { sourceFrameAt } from '../../editor/sourceLimit';
import { ClipMediaLayers } from './ClipMediaLayers';

type StripProps = Omit<ComponentProps<typeof ClipMediaLayers>, 'item'> & { project: ProjectDoc; id: string };

// A filmstrip of source clips, clipped to the visible sequence window. Reuse
// the media preview cache instead of rendering a composition while scrolling.
export function SequenceStrip({project, id, px, fps, height, clipStartFrame, durationInFrames,
  srcInFrame, playbackRate, visibleWindow}: StripProps) {
  const child = project.timelines.find(t => t.id === id);
  if (!child || playbackRate <= 0) return null;
  const layers = timelineTrackIds(child).reverse();
  const clips = child.items.filter(item => !item.jianying?.disabled && !child.tracks?.[item.track]?.hidden &&
    (item.kind === 'video' || item.kind === 'image') && item.src);
  return (
    <div aria-hidden style={{position:'absolute',inset:'18px 0 0',pointerEvents:'none',overflow:'hidden'}}>
      {clips.sort((a,b) => layers.indexOf(a.track)-layers.indexOf(b.track)).map(item => {
        const start = Math.max(srcInFrame, item.startFrame);
        const end = Math.min(srcInFrame + durationInFrames * playbackRate, item.startFrame + item.durationInFrames);
        const offset = (start-srcInFrame)/playbackRate;
        const length = (end-start)/playbackRate;
        const root = clipStartFrame+offset;
        if (length <= 0 || root >= visibleWindow.endFrame || root + length <= visibleWindow.startFrame) return null;
        return <div key={item.id} style={{position:'absolute',left:offset*px,width:length*px,height:'100%',overflow:'hidden'}}>
          {item.kind === 'image'
            ? <div style={{height:'100%',backgroundImage:'url('+JSON.stringify(item.src)+')',backgroundSize:'auto 100%'}} />
            : <ClipMediaLayers item={item} clipStartFrame={root} durationInFrames={length}
                srcInFrame={sourceFrameAt(item,start-item.startFrame)} playbackRate={playbackRate*(item.playbackRate ?? 1)}
                fps={fps} px={px} height={height} visibleWindow={visibleWindow} />}
        </div>;
      })}
    </div>
  );
}
