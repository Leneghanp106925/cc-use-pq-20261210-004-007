import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch, record } from './browser.js';
import { build } from './bundle.js';
import { openBook } from '../logbook/database.js';
import { createField } from '../server.js';
import { plan } from '../water/planning.js';

const fresh = '2026-12-01T10:50:00.000Z';
const later = '2026-12-01T10:52:00.000Z';

function seed(book, clock) {
  clock.at = '2026-12-01T09:30:00.000Z';
  book.perform('observe', 'fixture-ridge-a', {
    plot: 'ridge', at: '2026-12-01T08:55:00.000Z',
    sampled: 10, alive: 8, moisture: 12, symptoms: 0, observer: '南坡巡查班', note: '坡面无水',
  });
  const preview = plan(book.snapshot(), 'west', book.now());
  // The order was issued in the morning and water went out just before the
  // contested reading reached the desk; the ledger now sits at midday.
  book.perform('issue', 'fixture-order', { station: 'west', stamp: preview.stamp, crew: '南坡作业班' });
  clock.at = '2026-12-01T10:50:00.000Z';
  book.perform('deliver', 'fixture-water', {
    id: 1, at: '2026-12-01T10:40:00.000Z', note: '实浇 117 升',
    delivery: [{ id: 'ridge', liters: 117 }],
  });
  clock.at = '2026-12-01T10:51:00.000Z';
  // The first account says the slope was still dry right before this pumping.
  book.perform('observe', 'fixture-ridge-b', {
    plot: 'ridge', at: '2026-12-01T10:39:00.000Z',
    sampled: 10, alive: 8, moisture: 14, symptoms: 0, observer: '北坡巡查班', note: '这次作业前仍干',
  });
  // A neighbouring slope nobody disputes still carries its own dry reading.
  book.perform('observe', 'fixture-terrace', {
    plot: 'terrace', at: '2026-12-01T09:10:00.000Z',
    sampled: 10, alive: 8, moisture: 10, symptoms: 0, observer: '南坡巡查班', note: '台地偏干',
  });
}

const link = (page, name) => page.getByRole('link', { name, exact: true }).click();
const click = (page, name) => page.getByRole('button', { name, exact: false }).first().filter({ hasText: name }).click();

async function observation(page, at, moisture, observer, note) {
  await page.getByLabel('样地').selectOption('ridge');
  await page.getByLabel('巡查时间（UTC）').fill(at);
  await page.getByLabel('湿度（%）').fill(String(moisture));
  await page.getByLabel('巡查员').fill(observer);
  await page.getByLabel('现场备注').fill(note);
  await page.getByRole('button', { name: '保存巡查', exact: true }).click();
}

