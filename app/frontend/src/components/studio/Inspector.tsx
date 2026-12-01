import { Check, Copy, PencilLine, ScanSearch, X } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { toHex, type PickedElement } from '@/lib/preview';

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}

function Swatch({ color }: { color: string }) {
  return <span className="inline-block h-3.5 w-3.5 shrink-0 rounded-sm border border-line align-[-2px]" style={{ background: color }} />;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2 py-1">
      <dt className="w-14 shrink-0 text-sub">{label}</dt>
      <dd className="min-w-0 flex-1 break-all font-mono">{children}</dd>
    </div>
  );
}

/** Read-only element inspector: shares the preview pick mechanism but never edits and never uses quota. */
export function Inspector({
  element,
  onClose,
  onEdit,
}: {
  element: PickedElement;
  onClose: () => void;
  onEdit?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const info = element.info;
  const transparent = info && toHex(info.background) !== toHex(info.effectiveBackground);

  const copy = async () => {
    if (await copyText(element.selector)) {
      setCopied(true);
      toast.success('已复制 selector');
      setTimeout(() => setCopied(false), 1500);
    } else {
      toast.error('复制失败，请手动选择文本复制');
    }
  };

  return (
    <aside
      aria-label="元素检查器"
      data-testid="inspector"
      className="absolute bottom-3 right-3 z-10 w-[min(340px,calc(100%-24px))] rounded-md border border-ink bg-white p-3 text-[12px] shadow-hard"
    >
      <div className="mb-2 flex items-center gap-2">
        <ScanSearch className="h-4 w-4 text-flame" aria-hidden />
        <span className="text-[13px] font-semibold">元素检查器</span>
        <code className="rounded bg-sunk px-1.5 py-0.5 font-mono text-[12px]">&lt;{element.tag}&gt;</code>
        <span className="meta">只读 · 不消耗额度</span>
        <button type="button" aria-label="关闭检查器" onClick={onClose} className="ml-auto grid h-7 w-7 place-items-center rounded hover:bg-sunk">
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>

      <div className="mb-2 flex items-center gap-1.5 rounded border border-line bg-paper p-1.5">
        <code className="min-w-0 flex-1 truncate font-mono text-[12px]" title={element.selector} data-testid="inspector-selector">
          {element.selector}
        </code>
        <button type="button" onClick={() => void copy()} className="btn-line h-7 shrink-0 px-2 text-[12px]" aria-label="复制 selector">
          {copied ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
          {copied ? '已复制' : '复制'}
        </button>
      </div>

      {info ? (
        <dl className="divide-y divide-line/60">
          <Row label="尺寸">
            {info.width} × {info.height} px <span className="text-sub">· {info.display}</span>
          </Row>
          <Row label="文字色">
            <Swatch color={info.color} /> {toHex(info.color)}
          </Row>
          <Row label="背景色">
            <Swatch color={info.effectiveBackground} /> {toHex(info.effectiveBackground)}
            {transparent && <span className="text-sub">（自身透明，继承自父级）</span>}
          </Row>
          <Row label="字体">
            {info.fontSize} / {info.fontWeight} <span className="text-sub">· {info.fontFamily.split(',')[0]}</span>
          </Row>
          <Row label="内边距">{info.padding}</Row>
          <Row label="外边距">{info.margin}</Row>
          {info.radius !== '0px' && <Row label="圆角">{info.radius}</Row>}
          {(info.id || info.classes) && (
            <Row label="标识">
              {info.id && `#${info.id} `}
              {info.classes && `.${info.classes.split(/\s+/).join('.')}`}
            </Row>
          )}
          {element.text && <Row label="文本">{element.text}</Row>}
        </dl>
      ) : (
        <p className="text-sub">没有拿到该元素的样式信息，请重新点选。</p>
      )}

      {onEdit && (
        <button type="button" onClick={onEdit} className="btn-ink mt-2 h-8 w-full text-[12px]">
          <PencilLine className="h-3.5 w-3.5" aria-hidden /> 用对话修改这个元素
        </button>
      )}
    </aside>
  );
}
