// A per-project, per-root-timeline receipt lives outside the draft store.
// Only first export initializes a draft. Later saves build new materials in
// isolation and publish a verified delta to the folder in the receipt.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, mkdtemp, rename, rm, lstat, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { runtimeProfile } from '../runtime-profile.ts';
import { assemble, digest, planDelta, type Draft, type Receipt } from './jianying-delta.ts';
import {
  defaultDraftStore,
  expandHomeDir,
  windowsFolderName,
  exportJianyingDraft,
  type JianyingExportOptions,
  type JianyingExportRequest,
  type JianyingExportResult,
} from './jianying-export.ts';

interface Link {
  path: string;
  id: string;
  refs: Receipt[];
  hashes: string[];
}
interface Options extends JianyingExportOptions {
  report?: (detail:string, done?:number,total?:number)=>void;
  stateDir?: string;
}
interface Meta {
  draft_id: string;
  draft_name: string;
  draft_fold_path: string;
  draft_root_path: string;
  draft_json_file: string;
  tm_draft_removed?: number;
  tm_duration: number;
  tm_draft_modified: number;
  draft_materials?: { type: number; value: { id: string; file_Path: string }[] }[];
}
type Request = Partial<JianyingExportRequest>;
const names = ['draft_content.json', 'draft_info.json', 'draft_meta_info.json'];
const stat = (p: string) =>
  lstat(p).catch((e) => {
    if (e.code !== 'ENOENT') throw e;
    return null;
  });
async function read(path: string) {
  const s = await stat(path);
  if (!s) return null;
  if (!s.isFile() || s.nlink !== 1) throw Error('草稿文件路径异常，已停止保存');
  return readFile(path, 'utf8');
}
function receiptPath(raw: Request, opts: Options) {
  const ids = [raw.projectId, raw.timelineId];
  if (ids.some((id) => typeof id !== 'string' || !id.trim() || id.length > 512))
    throw Error('缺少工程或时间线标识，无法开启增量保存');
  return join(opts.stateDir ?? join(runtimeProfile().rootDir, 'jianying-exports'), digest(JSON.stringify(ids)) + '.json');
}
export async function draftStatus(raw: Request, opts: Options = {}) {
  const data = await read(receiptPath(raw, opts));
  if (data === null) return null;
  const link: Link = JSON.parse(data);
  return { draftPath: link.path, draftName: basename(link.path) };
}
async function available(dir: string, name: string, rows: Meta[]) {
  const stem =
    process.platform === 'win32'
      ? windowsFolderName(name)
      : name
          .replace(/[\\/\0]/g, '')
          .trim()
          .slice(0, 60);
  if (!stem || stem.startsWith('.')) throw Error('无效草稿名');
  for (let n = 1; n <= 10000; n++) {
    const path = join(dir, n === 1 ? stem : stem + ' (' + n + ')');
    if (!rows.some((m) => m.draft_fold_path === path) && !(await stat(path))) return path;
  }
  throw Error('请更换草稿名');
}
async function unlocked(path: string) {
  if (!(await stat(path))?.isDirectory() || (await realpath(path)).normalize() !== path.normalize())
    throw Error('关联草稿已移动或删除，已停止保存');
  for (const name of ['.locked', '.lock', 'draft.lock'])
    if (await stat(join(path, name))) throw Error('请先关闭剪映中的草稿');
}

// Preserve other drafts' 64-bit IDs, including numeric cloud identifiers.
function catalog(raw: string | null, dir: string) {
  if (raw === null) return { all_draft_store: [] as Meta[], draft_ids: 0, root_path: dir };
  const data = JSON.parse(raw.replace(/^\uFEFF/, ''), (_k, v, ctx?: { source?: string }) => {
    if (typeof v === 'number' && Number.isInteger(v) && !Number.isSafeInteger(v)) {
      const json = JSON as JSON & { rawJSON?(s: string): unknown };
      if (!json.rawJSON || !ctx?.source) throw Error('当前运行环境无法安全更新草稿库索引');
      return json.rawJSON(ctx.source);
    }
    return v;
  });
  if (!Array.isArray(data.all_draft_store)) throw Error('未识别的草稿库索引，已停止保存');
  return data as { all_draft_store: Meta[]; draft_ids?: number };
}

async function replace(path: string, expected: string | null, value: string | null) {
  const tmp = path + '.' + randomUUID() + '.tmp';
  try {
    if (value !== null) await writeFile(tmp, value, { flag: 'wx', mode: 0o600 });
    if ((await read(path)) !== expected) throw Error('保存期间文件已变化，请检查草稿');
    if (value === null) await rm(path);
    else await rename(tmp, path);
  } finally {
    await rm(tmp, { force: true });
  }
}

