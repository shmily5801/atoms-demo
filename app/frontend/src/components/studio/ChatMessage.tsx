import { AlertTriangle, ClipboardList, Code2, GitCompareArrows, Lightbulb, Loader2, ShieldCheck, Square } from 'lucide-react';
import type { ReactNode } from 'react';
import { formatKB, formatSec, type ChangeSummary, type Message, type Role } from '@/lib/studio';

function Changes({ changes }: { changes: ChangeSummary }) {
  const unchanged = changes.added + changes.removed === 0;
  return (
    <div className="mt-2 rounded-md border border-line bg-paper p-2.5" data-testid="change-summary">
      <div className="flex items-start gap-1.5 text-[13px] font-semibold leading-5">
        <GitCompareArrows className="mt-0.5 h-3.5 w-3.5 shrink-0 text-flame" aria-hidden />
        <span>{unchanged ? '本次没有实际代码变化' : `本次改了 ${changes.items.length} 处：${changes.items.join('、')}`}</span>
      </div>
      <div className="meta mt-1">
        <span className="text-ok">+{changes.added}</span> / <span className="text-bad">−{changes.removed}</span> 行 ·{' '}
        {changes.auto ? '依据新旧版本 diff 生成' : '自动摘要暂不可用，仅统计行数'}
      </div>
    </div>
  );
}

const ROLE: Record<Exclude<Role, 'user'>, { label: string; Icon: typeof Code2 }> = {
  brainstormer: { label: 'Brainstormer · 头脑风暴', Icon: Lightbulb },
  planner: { label: 'Planner · 规划', Icon: ClipboardList },
  engineer: { label: 'Engineer · 编码', Icon: Code2 },
  qa: { label: 'QA · 检查', Icon: ShieldCheck },
  system: { label: '系统提示', Icon: AlertTriangle },
};