async function handover(page, origin, context, stage, forward, snapshot, errorLog) {
  page.on('response', response => {
    if (response.url().includes('/api/write')) errorLog.push(response.status() + ' ' + response.url());
  });
  await page.goto(origin);
  await page.evaluate(() => localStorage.clear());
  await page.goto(origin);
  await stage('home');
  await link(page, '交班入口');
  await stage('handover');
  // Arriving with a conflicting claim on just-watered ground opens a review.
  await link(page, '巡查记录');
  await stage('record');
  forward(later);
  await observation(page, '2026-12-01T10:42', 45, '西坡巡查班', '水已浇到坡面');
  await page.getByRole('status').getByText(/1 处读数待交班复核/).waitFor();
  await page.locator('[data-outbox="0"]').waitFor();
  await link(page, '交班入口');
  await page.locator('[data-review-status="pending"]').waitFor();
  const card = page.locator('[data-review="1"]');
  const claims = await card.locator('[data-claim]').evaluateAll(rows => rows.map(row => row.dataset.claim));
  assert.deepEqual(claims, ['1', '4']);
  assert.match(await card.locator('[data-impact]').textContent(), /已出水派工 #1/);
  assert.equal(await card.locator('[data-continue-state]').getAttribute('data-continue-state'), 'no');
  assert.match(await card.locator('[data-continue-state]').textContent(), /浇后复查须先复核/);
  assert.ok(await card.locator('[data-arrangement="ridge"]').getAttribute('href'));
  const before = await card.locator('[data-before]').evaluateAll(rows => rows.map(row => row.dataset.before));
  assert.ok(before.includes('delivery'));
  assert.ok(before.includes('issue'));
  // Water already out is never re-dispatched; the rest of the site stays open.
  await link(page, '补水派工');
  await stage('dispatch');
  assert.match(await page.locator('[data-excluded="ridge"]').textContent(), /已有派工/);
  assert.ok(await page.locator('[data-pick]').count() > 0, '不受此争议影响的样地仍可派工');
  // Reviewer adopts the wet claim; the delivery stands and follow-up proceeds.
  await link(page, '交班入口');
  await page.locator('[data-review-status="pending"]').waitFor();
  await card.locator('[data-review-form] button').filter({ hasText: '采用 #4' }).click();
  await page.locator('[data-review-status="resolved"]').waitFor();
  assert.match(await page.locator('[data-review="1"] [data-before-list]').textContent(), /实浇 #1/);
  assert.match(await page.locator('[data-conclusion]').textContent(), /确认水已浇到坡面/);
  assert.equal(await page.locator('[data-continue-state]').getAttribute('data-continue-state'), 'yes');
  await link(page, '作业台账');
  await stage('ledger');
  await page.locator('[data-order-status="watered"]').waitFor();
  const delivered = await page.locator('[data-delivered="ridge"]').textContent();
  assert.match(delivered, /实浇 117 升/);
  await click(page, '核对浇后复查');
  await page.locator('[data-order-status="closed"]').waitFor();
  const followup = await page.locator('[data-followup="ridge"]').textContent();
  assert.match(followup, /湿度恢复/);
  assert.match(followup, /巡查 #4/);
  assert.match(await page.locator('[data-order-status="closed"]').textContent(), /已复查/);
  const events = await page.locator('[data-event]').evaluateAll(rows => rows.map(row => row.dataset.event));
  // Newest first: the review conclusion and follow-up share the same desk time,
  // so the conclusion is read before the follow-up it enabled.
  assert.deepEqual(events, ['review', 'followup', 'observation', 'delivery', 'observation', 'issue', 'observation']);
  return { claims, before, delivered, followup, events };
}

async function narrow(page, origin, context, stage) {
  await page.goto(origin);
  await stage('home');
  // The directory states there is a dispute before the entry script is asked
  // for anything else.
  assert.equal(await page.locator('[data-handover]').getAttribute('data-handover'), '1');
  assert.match(await page.locator('[data-handover]').textContent(), /1 处读数待核/);
  await link(page, '交班入口');
  await stage('handover');
  await page.locator('[data-review-status="pending"]').waitFor();
  const review = page.locator('[data-review="1"]');
  assert.equal(await review.locator('[data-continue-state]').getAttribute('data-continue-state'), 'no');
  assert.ok(await review.locator('[data-arrangement="ridge"]').getAttribute('href'));
  const screens = await page.evaluate(() => ({ width: window.innerWidth,
    content: document.documentElement.scrollWidth }));
  assert.ok(screens.content <= screens.width);
  const timeline = await page.evaluate(() => performance.getEntriesByType('resource')
    .filter(entry => /\/api\/|\/assets\//.test(new URL(entry.name).pathname))
    .map(entry => ({ path: new URL(entry.name).pathname, start: entry.startTime,
      end: entry.responseEnd, transferred: entry.transferSize })));
  return { screens, timeline };
}

async function run(engine, folder, task, narrowTerminal, snapshot) {
  const book = openBook(':memory:', () => new Date(snapshot.at));
  seed(book, snapshot);
  if (narrowTerminal) {
    // The narrow terminal opens already carrying the disagreement so the
    // directory-to-review budget can be measured without an upload first.
    snapshot.at = later;
    book.perform('observe', 'fixture-ridge-c', {
      plot: 'ridge', at: '2026-12-01T10:42:00.000Z',
      sampled: 10, alive: 8, moisture: 45, symptoms: 0, observer: '西坡巡查班', note: '水已浇到坡面',
    });
  }
  snapshot.errors = [];
  const web = createField(book, folder);
  try {
    web.listen(0, '127.0.0.1');
    await once(web, 'listening');
    const origin = 'http://127.0.0.1:' + web.address().port;
    return await record(engine, origin, (page, context, stage) =>
      task(page, origin, context, stage, at => { snapshot.at = at; }, snapshot, snapshot.errors), narrowTerminal);
  } finally {
    await new Promise(done => web.close(done));
    book.close();
  }
}

// Budgets for a duty terminal opening from a cold directory: the entry script
// and the first API payload that paint the shift summary. Both counts are the
// bytes actually transferred on the wire, Chromium 141, 390×844.
const budget = { directoryScripts: 8500, directoryTotal: 20500 };

export async function handoverAcceptance({ engine: shared, root: base } = {}) {
  const root = base ?? await mkdtemp(join(tmpdir(), 'hill-handover-'));
  let engine = shared;
  try {
    await mkdir(join(root, 'split'), { recursive: true });
    if (!base) await mkdir(join(root, 'single'), { recursive: true });
    await build(join(root, 'split'), 'split');
    if (!base) await build(join(root, 'single'), 'single');
    if (!engine) engine = await launch();
    const snapshot = { at: fresh };
    const split = await run(engine, join(root, 'split'), handover, false, snapshot);
    // A second book with the same pending dispute, opened cold on a narrow
    // terminal, measures the directory-to-dispute budget independently.
    const terminal = await run(engine, join(root, 'split'), narrow, true,
      { ...snapshot });
    for (const trace of [split, terminal]) {
      assert.deepEqual(trace.errors, []);
      assert.ok(trace.screens.content <= trace.screens.width);
      assert.ok(trace.layoutShift < 0.10, 'layout shift ' + trace.layoutShift);
    }
    // The entry chunk and its overview payload must paint the directory's
    // handover strip before anything else is loaded.
    const opening = terminal.stages.slice(0, 2);
    const scripts = opening.reduce((sum, row) => sum + row.scripts.transfer, 0);
    const api = opening.reduce((sum, row) => sum + row.api.transfer, 0);
    assert.ok(opening[0].scripts.transfer <= budget.directoryScripts,
      'directory scripts ' + opening[0].scripts.transfer + ' > ' + budget.directoryScripts);
    assert.equal(opening[0].scripts.requests, 1);
    assert.equal(opening[0].api.requests, 1);
    const total = scripts + api;
    assert.ok(total <= budget.directoryTotal, 'cold open ' + total + ' > ' + budget.directoryTotal);
    // The sequence is: the overview loads first, then the handover sheet, then
    // the reviewer's decision reaches the ledger.
    const timeline = terminal.actual.timeline;
    const order = timeline.filter(row => ['/api/overview', '/api/handover'].includes(row.path))
      .map(row => row.path);
    assert.deepEqual(order, ['/api/overview', '/api/handover']);
    const firstHandover = timeline.find(row => row.path === '/api/handover');
    assert.ok(firstHandover.end <= terminal.marks.find(row => row.name === 'handover:ready').time + 1,
      'handover ready after its payload');
    return { split, terminal, budget: { ...budget, total, scripts, api, timeline } };
  } finally {
    if (!shared) await engine?.close();
    if (!base) await rm(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  console.log(JSON.stringify(await handoverAcceptance(), null, 2));
}
