/**
 * Preview runtime injected into the sandboxed iframe (allow-scripts allow-forms, no same-origin).
 * It reports runtime errors and element picks to the host page through postMessage only.
 */
const RUNTIME = `<script data-atoms-runtime>(function(){
var P=window.parent,picking=false,hoverBox=null,selBox=null,selected=null;
function send(t,d){try{var m=d||{};m.source='atoms-preview';m.type=t;P.postMessage(m,'*');}catch(e){}}
function fmt(a){try{if(a instanceof Error)return a.message;if(typeof a==='object')return JSON.stringify(a);return String(a);}catch(e){return String(a);}}
window.addEventListener('error',function(e){var t=e.target;if(t&&t!==window&&(t.src||t.href)){send('runtime-error',{message:'资源加载失败：'+(t.src||t.href)});return;}send('runtime-error',{message:(e.message||'Script error')+(e.lineno?'（第 '+e.lineno+' 行）':'')});},true);
window.addEventListener('unhandledrejection',function(e){send('runtime-error',{message:'未处理的 Promise 异常：'+fmt(e.reason)});});
var ce=console.error;console.error=function(){send('runtime-error',{message:'console.error：'+[].map.call(arguments,fmt).join(' ')});return ce.apply(console,arguments);};
function box(){var d=document.createElement('div');d.setAttribute('data-atoms-overlay','');d.style.cssText='position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #FF4F1F;background:rgba(255,79,31,.08);border-radius:2px;display:none;';document.documentElement.appendChild(d);return d;}
function place(d,el){if(!d)return;if(!el||!el.isConnected){d.style.display='none';return;}var r=el.getBoundingClientRect();d.style.display='block';d.style.left=r.left+'px';d.style.top=r.top+'px';d.style.width=r.width+'px';d.style.height=r.height+'px';}
function cssPath(el){var parts=[],anchored=false;while(el&&el.nodeType===1&&el!==document.body&&el!==document.documentElement){if(el.id&&/^[A-Za-z][\\w-]*$/.test(el.id)&&document.querySelectorAll('#'+el.id).length===1){parts.unshift('#'+el.id);anchored=true;break;}var tag=el.tagName.toLowerCase(),i=1,s=el.previousElementSibling,multi=false;while(s){if(s.tagName===el.tagName)i++;s=s.previousElementSibling;}multi=i>1;var n=el.nextElementSibling;while(!multi&&n){if(n.tagName===el.tagName)multi=true;n=n.nextElementSibling;}parts.unshift(multi?tag+':nth-of-type('+i+')':tag);el=el.parentElement;}if(!anchored)parts.unshift('body');return parts.join(' > ');}
function pickable(el){return el&&el.nodeType===1&&el!==document.body&&el!==document.documentElement&&!el.hasAttribute('data-atoms-overlay');}
document.addEventListener('mousemove',function(e){if(!picking)return;place(hoverBox,pickable(e.target)?e.target:null);},true);
['mousedown','mouseup','pointerdown','pointerup','dblclick','submit'].forEach(function(t){document.addEventListener(t,function(e){if(picking){e.preventDefault();e.stopPropagation();}},true);});
function clear(c){return !c||c==='transparent'||c.indexOf('rgba(0, 0, 0, 0)')===0;}
function effBg(e){while(e&&e.nodeType===1){var c=getComputedStyle(e).backgroundColor;if(!clear(c))return c;e=e.parentElement;}return 'rgb(255, 255, 255)';}
function info(el){var cs=getComputedStyle(el),r=el.getBoundingClientRect();return{width:Math.round(r.width),height:Math.round(r.height),id:el.id||'',classes:(el.getAttribute('class')||'').trim().slice(0,120),color:cs.color,background:cs.backgroundColor,effectiveBackground:effBg(el),fontSize:cs.fontSize,fontWeight:cs.fontWeight,fontFamily:cs.fontFamily.slice(0,80),padding:cs.padding,margin:cs.margin,radius:cs.borderRadius,display:cs.display};}
document.addEventListener('click',function(e){if(!picking)return;e.preventDefault();e.stopPropagation();var el=e.target;if(!pickable(el))return;selected=el;place(selBox,el);var html=el.outerHTML;send('element-picked',{selector:cssPath(el),tag:el.tagName.toLowerCase(),text:(el.innerText||el.textContent||'').trim().slice(0,60),size:html.length,info:info(el)});},true);
function refresh(){if(selected)place(selBox,selected);}
window.addEventListener('scroll',refresh,true);window.addEventListener('resize',refresh);
window.addEventListener('message',function(e){var d=e.data||{};if(d.source!=='atoms-host')return;if(d.type==='pick-mode'){picking=!!d.on;document.documentElement.style.cursor=picking?'crosshair':'';if(!picking)place(hoverBox,null);}if(d.type==='clear-selection'){selected=null;place(selBox,null);}});
document.addEventListener('DOMContentLoaded',function(){hoverBox=box();selBox=box();selBox.style.background='rgba(255,79,31,.14)';send('ready',{});});
})();</${'script'}>`;

