import { client } from './api';

export type Role = 'user' | 'brainstormer' | 'planner' | 'engineer' | 'qa' | 'system';
export type StageKey = 'brainstorm' | 'planner' | 'engineer' | 'qa';

export interface BrainstormQuestion {
  question: string;
  options: string[];
  multi: boolean;
}
export type StageStatus = 'waiting' | 'running' | 'done' | 'warn' | 'error' | 'skipped' | 'stopped';

export interface ChangeSummary {
  items: string[];
  added: number;
  removed: number;
  auto: boolean;
}
export type Stages = Record<StageKey, StageStatus>;

export interface Project {
  id: number;
  title: string;
  prompt: string;
  plan: string | null;
  status: string;
  is_seed: boolean;
  current_version_id: number | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface SeedProject extends Project {
  html: string;
}

export interface MessageMeta {
  first_token_ms?: number | null;
  total_ms?: number;
  bytes?: number;
  mode?: string;
  selector?: string;
  base_version_no?: number;
  passed?: boolean | null;
  errors?: string[];
  version_no?: number;
  target_version_no?: number;
  kind?: 'questions' | 'summary';
  reply?: string;
  questions?: BrainstormQuestion[];
  summary?: string;
  finish?: boolean;
  stopped?: boolean;
  changes?: ChangeSummary;
  changes_error?: string;
}

export interface Message {
  id: number;
  role: Role;
  content: string;
  version_id: number | null;
  meta: MessageMeta | null;
  created_at: string | null;
}

export interface VersionMeta {
  id: number;
  version_no: number;
  summary: string;
  source: string;
  size_bytes: number;
  parent_version_id: number | null;
  created_at: string | null;
}

export interface Quota {
  limit: number;
  used: number;
  remaining: number;
  day: string;
}

export interface ProjectDetail {
  project: Project;
  messages: Message[];
  versions: VersionMeta[];
  current_html: string | null;
}

export interface SavedVersion {
  project: Project;
  version: VersionMeta;
  html: string;
  message: Message;
}

export interface Bootstrap {
  quota: Quota;
  seeds: SeedProject[];
  projects: Project[];
}

/* ------------------------------------------------------------ identity */

const CID_KEY = 'atoms-demo:client-id';
let memoryCid: string | null = null;

function uuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export const newRunId = () => uuid();

/** Anonymous identity persisted in localStorage; it scopes "我的项目" and the daily quota. */
export function getClientId(): string {
  try {
    let id = localStorage.getItem(CID_KEY);
    if (!id) {
      id = uuid();
      localStorage.setItem(CID_KEY, id);
    }
    return id;
  } catch {
    memoryCid ??= uuid();
    return memoryCid;
  }
}

/* -------------------------------------------------------------- errors */

export class StudioError extends Error {
  status?: number;
  /** True when the backend already persisted this failure as a system message. */
  recorded: boolean;

  constructor(message: string, status?: number, recorded = false) {
    super(message);
    this.name = 'StudioError';
    this.status = status;
    this.recorded = recorded;
  }
}

interface LooseError {
  status?: number;
  code?: string;
  message?: string;
  data?: { detail?: unknown };
  response?: { status?: number; data?: { detail?: unknown } };
}

/** The user stopped a generation; the backend saved no partial version. */
export class StudioStopped extends StudioError {
  constructor(message = '已停止生成：未保存半成品版本') {
    super(message, undefined, true);
    this.name = 'StudioStopped';
  }
}

export function errorDetail(error: unknown): string {
  if (error instanceof StudioError) return error.message;
  const e = (error ?? {}) as LooseError;
  const detail = e.response?.data?.detail ?? e.data?.detail;
  if (typeof detail === 'string') return detail;
  if (e.code === 'ECONNABORTED') return '请求超时，请稍后重试';
  if (e.response?.status) return `请求失败（${e.response.status}），请稍后重试`;
  if (e.message === 'Network Error' || error instanceof TypeError) return '网络连接失败，请检查网络后重试';
  return e.message || '请求失败，请稍后重试';
}

export function isQuotaError(error: unknown): boolean {
  const e = (error ?? {}) as LooseError;
  return (e.status ?? e.response?.status) === 429;
}

/* ---------------------------------------------------------------- REST */

async function get<T>(url: string, timeout = 30_000): Promise<T> {
  const response = await client.apiCall.invoke({
    url,
    method: 'GET',
    data: { client_id: getClientId() },
    options: { timeout },
  });
  return response.data as T;
}

async function post<T>(url: string, data: Record<string, unknown>, timeout = 30_000): Promise<T> {
  const response = await client.apiCall.invoke({
    url,
    method: 'POST',
    data: { client_id: getClientId(), ...data },
    options: { timeout },
  });
  return response.data as T;
}

export const studioApi = {
  bootstrap: () => get<Bootstrap>('/api/v1/studio/bootstrap'),
  quota: () => get<Quota>('/api/v1/studio/quota'),
  createProject: (prompt: string) =>
    post<{ project: Project; message: Message }>('/api/v1/studio/projects', { prompt }),
  brainstorm: (body: { project_id: number; answer?: string; start?: boolean; finish?: boolean }) =>
    post<{ message: Message }>('/api/v1/studio/brainstorm', body, 150_000),
  project: (id: number) => get<ProjectDetail>(`/api/v1/studio/projects/${id}`),
  version: (projectId: number, versionId: number) =>
    get<{ version: VersionMeta; html: string }>(`/api/v1/studio/projects/${projectId}/versions/${versionId}`),
  rollback: (projectId: number, versionId: number) =>
    post<SavedVersion>(`/api/v1/studio/projects/${projectId}/rollback`, { version_id: versionId }),
  commitElement: (body: { project_id: number; base_version_id: number; html: string; selector: string }) =>
    post<SavedVersion>('/api/v1/studio/element-commit', body),
  qa: (body: { project_id: number; version_id: number; runtime_errors: string[] }) =>
    post<{ message: Message }>('/api/v1/studio/qa', body, 60_000),
  stop: (runId: string) => post<{ stopped: boolean; detail: string }>('/api/v1/studio/stop', { run_id: runId }, 10_000),
  changes: (projectId: number, versionId: number) =>
    post<{ message: Message }>('/api/v1/studio/changes', { project_id: projectId, version_id: versionId }, 60_000),
};

/* ----------------------------------------------------------------- SSE */

export type StreamEvent = { event: string; data: Record<string, unknown> };

const TIMEOUT = Symbol('timeout');

function readWithTimeout<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMEOUT> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<typeof TIMEOUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMEOUT), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * POST to a studio SSE endpoint and dispatch `meta` / `chunk` / `done` / `error` events.
 * Server `error` events and timeouts are raised as StudioError.
 */
