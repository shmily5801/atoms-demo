import type { StageKey, Stages, StageStatus } from '@/lib/studio';

const STEPS: { key: StageKey; label: string; agent: string }[] = [
  { key: 'brainstorm', label: '头脑风暴', agent: 'Brainstormer（可选）' },
  { key: 'planner', label: '规划', agent: 'Planner' },
  { key: 'engineer', label: '编码', agent: 'Engineer' },
  { key: 'qa', label: '检查', agent: 'QA' },
];

const STATUS: Record<StageStatus, { text: string; dot: string }> = {
  waiting: { text: '等待', dot: 'bg-[#B9B4A8]' },
  running: { text: '进行中', dot: 'bg-flame dot-pulse' },
  done: { text: '完成', dot: 'bg-ok' },
  warn: { text: '有提示', dot: 'bg-warn' },
  error: { text: '出错', dot: 'bg-bad' },
  skipped: { text: '跳过', dot: 'bg-[#B9B4A8]' },
  stopped: { text: '已停止', dot: 'bg-ink' },
};

export function StageBar({ stages }: { stages: Stages }) {
  return (
    <ol className="grid grid-cols-4 gap-1.5" aria-label="生成阶段">
      {STEPS.map(({ key, label, agent }, index) => {
        const status = stages[key];
        const active = status === 'running';
        return (
          <li
            key={key}
            title={`${agent} · ${STATUS[status].text}`}
            className={`min-w-0 rounded-md border px-2 py-1.5 ${active ? 'border-flame bg-flame-soft' : 'border-line bg-white'}`}
          >
            <div className="truncate text-[13px] font-semibold">
              <span className="meta mr-1">{index}</span>
              {label}
            </div>
            <div className={`flex items-center gap-1.5 text-[12px] text-sub ${status === 'skipped' ? 'line-through' : ''}`}>
              <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${STATUS[status].dot}`} />
              {STATUS[status].text}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
