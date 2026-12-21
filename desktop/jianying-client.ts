import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { delimiter, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Segment, Snapshot, Layout } from '../shared/jianying.ts';

const run = promisify(execFile);
export function bridgeRuntime(resources?: string): {command: string; tools: Record<string, string>} {
  // Only source builds and test harnesses use an external development installation.
  if (!resources) return { command: process.env.JYBRIDGE_BIN || 'jybridge', tools: {} };
  const modules = join(resources, 'app.asar.unpacked', 'node_modules');
  const command = join(resources, 'jianying-bridge', process.platform === 'win32' ? 'jybridge.exe' : 'jybridge');
  const tools = { PATH: [
    join(modules, 'ffmpeg-static'),
    join(modules, '@ffprobe-installer', process.platform + '-' + process.arch),
    ...(process.platform === 'win32' ? [process.env.SystemRoot + '\\System32'] : ['/usr/bin', '/bin']),
  ].join(delimiter) };
  return { command, tools };
}

export function bridge(home: string, resources?: string) {
  const { command, tools } = bridgeRuntime(resources);
  const env = { ...getDefaultEnvironment(), ...tools, JYBRIDGE_HOME: home, PYTHONUTF8: '1' };
  const client = new Client({ name: 'enhanced-chat-cut', version: '1.0' });
  async function call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const result = await client.callTool({ name, arguments: args });
    const first = Array.isArray(result.content) ? result.content[0] : null;
    if (!first || first.type !== 'text' || result.isError) throw new Error('Bridge 请求失败 · ' + name);
    const value = JSON.parse(first.text);
    if (value.error) throw new Error(value.error + ' · ' + (value.reason ?? name));
    return value;
  }
  async function read() {
    const session = await call<{session_id:string; revision:string}>('session.connect');
    const caps = await call<{file_edit:boolean; actions:Record<string,string[]>}>('session.capabilities');
    const summary = await call<Omit<Snapshot,'segments'> & { segment_count:number; duration_us:number }>('project.summary');
    if (!caps.file_edit || !summary.revision || summary.revision !== session.revision ||
        session.session_id !== summary.session_id || !Number.isSafeInteger(summary.segment_count))
      throw new Error('工作副本不可编辑或版本已变。请检查草稿版本和占用状态。');
    const segments: Segment[] = [];
    let cursor: number | null = 0;
    do {
      const page: { revision:string; items:Segment[]; cursor:number|null } = await call('timeline.query', {
        start_us: 0, end_us: Math.max(1, summary.duration_us), limit: 100, cursor,
      });
      if (page.revision !== summary.revision || (page.cursor !== null && page.cursor <= cursor))
        throw new Error('读取过程中工作副本已变化');
      segments.push(...page.items);
      cursor = page.cursor;
    } while (cursor !== null);
    if (segments.length !== summary.segment_count || new Set(segments.map(s => s.id)).size !== segments.length)
      throw new Error('片段不完整或 ID 重复，已停止导入');
    const { session_id, revision, fps, canvas, tracks } = summary;
    return { snapshot: { session_id, revision, fps, canvas, tracks, segments }, actions: caps.actions };
  }
  return {
    call, read,
    async fork(source: string, media: string) {
      try {
        await run(command, ['fork', source, join(home, 'draft'), '--media', media],
          { env, timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
      } catch (e) {
        const error = e as { code?: string; stderr?: string };
        if (resources && ['ENOENT','EACCES','ENOEXEC'].includes(error.code ?? ''))
          throw new Error('内置剪映组件缺失或无法执行，请使用包含剪映组件的完整安装包。');
        if (error.code === 'ENOENT') throw new Error('开发环境缺少 jybridge，请配置 JYBRIDGE_BIN。');
        throw new Error(error.stderr?.slice(-500) || '无法创建工作副本，请关闭草稿并检查版本。');
      }
    },
    async publish(library: string, name: string, revision: string): Promise<string> {
      try {
        const { stdout } = await run(command, ['publish-copy', '--', library, name, revision],
          { env, timeout: 180_000, maxBuffer: 1024 * 1024 });
        const result = JSON.parse(stdout);
        if (result.revision !== revision || typeof result.name !== 'string') throw Error('草稿库回读失败');
        return result.name;
      } catch (error) {
        const stderr = (error as {stderr?: string}).stderr;
        if (stderr) {
          let detail;
          try { detail = JSON.parse(stderr); } catch { /* legacy Bridge */ }
          if (detail?.error === 'DRAFT_BUSY') throw Error('请关闭剪映中的副本后重试');
          if (detail?.reason) throw Error(detail.reason);
          throw Error('请检查剪映组件及草稿库写入权限');
        }
        throw error;
      }
    },
    async manifest(revision: string): Promise<Layout | undefined> {
      try {
        const { stdout } = await run(command, ['editor-manifest'], { env, timeout: 60000, maxBuffer: 32 * 1024 * 1024 });
        const data = JSON.parse(stdout);
        if (data.revision !== revision) throw new Error('读取素材期间工作副本已变化');
        return { main: data.main, children: data.children };
      } catch (error) {
        if (/invalid choice: .editor-manifest/.test((error as {stderr?:string}).stderr ?? '')) return undefined;
        throw error;
      }
    },
    async files() {
      const files: string[] = [];
      let cursor: number | null = 0;
      do {
        const page: {filenames:string[];cursor:number|null} = await call('media.list', { cursor, limit: 100 });
        files.push(...page.filenames);
        cursor = page.cursor;
      } while (cursor !== null);
      return files;
    },
    async using<T>(fn: () => Promise<T>) {
      try {
        await client.connect(new StdioClientTransport({ command, args: ['serve'], env, stderr: 'ignore' }));
        return await fn();
      } finally { await client.close(); }
    },
  };
}
