import { formatDistanceToNow } from 'date-fns';
import { zhCN } from 'date-fns/locale';
import { ArrowRight, ClipboardList, Code2, FolderOpen, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AppHeader } from '@/components/studio/AppHeader';
import { Thumb } from '@/components/studio/PreviewFrame';
import { errorDetail, STATUS_LABEL, studioApi, type Bootstrap } from '@/lib/studio';

const MAX_PROMPT = 500;

const CHIPS = [
  { label: '番茄钟', prompt: '做一个番茄钟：25 分钟专注、5 分钟休息，可开始/暂停/重置，并统计今天完成的番茄数。' },
  { label: '记账本', prompt: '做一个记账本：记录收入和支出（金额、分类、备注），显示本月结余，并按分类展示支出占比。' },
  { label: '贪吃蛇小游戏', prompt: '做一个贪吃蛇小游戏，方向键控制，有分数、最高分和重新开始按钮。' },
  { label: '个人作品集', prompt: '做一个设计师个人作品集单页：头部介绍、作品网格（可按类别筛选）、联系方式表单。' },
  { label: 'BMI 计算器', prompt: '做一个 BMI 计算器：输入身高体重，显示 BMI 数值、所属区间和健康建议，并保留最近 5 次记录。' },
];

const PIPELINE = [
  { no: '01', name: 'Planner', desc: '拆解需求，输出功能与界面计划', Icon: ClipboardList, model: 'deepseek-v4-flash' },
  { no: '02', name: 'Engineer', desc: '流式写出单文件 HTML，15–20KB', Icon: Code2, model: 'deepseek-v4-pro' },
  { no: '03', name: 'QA', desc: '捕获运行时报错，给出检查提示', Icon: ShieldCheck, model: 'deepseek-v4-flash' },
];

function timeAgo(value: string | null): string {
  if (!value) return '';
  try {
    return formatDistanceToNow(new Date(value), { addSuffix: true, locale: zhCN });
  } catch {
    return '';
  }
}

