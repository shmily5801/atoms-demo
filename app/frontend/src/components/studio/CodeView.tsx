import { Braces, FileCode2, Package, Palette } from 'lucide-react';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { BUNDLE_NAME, splitHtml, type FileLang } from '@/lib/files';
import { highlightCss, highlightHtml, highlightJs } from '@/lib/highlight';
import { formatKB } from '@/lib/studio';

const HIGHLIGHT: Record<FileLang, (code: string) => string> = { html: highlightHtml, css: highlightCss, js: highlightJs };
const LANG_LABEL: Record<FileLang, string> = { html: 'HTML', css: 'CSS', js: 'JavaScript' };
const LINE = 20;
const PAD = 12;

function fileIcon(name: string, lang: FileLang) {
  if (name === BUNDLE_NAME) return Package;
  return lang === 'css' ? Palette : lang === 'js' ? Braces : FileCode2;
}

/**
 * Read-only code view with a virtual file tree. While `streaming`, files appear as their blocks start,
 * the view follows the file being written, highlights the current line and keeps it scrolled into view.
 */
export function CodeView({ code, streaming }: { code: string; streaming?: boolean }) {
  const deferred = useDeferredValue(code);
  const { files, active } = useMemo(() => splitHtml(deferred), [deferred]);
  const [chosen, setChosen] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setChosen(null);
  }, [streaming]);

  const follow = streaming ? active : 'index.html';
  const name = chosen && files.some((f) => f.name === chosen) ? chosen : follow;
  const file = files.find((f) => f.name === name) ?? files[0];
  const highlighted = useMemo(() => HIGHLIGHT[file.lang](file.content), [file.lang, file.content]);
  const lines = useMemo(() => file.content.split('\n').length, [file.content]);
  const bytes = useMemo(() => new Blob([file.content]).size, [file.content]);
  const writingLine = streaming && (file.name === active || file.name === BUNDLE_NAME) ? lines : null;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || writingLine == null) return;
    const top = PAD + (writingLine - 1) * LINE;
    if (top < el.scrollTop || top > el.scrollTop + el.clientHeight - LINE * 3) {
      el.scrollTop = Math.max(0, top - el.clientHeight + LINE * 5);
    }
  }, [writingLine, name]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-white sm:flex-row">
      <nav
        aria-label="文件树"
        className="flex shrink-0 gap-1 overflow-x-auto border-b border-line bg-[#FAF9F5] p-2 sm:w-52 sm:flex-col sm:overflow-y-auto sm:border-b-0 sm:border-r"
      >
        <div className="meta hidden px-2 pb-1 sm:block">项目文件</div>
        {files.map((f) => {
          const Icon = fileIcon(f.name, f.lang);
          const selected = f.name === name;
          const writing = streaming && f.name === active;
          return (
            <button
              key={f.name}
              type="button"
              data-file={f.name}
              aria-current={selected ? 'true' : undefined}
              onClick={() => setChosen(f.name === follow ? null : f.name)}
              className={`flex shrink-0 items-center gap-2 rounded px-2 py-1.5 text-left text-[13px] ${
                selected ? 'bg-ink text-white' : 'text-ink hover:bg-sunk'
              } ${f.name === BUNDLE_NAME ? 'sm:mt-2 sm:border-t sm:border-line sm:pt-2' : ''}`}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate font-mono">{f.name}</span>
              {writing && <span className="h-2 w-2 shrink-0 rounded-full bg-flame dot-pulse" aria-label="正在写入" />}
            </button>
          );
        })}
        <p className="meta hidden px-2 pt-2 leading-4 sm:block">
          styles.css / script.js 是按 &lt;style&gt; / &lt;script&gt; 拆出来的展示视图，实际产物仍是单文件 {BUNDLE_NAME}。
        </p>
      </nav>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-1.5">
          <span className="font-mono text-[12px] font-semibold">{file.name}</span>
          <span className="meta">
            {LANG_LABEL[file.lang]} · {lines} 行 · {formatKB(bytes) || '0KB'}
          </span>
          {writingLine != null && (
            <span className="ml-auto rounded bg-flame-soft px-2 py-0.5 font-mono text-[11px] text-flame" data-testid="writing-line">
              正在写入 {active} · 第 {writingLine} 行
            </span>
          )}
        </div>
        <div ref={scrollRef} className="relative flex min-h-0 flex-1 overflow-auto">
          {writingLine != null && (
            <div
              aria-hidden
              className="pointer-events-none absolute left-0 right-0 border-l-2 border-flame bg-flame/10"
              style={{ top: PAD + (writingLine - 1) * LINE, height: LINE }}
            />
          )}
          <pre
            aria-hidden
            className="sticky left-0 z-[1] select-none border-r border-line bg-[#FAF9F5] px-3 py-3 text-right font-mono text-[12px] leading-5 text-[#B9B4A8]"
          >
            {Array.from({ length: lines }, (_, i) => i + 1).join('\n')}
          </pre>
          <pre
            className="code-view relative flex-1 whitespace-pre px-4 py-3 font-mono text-[12px] leading-5 text-ink"
            aria-label={streaming ? `正在生成的代码：${file.name}` : `只读代码：${file.name}`}
          >
            <code dangerouslySetInnerHTML={{ __html: highlighted }} />
            {writingLine != null && <span className="ml-0.5 inline-block h-3.5 w-1.5 translate-y-0.5 animate-pulse bg-flame" />}
          </pre>
        </div>
      </div>
    </div>
  );
}
