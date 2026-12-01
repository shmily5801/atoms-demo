// Verifies stop (no partial version, quota refund) and refresh persistence on an existing project.
// Run from app/frontend: cp ../../scripts/ui_stop.mjs . && PID=12 node ui_stop.mjs && rm ui_stop.mjs
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://127.0.0.1:3000';
const PID = process.env.PID || '12';
const OUT = '/workspace/docs/screenshots';
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const report = {};
const quota = (page) =>
  page.evaluate(async () => {
    const cid = localStorage.getItem('atoms-demo:client-id');
    const r = await fetch(`/api/v1/studio/quota?client_id=${cid}`);
    return (await r.json()).remaining;
  });

const page = await context.newPage();
try {
  // Reuse the client id of the run that created the project.
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.evaluate((cid) => cid && localStorage.setItem('atoms-demo:client-id', cid), process.env.CID || '');
  await page.goto(`${BASE}/p/${PID}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('iframe[title="应用预览"]', { timeout: 30_000 });
  const versionsBefore = await page.locator('select option').count();
  const qBefore = await quota(page);
  await page.fill('#instruction', '增加一个按完成状态筛选的标签栏（全部/进行中/已完成）。');
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-testid="writing-line"]', { timeout: 90_000 });
  await page.waitForTimeout(2500);
  report.quota_during = await quota(page);
  const noticesBefore = await page.locator('[data-testid="stopped-notice"]').count();
  report.notices_before = noticesBefore;
  const t = Date.now();
  await page.click('button[aria-label="停止生成"]');
  await page.waitForFunction(
    (n) => document.querySelectorAll('[data-testid="stopped-notice"]').length > n &&
      document.querySelector('ol[aria-label="生成阶段"]')?.textContent?.includes('已停止'),
    noticesBefore,
    { timeout: 20_000 },
  );
  report.notices_after = await page.locator('[data-testid="stopped-notice"]').count();
  report.stop_s = ((Date.now() - t) / 1000).toFixed(1);
  await page.waitForTimeout(1000);
  report.notice = await page.locator('[data-testid="stopped-notice"]').last().innerText();
  report.stage = (await page.locator('ol[aria-label="生成阶段"] li').allTextContents()).join(' | ');
  report.versions_unchanged = (await page.locator('select option').count()) === versionsBefore;
  report.quota_before = qBefore;
  report.quota_after = await quota(page);
  await page.screenshot({ path: `${OUT}/stopped.png` });

  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('iframe[title="应用预览"]', { timeout: 30_000 });
  report.after_reload = {
    change_summary: await page.locator('[data-testid="change-summary"]').count(),
    change_text: (await page.locator('[data-testid="change-summary"]').first().innerText().catch(() => '')).replace(/\s+/g, ' '),
    stopped_notice: await page.locator('[data-testid="stopped-notice"]').count(),
    versions: await page.locator('select option').count(),
  };
} catch (error) {
  report.error = String(error).slice(0, 500);
  await page.screenshot({ path: '/workspace/scripts/ui_stop_error.png' }).catch(() => undefined);
}
console.log(JSON.stringify(report, null, 2));
await browser.close();
