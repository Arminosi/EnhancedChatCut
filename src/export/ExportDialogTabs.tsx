import type { ProjectDoc, TimelineState } from '../editor/types';
import { trackAlias } from '../editor/types';
import { Icon } from '../components/icons';
import { useT } from '../i18n/locale';
import type { ExportJobStore } from './backgroundExportStore';
import {
  MAX_VIDEO_BITRATE_MBPS,
  MIN_VIDEO_BITRATE_MBPS,
} from './bitrate';
import { ExportBitrateControl } from './ExportBitrateControl';
import { ExportQaCard, InfoCard, Row, Segmented } from './ExportDialogParts';
import {
  EXPORT_FPS,
  EXPORT_RESOLUTION_OPTIONS,
  type ExportSubtitleSettings,
  type ExportVideoSettings,
} from './useExportDialogModel';
import type { ExportQaUiState, ExportTab } from './useExportWorkflow';
import { fcpxmlBackgroundFillCount } from './fcpxml';
import {
  jianyingStoreHint,
  loadJianYingDraftPreference,
  saveJianYingDraftPreference,
  type JianYingDraftStore,
} from './jianyingDraftPreference';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { draftJob, draftTarget, startDraftJob, type Target } from './jianyingExportJob';

/** The local server this page exports through runs on the same machine, so the
 * browser's OS is the one whose draft store the export writes to. */
const windowsHost = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);

const resolutionLabel = (value: string): string => value === '4k' ? '4K' : value;
const clampBitrate = (value: number): number => Math.max(
  MIN_VIDEO_BITRATE_MBPS,
  Math.min(MAX_VIDEO_BITRATE_MBPS, value),
);

interface VideoSettingsProps {
  video: ExportVideoSettings;
  busy: boolean;
  qualityMode: 'balanced' | 'master';
  setQualityMode: (mode: 'balanced' | 'master') => void;
}

function VideoSettings({ video, busy, qualityMode, setQualityMode }: VideoSettingsProps) {
  const t = useT();
  return (
    <>
      <Row label={t('画质策略')}>
        <Segmented
          options={[
            { value: 'balanced', label: t('均衡') },
            { value: 'master', label: t('画质优先') },
          ]}
          value={qualityMode}
          onChange={setQualityMode}
        />
      </Row>
      <p className="cc-export-footnote">
        {qualityMode === 'master'
          ? t('高清优先预览；导出默认高码率，不主动压缩导入素材。')
          : t('平衡流畅与体积；预览可用轻量副本，导出默认自动码率。')}
      </p>
      <Row label={t('格式 / 编码')}>
        <select
          className="cc-export-select"
          value={video.codec}
          onChange={(event) => video.setCodec(event.target.value as 'h264' | 'vp8' | 'prores')}
          disabled={busy}
        >
          <option value="h264">MP4 (H.264)</option>
          <option value="vp8">WebM (VP8)</option>
          <option value="prores">{t('ProRes 422 HQ 母带 (.mov)')}</option>
        </select>
      </Row>
      {video.codec === 'prores' && (
        <p className="cc-export-footnote">
          {t('ProRes 母带体积较大，仅本机渲染；适合调色或交给达芬奇继续剪。网发请用 H.264。')}
        </p>
      )}
      <Row label={t('分辨率')}>
        <Segmented options={EXPORT_RESOLUTION_OPTIONS.map((value) => ({ value, label: resolutionLabel(value) }))} value={video.resolution} onChange={video.setResolution} />
      </Row>
      <Row label={t('帧率')}>
        <Segmented options={EXPORT_FPS.map((value) => ({ value, label: `${value} fps` }))} value={video.fps} onChange={video.setFps} />
      </Row>
      {video.codec !== 'prores' && (
        <Row label={t('码率')}>
          <ExportBitrateControl
            mode={video.bitrateMode}
            customMbps={video.customBitrateMbps}
            resolvedBps={video.resolvedBitrate}
            disabled={busy}
            onModeChange={video.setBitrateMode}
            onCustomMbpsChange={(value) => video.setCustomBitrateMbps(clampBitrate(value))}
          />
        </Row>
      )}
    </>
  );
}

