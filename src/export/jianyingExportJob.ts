import type { ProjectDoc } from '../editor/types';
import { nativeBinding, saveNative } from '../jianying/incremental';
import type { BackgroundExportJob, ExportJobStore } from './backgroundExportStore';
import { jianyingDraftPayload } from './jianyingDraftRequest';
import {
  jianyingDraftTarget,
  saveJianYingDraftPreference,
  type JianYingDraftPreference,
} from './jianyingDraftPreference';
import type { ExportProgress } from './exportWorkflowTypes';

export type Target = { draftName: string; draftPath?: string; native?: boolean };
export function draftJob(jobs: readonly BackgroundExportJob[], timeline: string) {
  return jobs.findLast((j) => j.draft && (j.draft.native || j.draft.timeline === timeline));
}
async function request(endpoint: 'status' | 'export', body: unknown) {
  const reply = await fetch('/api/external-agent/jianying-' + endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await reply.json();
  if (!reply.ok || !data?.ok) throw Error(data?.error || '无法访问剪映草稿');
  return data;
}
export async function draftTarget(projectId: string, project: ProjectDoc): Promise<Target | null> {
  const link = await nativeBinding(projectId, project);
  if (link) return { native: true, draftName: link.publication?.name || link.name + ' · EnhancedChatCut' };
  return (await request('status', { projectId, timelineId: project.activeTimelineId })).target;
}

export function startDraftJob(
  jobs: ExportJobStore,
  projectId: string,
  project: ProjectDoc,
  target: Target | null,
  prefs: JianYingDraftPreference,
) {
  const { store, customDir, draftName } = prefs;
  const name = target?.draftName || draftName || '未命名';
  return jobs.start({
    tab: 'jianying',
    label: '剪映 · ' + name,
    targetPath: null,
    draft: { name, native: !!target?.native, timeline: project.activeTimelineId, store, customDir },
    async execute({ setters }) {
      let polling = false;
      const jobToken = crypto.randomUUID();
      const report = (detail: string, done?: number, total?: number) => {
        setters.setProgress(
          (p) => p && { ...p, phase: 'preparing', detail, percent: total ? Math.floor(((done ?? 0) * 100) / total) : 0 },
        );
      };
      report('正在检查增量变更');
      const timer = setInterval(async () => {
        setters.setClock(Date.now());
        if (!polling) return;
        polling = false;
        try {
          const { progress } = await request('status', { jobToken });
          if (progress) report(progress.detail, progress.done, progress.total);
        } catch {
          /* The export request itself determines success. */
        } finally {
          polling = true;
        }
      }, 1000);
      try {
        const link = await nativeBinding(projectId, project);
        let result: NonNullable<ExportProgress['draftResult']>;
        if (link) {
          report('正在核对并同步工作副本，请留意确认窗口');
          result = await saveNative(projectId, project, link);
        } else {
          if (target?.native) throw Error('工作副本关联已丢失');
          const body = {
            ...jianyingDraftPayload(project, projectId),
            jobToken,
            ...(target ? { linked: true } : { draftName, ...jianyingDraftTarget(store, customDir) }),
          };
          report('正在比对草稿与时间线');
          polling = true;
          result = await request('export', body);
          if (!target) saveJianYingDraftPreference(prefs);
        }
        setters.markTargetCommitted();
        setters.setProgress(
          (p) =>
            p && {
              ...p,
              phase: 'completed',
              percent: 100,
              finishedAt: Date.now(),
              detail: undefined,
              draftResult: result,
            },
        );
        setters.setBusy(null);
      } finally {
        clearInterval(timer);
      }
    },
  });
}
