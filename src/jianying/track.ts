import type { Timeline,TimelineItem } from '../editor/types';

// Follow the selected patch in the underlying video at timeline frame times.
// Keep scale/rotation channels and the overlay's offset from the target.
export async function retrack(t:Timeline,item:TimelineItem,video:TimelineItem,signal:AbortSignal) {
  const area=item.jianying?.segment.tracking;
  if(!area || !video.src) throw Error('缺少跟踪区域或视频');
  const el=document.createElement('video');
  el.muted=true;
  const canvas=document.createElement('canvas');
  const w=canvas.width=384,h=canvas.height=Math.round(w*t.height/t.width);
  const ctx=canvas.getContext('2d',{willReadFrequently:true})!;
  const wait=(event:string)=>new Promise<void>((resolve,reject)=>{
    const end=(e?:Event)=>{
      clearTimeout(timer);
      el.removeEventListener(event,end);
      el.removeEventListener('error',end);
      signal.removeEventListener('abort',end);
      if(e?.type===event) resolve(); else reject(Error(signal.aborted?'已停止':'无法读取跟踪帧'));
    };
    const timer=setTimeout(end,8000);
    el.addEventListener(event,end);
    el.addEventListener('error',end);
    signal.addEventListener('abort',end);
  });
  try{
    const loaded=wait('loadeddata'); el.src=video.src; await loaded;
    const sx=video.transform?.scale??1;
    const dw=el.videoWidth*Math.min(w/el.videoWidth,h/el.videoHeight)*sx,dh=dw*el.videoHeight/el.videoWidth;
    const x0=Math.round((.5+area.center_x)*w),y0=Math.round((.5+area.center_y)*h);
    const rx=Math.max(3,Math.round(w*area.width/2)),ry=Math.max(3,Math.round(h*area.height/2));
    if(x0<rx||x0+rx>=w||y0<ry||y0+ry>=h)throw Error('跟踪区域超出画面');
    let x=x0,y=y0,prev:Uint8ClampedArray|undefined;
    const xs:{frame:number;value:number}[]=[],ys:{frame:number;value:number}[]=[];
    const start=Math.max(0,item.keyframes?.x?.[0]?.frame??0);
    for(let frame=start;frame<item.durationInFrames;frame++){
      signal.throwIfAborted();
      const f=item.startFrame+frame-video.startFrame;
      if(f<0||f>=video.durationInFrames)throw Error('视频没有覆盖完整跟踪区间');
      const time=((video.srcInFrame??0)+f*(video.playbackRate??1))/t.fps;
      if(Math.abs(el.currentTime-time)>.0001){const seek=wait('seeked'); el.currentTime=time;await seek;}
      ctx.clearRect(0,0,w,h);
      ctx.drawImage(el,(w-dw)/2+(video.transform?.x??0)*w/100,(h-dh)/2+(video.transform?.y??0)*h/100,dw,dh);
      const curr=ctx.getImageData(0,0,w,h).data;
      if(prev){
        let best=Infinity,bx=x,by=y;
        for(let i=-8;i<=8;i++)for(let j=-8;j<=8;j++){
          if(x+i-rx<0 || y+j-ry<0 || x+i+rx>=w || y+j+ry>=h)continue;
          let loss=i*i+j*j;
          for(let dy=-ry;dy<=ry;dy+=2)for(let dx=-rx;dx<=rx;dx+=2){
            const a=4*((y+dy)*w+x+dx)+1;
            loss+=Math.abs(prev[a]-curr[a+4*(j*w+i)]);
          }
          if(loss<best){best=loss;bx=x+i;by=y+j;}
        }
        x=bx;y=by;
      }
      prev=curr;
      xs.push({frame,value:(item.keyframes?.x?.[0]?.value??item.transform?.x??0)+(x-x0)*100/w});
      ys.push({frame,value:(item.keyframes?.y?.[0]?.value??item.transform?.y??0)+(y-y0)*100/h});
    }
    if(xs.every(p=>p.value===xs[0].value)&&ys.every(p=>p.value===ys[0].value))
      throw Error('未检测到位移，保留原跟踪轨迹。请调整跟踪框。');
    return {...item.keyframes,x:xs,y:ys};
  }finally{el.removeAttribute('src');el.load();}
}