export function buildSrcDoc(html: string): string {
  const head = html.match(/<head[^>]*>/i);
  if (head && head.index !== undefined) {
    const at = head.index + head[0].length;
    return html.slice(0, at) + RUNTIME + html.slice(at);
  }
  return RUNTIME + html;
}

/** Computed facts about a picked element, measured inside the sandboxed preview. */
export interface ElementInfo {
  width: number;
  height: number;
  id: string;
  classes: string;
  color: string;
  background: string;
  effectiveBackground: string;
  fontSize: string;
  fontWeight: string;
  fontFamily: string;
  padding: string;
  margin: string;
  radius: string;
  display: string;
}

export interface PickedElement {
  selector: string;
  tag: string;
  text: string;
  size: number;
  info?: ElementInfo;
}

/** rgb()/rgba() → #rrggbb (alpha appended as a percentage when not opaque). */
export function toHex(color: string): string {
  const m = color.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+%?))?\s*\)/);
  if (!m) return color;
  const hex = `#${[m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
  if (m[4] === undefined) return hex;
  const alpha = m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
  return alpha >= 1 ? hex : `${hex} · ${Math.round(alpha * 100)}%`;
}

export const DEVICES = {
  desktop: { label: '桌面', width: null as number | null },
  tablet: { label: '平板', width: 768 as number | null },
  phone: { label: '手机', width: 375 as number | null },
};
export type Device = keyof typeof DEVICES;
export type PickMode = 'off' | 'edit' | 'inspect';

export type PreviewMessage =
  | { source: 'atoms-preview'; type: 'runtime-error'; message: string }
  | ({ source: 'atoms-preview'; type: 'element-picked' } & PickedElement)
  | { source: 'atoms-preview'; type: 'ready' };

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

function serialize(doc: Document): string {
  const name = doc.doctype?.name || 'html';
  return `<!DOCTYPE ${name}>\n${doc.documentElement.outerHTML}`;
}

/** Locate the picked element in the stored (static) HTML so only that node is sent to and replaced by the model. */
export function findStaticElement(html: string, selector: string, tag: string): string | null {
  try {
    const el = parse(html).querySelector(selector);
    if (!el || el.tagName.toLowerCase() !== tag) return null;
    return el.outerHTML;
  } catch {
    return null;
  }
}

export function replaceElement(html: string, selector: string, fragment: string): string {
  const doc = parse(html);
  const el = doc.querySelector(selector);
  if (!el) throw new Error('在当前版本中找不到所选元素，请重新选择');
  const template = doc.createElement('template');
  template.innerHTML = fragment.trim();
  if (!template.content.firstElementChild) throw new Error('模型返回的元素无效，请换个说法重试');
  el.replaceWith(...Array.from(template.content.childNodes));
  return serialize(doc);
}
