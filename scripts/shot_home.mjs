import { chromium } from 'playwright';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
const logs = [];
page.on('console', (m) => logs.push(`${m.type()}: ${m.text()}`));
await page.goto('http://127.0.0.1:3000/', { waitUntil: 'networkidle' });
await page.waitForTimeout(3000);
const frames = page.frames().map((f) => ({ url: f.url(), len: 0 }));
for (const [i, f] of page.frames().entries()) {
  try { frames[i].len = (await f.content()).length; } catch (e) { frames[i].len = String(e).slice(0, 80); }
}
const boxes = await page.$$eval('iframe', (els) => els.map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height), e.style.transform]; }));
await page.screenshot({ path: '/workspace/docs/screenshots/home.png' });
console.log(JSON.stringify({ frames, boxes, logs: logs.slice(0, 10) }, null, 1));
await browser.close();