interface QaSettingsProps {
  enabled: boolean;
  busy: boolean;
  qa: ExportQaUiState | null;
  onToggle: (enabled: boolean) => void;
}

function QaSettings({ enabled, busy, qa, onToggle }: QaSettingsProps) {
  const t = useT();
  return (
    <>
      <label className="cc-export-toggle cc-export-qa-toggle">
        <span>
          <strong>{t('导出后自动质量检查')}</strong>
          <small>{t('检查画面、声音、剪辑点和字幕安全区；临时失败最多自动复检 3 轮。')}</small>
        </span>
        <input type="checkbox" checked={enabled} onChange={(event) => onToggle(event.target.checked)} disabled={busy} />
      </label>
      {qa && <ExportQaCard qa={qa} />}
    </>
  );
}

interface VideoTabProps extends VideoSettingsProps, QaSettingsProps {}

function VideoTab({ video, busy, qualityMode, setQualityMode, enabled, qa, onToggle }: VideoTabProps) {
  return (
    <>
      <VideoSettings video={video} busy={busy} qualityMode={qualityMode} setQualityMode={setQualityMode} />
      <QaSettings enabled={enabled} busy={busy} qa={qa} onToggle={onToggle} />
    </>
  );
}

function AudioTab() {
  const t = useT();
  return <InfoCard icon="music" title={t('MP3 音轨')} text={t('提取时间线中的完整混音，视频画面不会写入文件。')} />;
}

function MotionGraphicsTab({ count }: { count: number }) {
  const t = useT();
  return (
    <InfoCard
      icon="sparkles"
      title={count ? t('{n} 个动态图层', { n: count }) : t('没有可导出的动态图层')}
      text={count
        ? t('逐个生成带透明通道的 ProRes 4444 MOV，方便在其他工程中复用。')
        : t('先在时间线上添加 MG 动画，再从这里生成透明素材。')}
    />
  );
}

function SubtitlesTab({ state, subtitles }: { state: TimelineState; subtitles: ExportSubtitleSettings }) {
  const t = useT();
  return (
    <>
      {!subtitles.tracks.length && (
        <InfoCard icon="captions" title={t('字幕轨尚未开启')} text={t('开启字幕并确认内容后，即可下载字幕稿。')} />
      )}
      <Row label={t('字幕轨道')}>
        <select className="cc-export-select" value={subtitles.trackId} disabled={!subtitles.tracks.length} onChange={(event) => subtitles.setTrackId(event.target.value)}>
          {!subtitles.tracks.length && <option value="">—</option>}
          {subtitles.tracks.map((entry) => <option key={entry.id} value={entry.id}>{trackAlias(state, entry.id)}</option>)}
        </select>
      </Row>
      <Row label={t('格式')}>
        <Segmented
          options={[{ value: 'srt', label: 'SubRip (.srt)' }, { value: 'txt', label: '纯文本 (.txt)' }] as const}
          value={subtitles.format}
          onChange={subtitles.setFormat}
        />
      </Row>
    </>
  );
}

interface XmlTabProps {
  state: TimelineState;
  nleFormat: 'fcp_xml' | 'fcp_xml_resolve';
  includeMg: boolean;
  mgCount: number;
  setNleFormat: (format: 'fcp_xml' | 'fcp_xml_resolve') => void;
  setIncludeMg: (include: boolean) => void;
}

