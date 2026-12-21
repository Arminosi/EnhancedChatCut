import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { mediaKind, type Binding, type Source } from '../../shared/jianying';
import { kindOfDescriptor, probeMediaSource } from '../media/mediaProbe';
import { normalizeUploadedVideo } from '../media/upload';
import { createProject } from '../persist/projectStore';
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

function mediaRows(source: Source) {
  const timelines = source.layout ? [source.layout.main,...Object.values(source.layout.children)] : [source.snapshot];
  return timelines.flatMap(t => t.segments).filter(s => !s.child && mediaKind(s.kind));
}

export function JianyingImport({ refresh }: { refresh?: () => Promise<void> }) {
  const api = window.openChatCutDesktop?.jianying;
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
    if (!extra) setChoices(new Map());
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
      const files = await api!.resolve(token, [...choices].filter(([, v]) => v));
      const assets = new Map<string, MediaAsset>();
      const cache = new Map<string, MediaAsset>();
      for (const file of files) {
        const known = cache.get(file.src);
        if (known) { assets.set(file.assetId,known); continue; }
        const kind = kindOfDescriptor(file.name)!;
        const video = kind === 'video' ? await normalizeUploadedVideo(file.src) : undefined;
        const src = video?.src ?? file.src;
        const metadata = await probeMediaSource(src, kind, snapshot.fps);
        if (video) {
          if (!metadata.width || !metadata.height) throw new Error(file.name + ' 无法解码，请重新选择素材');
          if (video.durationSeconds) metadata.durationInFrames = Math.round(video.durationSeconds * snapshot.fps);
        }
        assets.set(file.assetId, { ...metadata, kind, name: file.name, sourceFilename: file.name,
          id: crypto.randomUUID(), src, sourceContentHash: file.hash || undefined });
        cache.set(file.src,assets.get(file.assetId)!);
      }
      const { doc, links, skipped } = buildProject(snapshot, assets, source.layout);
      if (skipped && !window.confirm('有 ' + skipped + ' 个未匹配或不支持的片段只在副本中保留。继续导入？')) return;
      const project = await createProject(source.name + ' · 剪映', doc);
      try { await api!.attach(token, project.id, doc.activeTimelineId, links); }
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
        <div className="jy-row">
          <span>素材引用已匹配 {[...choices.values()].filter(Boolean).length} / {rows.size}</span>
          <button disabled={busy} onClick={() => select(true)}>补充素材文件夹</button>
        </div>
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

export function JianyingReview({ project, doc }: { project: string; doc: ProjectDoc }) {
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
    return () => { alive = false; };
  }, [api, project]);
  const { changes, skipped } = useMemo(() => binding ? review(doc, binding) : { changes: [], skipped: [] }, [doc, binding]);
  const chosen = picked ?? new Set(changes.slice(0, 32).map(c => c.id));
  if (!api || (!binding && !error)) return null;
  const selected = changes.filter(c => chosen.has(c.id));
  const active = doc.activeTimelineId === binding?.timeline;
  async function run(action: 'commit' | 'rollback' | 'reveal') {
    if (!binding || !api) return;
    setBusy(true);
    setError('');
    setResult('');
    try {
      if (action === 'reveal') return await api.reveal(project);
      const next = action === 'rollback' ? await api.rollback(project, binding.snapshot.revision)
        : await api.commit(project, binding.snapshot.revision, selected.map(({id,value}) => ({id,value})));
      if (next) {
        setBinding(next);
        setPicked(null);
        setResult(action === 'rollback' ? '工作副本已回滚，编辑器保留本地修改。' : '副本已更新，文件回读一致。请在剪映中另行核验。');
      }
    } catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  return <>
    <button className="jy-trigger" onClick={() => { setPicked(null); setResult(''); setOpen(true); }}>剪映副本{error ? ' · !' : !active ? ' · 未选中' : changes.length ? ' · ' + changes.length : ''}</button>
    {open && <Modal footer={binding && <>
        <button disabled={busy} onClick={() => run('reveal')}>显示副本</button>
        {binding.last && <button disabled={busy || !active} onClick={() => run('rollback')}>回滚上次提交</button>}
        <button className="jy-primary" disabled={busy || !active || !selected.length || selected.length > 32}
          onClick={() => run('commit')}>{busy ? '处理中…' : '检查并提交 ' + selected.length + ' 项'}</button>
      </>}
      title={'剪映工作副本 · ' + (binding?.name || '关联失败')} busy={busy} close={() => setOpen(false)}>
      <p>仅提交所选标题、导入字幕和音量。新增片段、效果、样式及时间调整只保存在本地。原草稿不变。</p>
      {changes.map(c => <label key={c.id} className="jy-row">
        <input type="checkbox" checked={chosen.has(c.id)} disabled={busy}
          onChange={() => { const next = new Set(chosen); if (!next.delete(c.id)) next.add(c.id); setPicked(next); }} />
        <span>{c.label}</span><span className="jy-diff"><del>{label(c.before)}</del> → {label(c.value)}</span>
      </label>)}
      {!changes.length && active && <p>没有可提交的字段变更。</p>}
      {skipped.length > 0 && <details><summary>仅本地保留或需要检查 · {skipped.length}</summary>
        {skipped.map((text, i) => <p key={i}>{text}</p>)}</details>}
      {!active && binding && <p>请切回导入时的时间线。</p>}
      {selected.length > 32 && <p>单次最多 32 项，请减少选择。</p>}
      {result && <p role="status">{result}</p>}
      {error && <p role="alert">{error}</p>}
    </Modal>}
  </>;
}