async function stageDelta(
  req: JianyingExportRequest,
  opts: Options,
  temp: string,
  plan: ReturnType<typeof planDelta>,
  path: string,
  previous?: Draft,
  meta?: Meta,
) {
  const folder = join(temp, 'delta');
  if (previous && !plan.items.length && !plan.captions.length) return {};
  if (previous) {
    await mkdir(folder);
    const shell = {
      ...previous,
      duration: 0,
      tracks: [],
      materials: Object.fromEntries(Object.keys(previous.materials).map((k) => [k, []])),
    };
    for (const name of names.slice(0, 2)) await writeFile(join(folder, name), JSON.stringify(shell));
    await writeFile(
      join(folder, names[2]),
      JSON.stringify({
        ...meta,
        draft_materials: [],
        draft_fold_path: folder,
        draft_root_path: temp,
        draft_json_file: join(folder, names[0]),
      }),
    );
  }
  const result = await exportJianyingDraft(
    { ...req, items: plan.items, captions: plan.captions, draftsDir: temp, draftName: 'delta' },
    { ...opts, stage: { folder: previous ? folder : undefined } },
  );
  if (
    !result.ok ||
    result.draftPath.normalize() !== folder.normalize() ||
    result.warnings.length ||
    result.addedVideos + result.addedAudios !== plan.items.length ||
    result.captions + (result.titles ?? 0) !== plan.captions.length
  )
    throw Error(result.error || result.warnings.join('、') || '片段未完整导出，未保存');
  const files = await Promise.all(names.map((n) => readFile(join(folder, n), 'utf8')));
  const draft: Draft = JSON.parse(files[0]);
  if (JSON.stringify(draft) !== JSON.stringify(JSON.parse(files[1]))) throw Error('草稿镜像不一致');
  const sidecar: Meta = JSON.parse(files[2]);
  const source = join(folder, 'assets');
  const dest = join(path, 'assets', randomUUID());
  function relocate(file: string) {
    if (!file.startsWith(source + '/') && !file.startsWith(source + '\\')) throw Error('素材未复制到草稿目录');
    return dest + file.slice(source.length);
  }
  for (const mat of [...(draft.materials.videos ?? []), ...(draft.materials.audios ?? [])]) {
    if (!mat.path || !(await stat(mat.path))?.isFile()) throw Error('新素材无法回读');
    mat.path = relocate(mat.path);
  }
  for (const group of sidecar.draft_materials ?? [])
    for (const file of group.value) file.file_Path = relocate(file.file_Path);
  return { draft, sidecar, asset: (await stat(source)) ? { source, dest } : undefined };
}