function XmlTab({ state, nleFormat, includeMg, mgCount, setNleFormat, setIncludeMg }: XmlTabProps) {
  const t = useT();
  const backgroundFillCount = fcpxmlBackgroundFillCount(state);
  return (
    <>
      <InfoCard icon="clipboard" title={t('可继续编辑的工程')} text={t('生成带轨道与素材引用的 FCPXML，交给 Premiere Pro 或达芬奇继续制作。')} />
      {backgroundFillCount > 0 && (
        <InfoCard
          icon="film"
          title={t('当前 FCPXML 会保留背景参数，但不生成图层')}
          text={t('OpenChatCut 会把 {n} 个片段的背景填充开关与百分比写入 FCPXML 元数据，但目标剪辑软件不会据此还原模糊图层；如需完全一致，请同时导出成片。', {
            n: backgroundFillCount,
          })}
        />
      )}
      <Row label={t('目标软件')}>
        <Segmented
          options={[{ value: 'fcp_xml', label: 'Premiere Pro' }, { value: 'fcp_xml_resolve', label: '达芬奇' }] as const}
          value={nleFormat}
          onChange={setNleFormat}
        />
      </Row>
      <label className="cc-export-toggle">
        <span><strong>{t('同时打包动态图层')}</strong><small>{t('额外生成带透明通道的 ProRes 4444 MOV。')}</small></span>
        <input type="checkbox" checked={includeMg} onChange={(event) => setIncludeMg(event.target.checked)} disabled={mgCount === 0} />
      </label>
      <p className="cc-export-footnote">{t('导入后，请在剪辑软件中指向原始素材所在文件夹，以重新链接离线片段。')}</p>
    </>
  );
}

