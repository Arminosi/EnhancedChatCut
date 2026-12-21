import type { Binding, JianyingApi } from '../../shared/jianying';
import type { ProjectDoc } from '../editor/types';
import { review } from './adapter';

export const bindingChanged = 'ecc-jianying-binding';
export function nativeSource(doc: ProjectDoc) {
  return doc.timelines.some(
    (t) =>
      t.jianyingReference ||
      t.items.some((i) => i.jianying) ||
      Object.values(t.tracks ?? {}).some((track) => track?.jianyingTrackId || track?.captions?.jianyingCues),
  );
}

export async function nativeBinding(project: string, doc: ProjectDoc) {
  const api = typeof window !== 'undefined' && window.openChatCutDesktop?.jianying;
  const link = api && project ? await api.binding(project) : null;
  if (!link && nativeSource(doc))
    throw Error('未找到剪映工作副本关联，请在导入该工程的桌面端打开。已停止导出，避免重建草稿。');
  return link;
}

// Share the toolbar's revision, confirmation, rollback and publication history.
export async function saveNative(
  project: string,
  doc: ProjectDoc,
  link: Binding,
  api: JianyingApi = window.openChatCutDesktop!.jianying!,
) {
  if (
    link.clips &&
    doc.timelines.some((t) =>
      Object.values(t.tracks ?? {}).some(
        (track) => track?.captions?.enabled && !track.captions.jianyingCues && track.captions.words?.length,
      ),
    )
  ) {
    throw Error('新增字幕轨道尚未关联剪映，已停止保存，避免漏写字幕。');
  }
  const { changes, skipped } = review(doc, link);
  if (skipped.length)
    throw Error('有 ' + skipped.length + ' 项无法增量保存，请在「剪映副本」中检查。' + skipped.slice(0, 3).join('、'));
  if (changes.length > (link.clips ? 512 : 32)) throw Error('变更过多，请在「剪映副本」中分批提交。');
  const revision = link.snapshot.revision;
  const result = changes.length
    ? await api.commit(
        project,
        revision,
        changes.map(({ id, value, edit, after }) => ({ id, value, edit, after })),
      )
    : link.publication?.name && !link.publication.error
      ? link
      : await api.publish(project, revision);
  if (!result) throw Error('已取消增量保存');
  if (typeof window !== 'undefined')
    window.dispatchEvent(new CustomEvent(bindingChanged, { detail: { project, binding: result } }));
  if (result.publication?.error || !result.publication?.name)
    throw Error('工作副本已保存，请重试同步。' + (result.publication?.error ?? ''));
  return {
    ok: true,
    draftName: result.publication.name,
    changes: changes.length,
    mode: result === link ? 'unchanged' : link.publication?.name ? 'updated' : 'created',
    note: '已关联剪映草稿库工作副本，原稿保持不变。',
  };
}
