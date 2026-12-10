import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, record } from './browser.js';
import { build } from './bundle.js';
import { openBook } from '../logbook/database.js';
import { createField } from '../server.js';

// Hold/resume: an issued dispatch whose pick is under review can be parked so
// the crew keeps its original assignment, then restored once the reviewer has
// ruled. Measured on the narrow terminal so the extra controls never overflow.
const start = '2026-12-01T10:00:00.000Z';
const later = '2026-12-01T10:05:00.000Z';

async function scenario(page, origin, context, stage) {
  await page.goto(origin);
  await stage('home');
  // The card lists the dispute and offers the parked-arrangement route.
  await page.getByRole('link', { name: '交班入口', exact: true }).click();
  await page.locator('[data-review-status="pending"]').waitFor();
  const hold = page.locator('[data-hold]');
  assert.ok(await hold.count(), '待核且有原安排时给出暂缓入口');
  await hold.click();
  await page.locator('[data-holding]').waitFor();
  await page.getByRole('button', { name: '确认暂缓' }).click();
  await page.locator('[data-order-held]').waitFor();
  assert.equal(await page.locator('[data-order-status]').getAttribute('data-order-status'), 'issued');
  assert.match(await page.locator('[data-order-held]').textContent(), /原安排仍保留/);
  const restoring = page.locator('[data-order-held] a[href*="view=dispatch"]');
  assert.ok(await restoring.count(), '保留原安排入口');
  await page.getByRole('button', { name: '恢复原安排' }).click();
  await page.locator('[data-order-held]').waitFor({ state: 'detached' });
  const screens = await page.evaluate(() => ({ width: window.innerWidth,
    content: document.documentElement.scrollWidth }));
  assert.ok(screens.content <= screens.width);
  return { screens };
}

export async function holdAcceptance() {
  const root = await mkdtemp(join(tmpdir(), 'hill-hold-'));
  let engine;
  try {
    await mkdir(join(root, 'split'), { recursive: true });
    await build(join(root, 'split'), 'split');
    engine = await launch();
    const clock = { at: start };
    const book = openBook(':memory:', () => new Date(clock.at));
    const { plan } = await import('../water/planning.js');
    book.perform('observe', 'hold-survey-a', {
      plot: 'ridge', at: '2026-12-01T09:00:00.000Z',
      sampled: 10, alive: 8, moisture: 12, symptoms: 0, observer: '南坡巡查班', note: '坡面无水',
    });
    const preview = plan(book.snapshot(), 'west', book.now());
    book.perform('issue', 'hold-order-a', { station: 'west', stamp: preview.stamp, crew: '南坡作业班' });
    clock.at = later;
    book.perform('observe', 'hold-survey-b', {
      plot: 'ridge', at: '2026-12-01T10:01:00.000Z',
      sampled: 10, alive: 8, moisture: 46, symptoms: 0, observer: '西坡巡查班', note: '水已浇到坡面',
    });
    const web = createField(book, join(root, 'split'));
    web.listen(0, '127.0.0.1');
    await once(web, 'listening');
    const origin = 'http://127.0.0.1:' + web.address().port;
    try {
      return await record(engine, origin, (page, context, view) =>
        scenario(page, origin, context, view, at => { clock.at = at; }), true);
    } finally {
      await new Promise(done => web.close(done));
      book.close();
    }
  } finally {
    await engine?.close();
    await rm(root, { recursive: true, force: true });
  }
}