type DraftProps = { project:ProjectDoc; base:string; projectId:string; exportJobs:ExportJobStore; viewJob:(id:string)=>void };
function JianyingTab({ project, base, projectId, exportJobs, viewJob }: DraftProps) {
  const t = useT();
  const snapshot = useSyncExternalStore(exportJobs.subscribe, exportJobs.getSnapshot);
  const job = draftJob(snapshot.jobs,project.activeTimelineId);
  const busy = !!job?.busy;
  const outcome = job?.progress.draftResult;
  const initial = job?.draft ?? loadJianYingDraftPreference();
  const [draftName, setDraftName] = useState(job?.draft?.name || base);
  const [store, setStore] = useState<JianYingDraftStore>(initial.store);
  const [customDir, setCustomDir] = useState(initial.customDir);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setTarget] = useState<Target | null>();
  const target = outcome ? {draftName:outcome.draftName,draftPath:outcome.draftPath,native:job?.draft?.native} : loaded;
  useEffect(() => {
    if (busy) return;
    let active = true;
    setError(null);
    draftTarget(projectId,project).then(t => { if (active) setTarget(t); })
      .catch(e => { if (active) { setTarget(undefined); setError(String(e)); } });
    return () => { active = false; };
  }, [projectId, project.activeTimelineId, busy, job?.id]);
  const updateStore = (next: JianYingDraftStore) => {
    setStore(next);
    saveJianYingDraftPreference({ store: next, customDir, draftName: draftName === base ? '' : draftName });
  };
  const run = () => {
    if (busy || target === undefined) return;
    viewJob(startDraftJob(exportJobs, projectId, project, target, {store, customDir, draftName:draftName.trim()}));
  };
  if (busy && job) {
    const elapsed = Math.max(0, Math.floor((job.clock - job.createdAt) / 1000));
    const detail = job.progress.detail || '准备导出';
    return <>
      <InfoCard icon="video" title={job.label} text="正在后台保存。可以关闭窗口或切换页面，返回后继续查看进度。" />
      <div role="status">{detail} · 已用 {elapsed} 秒</div>
      <progress aria-label="剪映草稿保存进度" style={{width:'100%',accentColor:'var(--cc-accent)'}}
        max={100} value={detail.startsWith('写入片段') ? job.progress.percent : undefined}/>
      <button className="cc-export-cta" disabled>正在保存…</button>
    </>;
  }
  return (
    <>
      <InfoCard icon="video" title="增量保存剪映草稿"
        text={target?.native ? '提交工作副本的全部可写变更，保留剪映原稿。需要选择部分变更时，请使用顶栏「剪映副本」。'
          : target ? '只更新这份草稿中有变化的片段，未改动的素材继续沿用。'
          : '首次导出会关联当前时间线，之后增量保存到同一份草稿。'} />
      {target && <Row label="已关联草稿"><span style={{overflowWrap:'anywhere'}}>{target.draftName}</span></Row>}
      {target?.draftPath && !outcome && <p className="cc-export-footnote" style={{overflowWrap:'anywhere'}}>{target.draftPath}</p>}
      {target === null && <>
      <Row label={t('草稿名称')}>
        <input className="cc-export-select" value={draftName}
          onChange={(event) => setDraftName(event.target.value)} disabled={busy} />
      </Row>
      <Row label={t('目标草稿库')}>
        <Segmented
          options={[
            { value: 'capcut', label: 'CapCut 草稿库' },
            { value: 'jianying', label: '剪映草稿库' },
            { value: 'custom', label: t('自定义路径') },
          ] as const}
          value={store}
          onChange={updateStore}
        />
      </Row>
      {store === 'jianying' && <p className="cc-export-footnote">{jianyingStoreHint(windowsHost)}</p>}
      {store === 'custom' && (
        <Row label={t('草稿库路径')}>
          <input className="cc-export-select" placeholder="~/Movies/.../com.lveditor.draft"
            value={customDir}
            onChange={(event) => {
              setCustomDir(event.target.value);
              saveJianYingDraftPreference({ store, customDir: event.target.value, draftName: draftName === base ? '' : draftName });
            }}
            disabled={busy} />
        </Row>
      )}
      <p className="cc-export-footnote">
        {t('剪映 6.0 起草稿文件已加密，本工具生成明文草稿，建议使用剪映 5.9.0 或更早版本打开；CapCut 国际版不受此限制。')}
      </p>
      </>}
      {outcome && job?.draft?.native && <p role="status" aria-label="上次保存结果">{outcome.mode === 'unchanged' ? '没有可提交的变更' :
        '已同步到剪映草稿库，提交 ' + outcome.changes + ' 项变更'}</p>}
      {error && <p className="cc-export-error" role="alert">{error}</p>}
      {outcome && !job?.draft?.native && (
        <div className="cc-export-info">
          <span><Icon name="check" size={19} /></span>
          <div>
            <strong>{outcome.mode === 'unchanged' ? '没有变更，未写入' : outcome.mode === 'created' ? '已创建并开启增量保存' : '增量保存 ' + outcome.changes + ' 项变更'} · {outcome.draftName}</strong>
            <p>
              {t('{videos} 个视频 · {audios} 个音轨 · {captions} 条字幕', {
                videos: outcome.addedVideos ?? 0,
                audios: outcome.addedAudios ?? 0,
                captions: outcome.captions ?? 0,
              })}
              {!!outcome.titles && <> · {t('文字')} {outcome.titles}</>}
              <br />
              {outcome.draftPath}
              {!!outcome.warnings?.length && (
                <><br />{outcome.warnings.join('；')}</>
              )}
            </p>
          </div>
        </div>
      )}
      <button type="button" className="cc-export-cta" onClick={() => void run()} disabled={busy || target === undefined}>
        {!busy && <Icon name="download" size={17} />}
        {target === undefined ? (error ? '关联不可用' : '正在检查关联…') : target ? '增量保存到剪映' : '创建草稿并开启增量保存'}
      </button>
    </>
  );
}

export interface ExportTabContentProps extends VideoTabProps, XmlTabProps {
  exportJobs: ExportJobStore;
  viewJob: (id:string)=>void;
  projectId: string;
  tab: ExportTab;
  state: TimelineState;
  project: ProjectDoc;
  subtitles: ExportSubtitleSettings;
  mgCount: number;
  base: string;
}

export function ExportTabContent(props: ExportTabContentProps) {
  if (props.tab === 'video') return <VideoTab {...props} />;
  if (props.tab === 'audio') return <AudioTab />;
  if (props.tab === 'mg') return <MotionGraphicsTab count={props.mgCount} />;
  if (props.tab === 'subtitles') return <SubtitlesTab state={props.state} subtitles={props.subtitles} />;
  if (props.tab === 'jianying') return <JianyingTab exportJobs={props.exportJobs} viewJob={props.viewJob} key={props.projectId + props.project.activeTimelineId} projectId={props.projectId} project={props.project} base={props.base} />;
  return <XmlTab {...props} />;
}
