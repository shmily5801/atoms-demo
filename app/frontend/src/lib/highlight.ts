/** Tiny dependency-free highlighter for single-file HTML (markup + inline CSS/JS). Returns escaped HTML. */

const escapeHtml = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] as string);

const span = (cls: string, s: string) => `<span class="hl-${cls}">${escapeHtml(s)}</span>`;

const JS_RE =
  /(\/\*[\s\S]*?\*\/|\/\/[^\n]*)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\b(var|let|const|function|return|if|else|for|while|do|new|this|class|try|catch|finally|throw|break|continue|switch|case|default|await|async|of|in|typeof|instanceof|true|false|null|undefined)\b|(\b\d+(?:\.\d+)?\b)/g;

const CSS_RE = /(\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|([\w-]+)(?=\s*:[^{};]*[;}])|(#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|s|ms|deg|fr)?\b)/g;

function highlightWith(code: string, re: RegExp, classes: string[]): string {
  let out = '';
  let last = 0;
  re.lastIndex = 0;
  for (let m = re.exec(code); m; m = re.exec(code)) {
    if (m[0] === '') {
      re.lastIndex++;
      continue;
    }
    out += escapeHtml(code.slice(last, m.index));
    const group = m.findIndex((g, i) => i > 0 && g !== undefined);
    out += span(classes[group - 1] || 'txt', m[0]);
    last = m.index + m[0].length;
  }
  return out + escapeHtml(code.slice(last));
}

function highlightTag(tag: string): string {
  const m = tag.match(/^(<\/?)([\w!-]+)([\s\S]*?)(\/?>)$/);
  if (!m) return span('tag', tag);
  const attrs = m[3].replace(
    /([^\s=]+)(\s*=\s*)?("[^"]*"|'[^']*'|[^\s>]+)?|(\s+)/g,
    (all, name?: string, eq?: string, value?: string, space?: string) => {
      if (space) return space;
      return span('attr', name || '') + (eq ? escapeHtml(eq) : '') + (value ? span('str', value) : '');
    },
  );
  return span('punct', m[1]) + span('tag', m[2]) + attrs + span('punct', m[4]);
}

export const highlightCss = (code: string) => highlightWith(code, CSS_RE, ['com', 'str', 'prop', 'num']);
export const highlightJs = (code: string) => highlightWith(code, JS_RE, ['com', 'str', 'kw', 'num']);

const HTML_RE = /<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<\/?[a-zA-Z!][^>]*>/gi;

export function highlightHtml(code: string): string {
  let out = '';
  let last = 0;
  HTML_RE.lastIndex = 0;
  for (let m = HTML_RE.exec(code); m; m = HTML_RE.exec(code)) {
    out += escapeHtml(code.slice(last, m.index));
    const token = m[0];
    if (token.startsWith('<!--')) {
      out += span('com', token);
    } else if (m[1]) {
      const openEnd = token.indexOf('>') + 1;
      const closeStart = token.toLowerCase().lastIndexOf('</');
      const body = token.slice(openEnd, closeStart);
      const isScript = m[1].toLowerCase() === 'script';
      out +=
        highlightTag(token.slice(0, openEnd)) +
        (isScript
          ? highlightWith(body, JS_RE, ['com', 'str', 'kw', 'num'])
          : highlightWith(body, CSS_RE, ['com', 'str', 'prop', 'num'])) +
        highlightTag(token.slice(closeStart));
    } else {
      out += highlightTag(token);
    }
    last = m.index + token.length;
  }
  return out + escapeHtml(code.slice(last));
}
