import {
  ArrowLeft,
  Code2,
  Crosshair,
  Eye,
  History,
  Loader2,
  Monitor,
  RotateCcw,
  ScanSearch,
  Send,
  Smartphone,
  Square,
  Tablet,
  TriangleAlert,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { AppHeader } from '@/components/studio/AppHeader';
import { BrainstormPanel, ChoiceCard, RetryCard, SummaryCard } from '@/components/studio/Brainstorm';
import { AgentCard, ChatMessage, PlanText } from '@/components/studio/ChatMessage';
import { CodeView } from '@/components/studio/CodeView';
import { Inspector } from '@/components/studio/Inspector';
import { PreviewFrame } from '@/components/studio/PreviewFrame';
import { StageBar } from '@/components/studio/StageBar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  DEVICES,
  findStaticElement,
  replaceElement,
  type Device,
  type PickedElement,
  type PickMode,
} from '@/lib/preview';
import {
  errorDetail,
  formatKB,
  isQuotaError,
  newRunId,
  SOURCE_LABEL,
  streamSSE,
  StudioError,
  StudioStopped,
  studioApi,
  type Message,
  type Project,
  type ProjectDetail,
  type Quota,
  type SavedVersion,
  type Stages,
  type VersionMeta,
} from '@/lib/studio';

const MAX_INSTRUCTION = 500;
const MAX_ELEMENT = 6000;
const IDLE: Stages = { brainstorm: 'waiting', planner: 'waiting', engineer: 'waiting', qa: 'waiting' };

type Live = { role: 'brainstormer' | 'planner' | 'engineer'; text: string; label?: string } | null;
type Run = { id: string; controller: AbortController };

const DEVICE_ICON = { desktop: Monitor, tablet: Tablet, phone: Smartphone } as const;
const CHANGE_MODES = new Set(['edit', 'element']);

let localId = -1;
const localMessage = (role: Message['role'], content: string): Message => ({
  id: localId--,
  role,
  content,
  version_id: null,
  meta: null,
  created_at: new Date().toISOString(),
});

function stagesFrom(detail: ProjectDetail): Stages {
  const { project, messages } = detail;
  const lastQa = [...messages].reverse().find((m) => m.role === 'qa');
  const brainstormed = messages.some((m) => m.role === 'brainstormer');
  return {
    brainstorm: brainstormed
      ? project.status === 'brainstorming'
        ? 'running'
        : 'done'
      : project.status === 'choosing'
        ? 'waiting'
        : 'skipped',
    planner: project.plan ? 'done' : project.status === 'failed' ? 'error' : 'waiting',
    engineer: project.current_version_id ? 'done' : 'waiting',
    qa: !lastQa ? 'waiting' : lastQa.meta?.passed === true ? 'done' : lastQa.meta?.passed === false ? 'warn' : 'error',
  };
}