export async function streamSSE(
  url: string,
  body: Record<string, unknown>,
  onEvent: (event: StreamEvent) => void,
  limits: { idleMs: number; totalMs: number; signal?: AbortSignal },
): Promise<void> {
  const { signal } = limits;
  const response = (await client.apiCall.invoke({
    url,
    method: 'POST',
    data: { client_id: getClientId(), ...body },
    options: { responseType: 'stream' },
  })) as unknown as Response;

  if (signal?.aborted) {
    response.body?.cancel().catch(() => undefined);
    throw new StudioStopped();
  }
  if (!response.ok) {
    let detail = `请求失败（${response.status}），请稍后重试`;
    try {
      const json = await response.json();
      if (typeof json?.detail === 'string') detail = json.detail;
    } catch {
      /* keep default detail */
    }
    throw new StudioError(detail, response.status);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new StudioError('浏览器不支持流式读取，请更换浏览器重试');

  const decoder = new TextDecoder();
  const startedAt = Date.now();
  let buffer = '';
  let finished = false;

  const dispatch = (raw: string) => {
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of raw.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
    }
    if (!dataLines.length) return;
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(dataLines.join('\n'));
    } catch {
      return;
    }
    if (event === 'error') {
      finished = true;
      throw new StudioError(String(data.detail || '生成失败，请重试'), undefined, true);
    }
    if (event === 'stopped') {
      finished = true;
      throw new StudioStopped(String(data.detail || '已停止生成：未保存半成品版本'));
    }
    if (event === 'done') finished = true;
    onEvent({ event, data });
  };

  // AbortController: cancelling the body drops the connection, which also stops the server-side model stream.
  const onAbort = () => reader.cancel().catch(() => undefined);
  signal?.addEventListener('abort', onAbort);

  try {
    for (;;) {
      if (signal?.aborted) throw new StudioStopped();
      const remaining = limits.totalMs - (Date.now() - startedAt);
      if (remaining <= 0) throw new StudioError('生成超时，请稍后重试，或把需求描述得更简单一些');
      const result = await readWithTimeout(reader.read(), Math.min(limits.idleMs, remaining));
      if (result === TIMEOUT) throw new StudioError('AI 长时间没有响应（超时），请稍后重试');
      if (result.done) break;
      buffer += decoder.decode(result.value, { stream: true }).replace(/\r\n/g, '\n');
      let index = buffer.indexOf('\n\n');
      while (index >= 0) {
        const raw = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        dispatch(raw);
        index = buffer.indexOf('\n\n');
      }
    }
    if (signal?.aborted) throw new StudioStopped();
    if (buffer.trim()) dispatch(buffer);
  } finally {
    signal?.removeEventListener('abort', onAbort);
    reader.cancel().catch(() => undefined);
  }
  if (signal?.aborted) throw new StudioStopped();
  if (!finished) throw new StudioError('连接中断，生成未完成，请重试');
}

/* -------------------------------------------------------------- format */

export const STATUS_LABEL: Record<string, string> = {
  ready: '已完成',
  choosing: '待选择生成方式',
  brainstorming: '头脑风暴中',
  planning: '规划中',
  planned: '待生成代码',
  coding: '生成中',
  failed: '失败',
};

export const SOURCE_LABEL: Record<string, string> = {
  create: '初版',
  edit: '对话修改',
  element: '元素编辑',
  rollback: '回滚',
  seed: '种子',
};

export function formatKB(bytes?: number | null): string {
  return bytes ? `${(bytes / 1000).toFixed(1)}KB` : '';
}

export function formatSec(ms?: number | null): string {
  return ms || ms === 0 ? `${(ms / 1000).toFixed(1)}s` : '';
}
