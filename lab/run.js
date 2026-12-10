import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { build } from './bundle.js';
import { launch, record } from './browser.js';
import { compare } from './metric.js';
import { openBook } from '../logbook/database.js';
import { createField } from '../server.js';
import { handoverAcceptance } from './handover.js';
import { holdAcceptance } from './hold.js';

const fresh = '2026-12-01T10:00:00.000Z';
const later = '2026-12-01T10:04:00.000Z';

function seed(book) {
  book.perform('observe', 'fixture-terrace', {
    plot: 'terrace', at: '2026-12-01T08:55:00.000Z',
    sampled: 10, alive: 8, moisture: 12, symptoms: 4, observer: '巡山甲', note: '松针出现成片病斑',
  });
  book.perform('observe', 'fixture-grove', {
    plot: 'grove', at: '2026-11-25T08:55:00.000Z',
    sampled: 10, alive: 6, moisture: 7, symptoms: 0, observer: '巡山甲', note: '巡查已间隔数日',
  });
}

const link = (page, name) => page.getByRole('link', { name, exact: true }).click();
const click = (page, name) => page.getByRole('button', { name, exact: true }).click();
function text(locator) {
  return locator.textContent();
}

async function observation(page, at, moisture, note) {
  await page.getByLabel('巡查时间（UTC）').fill(at);
  await page.getByLabel('湿度（%）').fill(String(moisture));
  await page.getByLabel('巡查员').fill('北坡巡查班');
  await page.getByLabel('现场备注').fill(note);
  await click(page, '保存巡查');
}

async function canvasSeal(page) {
  const json = await page.locator('canvas').evaluateAll(elements => elements.map(canvas => canvas.toDataURL()));
  return createHash('sha256').update(JSON.stringify(json)).digest('hex');
}

async function tour(page, origin, context, stage, forward) {
  await page.goto(origin);
  await stage('home');
  await link(page, '记录青石岭');
  await stage('record');
  await context.setOffline(true);
  await observation(page, '2026-12-01T09:40', 11, '土层干裂');
  await page.getByRole('status').getByText(/本机草稿已保留/).waitFor();
  await page.locator('[data-outbox="1"]').waitFor();
  await context.setOffline(false);
  await click(page, '补传记录');
  await page.locator('[data-outbox="0"]').waitFor();
  await observation(page, '2026-12-01T07:00', 52, '较早哨点记录晚传');
  await page.getByRole('status').getByText(/已确认上传 1 条/).waitFor();
  await page.locator('[data-outbox="0"]').waitFor();

  await link(page, '补水派工');
  await stage('dispatch');
  assert.equal(await page.locator('[data-budget]').getAttribute('data-budget'), '117');
  const excluded = await text(page.locator('[data-excluded="terrace"]'));
  assert.match(excluded, /病斑待核查/);
  await page.getByLabel('班组名称').fill('西坡作业班');
  await click(page, '签发补水派工');
  await page.locator('[data-water="303"]').waitFor();
  forward();
  await link(page, '打开作业台账');
  await stage('ledger');
  await page.getByLabel('青石岭实浇（升）').fill('100');
  await page.getByLabel('浇灌时间（UTC）').fill('2026-12-01T10:02');
  await page.getByLabel('办理说明').fill('按实浇量结算');
  await click(page, '登记实浇量');
  await page.locator('[data-order-status="watered"]').waitFor();
  const delivery = await text(page.locator('[data-delivered="ridge"]'));
  await click(page, '核对浇后复查');
  await page.getByRole('status').getByText(/仍缺少浇灌后/).waitFor();
  await link(page, '巡查记录');
  await stage('record');
  await observation(page, '2026-12-01T10:03', 47, '浇后复测恢复');
  await page.getByRole('status').getByText(/已确认上传 1 条/).waitFor();
  await link(page, '作业台账');
  await page.locator('[data-order-status="watered"]').waitFor();
  await click(page, '核对浇后复查');
  await page.locator('[data-order-status="closed"]').waitFor();
  const events = await page.locator('[data-event]').evaluateAll(rows => rows.map(row => row.dataset.event));
  assert.deepEqual(events, ['followup', 'observation', 'delivery', 'issue', 'observation', 'observation']);
  const downloadReady = page.waitForEvent('download');
  await link(page, '下载轨迹 CSV');
  const download = await downloadReady;
  assert.equal(download.suggestedFilename(), 'ridge-patrol.csv');
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const csv = Buffer.concat(chunks).toString('utf8');
  assert.match(csv, /青石岭,实浇,1,/);
  assert.match(csv, /青石岭,浇后复查,1,/);
  const traceSeal = createHash('sha256').update(csv).digest('hex');
  const followup = await text(page.locator('[data-followup="ridge"]'));
  assert.match(followup, /湿度恢复/);
  await link(page, '地形与趋势');
  await stage('terrain');
  await page.locator('[data-series="ridge"][data-count="3"]').waitFor();
  const visits = await page.locator('[data-reading]').evaluateAll(rows => rows.map(row => Number(row.dataset.reading)));
  assert.deepEqual(visits, [4, 3, 5]);
  const pixels = await canvasSeal(page);
  await link(page, '补水派工');
  await stage('dispatch');
  const stock = await text(page.locator('[data-water="320"]'));
  return { stock, excluded, delivery, followup, visits, pixels, events, traceSeal };
}

