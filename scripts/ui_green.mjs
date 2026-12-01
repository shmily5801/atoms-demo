// Verifies the six "green list" features in the running preview and captures doc screenshots.
// Run from app/frontend: cp ../../scripts/ui_green.mjs . && node ui_green.mjs && rm ui_green.mjs
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://127.0.0.1:3000';
const OUT = '/workspace/docs/screenshots';
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
const report = {};
const sec = (t) => ((Date.now() - t) / 1000).toFixed(1);

const quota = (page) =>
  page.evaluate(async () => {
    const cid = localStorage.getItem('atoms-demo:client-id');
    const r = await fetch(`/api/v1/studio/quota?client_id=${cid}`);
    return (await r.json()).remaining;
  });
const versionCount = (page) => page.locator('select option').count();

// 4 + 5: device switch and inspector on the read-only seed project (no quota).
try {
  const page = await context.newPage();
  await page.goto(`${BASE}/p/1`, { waitUntil: 'networkidle' });
  await page.waitForSelector('iframe[title="应用预览"]');
  const q0 = await quota(page);
  const widths = {};
  for (const [key, label] of [['phone', '手机'], ['tablet', '平板'], ['desktop', '桌面']]) {
    await page.click(`[aria-label="设备预览"] button[title^="${label}"]`);
    await page.waitForTimeout(400);
    widths[key] = Math.round((await page.locator('iframe[title="应用预览"]').boundingBox()).width);
    if (key === 'phone') await page.screenshot({ path: `${OUT}/device-phone.png` });
  }
  report.device = widths;

  await page.click('button:has-text("检查元素")');
  const frame = page.frameLocator('iframe[title="应用预览"]');
  const target = frame.locator('h1, h2, button').first();
  await target.click();
  await page.waitForSelector('[data-testid="inspector"]', { timeout: 5000 });
  report.inspector = {
    text: (await page.locator('[data-testid="inspector"]').innerText()).replace(/\s+/g, ' ').slice(0, 260),
    selector: await page.locator('[data-testid="inspector-selector"]').innerText(),
  };
  await page.click('button[aria-label="复制 selector"]');
  await page.waitForTimeout(300);
  report.inspector.clipboard = await page.evaluate(() => navigator.clipboard.readText().catch((e) => `ERR ${e}`));
  report.inspector.quota_unchanged = (await quota(page)) === q0;
  await page.screenshot({ path: `${OUT}/inspector.png` });
  await page.close();
} catch (error) {
  report.seedError = String(error).slice(0, 400);
}

// 1 + 2 + 3 + 6 on a new project.
const page = await context.newPage();
try {
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  report.quota_start = await quota(page);
  await page.fill('#prompt', '做一个简单的待办清单：可以添加、勾选完成、删除任务，顶部显示剩余数量。');
  await page.click('button:has-text("开始生成")');
  await page.waitForSelector('button:has-text("直接生成")', { timeout: 30_000 });
  report.url = page.url().replace(BASE, '');
  const t0 = Date.now();
  await page.click('button:has-text("直接生成")');

  // Streaming code view: sample file tree and current writing line.
  await page.waitForSelector('[data-testid="writing-line"]', { timeout: 90_000 });
  report.stream_first_s = sec(t0);
  const samples = [];
  let shot = false;
  while (await page.locator('[data-testid="writing-line"]').count()) {
    const files = await page.locator('nav[aria-label="文件树"] button').allTextContents();
    const line = await page.locator('[data-testid="writing-line"]').innerText().catch(() => '');
    if (line) samples.push(`${files.join('|')} :: ${line}`);
    if (!shot && files.length >= 3) {
      await page.screenshot({ path: `${OUT}/code-streaming.png` });
      shot = true;
    }
    await page.waitForTimeout(1500);
  }
  report.stream_samples = samples.filter((_, i) => i % 3 === 0).slice(0, 12);
  await page.waitForSelector('iframe[title="应用预览"]', { timeout: 120_000 });
  report.preview_s = sec(t0);
  await page.waitForSelector('text=结论', { timeout: 60_000 });

  // Static code view: file switching.
  await page.click('[role="tab"]:has-text("代码")');
  const tree = await page.locator('nav[aria-label="文件树"] button').allTextContents();
  report.files = tree;
  for (const name of ['styles.css', 'script.js']) {
    if (await page.locator(`nav button[data-file="${name}"]`).count()) {
      await page.click(`nav button[data-file="${name}"]`);
      report[`header_${name}`] = (await page.locator('.code-view').getAttribute('aria-label')) + ' / spans:' + (await page.locator('.code-view span[class^="hl-"]').count());
    }
  }
  await page.click('[role="tab"]:has-text("预览")');

  // 6: dialogue edit -> change summary.
  const qBeforeEdit = await quota(page);
  await page.fill('#instruction', '把标题改成“今天要做的事”，主按钮改成橙色，并在底部加一个版权页脚。');
  await page.keyboard.press('Enter');
  const t1 = Date.now();
  await page.waitForSelector('[data-testid="change-summary"]', { timeout: 220_000 });
  report.edit_summary_s = sec(t1);
  report.change_summary = (await page.locator('[data-testid="change-summary"]').last().innerText()).replace(/\s+/g, ' ');
  report.edit_quota_used = qBeforeEdit - (await quota(page));
  await page.screenshot({ path: `${OUT}/change-summary.png` });
  await page.waitForSelector('text=结论 >> nth=1', { timeout: 60_000 }).catch(() => undefined);

  // 3: stop a running edit.
  const versionsBefore = await versionCount(page);
  const qBeforeStop = await quota(page);
  await page.fill('#instruction', '增加一个按完成状态筛选的标签栏（全部/进行中/已完成）。');
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-testid="writing-line"]', { timeout: 90_000 });
  await page.waitForTimeout(2500);
  await page.click('button[aria-label="停止生成"]');
  await page.waitForSelector('[data-testid="stopped-notice"]', { timeout: 20_000 });
  await page.waitForTimeout(1500);
  report.stop = {
    notice: await page.locator('[data-testid="stopped-notice"]').last().innerText(),
    stage: (await page.locator('ol[aria-label="生成阶段"] li').allTextContents()).join(' | '),
    versions_unchanged: (await versionCount(page)) === versionsBefore,
    quota_refunded: (await quota(page)) === qBeforeStop,
  };
  await page.screenshot({ path: `${OUT}/stopped.png` });

  // Persistence after refresh.
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('iframe[title="应用预览"]', { timeout: 30_000 });
  report.after_reload = {
    change_summary: await page.locator('[data-testid="change-summary"]').count(),
    stopped_notice: await page.locator('[data-testid="stopped-notice"]').count(),
  };
  report.quota_end = await quota(page);
} catch (error) {
  report.error = String(error).slice(0, 500);
  await page.screenshot({ path: '/workspace/scripts/ui_green_error.png' }).catch(() => undefined);
}

console.log(JSON.stringify(report, null, 2));
await browser.close();
