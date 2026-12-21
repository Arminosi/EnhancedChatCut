import {useEffect, useRef, useState, type PointerEvent, type RefObject} from 'react';
import type {TrackId} from '../../editor/types';
import type {EditorCommands} from '../../editor/store';
import {MIN_ROW, MAX_ROW, RULER_H} from './timelineUtil';

type Resize = {id:TrackId; height:number};
type Gesture = {id:TrackId; pointer:number; start:number; height:number; resizing:boolean; y:number; frame?:number};
const clamp = (height:number) => Math.round(Math.min(MAX_ROW,Math.max(MIN_ROW,height)));

export function useTrackLayout(ids:TrackId[], commands:EditorCommands,
  scroller:RefObject<HTMLDivElement|null>, inner:RefObject<HTMLDivElement|null>,
  rowHeight:(id:string)=>number, scale:number, preview:(value:Resize|null)=>void) {
  const [drop,setDrop]=useState<{id:string;before:boolean}|null>(null);
  const ref=useRef<Gesture|null>(null);
  useEffect(()=>()=>{
    if(ref.current?.frame) cancelAnimationFrame(ref.current.frame);
  },[]);
  function destination(g:Gesture) {
    const top=(inner.current?.getBoundingClientRect().top??0)+RULER_H;
    let y=top;
    for(const id of ids) {
      if(g.y<y+rowHeight(id)/2) return {id,before:true};
      y+=rowHeight(id);
    }
    return {id:ids.at(-1)!,before:false};
  }
  function follow(g:Gesture) {
    if (ref.current!==g || !scroller.current || g.resizing) return;
    const rect=scroller.current.getBoundingClientRect();
    const dy=g.y<rect.top+RULER_H+14 ? -8 : g.y>rect.bottom-15 ? 8 : 0;
    if(dy) scroller.current.scrollTop+=dy;
    const next=destination(g);
    setDrop(prev=>prev?.id===next.id && prev.before===next.before ? prev : next);
    g.frame=requestAnimationFrame(()=>follow(g));
  }
  function reset() {
    if(ref.current?.frame) cancelAnimationFrame(ref.current.frame);
    ref.current=null;
    setDrop(null);
    preview(null);
  }
  function handle(id:string,resizing:boolean,locked:boolean) {
    const move=(index:number)=>commands.updateTrack(id,{layer:index});
    const resize=(h:number)=>commands.updateTrack(id,{rowHeight:clamp(h)/scale});
    return {
      onPointerDown(e:PointerEvent<HTMLElement>) {
        if(e.button!==0 || ref.current || (!resizing && locked)) return;
        e.preventDefault();e.stopPropagation();
        e.currentTarget.focus({preventScroll:true});
        e.currentTarget.setPointerCapture(e.pointerId);
        ref.current={id,pointer:e.pointerId,start:e.clientY,height:rowHeight(id),resizing,y:e.clientY};
      },
      onPointerMove(e:PointerEvent<HTMLElement>) {
        const g=ref.current;
        if(!g || g.pointer!==e.pointerId) return;
        g.y=e.clientY;
        if(g.resizing) preview({id,height:clamp(g.height+g.y-g.start)});
        else if(!g.frame && Math.abs(g.y-g.start)>3) follow(g);
      },
      onPointerUp(e:PointerEvent<HTMLElement>) {
        const g=ref.current;
        if(!g || g.pointer!==e.pointerId) return;
        g.y=e.clientY;
        reset();
        if(g.resizing) {
          if(g.y!==g.start) resize(g.height+g.y-g.start);
        } else if(Math.abs(g.y-g.start)>3 || g.frame) {
          const dest=destination(g);
          const at=ids.indexOf(dest.id)+(dest.before?0:1);
          const from=ids.indexOf(id), to=at-(at>from?1:0);
          if(from!==to && from>=0) move(to);
        }
      },
      onLostPointerCapture:reset,onPointerCancel:reset,
      onKeyDown(e:React.KeyboardEvent<HTMLElement>) {
        if(e.key==='Escape'){ reset();return; }
        if(e.key!=='ArrowUp' && e.key!=='ArrowDown')return;
        e.preventDefault();e.stopPropagation();
        const direction=e.key==='ArrowUp'?-1:1;
        if(resizing) resize(rowHeight(id)+direction*(e.shiftKey?16:4));
        else if(!locked) move(ids.indexOf(id)+direction);
      },
      ...(resizing ? {onDoubleClick:()=>commands.updateTrack(id,{rowHeight:undefined})} : {}),
    };
  }
  return {handle,drop};
}
