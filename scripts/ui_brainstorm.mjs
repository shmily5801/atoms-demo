// Verifies both entry paths in the running preview and captures doc screenshots.
// Run from app/frontend: cp ../../scripts/ui_brainstorm.mjs . && node ui_brainstorm.mjs && rm ui_brainstorm.mjs
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://127.0.0.1:3000';
const OUT = '/workspace/docs/screenshots';
const browser = await chromium.launch();
const report = { direct: {}, brainstorm: {} };

async function startProject(page, prompt) {
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.fill('#prompt', prompt);
  await page.click('button:has-text("开始生成")');
  await page.waitForURL(/\/p\/\d+$/, { timeout: 30_000 });
  await page.waitForSelector('text=是否需要智能体和你一起头脑风暴？', { timeout: 15_000 });
}

async function waitGenerated(page, r, t0) {
  await page.waitForSelector('iframe[title="应用预览"]', { timeout: 180_000 });
  r.preview_s = ((Date.now() - t0) / 1000).toFixed(1);
  await page.waitForSelector('text=结论', { timeout: 60_000 });
  r.qa_s = ((Date.now() - t0) / 1000).toFixed(1);
  r.versions = await page.locator('select option').allTextContents();
}

// Path A: direct generation
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await startProject(page, '做一个倒计时器：可以设置分钟数，开始/暂停/重置，结束时页面闪烁提醒。');
  report.direct.url = page.url().replace(BASE, '');
  await page.screenshot({ path: `${OUT}/workspace-choice.png` });
  const t0 = Date.now();
  await page.click('button:has-text("直接生成")');
  await waitGenerated(page, report.direct, t0);
  report.direct.stages = await page.locator('ol[aria-label="生成阶段"] li').allTextContents();
  await page.close();
} catch (error) {
  report.direct.error = String(error).slice(0, 400);
}

// Path B: brainstorm -> confirm summary -> generate
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await startProject(page, '我想做个帮朋友聚会玩的小游戏，具体还没想好');
  report.brainstorm.url = page.url().replace(BASE, '');
  let t = Date.now();
  await page.click('button:has-text("一起头脑风暴")');
  await page.waitForSelector('[aria-label="回答头脑风暴问题"], [aria-label="确认需求摘要"]', { timeout: 90_000 });
  report.brainstorm.round1_s = ((Date.now() - t) / 1000).toFixed(1);
  report.brainstorm.round1_questions = await page.locator('[aria-label="回答头脑风暴问题"] legend').allTextContents();
  await page.screenshot({ path: `${OUT}/workspace-brainstorm.png` });

  if (await page.locator('[aria-label="回答头脑风暴问题"]').count()) {
    const sets = page.locator('[aria-label="回答头脑风暴问题"] fieldset');
    for (let i = 0; i < (await sets.count()); i++) {
      const opt = sets.nth(i).locator('button').first();
      if (await opt.count()) await opt.click();
    }
    t = Date.now();
    await page.click('button:has-text("提交回答")');
    await page.waitForFunction(
      () => document.querySelectorAll('[aria-label="回答头脑风暴问题"], [aria-label="确认需求摘要"]').length > 0 &&
        !document.querySelector('[aria-busy="true"]'),
      null,
      { timeout: 90_000 },
    );
    await page.waitForTimeout(500);
    await page.waitForSelector('[aria-label="回答头脑风暴问题"], [aria-label="确认需求摘要"]', { timeout: 90_000 });
    report.brainstorm.round2_s = ((Date.now() - t) / 1000).toFixed(1);
  }
  if (await page.locator('[aria-label="回答头脑风暴问题"]').count()) {
    t = Date.now();
    await page.click('button:has-text("够了，开始生成")');
    await page.waitForSelector('[aria-label="确认需求摘要"]', { timeout: 90_000 });
    report.brainstorm.finish_s = ((Date.now() - t) / 1000).toFixed(1);
  }
  report.brainstorm.summary = (await page.inputValue('#brief')).slice(0, 400);
  await page.screenshot({ path: `${OUT}/workspace-summary.png` });

  // refresh during brainstorming: summary card must be restored from the database
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('[aria-label="确认需求摘要"]', { timeout: 20_000 });
  report.brainstorm.restored_after_reload = true;
  report.brainstorm.messages_after_reload = await page.locator('text=Brainstormer · 头脑风暴').count();

  const t0 = Date.now();
  await page.click('button:has-text("确认摘要，开始生成")');
  await waitGenerated(page, report.brainstorm, t0);
  report.brainstorm.stages = await page.locator('ol[aria-label="生成阶段"] li').allTextContents();
  report.brainstorm.planner_title = await page.locator('h1').first().textContent();
  await page.close();
} catch (error) {
  report.brainstorm.error = String(error).slice(0, 400);
}

// Seed project must not show the choice card
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`${BASE}/p/1`, { waitUntil: 'networkidle' });
  await page.waitForSelector('iframe[title="应用预览"]', { timeout: 20_000 });
  report.seed_shows_choice = (await page.locator('text=是否需要智能体和你一起头脑风暴？').count()) > 0;
  await page.close();
} catch (error) {
  report.seed_error = String(error).slice(0, 300);
}

console.log(JSON.stringify(report, null, 1));
await browser.close();