const active = new Set<string>();
export async function saveJianyingDraft(
  raw: Request,
  opts: Options = {},
): Promise<JianyingExportResult & { mode?: string; changes?: number }> {
  let key = '';
  try {
    const file = receiptPath(raw, opts);
    if (active.has(file)) throw Error('该工程正在增量保存');
    active.add(file);
    key = file;
    if (
      !Array.isArray(raw.items) ||
      !Array.isArray(raw.captions) ||
      !Number.isFinite(raw.fps) ||
      !(raw.fps! > 0) ||
      !Number.isSafeInteger(raw.width) ||
      !Number.isSafeInteger(raw.height) ||
      !(raw.width! > 0 && raw.height! > 0)
    )
      throw Error('缺少完整的时间线数据');
    const req = raw as JianyingExportRequest;
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const original = await read(file);
    const link: Link | undefined = original === null ? undefined : JSON.parse(original);
    if (req.linked && !link) throw Error('关联记录丢失，已停止保存');
    const base = link
      ? dirname(link.path)
      : resolve(
          expandHomeDir(req.draftsDir?.trim() ?? '') ||
            defaultDraftStore(req.store === 'capcut' ? 'capcut' : 'jianying', process.platform, process.env, homedir()),
        );
    if (!link) await mkdir(base, { recursive: true });
    const dir = await realpath(base);
    const index = join(dir, 'root_meta_info.json');
    const beforeIndex = await read(index);
    const store = catalog(beforeIndex, dir);
    const rows = store.all_draft_store;
    const path = link?.path ?? (await available(dir, req.draftName?.trim() || 'EnhancedChatCut-' + Date.now(), rows));
    const draftName = basename(path);
    const prior = link?.refs ?? [];
    let previous: Draft | undefined, meta: Meta | undefined;
    const old: string[] = [];
    if (link) {
      await unlocked(path);
      for (const [i, name] of names.entries()) {
        const value = await read(join(path, name));
        if (!value || digest(value) !== link.hashes[i]) throw Error('剪映中的草稿已修改，已停止覆盖。请重新导入该草稿。');
        old.push(value);
      }
      previous = JSON.parse(old[0]);
      meta = JSON.parse(old[2]);
      if (
        previous?.id !== link.id ||
        meta?.draft_id !== link.id ||
        !rows.some((r) => r.draft_fold_path === path && r.draft_id === link.id && !r.tm_draft_removed)
      )
        throw Error('草稿库中的关联已变化，未覆盖任何文件');
    }
    const plan = planDelta(req, prior, previous);
    if (!link && !plan.rows.length) throw Error('时间线没有可导出的片段');
    const outcome = (mode: string) => ({
      ok: true,
      draftPath: path,
      draftName,
      mode,
      changes: plan.changes,
      warnings: [],
      addedVideos: req.items.filter((c) => c.kind !== 'audio').length,
      addedAudios: req.items.filter((c) => c.kind === 'audio').length,
      captions: plan.rows.filter((r) => r.cue && r.cue.kind !== 'text').length,
      titles: plan.rows.filter((r) => r.cue?.kind === 'text').length,
    });
    if (link && !plan.changes) return outcome('unchanged');
    const temp = await mkdtemp(join(dir, '.ecc-save-'));
    try {
      const total = plan.items.length + plan.captions.length;
      let done = 0;
      const update = (n:number) => {
        done += n;
        if (total) opts.report?.('写入片段 ' + done + ' / ' + total, done, total);
      };
      update(0);
      const { draft, sidecar, asset } = await stageDelta(req, {...opts,onPlaced:update}, temp, plan, path, previous, meta);
      opts.report?.('正在核对草稿并更新草稿库');
      const doc = assemble(req, plan, prior, previous, draft);
      doc.name = draftName;
      const info = meta ?? sidecar!;
      if (meta && sidecar)
        for (const group of sidecar.draft_materials ?? []) {
          const present = meta.draft_materials?.find((g) => g.type === group.type);
          if (present) present.value.push(...group.value);
          else (meta.draft_materials ??= []).push(group);
        }
      if (!doc.id || info.draft_id !== doc.id) throw Error('草稿标识不匹配');
      Object.assign(info, {
        draft_name: draftName,
        draft_fold_path: path,
        draft_root_path: dir,
        draft_json_file: join(path, names[0]),
        tm_duration: doc.duration,
        tm_draft_modified: Date.now() * 1000,
      });
      const entry = rows.find((r) => r.draft_id === doc.id);
      if (
        (entry && entry.draft_fold_path !== path) ||
        rows.some((r) => r.draft_fold_path === path && r.draft_id !== doc.id)
      )
        throw Error('草稿库名称或编号冲突，已停止保存');
      if (entry) Object.assign(entry, { tm_duration: doc.duration, tm_draft_modified: info.tm_draft_modified });
      else {
        const { draft_materials: _materials, ...row } = info;
        rows.unshift(row);
        if (typeof store.draft_ids === 'number') store.draft_ids++;
      }
      const content = JSON.stringify(doc);
      const values = [content, content, JSON.stringify(info)];
      const next: Link = { path, id: doc.id, refs: plan.rows.map((r) => r.ref), hashes: values.map(digest) };
      const undo: Array<() => Promise<void>> = [];
      const put = async (p: string, prev: string | null, value: string) => {
        if (prev === value) return;
        await replace(p, prev, value);
        undo.push(() => replace(p, value, prev));
        if ((await read(p)) !== value) throw Error('草稿回读失败');
      };
      try {
        if ((await read(file)) !== original || (await read(index)) !== beforeIndex) throw Error('草稿库已变化，请重试');
        const target = link ? path : join(temp, 'publish');
        if (link) await unlocked(target);
        else await mkdir(target);
        if (asset) {
          const assets = join(target, 'assets');
          if (!(await stat(assets))) await mkdir(assets);
          if (!(await stat(assets))?.isDirectory()) throw Error('素材目录已变化');
          const into = join(assets, basename(asset.dest));
          await rename(asset.source, into);
          undo.push(() => rename(into, asset.source));
        }
        for (const [i, name] of names.entries()) {
          if (link) await unlocked(path);
          await put(join(target, name), old[i] ?? null, values[i]);
        }
        if (!link) {
          if (await stat(path)) throw Error('草稿名称已被占用，请重试');
          await rename(target, path);
          undo.push(async () => {
            await unlocked(path);
            for (const [i, name] of names.entries())
              if ((await read(join(path, name))) !== values[i]) throw Error('新草稿已在剪映中修改，请检查草稿库');
            await rename(path, target);
          });
        }
        await unlocked(path);
        for (const [i, name] of names.entries()) {
          if ((await read(join(path, name))) !== values[i]) throw Error('草稿在保存期间被修改，已停止同步');
        }
        await put(index, beforeIndex, JSON.stringify(store));
        await put(file, original, JSON.stringify(next));
      } catch (e) {
        for (const action of undo.reverse()) await action();
        throw e;
      }
      return outcome(link ? 'updated' : 'created');
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  } catch (e) {
    return {
      ok: false,
      draftName: '',
      draftPath: '',
      addedVideos: 0,
      addedAudios: 0,
      captions: 0,
      warnings: [],
      error: e instanceof Error ? e.message : String(e),
    };
  } finally {
    if (key) active.delete(key);
  }
}
