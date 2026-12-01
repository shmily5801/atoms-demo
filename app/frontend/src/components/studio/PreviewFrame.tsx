import { useEffect, useMemo, useRef } from 'react';
import { buildSrcDoc, DEVICES, type Device, type PickedElement, type PreviewMessage } from '@/lib/preview';

interface PreviewFrameProps {
  html: string;
  picking: boolean;
  hasSelection: boolean;
  device: Device;
  onRuntimeError: (message: string) => void;
  onPicked: (element: PickedElement) => void;
}

/** Sandboxed preview: allow-scripts + allow-forms only (no same-origin); talks to the host via postMessage. */
export function PreviewFrame({ html, picking, hasSelection, device, onRuntimeError, onPicked }: PreviewFrameProps) {
  const ref = useRef<HTMLIFrameElement>(null);
  const srcDoc = useMemo(() => buildSrcDoc(html), [html]);
  const pickRef = useRef(picking);
  const handlers = useRef({ onRuntimeError, onPicked });
  pickRef.current = picking;
  handlers.current = { onRuntimeError, onPicked };
  const width = DEVICES[device].width;

  const post = (message: Record<string, unknown>) => {
    ref.current?.contentWindow?.postMessage({ source: 'atoms-host', ...message }, '*');
  };

  useEffect(() => {
    const listener = (event: MessageEvent) => {
      if (event.source !== ref.current?.contentWindow) return;
      const data = event.data as PreviewMessage | undefined;
      if (!data || data.source !== 'atoms-preview') return;
      if (data.type === 'ready') post({ type: 'pick-mode', on: pickRef.current });
      else if (data.type === 'runtime-error') handlers.current.onRuntimeError(String(data.message).slice(0, 300));
      else if (data.type === 'element-picked') {
        handlers.current.onPicked({ selector: data.selector, tag: data.tag, text: data.text, size: data.size, info: data.info });
      }
    };
    window.addEventListener('message', listener);
    return () => window.removeEventListener('message', listener);
  }, []);

  useEffect(() => {
    post({ type: 'pick-mode', on: picking });
  }, [picking]);

  useEffect(() => {
    if (!hasSelection) post({ type: 'clear-selection' });
  }, [hasSelection]);

  return (
    <div className={`h-full w-full overflow-auto ${width ? 'flex justify-center p-4' : ''}`}>
      <div
        data-device={device}
        className={`h-full shrink-0 bg-white transition-[width] duration-200 ${width ? 'overflow-hidden rounded-[14px] border-2 border-ink shadow-hard' : 'w-full'}`}
        style={width ? { width: width + 4, maxWidth: 'none' } : undefined}
      >
        <iframe
          ref={ref}
          title="应用预览"
          srcDoc={srcDoc}
          sandbox="allow-scripts allow-forms"
          className="h-full w-full border-0 bg-white"
        />
      </div>
    </div>
  );
}

/** Static scaled thumbnail for seed cards. */
export function Thumb({ html, title }: { html: string; title: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const scaleRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const apply = (w: number) => {
      if (scaleRef.current) scaleRef.current.style.transform = `scale(${w / 1024})`;
    };
    apply(el.clientWidth);
    const observer = new ResizeObserver(([entry]) => apply(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={ref} className="relative aspect-[4/3] overflow-hidden border-b border-line bg-white">
      <iframe
        ref={scaleRef}
        title={`${title} 缩略图`}
        srcDoc={html}
        sandbox="allow-scripts"
        tabIndex={-1}
        aria-hidden
        className="pointer-events-none absolute left-0 top-0 origin-top-left border-0"
        style={{ width: 1024, height: 768, transform: 'scale(0.3)' }}
      />
    </div>
  );
}
