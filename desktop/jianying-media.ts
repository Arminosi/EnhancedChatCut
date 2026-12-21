import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { mediaKind, type Segment } from '../shared/jianying.ts';

// Optional display metadata from a working copy. Never resolve or open paths
// supplied by a draft. Only return entries from the operator-approved file list.
export async function matchMedia(folder: string, segments: Segment[], files: string[]): Promise<[string, string][]> {
  const index = join(folder, 'key_value.json');
  let rows: Record<string, { materialName?: unknown }>;
  try {
    const info = await lstat(index);
    if (!info.isFile() || info.size > 16 * 1024 * 1024) return [];
    rows = JSON.parse(await readFile(index, 'utf8'));
  } catch { return []; }
  if (!rows || typeof rows !== 'object' || Array.isArray(rows)) return [];
  const candidates = new Map<string, Set<string>>();
  for (const s of segments) {
    if (!mediaKind(s.kind) || !Object.hasOwn(rows, s.id)) continue;
    const name = rows[s.id]?.materialName;
    if (typeof name !== 'string' || !name) continue;
    const names = candidates.get(s.asset_id) ?? new Set<string>();
    names.add(name);
    candidates.set(s.asset_id, names);
  }
  const approved = new Set(files);
  const result: [string, string][] = [];
  for (const [asset, names] of candidates) {
    if (names.size !== 1) continue;
    const [name] = names;
    if (name && !/[\\/\0]/.test(name) && approved.has(name)) result.push([asset, name]);
  }
  return result;
}

// Convert local manifest hints to opaque display choices. Absolute paths stay
// in the main process. Never scan the filesystem for unapproved missing files.
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { readdir, realpath } from 'node:fs/promises';
import type { Layout } from '../shared/jianying.ts';

const supported = /\.(mp4|mov|mkv|webm|wav|mp3|m4a|aac|flac|jpg|jpeg|png|webp|gif)$/i;
export function registerPath(paths: Map<string, string>, path: string) {
  const name = basename(path);
  const ext = extname(name);
  let label = name;
  for (let i = 2; paths.has(label) && paths.get(label) !== path; i++)
    label = name.slice(0, -ext.length) + ' (' + i + ')' + ext;
  paths.set(label, path);
  return label;
}

export async function addMediaDirectory(paths: Map<string, string>, directory: string) {
  const base = await realpath(directory);
  for (const f of await readdir(base, {withFileTypes:true})) {
    if (f.isFile() && supported.test(f.name) && !f.name.startsWith('.')) registerPath(paths, join(base,f.name));
  }
}

export async function referenceMedia(
  layout: Layout, source: string, copy: string, paths: Map<string,string>,
  approve?: (files:string[]) => Promise<boolean>,
) {
  const candidates = new Map<string, string>();
  const external = new Set<string>();
  const inside = (root:string, path:string) => {
    const rel = relative(root, path);
    return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
  };
  for (const timeline of [layout.main, ...Object.values(layout.children)]) {
    for (const row of timeline.segments) {
      const item = row as Segment & { media_path?: string; processed_path?:string };
      const derivative = item.processed_path;
      delete item.processed_path;
      if (typeof derivative === 'string' && inside(copy,resolve(derivative)) && supported.test(derivative)) {
        item.derivative = 'processed-' + item.id;
        candidates.set(item.derivative,resolve(derivative));
      }
      const raw = item.media_path;
      delete item.media_path;
      if (typeof raw !== 'string' || !raw || item.child || !mediaKind(item.kind)) continue;
      const hint = raw.replace(/^##_draftpath_placeholder_[^/\\]+_##[/\\]/, '');
      if (!hint || hint.includes('\0') || /^(?:[/\\]{2}|[a-z]+:\/\/)/i.test(hint) ||
          hint.split(/[/\\]/).some(p => p.startsWith('.'))) continue;
      let path = resolve(copy, hint);
      if (inside(source, path)) path = resolve(copy, relative(source, path));
      if (!isAbsolute(hint) && !inside(copy, path)) continue;
      if (item.kind === 'sticker' && !extname(path)) path = join(path, 'singleImage.png');
      if (!supported.test(path)) continue;
      if (!inside(copy, path)) external.add(path);
      candidates.set(item.asset_id, path);
    }
  }
  const allowed = external.size && approve ? await approve([...external].sort()) : false;
  const result: [string,string][] = [];
  for (const [id,path] of candidates) {
    if (external.has(path) && !allowed) continue;
    try {
      if (!(await lstat(path)).isFile() || (await realpath(path)).normalize() !== path.normalize()) continue;
      result.push([id, registerPath(paths, path)]);
    } catch { /* Offline media remains available for manual relinking. */ }
  }
  return result;
}
