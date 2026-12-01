// UI end-to-end flow + documentation screenshots. Run from app/frontend (needs playwright):
//   cp ../../scripts/ui_flow.mjs . && node ui_flow.mjs && rm ui_flow.mjs
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://127.0.0.1:3000';
const OUT = '/workspace/docs/screenshots';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const report = {};
const t0 = Date.now();
const since = () => ((Date.now() - t0) / 1000).toFixed(1);

try {
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.fill('#prompt', '做一个 BMI 计算器：输入身高体重，显示 BMI 数值、所属区间和健康建议，并保留最近 5 次记录。');
  await page.click('button:has-text("开始生成")');
  await page.waitForURL(/\/p\/\d+$/, { timeout: 30_000 });
  report.project_url = page.url().replace(BASE, '');
  await page.waitForSelector('text=Planner · 规划', { timeout: 20_000 });
  report.planner_visible_s = since();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${OUT}/workspace-streaming.png` });
  await page.waitForSelector('iframe[title="应用预览"]', { timeout: 160_000 });
  report.preview_rendered_s = since();
  await page.waitForSelector('text=结论', { timeout: 60_000 });
  report.qa_done_s = since();
  report.version_option = await page.locator('select option').first().textContent();
  await page.screenshot({ path: `${OUT}/workspace-preview.png` });

  await page.click('[role="tab"]:has-text("代码")');
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/workspace-code.png` });
  await page.click('[role="tab"]:has-text("预览")');
  await page.waitForTimeout(800);

  await page.click('button:has-text("选择元素")');
  const frame = page.frameLocator('iframe[title="应用预览"]');
  const target = frame.locator('h1, h2, button').first();
  await target.click({ timeout: 10_000 });
  await page.waitForSelector('button[aria-label="取消选择元素"]', { timeout: 10_000 });
  report.picked_selector = await page.locator('code[title]').first().textContent();
  await page.screenshot({ path: `${OUT}/workspace-element-pick.png` });

  const tEdit = Date.now();
  await page.fill('#instruction', '把它的文字颜色改成深绿色并加粗');
  await page.click('button[aria-label="发送修改"]');
  await page.waitForFunction(() => document.querySelectorAll('select option').length >= 2, null, { timeout: 120_000 });
  report.element_edit_s = ((Date.now() - tEdit) / 1000).toFixed(1);
  report.versions = await page.locator('select option').allTextContents();
  await page.waitForTimeout(1500);

  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('iframe[title="应用预览"]', { timeout: 30_000 });
  report.versions_after_reload = await page.locator('select option').allTextContents();
  report.messages_after_reload = await page.locator('aside .rounded-md.border.p-3').count();
} catch (error) {
  report.error = String(error).slice(0, 400);
  await page.screenshot({ path: `${OUT}/ui-flow-error.png` }).catch(() => undefined);
} finally {
  console.log(JSON.stringify(report, null, 1));
  await browser.close();
}
