import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, writeFile, lstat } from 'node:fs/promises';
import { join, basename, dirname } from 'node:path';
import { matchMedia, addMediaDirectory, referenceMedia } from './jianying-media.ts';
import { bridge } from './jianying-client.ts';
import { operation, mediaKind, type Binding, type Change, type JianyingApi, type Source, type Segment } from '../shared/jianying.ts';

interface Host {
  resources?: string;
  root: string;
  library: string;
  select(): Promise<{ source: string; media: string } | null>;
  approveMedia?(files:string[]): Promise<boolean>;
  addFolder?(): Promise<string | undefined>;
  confirm(message: string, detail: string): Promise<boolean>;
  importFile(path: string, name: string): Promise<{ src: string; contentHash: string }>;
  reveal(path: string): Promise<void>;
}
interface RecordFile { library?: string; token: string; binding: Binding; previous?: Segment[]; previousOrders?:Binding["orders"]; previousClips?:Binding["clips"] }
interface Pending { library: string; source: Source; paths: Map<string,string> }
function id(value: string) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(value)) throw new Error('无效的工程标识');
  return value;
}
export function actionsFor(binding: Binding, edits: Change[]) {
  if (!Array.isArray(edits) || !edits.length || edits.length > 32 || new Set(edits.map(e => e.id)).size !== edits.length)
    throw new Error('一次请选择 1–32 个不同片段');
  const linked = new Set(binding.links.map(l => l.segment));
  return edits.map(({ id, value }) => {
    const s = binding.snapshot.segments.find(s => s.id === id);
    const op = s && operation(s);
    if (!s || !op || !linked.has(id)) throw new Error('此片段不可写入');
    if (op === 'audio.volume') {
      if (typeof value !== 'number' || !(value >= 0 && value <= 1)) throw new Error('音量超出范围');
      return { op, id, volume: value };
    }
    if (typeof value !== 'string' || !value.trim() || value.length > 10000) throw new Error('文字内容无效');
    return { op, id, text: value, expected_text: s.text };
  });
}
export function createJianyingService(host: Host): JianyingApi {
  const pending = new Map<string, Pending>();
  const home = (token: string) => join(host.root, id(token));
  const clientFor = (token: string) => bridge(home(token), host.resources);
  const file = (project: string) => join(host.root, 'link-' + id(project) + '.json');
  async function load(project: string): Promise<RecordFile> {
    return JSON.parse(await readFile(file(project), 'utf8'));
  }
  function staged(token: string) {
    const p = pending.get(token);
    if (!p) throw new Error('导入会话已过期，请重新选择草稿');
    return p;
  }
  async function save(project: string, record: RecordFile) {
    const tmp = file(project) + '.' + randomUUID();
    await writeFile(tmp, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
    await rename(tmp, file(project));
  }
  // The local transaction is durable before the library is touched. A failed
  // publication can be retried without replaying the transaction.
  async function publish(project: string, record: RecordFile) {
    const { token, binding } = record;
    const library = record.library ?? host.library;
    try {
      await mkdir(library, { recursive: true });
      const name = await clientFor(token).publish(library, binding.name, binding.snapshot.revision);
      if (!name || basename(name) !== name || name === '.' || name === '..') throw Error('无效草稿名称');
      binding.publication = { name };
    } catch (error) {
      binding.publication = { ...binding.publication, error: error instanceof Error ? error.message : '草稿库同步失败' };
    }
    await save(project, record);
    return binding;
  }
  const busy = new Set<string>();
  async function update(project: string, revision: string, edits?: Change[]) {
    if (busy.has(project)) throw new Error('正在更新此工作副本');
    busy.add(project);
    try {
      const record = await load(project);
      const { binding, token } = record;
      const client = clientFor(token);
      return await client.using(async () => {
        const { snapshot, actions } = await client.read();
        if (snapshot.session_id !== binding.snapshot.session_id || snapshot.revision !== revision ||
            binding.snapshot.revision !== revision) throw new Error('版本冲突，工作副本或绑定已变化。请保留本地编辑并重新导入。');
        const rollback = edits === undefined;
        let transaction = binding.last;
        let detail = '回滚最近一次提交，保留编辑器中的修改。';
        let expected = record.previous;
        const advanced = !!binding.clips;
        const nextOrders = rollback ? record.previousOrders : {...binding.orders};
        let nextClips = record.previousClips;
        if (advanced && edits) {
          if (!edits.length || edits.length>512 || new Set(edits.map(e=>e.id)).size!==edits.length)
            throw Error('提交数量无效');
          const clips = new Map(binding.clips!.map(c=>[c.item,c]));
          for(const change of edits){
            const patch=change.edit;
            if(!patch)throw Error('缺少编辑字段');
            if (patch.id === 'tracks' && change.id === 'tracks:'+patch.sequence && nextOrders) {
              const ids = patch.fields.trackOrder;
              if (!Array.isArray(ids) || !ids.length || !ids.every(id => typeof id === 'string') ||
                new Set(ids).size !== ids.length || Object.keys(patch.fields).length !== 1 ||
                patch.clone || patch.remove) throw Error('无效的轨道层级');
              nextOrders[patch.sequence] = ids;
              continue;
            }
            const base=patch.clone?binding.clips!.find(c=>c.id===patch.clone && c.sequence===patch.sequence):clips.get(change.id);
            if(!base || base.sequence!==patch.sequence || (!patch.clone && base.id!==patch.id))
              throw Error('片段关联已失效');
            if(patch.remove)clips.delete(change.id);
            else {
              const after=change.after;
              if(!after || after.item!==change.id || after.id!==patch.id || after.sequence!==patch.sequence)
                throw Error('无效的提交关联');
              clips.set(change.id,after);
            }
          }
          nextClips=[...clips.values()];
          const plan=await client.call<{plan_id:string;expected_revision:string}>('transaction.plan',{
            expected_revision:revision,actions:[{op:'editor.patch',id:'timeline',changes:edits.map(e=>e.edit)}]});
          if(plan.expected_revision!==revision)throw Error('变更计划已失效');
          transaction=plan.plan_id;
          detail=edits.map(e=>[e.edit!.sequence,e.edit!.id,e.edit!.remove?'删除':e.edit!.clone?'新增':'修改',
            JSON.stringify(e.edit!.fields)].join(' · ')).join('\n');
          expected=snapshot.segments;
        } else if (!rollback) {
          const changes = actionsFor(binding, edits);
          if (changes.some(a => !Object.hasOwn(actions, a.op))) throw new Error('当前版本不支持选中的操作');
          const plan = await client.call<{plan_id:string;expected_revision:string}>('transaction.plan',
            { expected_revision: revision, actions: changes });
          if (plan.expected_revision !== revision) throw new Error('变更计划已失效');
          transaction = plan.plan_id;
          const byId = new Map(changes.map(c => [c.id, c]));
          expected = snapshot.segments.map(s => {
            const a = byId.get(s.id);
            if (!a) return s;
            return a.op === 'audio.volume' ? { ...s, volume: a.volume! } : { ...s, text: a.text };
          });
          detail = changes.map(a => {
            const s = snapshot.segments.find(s => s.id === a.id)!;
            return (s.timeline_start_us / 1e6).toFixed(3) + 's · ' + a.op + ' · ' +
              (a.op === 'audio.volume' ? s.volume + ' → ' + a.volume : JSON.stringify(s.text) + ' → ' + JSON.stringify(a.text));
          }).join('\n');
        }
        if (!transaction || !expected) throw new Error('没有可用的事务');
        if (!await host.confirm((rollback ? '回滚' : '更新') + '「' + binding.name + '」的工作副本？',
          '仅修改工作副本，并同步到剪映草稿库。原稿保持不变。\n' +
          (record.library ?? host.library) + '\n\n' + detail)) return null;
        const check = await client.call<{revision:string}>('project.summary');
        if (check.revision !== revision) throw new Error('确认期间工作副本已被修改');
        // Never retry an uncertain commit. Bridge history is authoritative.
        const receipt = await client.call<{revision:string; transaction_id:string; status:string; verified?:string}>(
          rollback ? 'transaction.rollback' : 'transaction.apply',
          rollback ? { transaction_id: transaction } : { plan_id: transaction });
        const after = (await client.read()).snapshot;
        const rows = new Map(after.segments.map(s => [s.id, s]));
        if (receipt.transaction_id !== transaction || receipt.status !== (rollback ? 'reverted' : 'applied') ||
            receipt.revision !== after.revision || after.session_id !== snapshot.session_id ||
            (advanced ? receipt.verified!=='file_sha256' : rows.size !== expected.length || expected.some(s => {
              const r = rows.get(s.id);
              return !r || r.text !== s.text || r.volume !== s.volume || r.asset_id !== s.asset_id ||
                r.track_id !== s.track_id || r.timeline_start_us !== s.timeline_start_us ||
                r.timeline_duration_us !== s.timeline_duration_us;
            }))) throw new Error('提交后回读不一致，请核对事务历史，勿重复提交');
        if(advanced){
          const layout=await client.manifest(after.revision);
          if(!layout||!nextClips)throw Error('缺少提交回读');
          for (const [sequence, ids] of Object.entries(nextOrders ?? {})) {
            const t = sequence === 'main' ? layout.main : layout.children[sequence];
            const actual = t?.tracks.map(track => track.id).filter(id => ids.includes(id));
            if (JSON.stringify(actual) !== JSON.stringify(ids)) throw Error('轨道层级回读不一致，勿重复提交');
          }
          for(const clip of nextClips){
            const t=clip.sequence==='main'?layout.main:layout.children[clip.sequence];
            const row=t?.segments.find(s=>s.id===clip.id);
            if(!row || (clip.type==='subtitle' && row.kind!=='subtitle') ||
              row.track_id!==clip.fields.track || (clip.fields.text!=null && row.text!==clip.fields.text) ||
              (clip.fields.volume!=null && Math.abs(row.volume-Number(clip.fields.volume))>1e-6) ||
              Math.abs(row.timeline_start_us-Number(clip.fields.start))>Math.ceil(5e5/clip.fps)+1 ||
              Math.abs(row.timeline_duration_us-Number(clip.fields.length))>Math.ceil(1e6/clip.fps)+1)
              throw Error('子时间线或主时间线回读不一致，勿重复提交');
            clip.exactStart=row.timeline_start_us;
            clip.exactEnd=row.timeline_start_us+row.timeline_duration_us;
            clip.material=row.asset_id;
          }
          record.previousClips=rollback?undefined:binding.clips;
          record.previousOrders=rollback?undefined:binding.orders;
          binding.orders=nextOrders;
          binding.clips=nextClips;
        }
        record.previous = rollback ? undefined : snapshot.segments;
        binding.last = rollback ? undefined : transaction;
        binding.snapshot = after;
        binding.publication = { ...binding.publication, error: '工作副本已保存，草稿库同步待完成' };
        await save(project, record);
        return publish(project, record);
      });
    } finally { busy.delete(project); }
  }
  return {
    async select() {
      const dirs = await host.select();
      if (!dirs) return null;
      const token = randomUUID();
      const media = await realpath(dirs.media);
      const path = home(token);
      await mkdir(path, { recursive: true, mode: 0o700 });
      const client = clientFor(token);
      await client.fork(dirs.source, media);
      const paths = new Map<string,string>();
      const source = await client.using(async () => {
        const { snapshot } = await client.read();
        const layout = await client.manifest(snapshot.revision);
        const copy = join(path, 'draft');
        const hints = layout ? await referenceMedia(layout, await realpath(dirs.source), copy, paths, host.approveMedia) : [];
        if (!layout || media !== await realpath(dirs.source)) await addMediaDirectory(paths, media);
        const files = [...paths.keys()];
        const suggestions = layout ? hints : await matchMedia(copy, snapshot.segments, files);
        return { token, name: basename(dirs.source), snapshot, files, suggestions, layout };
      });
      pending.clear();
      const parent = dirname(await realpath(dirs.source));
      const library = basename(parent) === 'com.lveditor.draft' ? parent : host.library;
      pending.set(token, { source, paths, library });
      return source;
    },
    async addFolder(token) {
      const {source, paths} = staged(token);
      const dir = await host.addFolder?.();
      if (dir) {
        await addMediaDirectory(paths,dir);
        const names = await matchMedia(join(home(token), 'draft'),source.snapshot.segments,[...paths.keys()]);
        source.files = [...paths.keys()];
        source.suggestions = [...new Map([...names, ...source.suggestions])];
      }
      return source;
    },
    async resolve(token, choices) {
      const { source, paths } = staged(token);
      const timelines = source.layout ? [source.layout.main,...Object.values(source.layout.children)] : [source.snapshot];
      const assets = new Set(timelines.flatMap(t => t.segments.filter(s => !s.child && mediaKind(s.kind)).map(s => s.asset_id)));
      assets.add('reference');
      const selected = new Map(choices);
      const resolved = choices.slice();
      const suggested = new Map(source.suggestions);
      for (const row of timelines.flatMap(t => t.segments)) {
        if (!row.derivative || !selected.has(row.asset_id) || selected.get(row.asset_id) !== suggested.get(row.asset_id)) continue;
        const name = suggested.get(row.derivative);
        if (name) {
          assets.add(row.derivative);
          resolved.push([row.derivative,name]);
        }
      }
      const result = [];
      const cache = new Map<string, Awaited<ReturnType<Host['importFile']>>>();
      for (const [assetId,name] of resolved) {
        const path = paths.get(name);
        if (!assets.delete(assetId) || !path || basename(name) !== name) throw new Error('请从已授权的素材列表选择');
        if (!(await lstat(path)).isFile() || (await realpath(path)).normalize() !== path.normalize())
          throw new Error('素材路径已变化');
        const file = cache.get(path) ?? await host.importFile(path, basename(path));
        cache.set(path,file);
        result.push({ assetId, name, src:file.src, hash:file.contentHash });
      }
      return result;
    },
    async attach(token, project, timeline, links, clips) {
      // Consume the import ticket before any I/O to prevent double binding.
      const { source: { name, snapshot, layout }, library } = staged(token);
      if(clips && layout)for(const c of clips){
        const t=c.sequence==='main'?layout.main:layout.children[c.sequence];
        const s=t?.segments.find(s=>s.id===c.id);
        if(!s)throw Error('缺少关联片段');
        c.exactStart=s.timeline_start_us;
        c.exactEnd=c.exactStart+s.timeline_duration_us;
      }
      const orders = clips && layout ? Object.fromEntries(Object.entries({main:layout.main,...layout.children})
        .map(([key,t]) => [key, [...t.tracks.filter(row => row.kind !== 'audio'), ...t.tracks.filter(row => row.kind === 'audio')].map(row => row.id)])) : undefined;
      pending.delete(token);
      await writeFile(file(project), JSON.stringify({ token, library, binding: { name, snapshot, timeline, links, clips, orders } }),
        { flag: 'wx', mode: 0o600 });
    },
    async binding(project) {
      try { return (await load(project)).binding; }
      catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
    },
    commit: (p, r, edits) => {
      if (!Array.isArray(edits)) throw new Error('请选择变更');
      return update(p, r, edits);
    },
    rollback: (p, r) => update(p, r),
    async publish(project, revision) {
      if (busy.has(project)) throw Error('正在更新此工作副本');
      busy.add(project);
      try {
        const record = await load(project);
        if (record.binding.snapshot.revision !== revision) throw Error('版本冲突，请重新打开工程');
        if (!await host.confirm('同步「' + record.binding.name + '」到剪映草稿库？',
          '仅同步已保存的工作副本，未提交的编辑不会写入。\n' + (record.library ?? host.library))) return null;
        return await publish(project, record);
      } finally { busy.delete(project); }
    },
    async reveal(project) {
      const { binding, token, library } = await load(project);
      const name = binding.publication?.name;
      await host.reveal(name && name === basename(name) && !binding.publication?.error
        ? join(library ?? host.library, name) : join(home(token), 'draft'));
    },
  };
}
