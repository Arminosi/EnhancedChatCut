import { randomUUID } from 'node:crypto';
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { JianyingExportCaption } from './jianying-export.ts';

type Kind = 'text' | 'subtitle';
export type WrittenLane = { first: string; last: string; hidden: boolean[]; kind: Kind; group: string };
type Material = { id: string; type: string; content: string; add_type?: number; group_id?: string };
type Lane = { type: string; flag?: number; segments: { id: string; material_id: string; visible?: boolean }[] };
type Draft = { tracks: Lane[]; materials: { texts: Material[] } };

// Same display names can come from separate placements or from a mixed source
// lane. Never infer a cue's role from its name, language or duration.
export function textLanes(cues: JianyingExportCaption[]) {
  const groups = new Map<string, { name: string; kind: Kind; cues: JianyingExportCaption[] }>();
  const used = new Set<string>();
  for (const cue of cues) {
    if (typeof cue.text !== 'string' || !cue.text.trim() || !(cue.endMs > cue.startMs)) continue;
    const kind = cue.kind === 'text' ? 'text' : 'subtitle';
    const label = cue.trackName?.trim() || (kind === 'text' ? 'Title' : '');
    const key = kind + ':' + label;
    let group = groups.get(key);
    if (!group) {
      let name = label;
      for (let i = 2; used.has(name || 'subtitle'); i++) name = (label || 'subtitle') + ' (' + i + ')';
      used.add(name || 'subtitle');
      group = { name, kind, cues: [] };
      groups.set(key, group);
    }
    group.cues.push(cue);
  }
  return groups.values();
}

// capcut-cli 0.26 import-srt emits ordinary text. Only adjust tracks created
// by this export, using its segment receipts. The two JSON mirrors share IDs.
function classify(doc: Draft, lanes: WrittenLane[], verify: boolean) {
  const materials = new Map(doc.materials.texts.map(m => [m.id, m]));
  const references = new Map<string, number>();
  for (const track of doc.tracks) for (const s of track.segments ?? []) {
    references.set(s.material_id, (references.get(s.material_id) ?? 0) + 1);
  }
  for (const { first, last, hidden, kind, group } of lanes) {
    const matches = doc.tracks.filter(t => t.segments?.[0]?.id === first);
    const t = matches[0];
    if (!first || matches.length !== 1 || !t || t.type !== 'text' || t.segments.length !== hidden.length ||
        t.segments.at(-1)?.id !== last) throw Error('无法确认新建的字幕或文字轨道');
    if (!verify && kind === 'subtitle') t.flag = 2;
    if ((t.flag ?? 0) !== (kind === 'subtitle' ? 2 : 0)) throw Error('字幕与文字轨道标记不匹配');
    for (const [i, s] of t.segments.entries()) {
      if (!verify && hidden[i]) s.visible = false;
      if ((s.visible === false) !== hidden[i]) throw Error('字幕或文字可见性回读失败');
      const m = materials.get(s.material_id);
      if (!m || references.get(m.id) !== 1 || !['text', 'subtitle'].includes(m.type)) {
        throw Error('字幕或文字素材缺失或被多轨共用');
      }
      if (!verify && kind === 'subtitle') {
        Object.assign(m, { type: 'subtitle', add_type: 2, group_id: group });
      }
      if (m.type !== kind || (kind === 'subtitle' && (m.group_id !== group || m.add_type !== 2))) {
        throw Error('字幕或文字素材类型回读失败');
      }
    }
  }
}

export async function finalizeTextTracks(folder: string, lanes: WrittenLane[]) {
  if (!lanes.length) return;
  const files: { path: string; original: string; next: string }[] = [];
  for (const filename of ['draft_content.json', 'draft_info.json']) {
    const path = join(folder, filename);
    const stat = await lstat(path).catch(e => { if (e.code !== 'ENOENT') throw e; });
    if (!stat) continue;
    if (!stat.isFile() || stat.nlink !== 1) throw Error('新建草稿路径异常');
    const original = await readFile(path, 'utf8');
    const doc = JSON.parse(original);
    classify(doc, lanes, false);
    files.push({ path, original, next: JSON.stringify(doc) });
  }
  if (!files.length) throw Error('未找到新建的明文草稿文件');
  const replace = async (path: string, expected: string, value: string) => {
    const tmp = path + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(tmp, value, { flag: 'wx', mode: 0o600 });
      if (await readFile(path, 'utf8') !== expected) throw Error('导出期间草稿已被修改');
      await rename(tmp, path);
    } finally { await rm(tmp, { force: true }); }
  };
  const changed: typeof files = [];
  try {
    for (const file of files) {
      if (file.original !== file.next) {
        await replace(file.path, file.original, file.next);
        changed.push(file);
      }
      classify(JSON.parse(await readFile(file.path, 'utf8')), lanes, true);
    }
  } catch (err) {
    for (const file of changed.reverse()) await replace(file.path, file.next, file.original);
    throw err;
  }
}
