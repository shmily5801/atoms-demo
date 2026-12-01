import { Check, Lightbulb, RefreshCw, Sparkles, Zap } from 'lucide-react';
import { useState } from 'react';
import type { BrainstormQuestion } from '@/lib/studio';

const MAX_ANSWER = 500;
const MAX_BRIEF = 2000;

export function ChoiceCard({ onBrainstorm, onDirect }: { onBrainstorm: () => void; onDirect: () => void }) {
  return (
    <div className="rounded-md border border-ink bg-white p-3 shadow-hard-sm" role="group" aria-label="选择生成方式">
      <div className="mb-1 flex items-center gap-2">
        <Lightbulb className="h-4 w-4 text-flame" aria-hidden />
        <span className="text-[14px] font-semibold">是否需要智能体和你一起头脑风暴？</span>
      </div>
      <p className="mb-3 text-[13px] leading-5 text-sub">
        想法还不太清晰的话，Brainstormer 会逐轮追问目标用户、核心功能、风格和范围，并给出可点选的建议，最后整理成需求摘要。每轮消耗 1 次额度。
      </p>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" className="btn-line" onClick={onBrainstorm}>
          <Lightbulb className="h-4 w-4" aria-hidden /> 一起头脑风暴
        </button>
        <button type="button" className="btn-ink" onClick={onDirect}>
          <Zap className="h-4 w-4" aria-hidden /> 直接生成
        </button>
      </div>
    </div>
  );
}

interface PanelProps {
  questions: BrainstormQuestion[];
  onAnswer: (answer: string) => void;
  onFinish: (answer: string) => void;
}

/** Interactive answer form for the latest Brainstormer questions (chips + optional free text). */
export function BrainstormPanel({ questions, onAnswer, onFinish }: PanelProps) {
  const [picked, setPicked] = useState<string[][]>(() => questions.map(() => []));
  const [free, setFree] = useState('');

  const toggle = (qi: number, option: string, multi: boolean) => {
    setPicked((prev) =>
      prev.map((list, i) => {
        if (i !== qi) return list;
        if (list.includes(option)) return list.filter((o) => o !== option);
        return multi ? [...list, option] : [option];
      }),
    );
  };

  const answer = [
    ...questions.map((q, i) => (picked[i]?.length ? `${q.question}：${picked[i].join('、')}` : '')).filter(Boolean),
    free.trim(),
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, MAX_ANSWER);

  return (
    <div className="rounded-md border border-flame bg-white p-3" aria-label="回答头脑风暴问题">
      <div className="space-y-3">
        {questions.map((q, qi) => (
          <fieldset key={qi}>
            <legend className="mb-1.5 text-[13px] font-medium">
              <span className="meta mr-1">Q{qi + 1}</span>
              {q.question}
              {q.multi && <span className="meta ml-1">（可多选）</span>}
            </legend>
            <div className="flex flex-wrap gap-1.5">
              {q.options.map((option) => {
                const on = picked[qi]?.includes(option);
                return (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggle(qi, option, q.multi)}
                    className={`inline-flex h-8 items-center gap-1 rounded-md border px-2.5 text-[13px] transition-colors duration-150 ${
                      on ? 'border-flame bg-flame text-white' : 'border-ink bg-white text-ink hover:bg-sunk'
                    }`}
                  >
                    {on && <Check className="h-3.5 w-3.5" aria-hidden />}
                    {option}
                  </button>
                );
              })}
            </div>
          </fieldset>
        ))}
      </div>
      <label htmlFor="brainstorm-free" className="sr-only">
        自由补充
      </label>
      <textarea
        id="brainstorm-free"
        value={free}
        onChange={(e) => setFree(e.target.value)}
        rows={2}
        maxLength={MAX_ANSWER}
        placeholder="也可以自由回答或补充你的想法（可选）"
        className="mt-3 w-full resize-none rounded-md border border-line bg-white px-2.5 py-2 text-[13px] leading-5 outline-none focus:border-ink"
      />
      <div className="mt-2 grid grid-cols-2 gap-2">
        <button type="button" className="btn-ink h-9 text-[14px]" disabled={!answer} onClick={() => onAnswer(answer)}>
          提交回答
        </button>
        <button type="button" className="btn-line h-9 text-[14px]" onClick={() => onFinish(answer)}>
          <Sparkles className="h-4 w-4" aria-hidden /> 够了，开始生成
        </button>
      </div>
    </div>
  );
}

interface SummaryProps {
  summary: string;
  onConfirm: (brief: string) => void;
  onContinue: (answer: string) => void;
}

/** Editable requirement summary; confirming sends it to the Planner. */
export function SummaryCard({ summary, onConfirm, onContinue }: SummaryProps) {
  const [brief, setBrief] = useState(summary);
  const [more, setMore] = useState('');
  const tooLong = brief.length > MAX_BRIEF;
  return (
    <div className="rounded-md border border-flame bg-white p-3" aria-label="确认需求摘要">
      <label htmlFor="brief" className="mb-1.5 block text-[13px] font-semibold">
        需求摘要（可直接修改后确认）
      </label>
      <textarea
        id="brief"
        value={brief}
        onChange={(e) => setBrief(e.target.value)}
        rows={10}
        className="w-full resize-y rounded-md border border-line bg-paper px-2.5 py-2 font-mono text-[12px] leading-5 outline-none focus:border-ink"
      />
      <div className="mt-1 flex justify-between">
        <span className={`meta ${tooLong ? '!text-bad' : ''}`}>
          {brief.length}/{MAX_BRIEF}
        </span>
      </div>
      <button
        type="button"
        className="btn-ink mt-2 w-full"
        disabled={!brief.trim() || tooLong}
        onClick={() => onConfirm(brief.trim())}
      >
        <Check className="h-4 w-4" aria-hidden /> 确认摘要，开始生成
      </button>
      <div className="mt-3 flex gap-2 border-t border-line pt-3">
        <label htmlFor="brainstorm-more" className="sr-only">
          继续补充
        </label>
        <input
          id="brainstorm-more"
          value={more}
          onChange={(e) => setMore(e.target.value)}
          maxLength={MAX_ANSWER}
          placeholder="还想补充？告诉 Brainstormer 继续讨论"
          className="h-9 min-w-0 flex-1 rounded-md border border-line px-2.5 text-[13px] outline-none focus:border-ink"
        />
        <button type="button" className="btn-line h-9 text-[13px]" disabled={!more.trim()} onClick={() => onContinue(more.trim())}>
          继续讨论
        </button>
      </div>
    </div>
  );
}

export function RetryCard({ text, label, onRetry }: { text: string; label: string; onRetry: () => void }) {
  return (
    <div className="rounded-md border border-dashed border-ink p-3 text-[14px]">
      <p className="mb-2 text-sub">{text}</p>
      <button type="button" className="btn-ink h-9" onClick={onRetry}>
        <RefreshCw className="h-4 w-4" aria-hidden /> {label}
      </button>
    </div>
  );
}