export default function Workspace() {
  const { id = '' } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const startPrompt = (location.state as { prompt?: string } | null)?.prompt;

  const [project, setProject] = useState<Project | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [versions, setVersions] = useState<VersionMeta[]>([]);
  const [cache, setCache] = useState<Record<number, string>>({});
  const [viewId, setViewId] = useState<number | null>(null);
  const [stages, setStages] = useState<Stages>(IDLE);
  const [live, setLive] = useState<Live>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [fatal, setFatal] = useState('');
  const [tab, setTab] = useState<'preview' | 'code'>('preview');
  const [pickMode, setPickMode] = useState<PickMode>('off');
  const [picked, setPicked] = useState<PickedElement | null>(null);
  const [inspected, setInspected] = useState<PickedElement | null>(null);
  const [device, setDevice] = useState<Device>('desktop');
  const [stoppable, setStoppable] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [changesLoading, setChangesLoading] = useState<Record<number, boolean>>({});
  const [input, setInput] = useState('');
  const [quota, setQuota] = useState<Quota | null>(null);
  const [errors, setErrors] = useState<Record<number, string[]>>({});
  const [qaTarget, setQaTarget] = useState<{ projectId: number; versionId: number } | null>(null);

  const ownedRef = useRef<number | null>(null);
  const startedRef = useRef(false);
  const viewIdRef = useRef<number | null>(null);
  const errorsRef = useRef<Record<number, string[]>>({});
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const runRef = useRef<Run | null>(null);
  const stopNoticeRef = useRef('');
  const changesAsked = useRef(new Set<number>());
  viewIdRef.current = viewId;

  /** Each stoppable stream gets an AbortController plus a run id the backend uses to stop the model stream. */
  const beginRun = useCallback((): Run => {
    const run = { id: newRunId(), controller: new AbortController() };
    runRef.current = run;
    stopNoticeRef.current = '';
    setStoppable(true);
    return run;
  }, []);

  const endRun = useCallback((run: Run) => {
    if (runRef.current !== run) return;
    runRef.current = null;
    setStoppable(false);
    setStopping(false);
  }, []);

  const stopRun = async () => {
    const run = runRef.current;
    if (!run || stopping) return;
    setStopping(true);
    try {
      const result = await studioApi.stop(run.id);
      stopNoticeRef.current = result.detail;
    } catch {
      /* the abort below still closes the connection; the backend treats that as a stop */
    }
    run.controller.abort();
  };

  const html = viewId != null ? cache[viewId] : undefined;
  const isSeed = !!project?.is_seed;
  const exhausted = quota !== null && quota.remaining <= 0;
  const currentErrors = viewId != null ? errors[viewId] ?? [] : [];
  const versionNo = useMemo(() => Object.fromEntries(versions.map((v) => [v.id, v.version_no])), [versions]);
  const viewVersion = versions.find((v) => v.id === viewId);

  const refreshQuota = useCallback(() => {
    studioApi.quota().then(setQuota).catch(() => undefined);
  }, []);

  const applyDetail = useCallback((detail: ProjectDetail) => {
    setProject(detail.project);
    setMessages(detail.messages);
    setVersions(detail.versions);
    if (detail.project.current_version_id && detail.current_html != null) {
      const current = detail.project.current_version_id;
      setCache((c) => ({ ...c, [current]: detail.current_html as string }));
      setViewId(current);
    }
    setStages(stagesFrom(detail));
  }, []);

  const loadProject = useCallback(
    async (pid: number) => {
      setLoading(true);
      setFatal('');
      try {
        applyDetail(await studioApi.project(pid));
      } catch (error) {
        setFatal(errorDetail(error));
      } finally {
        setLoading(false);
      }
    },
    [applyDetail],
  );

  const applySaved = useCallback((saved: SavedVersion, runQa: boolean) => {
    setProject(saved.project);
    setVersions((v) => [...v.filter((x) => x.id !== saved.version.id), saved.version]);
    setCache((c) => ({ ...c, [saved.version.id]: saved.html }));
    setViewId(saved.version.id);
    setMessages((m) => [...m, saved.message]);
    setLive(null);
    setTab('preview');
    setPicked(null);
    setInspected(null);
    setPickMode('off');
    errorsRef.current[saved.version.id] = [];
    if (runQa) {
      setStages((s) => ({ ...s, engineer: 'done', qa: 'running' }));
      setQaTarget({ projectId: saved.project.id, versionId: saved.version.id });
    }
  }, []);

  /** Shows a failure in the timeline; server-recorded failures are reloaded so the persisted message is shown. */
  const fail = useCallback(
    async (error: unknown, stage: keyof Stages, pid: number | null) => {
      if (error instanceof StudioStopped) {
        const notice = stopNoticeRef.current || error.message;
        setLive(null);
        setTab('preview');
        toast(notice);
        let reloaded = false;
        // The stop record may be written by the request that owned the stream (after the disconnect), so poll briefly.
        for (let attempt = 0; pid && attempt < 6 && !reloaded; attempt++) {
          try {
            const fresh = await studioApi.project(pid);
            const last = fresh.messages[fresh.messages.length - 1];
            if (last?.meta?.stopped || attempt === 5) {
              setProject(fresh.project);
              setMessages(fresh.messages);
              setVersions(fresh.versions);
              reloaded = !!last?.meta?.stopped;
              if (reloaded) break;
            }
          } catch {
            /* retry */
          }
          await new Promise((resolve) => setTimeout(resolve, 600));
        }
        if (!reloaded) setMessages((m) => [...m, { ...localMessage('system', notice), meta: { stopped: true } }]);
        setStages((s) => ({ ...s, [stage]: 'stopped' }));
        refreshQuota();
        return;
      }
      const detail = errorDetail(error);
      setLive(null);
      setStages((s) => ({ ...s, [stage]: 'error' }));
      toast.error(detail);
      if (isQuotaError(error)) refreshQuota();
      if (pid && error instanceof StudioError && error.recorded) {
        try {
          const fresh = await studioApi.project(pid);
          setProject(fresh.project);
          setMessages(fresh.messages);
          return;
        } catch {
          /* fall through to the local message */
        }
      }
      setMessages((m) => [...m, localMessage('system', detail)]);
    },
    [refreshQuota],
  );

  const runCodegen = useCallback(
    async (pid: number) => {
      setBusy(true);
      setStages((s) => ({ ...s, planner: 'done', engineer: 'running', qa: 'waiting' }));
      setLive({ role: 'engineer', text: '', label: '正在编写单文件 HTML' });
      setTab('code');
      const run = beginRun();
      try {
        await streamSSE(
          '/api/v1/studio/codegen',
          { project_id: pid, run_id: run.id },
          ({ event, data }) => {
            if (event === 'chunk') setLive((l) => ({ role: 'engineer', label: l?.label, text: (l?.text ?? '') + String(data.text ?? '') }));
            else if (event === 'done') applySaved(data as unknown as SavedVersion, true);
          },
          { idleMs: 45_000, totalMs: 160_000, signal: run.controller.signal },
        );
      } catch (error) {
        setTab('preview');
        await fail(error, 'engineer', pid);
      } finally {
        endRun(run);
        setBusy(false);
      }
    },
    [applySaved, beginRun, endRun, fail],
  );

  /** New project: persist the prompt first, then let the user choose brainstorm or direct generation. */
  const startNew = useCallback(
    async (prompt: string) => {
      setBusy(true);
      setMessages([localMessage('user', prompt)]);
      try {
        const created = await studioApi.createProject(prompt);
        ownedRef.current = created.project.id;
        setProject(created.project);
        setMessages([created.message]);
        setStages(IDLE);
        navigate(`/p/${created.project.id}`, { replace: true });
      } catch (error) {
        const detail = errorDetail(error);
        toast.error(detail);
        setMessages((m) => [...m, localMessage('system', `创建项目失败：${detail}`)]);
        if (isQuotaError(error)) refreshQuota();
      } finally {
        setBusy(false);
      }
    },
    [navigate, refreshQuota],
  );

  /** Planner for an existing project; `brief` is the confirmed brainstorm summary (omit for direct generation). */
  const runPlan = useCallback(
    async (pid: number, brief?: string) => {
      setBusy(true);
      setStages((s) => ({
        brainstorm: brief ? 'done' : s.brainstorm === 'waiting' ? 'skipped' : s.brainstorm,
        planner: 'running',
        engineer: 'waiting',
        qa: 'waiting',
      }));
      setLive({ role: 'planner', text: '', label: '正在拆解需求' });
      let planned = false;
      const run = beginRun();
      try {
        await streamSSE(
          '/api/v1/studio/plan',
          { project_id: pid, prompt: brief, run_id: run.id },
          ({ event, data }) => {
            if (event === 'meta') {
              setProject(data.project as Project);
              if (data.message) setMessages((m) => [...m, data.message as Message]);
            } else if (event === 'chunk') {
              setLive((l) => ({ role: 'planner', label: l?.label, text: (l?.text ?? '') + String(data.text ?? '') }));
            } else if (event === 'done') {
              setProject(data.project as Project);
              setMessages((m) => [...m, data.message as Message]);
              setLive(null);
              planned = true;
            }
          },
          { idleMs: 35_000, totalMs: 75_000, signal: run.controller.signal },
        );
      } catch (error) {
        endRun(run);
        setBusy(false);
        await fail(error, 'planner', pid);
        refreshQuota();
        return;
      }
      endRun(run);
      refreshQuota();
      if (planned) await runCodegen(pid);
      else setBusy(false);
    },
    [beginRun, endRun, fail, refreshQuota, runCodegen],
  );

  useEffect(() => {
    refreshQuota();
  }, [refreshQuota]);

  useEffect(() => {
    if (id === 'new') {
      if (startedRef.current) return;
      startedRef.current = true;
      if (!startPrompt) {
        navigate('/', { replace: true });
        return;
      }
      void startNew(startPrompt);
      return;
    }
    const pid = Number(id);
    if (!Number.isInteger(pid) || pid <= 0) {
      setFatal('项目地址无效');
      return;
    }
    if (ownedRef.current === pid) return;
    void loadProject(pid);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // QA runs after the new version has rendered for a moment so runtime errors can be captured.
  useEffect(() => {
    if (!qaTarget) return;
    const timer = setTimeout(async () => {
      try {
        const result = await studioApi.qa({
          project_id: qaTarget.projectId,
          version_id: qaTarget.versionId,
          runtime_errors: errorsRef.current[qaTarget.versionId] ?? [],
        });
        setMessages((m) => [...m, result.message]);
        const passed = result.message.meta?.passed;
        setStages((s) => ({ ...s, qa: passed === true ? 'done' : passed === false ? 'warn' : 'error' }));
      } catch (error) {
        setStages((s) => ({ ...s, qa: 'error' }));
        setMessages((m) => [...m, localMessage('system', `QA 检查失败：${errorDetail(error)}`)]);
      } finally {
        setQaTarget(null);
      }
    }, 3000);
    return () => clearTimeout(timer);
  }, [qaTarget]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages, live]);

  // Change summaries: computed server-side from the real parent/child diff and stored on the version message.
  // Also backfills (at most the last 3) summaries missing after a refresh.
  useEffect(() => {
    if (!project || project.is_seed) return;
    const pid = project.id;
    const targets = messages
      .filter(
        (m) =>
          m.role === 'engineer' &&
          m.id > 0 &&
          m.version_id &&
          CHANGE_MODES.has(m.meta?.mode ?? '') &&
          !m.meta?.changes &&
          !changesAsked.current.has(m.id),
      )
      .slice(-3);
    for (const m of targets) {
      changesAsked.current.add(m.id);
      setChangesLoading((c) => ({ ...c, [m.id]: true }));
      studioApi
        .changes(pid, m.version_id as number)
        .then((result) => setMessages((list) => list.map((x) => (x.id === m.id ? result.message : x))))
        .catch((error) =>
          setMessages((list) =>
            list.map((x) => (x.id === m.id ? { ...x, meta: { ...(x.meta ?? {}), changes_error: errorDetail(error) } } : x)),
          ),
        )
        .finally(() => setChangesLoading((c) => ({ ...c, [m.id]: false })));
    }
  }, [messages, project]);

  const onRuntimeError = useCallback((message: string) => {
    const vid = viewIdRef.current;
    if (vid == null) return;
    const list = errorsRef.current[vid] ?? [];
    if (list.includes(message) || list.length >= 20) return;
    errorsRef.current[vid] = [...list, message];
    setErrors((e) => ({ ...e, [vid]: errorsRef.current[vid] }));
  }, []);

  const selectVersion = async (vid: number) => {
    setPicked(null);
    setInspected(null);
    if (cache[vid] != null) {
      setViewId(vid);
      return;
    }
    if (!project) return;
    try {
      const result = await studioApi.version(project.id, vid);
      setCache((c) => ({ ...c, [vid]: result.html }));
      setViewId(vid);
    } catch (error) {
      toast.error(errorDetail(error));
    }
  };

  const rollback = async () => {
    if (!project || viewId == null || !viewVersion) return;
    setBusy(true);
    try {
      applySaved(await studioApi.rollback(project.id, viewId), false);
      toast.success(`已回滚到 v${viewVersion.version_no} 的内容`);
    } catch (error) {
      toast.error(errorDetail(error));
    } finally {
      setBusy(false);
    }
  };

  const runEdit = async (instruction: string) => {
    if (!project || viewId == null || html == null) return;
    const baseNo = viewVersion?.version_no;
    setBusy(true);
    setStages({ brainstorm: 'skipped', planner: 'skipped', engineer: 'running', qa: 'waiting' });
    setLive({ role: 'engineer', text: '', label: `基于 v${baseNo} 修改` });
    setTab('code');
    const run = beginRun();
    try {
      await streamSSE(
        '/api/v1/studio/edit',
        { project_id: project.id, base_version_id: viewId, instruction, run_id: run.id },
        ({ event, data }) => {
          if (event === 'meta') setMessages((m) => [...m, data.message as Message]);
          else if (event === 'chunk') setLive((l) => ({ role: 'engineer', label: l?.label, text: (l?.text ?? '') + String(data.text ?? '') }));
          else if (event === 'done') applySaved(data as unknown as SavedVersion, true);
        },
        { idleMs: 45_000, totalMs: 160_000, signal: run.controller.signal },
      );
    } catch (error) {
      setTab('preview');
      await fail(error, 'engineer', project.id);
    } finally {
      endRun(run);
      setBusy(false);
      refreshQuota();
    }
  };

  const runElementEdit = async (instruction: string, target: PickedElement) => {
    if (!project || viewId == null || html == null) return;
    const elementHtml = findStaticElement(html, target.selector, target.tag);
    if (!elementHtml) {
      toast.error('该元素由脚本动态生成，源码中找不到它；请选择它的父容器，或直接用对话修改');
      return;
    }
    if (elementHtml.length > MAX_ELEMENT) {
      toast.error('所选元素过大，请选择更小的元素，或直接用对话修改');
      return;
    }
    const baseId = viewId;
    const baseHtml = html;
    setBusy(true);
    setStages({ brainstorm: 'skipped', planner: 'skipped', engineer: 'running', qa: 'waiting' });
    setLive({ role: 'engineer', text: '', label: `只修改 ${target.selector}` });
    let fragment = '';
    const run = beginRun();
    try {
      await streamSSE(
        '/api/v1/studio/element-edit',
        {
          project_id: project.id,
          base_version_id: baseId,
          instruction,
          selector: target.selector,
          element_html: elementHtml,
          run_id: run.id,
        },
        ({ event, data }) => {
          if (event === 'meta') setMessages((m) => [...m, data.message as Message]);
          else if (event === 'chunk') setLive((l) => ({ role: 'engineer', label: l?.label, text: (l?.text ?? '') + String(data.text ?? '') }));
          else if (event === 'done') fragment = String(data.fragment ?? '');
        },
        { idleMs: 35_000, totalMs: 100_000, signal: run.controller.signal },
      );
      endRun(run);
      const nextHtml = replaceElement(baseHtml, target.selector, fragment);
      applySaved(
        await studioApi.commitElement({
          project_id: project.id,
          base_version_id: baseId,
          html: nextHtml,
          selector: target.selector,
        }),
        true,
      );
    } catch (error) {
      await fail(error, 'engineer', project.id);
    } finally {
      endRun(run);
      setBusy(false);
      refreshQuota();
    }
  };

  const onPicked = (element: PickedElement) => {
    if (pickMode === 'inspect') {
      setInspected(element);
      setPicked(null);
    } else {
      setPicked(element);
      setInspected(null);
    }
    setPickMode('off');
  };

  const togglePick = (mode: Exclude<PickMode, 'off'>) => {
    setPickMode((current) => (current === mode ? 'off' : mode));
  };

  /** One Brainstormer round; the server persists the user turn and the reply, so the timeline is reloaded afterwards. */
  const runBrainstorm = async (opts: { answer?: string; start?: boolean; finish?: boolean }) => {
    if (!project || busy) return;
    if (exhausted) {
      toast.error('今日生成额度已用完，请明天再来');
      return;
    }
    const pid = project.id;
    setBusy(true);
    setStages((s) => ({ ...s, brainstorm: 'running' }));
    const local: Message[] = [];
    if (opts.start) local.push(localMessage('user', '一起头脑风暴'));
    if (opts.answer) local.push(localMessage('user', opts.answer));
    if (opts.finish) local.push(localMessage('user', '够了，开始生成'));
    setMessages((m) => [...m, ...local]);
    setProject((p) => (p ? { ...p, status: 'brainstorming' } : p));
    setLive({ role: 'brainstormer', text: '', label: opts.finish ? '正在整理需求摘要' : '正在思考' });
    try {
      await studioApi.brainstorm({ project_id: pid, ...opts });
    } catch (error) {
      toast.error(errorDetail(error));
    } finally {
      setLive(null);
      try {
        applyDetail(await studioApi.project(pid));
      } catch (error) {
        toast.error(errorDetail(error));
      }
      setBusy(false);
      refreshQuota();
    }
  };

  const send = () => {
    const text = input.trim();
    if (!text || busy) return;
    if (text.length > MAX_INSTRUCTION) {
      toast.error(`修改要求请控制在 ${MAX_INSTRUCTION} 字以内`);
      return;
    }
    if (exhausted) {
      toast.error('今日生成额度已用完，请明天再来');
      return;
    }
    setInput('');
    if (picked) void runElementEdit(text, picked);
    else void runEdit(text);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
    }
  };

  const canEdit = !!project && !isSeed && html != null && !busy && !exhausted;
  const needsCodegen = !!project && !isSeed && !!project.plan && !project.current_version_id && !busy;
  const planFailed =
    !!project && !isSeed && !project.plan && !busy && (project.status === 'failed' || project.status === 'planning');
  const showChoice = !!project && !isSeed && project.status === 'choosing' && !busy;
  const brainstorming = !!project && !isSeed && !project.plan && project.status === 'brainstorming' && !busy;
  const dialogTurns = messages.filter((m) => m.role === 'user' || m.role === 'brainstormer');
  const lastTurn = dialogTurns[dialogTurns.length - 1];
  const pendingBrainstorm = brainstorming && lastTurn?.role === 'brainstormer' ? lastTurn : null;

  if (fatal) {
    return (
      <div className="min-h-screen bg-paper">
        <AppHeader quota={quota} />
        <div className="mx-auto mt-20 max-w-md rounded-md border border-ink bg-white p-6 text-center shadow-hard">
          <TriangleAlert className="mx-auto h-8 w-8 text-bad" aria-hidden />
          <h1 className="mt-3 text-[20px] font-bold">无法打开项目</h1>
          <p className="mt-2 text-[14px] text-sub">{fatal}</p>
          <div className="mt-5 flex justify-center gap-3">
            <Link to="/" className="btn-ink">
              回到首页
            </Link>
            {id !== 'new' && (
              <button type="button" className="btn-line" onClick={() => void loadProject(Number(id))}>
                重试
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-paper lg:h-screen">
      <AppHeader quota={quota}>
        <Link to="/" className="btn-line h-8 shrink-0 px-2" aria-label="返回首页">
          <ArrowLeft className="h-4 w-4" aria-hidden />
        </Link>
        <h1 className="truncate text-[15px] font-semibold">{project?.title ?? (loading ? '加载中…' : '新项目')}</h1>
        {isSeed && <span className="shrink-0 rounded bg-flame-soft px-2 py-0.5 text-[12px] text-flame">种子示例 · 只读</span>}
      </AppHeader>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <aside className="flex h-[70vh] min-h-0 flex-col border-b border-line bg-paper lg:h-auto lg:w-[420px] lg:shrink-0 lg:border-b-0 lg:border-r">
          <div className="border-b border-line p-3">
            <StageBar stages={stages} />
          </div>

          <div ref={scrollRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3" aria-live="polite">
            {loading && (
              <div className="flex items-center gap-2 text-[14px] text-sub">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> 正在加载项目…
              </div>
            )}
            {messages.map((message) => (
              <ChatMessage
                key={message.id}
                message={message}
                changesLoading={!!changesLoading[message.id]}
                versionNo={message.version_id ? versionNo[message.version_id] : undefined}
                onOpenVersion={(vid) => void selectVersion(vid)}
              />
            ))}
            {live && (
              <AgentCard
                role={live.role}
                active
                meta={
                  <>
                    <span className="meta">{live.label}…</span>
                    {stoppable && (
                      <button
                        type="button"
                        onClick={() => void stopRun()}
                        disabled={stopping}
                        className="ml-auto inline-flex h-7 items-center gap-1 rounded-md border border-ink bg-white px-2 text-[12px] font-medium text-ink hover:bg-sunk disabled:opacity-60"
                      >
                        {stopping ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> : <Square className="h-3 w-3 fill-ink" aria-hidden />}
                        {stopping ? '正在停止' : '停止'}
                      </button>
                    )}
                  </>
                }
              >
                {live.role === 'planner' ? (
                  live.text ? <PlanText text={live.text} /> : <Waiting text="等待首字返回" />
                ) : live.text ? (
                  <pre className="max-h-40 overflow-hidden whitespace-pre-wrap break-all font-mono text-[11px] leading-4 text-sub">
                    {live.text.slice(-600)}
                  </pre>
                ) : (
                  <Waiting text="等待首字返回" />
                )}
                {live.role === 'engineer' && live.text && (
                  <div className="meta mt-1">已接收 {formatKB(new Blob([live.text]).size)}</div>
                )}
              </AgentCard>
            )}
            {stages.qa === 'running' && !live && (
              <AgentCard role="qa" active meta={<span className="meta">捕获运行时报错并检查…</span>}>
                <Waiting text="预览加载后约 3 秒开始检查" />
              </AgentCard>
            )}
            {needsCodegen && (
              <div className="rounded-md border border-dashed border-ink p-3 text-[14px]">
                <p className="mb-2 text-sub">实现计划已就绪，但代码还没生成（可能被中断或生成失败）。</p>
                <button type="button" className="btn-ink h-9" onClick={() => project && void runCodegen(project.id)}>
                  生成代码
                </button>
              </div>
            )}
            {showChoice && project && (
              <ChoiceCard onBrainstorm={() => void runBrainstorm({ start: true })} onDirect={() => void runPlan(project.id)} />
            )}
            {pendingBrainstorm?.meta?.kind === 'questions' && pendingBrainstorm.meta.questions && (
              <BrainstormPanel
                key={pendingBrainstorm.id}
                questions={pendingBrainstorm.meta.questions}
                onAnswer={(answer) => void runBrainstorm({ answer })}
                onFinish={(answer) => void runBrainstorm({ answer: answer || undefined, finish: true })}
              />
            )}
            {pendingBrainstorm?.meta?.kind === 'summary' && project && (
              <SummaryCard
                key={pendingBrainstorm.id}
                summary={pendingBrainstorm.meta.summary ?? ''}
                onConfirm={(brief) => void runPlan(project.id, brief)}
                onContinue={(answer) => void runBrainstorm({ answer })}
              />
            )}
            {brainstorming && !pendingBrainstorm && (
              <RetryCard
                text="这一轮头脑风暴没有完成（失败的调用不消耗额度）。"
                label="重试这一轮"
                onRetry={() => void runBrainstorm({})}
              />
            )}
            {planFailed && project && (
              <RetryCard
                text="规划没有完成，可以重新规划（失败的调用不消耗额度）。"
                label="重新规划"
                onRetry={() => void runPlan(project.id)}
              />
            )}
            {!project && !busy && messages.length > 0 && (
              <div className="rounded-md border border-dashed border-ink p-3 text-[14px]">
                <p className="mb-2 text-sub">这次没有生成成功，可以回到首页重新发起。</p>
                <Link to="/" className="btn-ink h-9">
                  回到首页
                </Link>
              </div>
            )}
          </div>

          <div className="border-t border-line bg-white p-3">
            {isSeed ? (
              <p className="text-[13px] leading-5 text-sub">
                种子示例为只读，不消耗额度。想要类似的应用？
                <Link to="/" className="ml-1 font-medium text-flame underline-offset-2 hover:underline">
                  回首页发起生成 →
                </Link>
              </p>
            ) : (
              <>
                {picked && (
                  <div className="mb-2 flex items-center gap-2 rounded-md border border-flame bg-flame-soft px-2 py-1.5">
                    <Crosshair className="h-4 w-4 shrink-0 text-flame" aria-hidden />
                    <code className="min-w-0 flex-1 truncate font-mono text-[12px]" title={picked.selector}>
                      {picked.selector}
                    </code>
                    <button
                      type="button"
                      aria-label="取消选择元素"
                      className="grid h-7 w-7 place-items-center rounded hover:bg-white"
                      onClick={() => setPicked(null)}
                    >
                      <X className="h-4 w-4" aria-hidden />
                    </button>
                  </div>
                )}
                {exhausted && (
                  <p className="mb-2 text-[13px] text-bad">今日生成额度已用完，明天再来；仍可切换版本、回滚和查看代码。</p>
                )}
                <div className="flex items-end gap-2">
                  <label htmlFor="instruction" className="sr-only">
                    修改要求
                  </label>
                  <textarea
                    ref={inputRef}
                    id="instruction"
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={onKeyDown}
                    rows={2}
                    disabled={!canEdit}
                    placeholder={
                      html == null
                        ? '生成完成后可以继续对话修改'
                        : picked
                          ? `只修改所选 <${picked.tag}>，例如：改成圆角橙色按钮`
                          : `基于 v${viewVersion?.version_no ?? '?'} 继续修改，Enter 发送`
                    }
                    className="min-h-[44px] flex-1 resize-none rounded-md border border-line bg-white px-3 py-2 text-[14px] leading-6 outline-none focus:border-ink disabled:bg-paper"
                  />
                  {stoppable ? (
                    <button
                      type="button"
                      className="btn-line h-11 shrink-0 px-3 text-[13px]"
                      onClick={() => void stopRun()}
                      disabled={stopping}
                      aria-label="停止生成"
                    >
                      {stopping ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Square className="h-4 w-4 fill-ink" aria-hidden />}
                      停止
                    </button>
                  ) : (
                    <button type="button" className="btn-ink h-11 w-11 px-0" disabled={!canEdit || !input.trim()} onClick={send} aria-label="发送修改">
                      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Send className="h-4 w-4" aria-hidden />}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </aside>

        <section className="flex min-h-[70vh] min-w-0 flex-1 flex-col lg:min-h-0">
          <div className="flex flex-wrap items-center gap-2 border-b border-line bg-white px-3 py-2">
            <div className="flex rounded-md border border-ink p-0.5" role="tablist" aria-label="视图切换">
              {(
                [
                  ['preview', '预览', Eye],
                  ['code', '代码', Code2],
                ] as const
              ).map(([key, label, Icon]) => (
                <button
                  key={key}
                  role="tab"
                  aria-selected={tab === key}
                  type="button"
                  onClick={() => setTab(key)}
                  className={`inline-flex h-8 items-center gap-1.5 rounded px-3 text-[13px] font-medium ${
                    tab === key ? 'bg-ink text-white' : 'text-ink hover:bg-sunk'
                  }`}
                >
                  <Icon className="h-4 w-4" aria-hidden /> {label}
                </button>
              ))}
            </div>

            {versions.length > 0 && (
              <label className="flex items-center gap-1.5">
                <History className="h-4 w-4 text-sub" aria-hidden />
                <span className="sr-only">切换版本</span>
                <select
                  value={viewId ?? ''}
                  onChange={(e) => void selectVersion(Number(e.target.value))}
                  disabled={busy}
                  className="h-8 max-w-[220px] rounded-md border border-line bg-white px-2 font-mono text-[12px]"
                >
                  {[...versions].reverse().map((v) => (
                    <option key={v.id} value={v.id}>
                      v{v.version_no} · {SOURCE_LABEL[v.source] ?? v.source} · {formatKB(v.size_bytes)}
                      {v.id === project?.current_version_id ? ' · 当前' : ''}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {tab === 'preview' && html != null && (
              <div className="flex rounded-md border border-line p-0.5" role="group" aria-label="设备预览">
                {(Object.keys(DEVICES) as Device[]).map((key) => {
                  const Icon = DEVICE_ICON[key];
                  const { label, width } = DEVICES[key];
                  return (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={device === key}
                      title={width ? `${label} · ${width}px` : `${label} · 自适应宽度`}
                      onClick={() => setDevice(key)}
                      className={`inline-flex h-7 items-center gap-1 rounded px-2 text-[12px] font-medium ${
                        device === key ? 'bg-ink text-white' : 'text-ink hover:bg-sunk'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" aria-hidden />
                      <span className="hidden xl:inline">{label}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {!isSeed && viewId != null && project?.current_version_id !== viewId && (
              <button type="button" className="btn-line h-8 text-[13px]" onClick={() => void rollback()} disabled={busy}>
                <RotateCcw className="h-4 w-4" aria-hidden /> 回滚到此版本
              </button>
            )}

            <div className="ml-auto flex items-center gap-2">
              {currentErrors.length > 0 && (
                <Popover>
                  <PopoverTrigger asChild>
                    <button type="button" className="inline-flex h-8 items-center gap-1.5 rounded-md border border-bad/50 bg-[#FDF3F2] px-2.5 text-[13px] text-bad">
                      <TriangleAlert className="h-4 w-4" aria-hidden /> {currentErrors.length} 个运行时报错
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-[360px] p-3">
                    <p className="mb-2 text-[13px] font-semibold">预览中捕获的报错（仅提示，不自动修复）</p>
                    <ul className="max-h-60 space-y-1.5 overflow-auto">
                      {currentErrors.map((e) => (
                        <li key={e} className="break-all rounded bg-paper px-2 py-1 font-mono text-[12px]">
                          {e}
                        </li>
                      ))}
                    </ul>
                  </PopoverContent>
                </Popover>
              )}
              <button
                type="button"
                aria-pressed={pickMode === 'inspect'}
                disabled={html == null || tab !== 'preview'}
                onClick={() => togglePick('inspect')}
                className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-[13px] font-medium disabled:opacity-50 ${
                  pickMode === 'inspect' ? 'border-flame bg-flame text-white' : 'border-ink bg-white text-ink hover:bg-sunk'
                }`}
              >
                <ScanSearch className="h-4 w-4" aria-hidden /> {pickMode === 'inspect' ? '检查中…' : '检查元素'}
              </button>
              {!isSeed && (
                <button
                  type="button"
                  aria-pressed={pickMode === 'edit'}
                  disabled={html == null || busy || tab !== 'preview'}
                  onClick={() => togglePick('edit')}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-[13px] font-medium disabled:opacity-50 ${
                    pickMode === 'edit' ? 'border-flame bg-flame text-white' : 'border-ink bg-white text-ink hover:bg-sunk'
                  }`}
                >
                  <Crosshair className="h-4 w-4" aria-hidden /> {pickMode === 'edit' ? '选择中…' : '选择元素'}
                </button>
              )}
            </div>
          </div>

          <div className="relative min-h-0 flex-1 bg-sunk">
            {tab === 'code' ? (
              live?.role === 'engineer' && live.label && !live.label.startsWith('只修改') ? (
                <CodeView code={live.text || '<!-- 等待 Engineer 输出… -->'} streaming />
              ) : html != null ? (
                <CodeView code={html} />
              ) : (
                <Empty busy={busy} />
              )
            ) : html != null ? (
              <PreviewFrame
                html={html}
                device={device}
                picking={pickMode !== 'off'}
                hasSelection={!!picked || !!inspected}
                onRuntimeError={onRuntimeError}
                onPicked={onPicked}
              />
            ) : (
              <Empty busy={busy} />
            )}
            {pickMode !== 'off' && tab === 'preview' && (
              <div className="pointer-events-none absolute left-1/2 top-3 z-10 -translate-x-1/2 rounded-md bg-ink px-3 py-1.5 text-[13px] text-white">
                {pickMode === 'inspect' ? '点击预览中的元素查看信息（只读，不消耗额度）' : '点击预览中的任意元素进行选择'}
              </div>
            )}
            {inspected && tab === 'preview' && html != null && (
              <Inspector
                element={inspected}
                onClose={() => setInspected(null)}
                onEdit={
                  canEdit
                    ? () => {
                        setPicked(inspected);
                        setInspected(null);
                        inputRef.current?.focus();
                      }
                    : undefined
                }
              />
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

function Waiting({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-2 text-[13px] text-sub">
      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> {text}
    </div>
  );
}

function Empty({ busy }: { busy: boolean }) {
  return (
    <div className="grid h-full min-h-[300px] place-items-center p-6 text-center">
      <div>
        {busy ? (
          <Loader2 className="mx-auto h-8 w-8 animate-spin text-flame" aria-hidden />
        ) : (
          <Eye className="mx-auto h-8 w-8 text-[#B9B4A8]" aria-hidden />
        )}
        <p className="mt-3 text-[14px] font-medium">{busy ? '正在生成，完成后自动显示预览' : '还没有可预览的版本'}</p>
        <p className="mt-1 text-[13px] text-sub">{busy ? '可切到「代码」查看实时输出' : '生成成功后，这里会显示应用预览'}</p>
      </div>
    </div>
  );
}