/** Minimal renderer for the planner's constrained Markdown (## headings and - bullets). */
export function PlanText({ text }: { text: string }) {
  return (
    <div className="space-y-1 text-[14px] leading-6">
      {text.split('\n').map((line, i) => {
        const t = line.trim();
        if (!t) return null;
        if (t.startsWith('#')) {
          return (
            <div key={i} className="pt-1 text-[13px] font-bold">
              {t.replace(/^#+\s*/, '')}
            </div>
          );
        }
        if (/^[-*]\s/.test(t)) {
          return (
            <div key={i} className="flex gap-2 pl-1">
              <span className="text-flame">·</span>
              <span>{t.replace(/^[-*]\s*/, '')}</span>
            </div>
          );
        }
        return <div key={i}>{t}</div>;
      })}
    </div>
  );
}

function QaBadge({ passed }: { passed?: boolean | null }) {
  if (passed === true) return <span className="rounded bg-[#E3F3EA] px-1.5 py-0.5 text-[12px] font-medium text-ok">通过</span>;
  if (passed === false) return <span className="rounded bg-[#FBF0DC] px-1.5 py-0.5 text-[12px] font-medium text-warn">有提示</span>;
  return <span className="rounded bg-sunk px-1.5 py-0.5 text-[12px] text-sub">未完成检查</span>;
}

export function AgentCard({
  role,
  meta,
  children,
  active,
}: {
  role: Exclude<Role, 'user'>;
  meta?: ReactNode;
  children: ReactNode;
  active?: boolean;
}) {
  const { label, Icon } = ROLE[role];
  const tone = role === 'system' ? 'border-bad/40 bg-[#FDF3F2]' : active ? 'border-flame bg-white' : 'border-line bg-white';
  return (
    <div className={`rounded-md border p-3 ${tone}`}>
      <div className="mb-1.5 flex flex-wrap items-center gap-2">
        <Icon className={`h-4 w-4 ${role === 'system' ? 'text-bad' : active ? 'text-flame' : 'text-ink'}`} aria-hidden />
        <span className="text-[13px] font-semibold">{label}</span>
        {meta}
      </div>
      {children}
    </div>
  );
}

export function ChatMessage({
  message,
  versionNo,
  onOpenVersion,
  changesLoading,
}: {
  message: Message;
  versionNo?: number;
  onOpenVersion?: (versionId: number) => void;
  changesLoading?: boolean;
}) {
  const meta = message.meta ?? {};
  if (message.role === 'system' && meta.stopped) {
    return (
      <div className="flex items-start gap-2 rounded-md border border-ink/30 bg-sunk px-3 py-2 text-[13px] leading-5" data-testid="stopped-notice">
        <Square className="mt-1 h-3 w-3 shrink-0 fill-ink" aria-hidden />
        <span>{message.content}</span>
      </div>
    );
  }
  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[88%] rounded-md bg-ink px-3 py-2 text-[14px] leading-6 text-white">
          {meta.selector && (
            <div className="mb-1 truncate font-mono text-[11px] text-[#FFB59E]" title={meta.selector}>
              ◎ 元素 {meta.selector}
            </div>
          )}
          {meta.base_version_no && meta.mode !== 'element' && (
            <div className="mb-1 font-mono text-[11px] text-[#B9B4A8]">基于 v{meta.base_version_no} 修改</div>
          )}
          {meta.mode === 'brief' && <div className="mb-1 font-mono text-[11px] text-[#FFB59E]">已确认的需求摘要 → Planner</div>}
          <div className="whitespace-pre-wrap break-words">{message.content}</div>
        </div>
      </div>
    );
  }

  const timing = [
    meta.first_token_ms != null ? `首字 ${formatSec(meta.first_token_ms)}` : '',
    meta.total_ms ? `总计 ${formatSec(meta.total_ms)}` : '',
    meta.bytes ? formatKB(meta.bytes) : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <AgentCard
      role={message.role}
      meta={
        <>
          {message.role === 'qa' && <QaBadge passed={meta.passed} />}
          {timing && <span className="meta">{timing}</span>}
        </>
      }
    >
      {message.role === 'planner' ? (
        <PlanText text={message.content} />
      ) : message.role === 'brainstormer' && meta.kind ? (
        <div className="space-y-2 text-[14px] leading-6">
          <p className="whitespace-pre-wrap break-words">{meta.reply}</p>
          {meta.kind === 'summary' && meta.summary && (
            <div className="rounded-md border border-line bg-paper p-2.5">
              <PlanText text={meta.summary} />
            </div>
          )}
          {meta.kind === 'questions' && (
            <ol className="space-y-1.5">
              {meta.questions?.map((q, i) => (
                <li key={i}>
                  <div className="font-medium">
                    <span className="meta mr-1">Q{i + 1}</span>
                    {q.question}
                    {q.multi && <span className="meta ml-1">（可多选）</span>}
                  </div>
                  {q.options.length > 0 && <div className="meta mt-0.5">候选：{q.options.join(' / ')}</div>}
                </li>
              ))}
            </ol>
          )}
        </div>
      ) : (
        <div className="whitespace-pre-wrap break-words text-[14px] leading-6">{message.content}</div>
      )}
      {message.role === 'engineer' &&
        (meta.changes ? (
          <Changes changes={meta.changes} />
        ) : changesLoading ? (
          <div className="meta mt-2 flex items-center gap-1.5">
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> 正在对比新旧版本，生成变更摘要…
          </div>
        ) : meta.changes_error ? (
          <div className="meta mt-2">变更摘要生成失败：{meta.changes_error}</div>
        ) : null)}
      {message.role === 'engineer' && message.version_id && onOpenVersion && (
        <button
          type="button"
          onClick={() => onOpenVersion(message.version_id as number)}
          className="mt-2 font-mono text-[12px] text-flame underline-offset-2 hover:underline"
        >
          查看 v{versionNo ?? '?'} →
        </button>
      )}
    </AgentCard>
  );
}
