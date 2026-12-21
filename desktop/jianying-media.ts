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