export default function Index() {
  const navigate = useNavigate();
  const [data, setData] = useState<Bootstrap | null>(null);
  const [loadError, setLoadError] = useState('');
  const [prompt, setPrompt] = useState('');
  const [hint, setHint] = useState('');

  const load = useCallback(async () => {
    setLoadError('');
    try {
      setData(await studioApi.bootstrap());
    } catch (error) {
      setLoadError(errorDetail(error));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const quota = data?.quota ?? null;
  const exhausted = quota !== null && quota.remaining <= 0;

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    const text = prompt.trim();
    if (!text) {
      setHint('先描述一下你想要的应用吧');
      return;
    }
    if (text.length > MAX_PROMPT) {
      setHint(`需求描述请控制在 ${MAX_PROMPT} 字以内`);
      return;
    }
    if (exhausted) {
      setHint('今日生成额度已用完，请明天再来；种子示例仍可免费查看');
      return;
    }
    navigate('/p/new', { state: { prompt: text } });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) submit();
  };

  return (
    <div className="min-h-screen bg-paper">
      <AppHeader quota={quota} />

      <main className="mx-auto max-w-[1280px] px-4 pb-16 md:px-8">
        <section className="grid gap-10 pt-10 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-12 lg:pt-16">
          <div>
            <p className="meta mb-4 uppercase tracking-[0.14em]">AI App Generator · 单文件 HTML</p>
            <h1 className="text-[34px] font-black leading-[42px] tracking-tight md:text-[56px] md:leading-[64px]">
              一句话，生成一个
              <br />
              能跑的<span className="text-flame">网页应用</span>
            </h1>
            <p className="mt-4 max-w-xl text-[15px] leading-6 text-sub">
              Planner 规划 · Engineer 编码 · QA 检查，几十秒拿到可预览、可迭代、可回滚的单文件 HTML。无需注册。
            </p>

            <form onSubmit={submit} className="mt-8 rounded-md border border-ink bg-white p-4 shadow-hard">
              <label htmlFor="prompt" className="sr-only">
                描述你想要的应用
              </label>
              <textarea
                id="prompt"
                value={prompt}
                onChange={(e) => {
                  setPrompt(e.target.value);
                  setHint('');
                }}
                onKeyDown={onKeyDown}
                rows={4}
                maxLength={MAX_PROMPT + 50}
                placeholder="描述你想要的应用，比如：一个带计时器的番茄钟，可以统计今天完成了几个…"
                className="w-full resize-none bg-transparent text-[16px] leading-7 outline-none placeholder:text-[#A9A498]"
              />
              <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
                <span className={`meta ${prompt.length > MAX_PROMPT ? '!text-bad' : ''}`}>
                  {prompt.length}/{MAX_PROMPT} · ⌘/Ctrl + Enter 提交
                </span>
                <button type="submit" className="btn-ink" disabled={exhausted}>
                  开始生成 <ArrowRight className="h-4 w-4" aria-hidden />
                </button>
              </div>
            </form>
            {(hint || exhausted) && (
              <p role="alert" className="mt-3 text-[13px] text-bad">
                {hint || '今日生成额度已用完，请明天再来；种子示例仍可免费查看。'}
              </p>
            )}

            <div className="mt-5 flex flex-wrap gap-2" aria-label="示例需求">
              {CHIPS.map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  onClick={() => {
                    setPrompt(chip.prompt);
                    setHint('');
                  }}
                  className="h-9 rounded-md border border-ink bg-white px-3 text-[14px] transition-colors duration-150 hover:bg-sunk"
                >
                  {chip.label}
                </button>
              ))}
            </div>
          </div>

          <aside className="self-start rounded-md border border-ink bg-white p-5 shadow-hard" aria-label="生成流程">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-[15px] font-bold">生成流水线</h2>
              <span className="meta">plan → code → check</span>
            </div>
            <ol className="relative space-y-3 before:absolute before:bottom-6 before:left-[19px] before:top-6 before:w-px before:bg-line">
              {PIPELINE.map(({ no, name, desc, Icon, model }) => {
                const hot = name === 'Engineer';
                return (
                  <li
                    key={name}
                    className={`relative flex gap-3 rounded-md border p-3 ${hot ? 'border-flame bg-flame-soft' : 'border-line bg-white'}`}
                  >
                    <span
                      className={`grid h-10 w-10 shrink-0 place-items-center rounded-md ${hot ? 'bg-flame text-white' : 'bg-sunk text-ink'}`}
                    >
                      <Icon className="h-5 w-5" aria-hidden />
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="meta">{no}</span>
                        <span className="text-[15px] font-semibold">{name}</span>
                      </div>
                      <p className="text-[13px] text-sub">{desc}</p>
                      <p className="meta mt-1">{model}</p>
                      {hot && (
                        <pre className="mt-2 overflow-hidden rounded bg-white px-2 py-1.5 font-mono text-[11px] leading-4 text-ink">
                          {'<!DOCTYPE html>\n<style>.app{…}</style>\n<script>render()</script>'}
                        </pre>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          </aside>
        </section>

        {loadError && (
          <div role="alert" className="mt-12 flex flex-wrap items-center gap-3 rounded-md border border-bad/40 bg-[#FDF3F2] p-4 text-[14px]">
            <span className="text-bad">数据加载失败：{loadError}</span>
            <button type="button" className="btn-line h-9" onClick={() => void load()}>
              <RefreshCw className="h-4 w-4" aria-hidden /> 重试
            </button>
          </div>
        )}

        <section className="mt-12 grid gap-8 lg:grid-cols-[minmax(0,8fr)_minmax(0,4fr)]">
          <div>
            <div className="mb-4 flex items-end justify-between">
              <h2 className="text-[24px] font-bold leading-8">示例作品</h2>
              <span className="meta">种子示例 · 不消耗额度</span>
            </div>
            {!data && !loadError ? (
              <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="h-[260px] animate-pulse rounded-md border border-line bg-sunk" />
                ))}
              </div>
            ) : data && data.seeds.length === 0 ? (
              <p className="rounded-md border border-dashed border-line p-6 text-[14px] text-sub">暂无示例作品。</p>
            ) : (
              <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
                {data?.seeds.map((seed) => (
                  <Link
                    key={seed.id}
                    to={`/p/${seed.id}`}
                    className="group overflow-hidden rounded-md border border-line bg-white transition-transform duration-150 hover:-translate-y-0.5 hover:border-ink"
                  >
                    <Thumb html={seed.html} title={seed.title} />
                    <div className="p-3">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="truncate text-[15px] font-semibold">{seed.title}</h3>
                        <ArrowRight className="h-4 w-4 text-sub group-hover:text-flame" aria-hidden />
                      </div>
                      <p className="mt-1 line-clamp-2 text-[13px] leading-5 text-sub">{seed.prompt}</p>
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </div>

          <div>
            <div className="mb-4 flex items-end justify-between">
              <h2 className="text-[24px] font-bold leading-8">我的项目</h2>
              <span className="meta">仅保存在本浏览器</span>
            </div>
            <div className="rounded-md border border-line bg-white">
              {!data && !loadError ? (
                <div className="flex items-center gap-2 p-5 text-[14px] text-sub">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> 加载中…
                </div>
              ) : !data || data.projects.length === 0 ? (
                <div className="flex flex-col items-center gap-2 px-5 py-10 text-center">
                  <FolderOpen className="h-8 w-8 text-[#B9B4A8]" aria-hidden />
                  <p className="text-[14px] font-medium">还没有项目</p>
                  <p className="text-[13px] text-sub">在上方输入需求，生成的应用会出现在这里。</p>
                </div>
              ) : (
                <ul className="max-h-[420px] divide-y divide-line overflow-auto">
                  {data.projects.map((project) => (
                    <li key={project.id}>
                      <Link to={`/p/${project.id}`} className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-paper">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            project.status === 'ready' ? 'bg-ok' : project.status === 'failed' ? 'bg-bad' : 'bg-warn'
                          }`}
                          aria-hidden
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[14px] font-medium">{project.title}</div>
                          <div className="meta truncate">
                            {STATUS_LABEL[project.status] ?? project.status} · {timeAgo(project.updated_at)}
                          </div>
                        </div>
                        <ArrowRight className="h-4 w-4 shrink-0 text-sub" aria-hidden />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
