/**
 * Splits the single-file HTML artifact into virtual files for display only.
 * The stored product is still one HTML document; inline <style>/<script> bodies are shown as
 * styles.css / script.js and replaced in index.html by a short reference comment.
 * Works on partial (streaming) input: an unclosed block is treated as the file currently being written.
 */

export type FileLang = 'html' | 'css' | 'js';

export interface VirtualFile {
  name: string;
  lang: FileLang;
  content: string;
}

export interface SplitResult {
  files: VirtualFile[];
  /** File that the stream is currently appending to. */
  active: string;
}

export const BUNDLE_NAME = 'app.html';

const BLOCK_RE = /<(style|script)\b([^>]*)>/gi;

export function splitHtml(code: string): SplitResult {
  const css: string[] = [];
  const js: string[] = [];
  let html = '';
  let last = 0;
  let active = 'index.html';
  BLOCK_RE.lastIndex = 0;

  for (let m = BLOCK_RE.exec(code); m; m = BLOCK_RE.exec(code)) {
    const tag = m[1].toLowerCase();
    const attrs = m[2];
    if (tag === 'script' && /\bsrc\s*=/.test(attrs)) continue;
    const bodyStart = m.index + m[0].length;
    const closeRe = new RegExp(`</${tag}\\s*>`, 'ig');
    closeRe.lastIndex = bodyStart;
    const close = closeRe.exec(code);
    const body = code.slice(bodyStart, close ? close.index : code.length).replace(/^\n/, '');
    const isCss = tag === 'style';
    const bucket = isCss ? css : js;
    const name = isCss ? 'styles.css' : 'script.js';
    bucket.push(bucket.length ? `\n${isCss ? '/*' : '//'} ---- <${tag}> #${bucket.length + 1}${isCss ? ' */' : ''}\n${body}` : body);
    const ref = isCss ? `/* → ${name} */` : `// → ${name}`;
    html += code.slice(last, bodyStart) + ref;
    if (!close) {
      active = name;
      last = code.length;
      break;
    }
    html += close[0];
    last = close.index + close[0].length;
  }
  html += code.slice(last);

  const files: VirtualFile[] = [{ name: 'index.html', lang: 'html', content: html }];
  if (css.length) files.push({ name: 'styles.css', lang: 'css', content: css.join('') });
  if (js.length) files.push({ name: 'script.js', lang: 'js', content: js.join('') });
  files.push({ name: BUNDLE_NAME, lang: 'html', content: code });
  return { files, active };
}
