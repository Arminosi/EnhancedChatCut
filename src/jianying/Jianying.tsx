import { bindingChanged } from './incremental';
import {snapshotClips} from './sync';
import {Tools} from './Tools';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { mediaKind, type Binding, type Source } from '../../shared/jianying';
import { kindOfDescriptor, probeMediaSource } from '../media/mediaProbe';
import {visualState} from './reference';
import { normalizeUploadedVideo } from '../media/upload';
import { createProject, migrateProjectDoc } from '../persist/projectStore';
import type { MediaAsset, ProjectDoc } from '../editor/types';
import { buildProject, review } from './adapter';

function Modal({ title, busy, close, children, footer }: {
  title: string; busy: boolean; close: () => void; children: ReactNode; footer?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(<dialog className="jy-panel" ref={ref} aria-label={title}
    onCancel={e => { e.preventDefault(); if (!busy) close(); }}
    onKeyDown={e => e.stopPropagation()}>
    <div className="jy-row"><strong>{title}</strong><button disabled={busy} onClick={close}>关闭</button></div>
    <div className="jy-content">{children}</div>
    {footer && <footer className="jy-row">{footer}</footer>}
  </dialog>, document.body);
}

const label = (n: unknown) => typeof n === 'number' ? Math.round(n * 1000) / 10 + '%' : String(n);
const message = (e: unknown) => e instanceof Error ? e.message : String(e);

// Some normalized containers retain an audio lead-in. Use the video track's
// presentation origin for decoding only, keeping the draft source range intact.
async function videoOrigin(src: string) {
  const { Input, UrlSource, ALL_FORMATS } = await import('mediabunny');
  const input = new Input({ formats: ALL_FORMATS, source: new UrlSource(new URL(src, window.location.href)) });
  try {
    const track = await input.getPrimaryVideoTrack();
    const start = await track?.getFirstTimestamp();
    return start && Number.isFinite(start) && start > 0 ? start : 0;
  } finally {
    input.dispose();
  }
}

function mediaRows(source: Source) {
  const timelines = source.layout ? [source.layout.main,...Object.values(source.layout.children)] : [source.snapshot];
  return timelines.flatMap(t => t.segments).filter(s => !s.child && mediaKind(s.kind));
}

export function JianyingImport({ refresh }: { refresh?: () => Promise<void> }) {
  const api = window.openChatCutDesktop?.jianying;
  const [reference,setReference]=useState<string>();
  const [source, setSource] = useState<Source>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [choices, setChoices] = useState(new Map<string, string>());
  if (!api) return null;
  const rows = new Map<string, { kind: string; start: number }>();
  for (const s of source ? mediaRows(source) : []) {
    const kind = mediaKind(s.kind);
    if (kind && !rows.has(s.asset_id)) rows.set(s.asset_id, { kind, start: s.timeline_start_us });
  }
  async function select(extra = false) {
    setBusy(true);
    setError('');
    if (!extra) {setChoices(new Map());setReference(undefined);}
    try {
      const picked = extra && source ? await api!.addFolder(source.token) : await api!.select();
      if (!picked) return;
      const kinds = new Map(mediaRows(picked).map(s => [s.asset_id, mediaKind(s.kind)]));
      const suggestions = picked.suggestions.filter(([id, name]) => kindOfDescriptor(name) === kinds.get(id));
      setSource({ ...picked, suggestions });
      setChoices(extra ? new Map([...suggestions,...choices]) : new Map(suggestions));
    }
    catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  async function load() {
    if (!source) return;
    setError('');
    setBusy(true);
    try {
      const { snapshot, token } = source;
      const requests = [...choices].filter(([, v]) => v);
      if(reference)requests.push(['reference',reference]);
      const files = await api!.resolve(token, requests);
      const assets = new Map<string, MediaAsset>();
      const origins = new Map<string, number>();
      const cache = new Map<string, MediaAsset>();
      for (const file of files) {
        try {
        const known = cache.get(file.src);
        if (known) { assets.set(file.assetId,known); continue; }
        const kind = kindOfDescriptor(file.name)!;
        const video = kind === 'video' ? await normalizeUploadedVideo(file.src) : undefined;
        const src = video?.src ?? file.src;
        if (video && src !== file.src) {
          const origin = await videoOrigin(src).catch(() => 0);
          if (origin) {
            // A delayed source track can add leading duplicate frames during CFR
            // conversion. A zero-based output has already been rebased.
            const sourceOrigin = await videoOrigin(file.src).catch(() => 0);
            origins.set(src, origin + sourceOrigin);
          }
        }
        const metadata = await probeMediaSource(src, kind, snapshot.fps);
        if (video) {
          if (!metadata.width || !metadata.height) throw new Error(file.name + ' 无法解码，请重新选择素材');
          if (video.durationSeconds) metadata.durationInFrames = Math.round(video.durationSeconds * snapshot.fps);
        }
        assets.set(file.assetId, { ...metadata, kind, name: file.name, sourceFilename: file.name,
          id: crypto.randomUUID(), src, sourceContentHash: file.hash || undefined });
        cache.set(file.src,assets.get(file.assetId)!);
        } catch (e) {
          if (!file.assetId.startsWith('processed-')) throw e;
          console.warn('无法解码剪映处理结果，保留源素材', file.name);
        }
      }
      const { doc: initial, links, skipped } = buildProject(snapshot, assets, source.layout);
      for (const timeline of initial.timelines) for (const item of timeline.items) {
        if (!item.jianying || !item.src || item.kind !== 'video') continue;
        const segment = item.jianying.segment;
        // A reverse proxy starts at the last included frame, not the exclusive endpoint.
        const reverse = segment.processed === 'reverse' && segment.derivative && assets.get(segment.derivative)?.src === item.src;
        // Keep fractional in-points on retimed clips. The editor's trim handle
        // still moves in whole frames, and the residual is never written back.
        const exact = (segment.source_range?.start ?? 0) * timeline.fps / 1e6;
        const residual = exact - Math.round(exact);
        const offset = (origins.get(item.src) ?? 0) +
          ((Math.abs(residual) > .0001 ? residual : 0) - (reverse ? 1 : 0)) / timeline.fps;
        if (offset) item.jianying.videoOffsetSeconds = offset;
      }
      // Normalize keyframe boundaries before capturing either editing baseline.
      const doc = migrateProjectDoc(initial);
      if(!doc)throw Error('无法验证导入的时间线');
      if (skipped && !window.confirm('有 ' + skipped + ' 个未匹配或不支持的片段只在副本中保留。继续导入？')) return;
      if(reference && source.layout){
        const asset=assets.get('reference')!;
        if(skipped)throw Error('请先补齐所有素材再复用成片');
        const root=doc.timelines[0];
        if(asset.kind!=='video'||asset.width!==root.width||asset.height!==root.height||
           Math.abs((asset.durationInFrames??0)-Math.round(source.layout.main.duration_us*root.fps/1e6))>1)
          throw Error('成片与工程画幅或时长不符，请重新选择');

        root.jianyingReference={asset:asset.id,enabled:true,original:visualState(doc,root)};
      }
      const project = await createProject(source.name + ' · 剪映', doc);
      try { await api!.attach(token, project.id, doc.activeTimelineId, links, source.layout?snapshotClips(doc):undefined); }
      catch (e) { throw new Error('工程已创建但关联失败。' + message(e)); }
      await refresh?.();
      window.location.hash = '#/editor/' + project.id;
    } catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  return <>
    <button className="jy-trigger" disabled={busy} onClick={() => select()}>{busy ? '读取中…' : '导入剪映草稿'}</button>
    {(source || error) && <Modal footer={source && <><span>原稿只读</span><button className="jy-primary" disabled={busy} onClick={load}>{busy ? '导入中…' : '创建关联工程'}</button></>}
      title={source?.name || '剪映草稿'} busy={busy} close={() => { setSource(undefined); setError(''); }}>
      {source && <>
        <p>活动时间线 · {source.snapshot.segments.length} 个片段 · {source.snapshot.fps} fps</p>
        {source.layout && <p>包含 {Object.keys(source.layout.children).length} 条子时间线。剪映专属效果、蒙版与字体的预览可能有差异。</p>}
        {source.layout && <p>可复用处理文件 {source.suggestions.filter(([id])=>id.startsWith('processed-')).length} 份，逐帧抠像 {mediaRows(source).filter(s=>s.brush?.frames?.length).length} 段。不可用的处理文件保留源素材。</p>}
        <div className="jy-row">
          <span>素材引用已匹配 {[...choices.values()].filter(Boolean).length} / {rows.size}</span>
          <button disabled={busy} onClick={() => select(true)}>补充素材文件夹</button>
        </div>
        {source.layout && <label>关联同版剪映成片（可选）
          <select aria-label="剪映成片" disabled={busy} value={reference??''} onChange={e=>setReference(e.target.value)}>
            <option value="">不使用成片，仅渲染轨道</option>
            {source.files.filter(f=>kindOfDescriptor(f)==='video').map(f=><option key={f}>{f}</option>)}
          </select>
          <p>通过「补充素材文件夹」选择成片目录，核对内容和帧率后选择成片。预览与导出复用未改动画面，修改区间切回轨道渲染，声音来自时间线。</p></label>}
        <details open={source.suggestions.length < rows.size}>
          <summary>核对或调整素材</summary>
          <button disabled={busy} onClick={() => setChoices(new Map())}>清空选择</button>
        {[...rows].map(([key, row]) => <label className="jy-row" key={key}>
          <span title={key}>{({video:'视频',audio:'音频',image:'图片'} as Record<string,string>)[row.kind]} · {(row.start/1e6).toFixed(2)}s · {key.slice(0,10)}</span>
          <select disabled={busy} value={choices.get(key) ?? ''} onChange={e => setChoices(new Map(choices).set(key,e.target.value))}>
            <option value="">跳过此素材</option>
            {source.files.filter(f => kindOfDescriptor(f) === row.kind).map(f => <option key={f} value={f}>{f}</option>)}
          </select>
        </label>)}
        </details>
      </>}
      {error && <p role="alert">{error}</p>}
    </Modal>}
  </>;
}

export function JianyingReview({ project, doc, apply }: { project: string; doc: ProjectDoc; apply?:(d:ProjectDoc)=>void }) {
  const api = window.openChatCutDesktop?.jianying;
  const [binding, setBinding] = useState<Binding | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  const [picked, setPicked] = useState<Set<string> | null>(null);
  useEffect(() => {
    let alive = true;
    setBinding(null);
    setOpen(false);
    setError('');
    api?.binding(project).then(b => { if (alive) setBinding(b); }).catch(e => { if (alive) setError(message(e)); });
    const updated = (event: Event) => {
      const data = (event as CustomEvent).detail;
      if (data.project !== project) return;
      alive = false;
      setBinding(data.binding);
      setPicked(null);
      setError('');
    };
    window.addEventListener(bindingChanged, updated);
    return () => { alive = false; window.removeEventListener(bindingChanged, updated); };
  }, [api, project]);
  const { changes, skipped } = useMemo(() => binding ? review(doc, binding) : { changes: [], skipped: [] }, [doc, binding]);
  const chosen = picked ?? new Set(changes.slice(0, binding?.clips?512:32).map(c => c.id));
  if (!api || (!binding && !error)) return null;
  const selected = changes.filter(c => chosen.has(c.id));
  const active = !!binding?.clips || doc.activeTimelineId === binding?.timeline;
  async function run(action: 'commit' | 'rollback' | 'reveal' | 'publish') {
    if (!binding || !api) return;
    setBusy(true);
    setError('');
    setResult('');
    try {
      if (action === 'reveal') return await api.reveal(project);
      const next = action === 'publish' ? await api.publish(project, binding.snapshot.revision)
        : action === 'rollback' ? await api.rollback(project, binding.snapshot.revision)
        : await api.commit(project, binding.snapshot.revision, selected.map(({id,value,edit,after}) => ({id,value,edit,after})));
      if (next) {
        setBinding(next);
        setPicked(null);
        const status = action === 'rollback' ? '已回滚，编辑器保留本地修改。' : action === 'commit' ? '已提交。' : '';
        setResult(status + (next.publication?.error ? '工作副本已保存，请重试同步。' : '已同步到剪映草稿库。'));
      }
    } catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  return <>
    <button className="jy-trigger" onClick={() => { setPicked(null); setResult(''); setOpen(true); }}>剪映副本{doc.timelines.some(t=>t.jianyingReference?.enabled)?' · 成片复用':''}{error ? ' · !' : !active ? ' · 未选中' : changes.length ? ' · ' + changes.length : ''}</button>
    {open && <Modal footer={binding && <>
        <button disabled={busy} onClick={() => run('reveal')}>显示副本</button>
        {binding.last && <button disabled={busy || !active} onClick={() => run('rollback')}>回滚上次提交</button>}
        <button className="jy-primary" disabled={busy || !active || !selected.length || selected.length > (binding?.clips?512:32)}
          onClick={() => run('commit')}>{busy ? '处理中…' : '检查并提交 ' + selected.length + ' 项'}</button>
      </>}
      title={'剪映工作副本 · ' + (binding?.name || '关联失败')} busy={busy} close={() => setOpen(false)}>
      {apply && <Tools doc={doc} apply={apply}/>}
      <p>提交和回滚会同步到剪映草稿库，原稿保持不变。移动或拆分时请同时选择相关片段。</p>
      {binding?.publication?.name && <p>剪映草稿库 · {binding.publication.name}。如未显示，请重新打开剪映。</p>}
      {binding?.publication?.error && <p role="alert">同步未完成 · {binding.publication.error}</p>}
      <button disabled={busy || !active} onClick={() => run('publish')}>
        {binding?.publication?.error ? '重试同步' : '同步已保存副本到剪映草稿库'}
      </button>
      {changes.map(c => <label key={c.id} className="jy-row">
        <input type="checkbox" checked={chosen.has(c.id)} disabled={busy}
          onChange={() => { const next = new Set(chosen); if (!next.delete(c.id)) next.add(c.id); setPicked(next); }} />
        <span>{c.label}</span><span className="jy-diff"><del>{label(c.before)}</del> → {label(c.value)}</span>
      </label>)}
      {!changes.length && active && <p>没有可提交的字段变更。</p>}
      {skipped.length > 0 && <details><summary>仅本地保留或需要检查 · {skipped.length}</summary>
        {skipped.map((text, i) => <p key={i}>{text}</p>)}</details>}
      {!active && binding && <p>请切回导入时的时间线。</p>}
      {selected.length > (binding?.clips?512:32) && <p>已超出单次提交上限，请减少选择。</p>}
      {result && <p role="status">{result}</p>}
      {error && <p role="alert">{error}</p>}
    </Modal>}
  </>;
}