async function mobile(page, origin, context, stage) {
  await page.goto(origin);
  await stage('home');
  await link(page, '地形与趋势');
  await stage('terrain');
  await page.getByLabel('查看样地').selectOption('terrace');
  await page.locator('[data-series="terrace"][data-count="1"]').waitFor();
  const reads = await page.locator('[data-reading]').allTextContents();
  assert.match(reads[0], /12%/);
  await page.getByLabel('查看样地').selectOption('grove');
  await page.locator('[data-series="grove"][data-count="1"]').waitFor();
  const next = await page.locator('[data-reading]').allTextContents();
  assert.match(next[0], /7%/);
  await stage('terrain');
  return { reads, next, pixels: await canvasSeal(page) };
}

async function run(engine, folder, task, narrow) {
  let clock = fresh;
  const book = openBook(':memory:', () => new Date(clock));
  seed(book);
  const web = createField(book, folder);
  try {
    web.listen(0, '127.0.0.1');
    await once(web, 'listening');
    const origin = 'http://127.0.0.1:' + web.address().port;
    return await record(engine, origin, (page, context, stage) =>
      task(page, origin, context, stage, () => { clock = later; }), narrow);
  } finally {
    await new Promise(resolve => web.close(resolve));
    book.close();
  }
}

export async function acceptance() {
  const root = await mkdtemp(join(tmpdir(), 'hill-browser-'));
  let engine;
  try {
    for (const mode of ['split', 'single']) {
      const folder = join(root, mode);
      await mkdir(folder);
      await build(folder, mode);
    }
    engine = await launch();
    const split = await run(engine, join(root, 'split'), tour, false);
    const single = await run(engine, join(root, 'single'), tour, false);
    const narrow = await run(engine, join(root, 'split'), mobile, true);
    const shift = await handoverAcceptance({ engine, root: join(root, 'handover') });
    const hold = await holdAcceptance();
    const comparison = compare(split, single);
    assert.deepEqual(split.actual, single.actual);
    assert.ok(comparison.saved > 0);
    assert.equal(split.stages[0].scripts.requests, 1);
    assert.ok(split.coverage.length >= 5);
    assert.equal(single.coverage.length, 1);
    for (const trace of [split, single, narrow, shift.split, shift.terminal, hold]) {
      assert.deepEqual(trace.errors, []);
      assert.ok(trace.screens.content <= trace.screens.width);
      assert.ok(trace.layoutShift < 0.1);
    }
    return { comparison, split, single, narrow, shift, hold };
  } finally {
    await engine?.close();
    await rm(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  console.log(JSON.stringify(await acceptance(), null, 2));
}
