import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { Quota } from '@/lib/studio';

export function QuotaPill({ quota }: { quota: Quota | null }) {
  if (!quota) {
    return <span className="meta rounded-md border border-line px-3 py-1.5">额度加载中…</span>;
  }
  const empty = quota.remaining <= 0;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-[13px] ${
        empty ? 'border-bad bg-[#FDECEA] text-bad' : 'border-ink bg-white text-ink'
      }`}
      title={`每日 ${quota.limit} 次，按匿名标识与 IP 计数；种子示例不消耗额度`}
    >
      {empty ? (
        '今日额度已用完'
      ) : (
        <>
          今日剩余 <b className="font-mono text-flame">{quota.remaining}</b> 次
        </>
      )}
    </span>
  );
}

export function AppHeader({ quota, children }: { quota: Quota | null; children?: ReactNode }) {
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-paper">
      <div className="flex h-14 items-center gap-4 px-4 md:px-8">
        <Link to="/" className="flex shrink-0 items-center gap-2 font-black tracking-tight" aria-label="返回首页">
          <span className="grid h-7 w-7 place-items-center rounded-md bg-ink font-mono text-sm text-white">A</span>
          <span className="text-[17px]">Atoms-Demo</span>
        </Link>
        <div className="flex min-w-0 flex-1 items-center gap-3">{children}</div>
        <QuotaPill quota={quota} />
      </div>
    </header>
  );
}
