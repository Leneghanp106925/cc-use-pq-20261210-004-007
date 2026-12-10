import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createField } from '../server.js';
import { openBook } from '../logbook/database.js';

const at = '2026-12-01T10:15:00.000Z';

async function serve(t) {
  const root = await mkdtemp(join(tmpdir(), 'hill-http-'));
  const book = openBook(join(root, 'state.db'), () => new Date(at));
  const folder = join(root, 'assets');
  await mkdir(folder);
  await writeFile(join(root, 'index.html'), '<title>山林巡查台</title>');
  await writeFile(join(folder, 'main-cold.js'), 'export {};');
  const app = createField(book, root);
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(async () => {
    await new Promise(resolve => app.close(resolve));
    book.close();
    await rm(root, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + app.address().port;
  const get = path => fetch(origin + path);
  const post = (action, request, data) => fetch(origin + '/api/write/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ request, data }),
  });
  return { get, post, origin };
}

const survey = {
  plot: 'ridge', at: '2026-12-01T08:55:00.000Z', sampled: 10, alive: 8, moisture: 14,
  symptoms: 0, observer: '=调度,核对', note: '现场记录"坡根"',
};

test('HTTP 补传与并发签发跨越巡查、方案、库存和下载', async t => {
  const { get, post } = await serve(t);
  const initial = await (await get('/api/overview')).json();
  assert.equal(initial.revision, 0);
  assert.equal(initial.plots.find(row => row.id === 'ridge').risk.code, 'unseen');
  const opened = await post('observe', 'sync-once', survey);
  assert.equal(opened.status, 201);
  const record = await opened.json();
  const replay = await post('observe', 'sync-once', survey);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), { ...record, replayed: true });
  assert.equal((await post('observe', 'sync-once', { ...survey, alive: 7 })).status, 409);
  const preview = await (await get('/api/plan?station=west')).json();
  assert.equal(preview.picks[0].basis, 1);
  const fresher = await post('observe', 'another-late-arrival', {
    ...survey, at: '2026-11-30T08:55:00.000Z', moisture: 60,
  });
  assert.equal((await fresher.json()).value.latest, false);
  const rejected = await post('issue', 'dispatch-try-1', { station: 'west', stamp: preview.stamp, crew: '巡查班' });
  assert.equal(rejected.status, 409);
  const revised = await (await get('/api/plan?station=west')).json();
  assert.equal(revised.revision, 2);
  assert.deepEqual(revised.picks, preview.picks);
  const crew = { station: 'west', stamp: revised.stamp, crew: '巡查班' };
  const competitors = await Promise.all([
    post('issue', 'dispatch-try-1', crew), post('issue', 'dispatch-try-2', crew),
  ]);
  assert.deepEqual(competitors.map(row => row.status).sort(), [201, 409]);
  const accepted = await competitors.find(row => row.status === 201).json();
  assert.equal(accepted.value.id, 1);
  const orders = await (await get('/api/orders?status=issued')).json();
  assert.deepEqual(orders.orders, [accepted.value]);
  const after = await (await get('/api/overview')).json();
  assert.equal(after.stations.find(row => row.id === 'west').pool.reserved, 117);
  assert.equal(after.stations.find(row => row.id === 'east').pool.reserved, 0);
  const trail = await (await get('/api/trace?plot=ridge')).json();
  assert.deepEqual(trail.events.map(row => [row.kind, row.number]), [
    ['observation', 2], ['observation', 1], ['issue', 1],
  ]);
  const download = await get('/api/trace.csv?plot=ridge');
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-disposition'), 'attachment; filename="ridge-patrol.csv"');
  assert.match(download.headers.get('content-type'), /^text\/csv/);
  const csv = await download.text();
  assert.match(csv, /"'=调度,核对"/);
  assert.match(csv, /"现场记录""坡根"""/);
  assert.match(csv, /青石岭,签发预留,1/);
});

test('资源缓存、快速错误和趋势条数维持各自边界', async t => {
  const { origin, get, post } = await serve(t);
  const first = await get('/');
  assert.equal(first.headers.get('cache-control'), 'no-cache');
  assert.match(await first.text(), /山林巡查台/);
  const resource = await get('/assets/main-cold.js');
  assert.match(resource.headers.get('cache-control'), /immutable/);
  assert.match(resource.headers.get('content-type'), /^text\/javascript/);
  assert.equal(resource.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await resource.text(), 'export {};');
  assert.equal((await get('/package.json')).status, 404);
  assert.equal((await get('/api/trend?plot=ridge&limit=0')).status, 400);
  assert.equal((await get('/api/trend?plot=ridge&limit=61')).status, 400);
  assert.equal((await get('/api/trend?plot=missing')).status, 404);
  assert.equal((await get('/api/orders?status=missing')).status, 400);
  assert.equal((await get('/api/trace.csv?plot=missing')).status, 404);
  assert.equal((await get('/api/plan?station=missing')).status, 404);
  assert.equal((await fetch(origin + '/api/write/observe', { method: 'POST', body: 'x' })).status, 415);
  const nonsense = await fetch(origin + '/api/write/observe', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{',
  });
  assert.equal(nonsense.status, 400);
  assert.equal((await nonsense.json()).code, 'json');
  const tooBig = await post('observe', 'valid-key', { ...survey, note: '过'.repeat(3000) });
  assert.equal(tooBig.status, 413);
  assert.equal((await tooBig.json()).code, 'size');
  assert.equal((await post('observe', 'good-one', survey)).status, 201);
  assert.equal((await post('observe', 'good-two', {
    ...survey, at: '2026-12-01T09:55:00.000Z', moisture: 25,
  })).status, 201);
  const recent = await get('/api/trend?plot=ridge&limit=1');
  assert.equal(recent.headers.get('cache-control'), 'no-store');
  const latest = await recent.json();
  assert.equal(latest.total, 2);
  assert.equal(latest.records.length, 1);
  assert.equal(latest.records[0].id, 2);
  assert.equal(latest.records[0].moisture, 25);
  assert.equal(latest.records[0].lagMinutes, 20);
});

test('交班接口先给出待核清单，复核结论经台账与管线延续', async t => {
  const { get, post } = await serve(t);
  const base = {
    plot: 'ridge', at: '2026-12-01T09:00:00.000Z', sampled: 10, alive: 8,
    moisture: 12, symptoms: 0, observer: '南坡巡查班', note: '坡面无水',
  };
  assert.equal((await post('observe', 'survey-seed-1', base)).status, 201);
  const preview = await (await get('/api/plan?station=west')).json();
  assert.equal((await post('issue', 'dispatch-seed-1', {
    station: 'west', stamp: preview.stamp, crew: '南坡作业班',
  })).status, 201);
  const opened = await get('/api/handover');
  assert.equal(opened.status, 200);
  const idle = await opened.json();
  assert.equal(idle.summary.pending, 0);
  assert.deepEqual(idle.reviews, []);
  const dry = await post('observe', 'survey-claim-dry', {
    ...base, at: '2026-12-01T09:50:00.000Z', moisture: 10,
  });
  assert.equal(dry.status, 201);
  const wet = await post('observe', 'survey-claim-wet', {
    ...base, at: '2026-12-01T09:52:00.000Z', moisture: 47, observer: '北坡巡查班',
  });
  assert.equal(wet.status, 201);
  assert.equal((await wet.json()).value.review, 1);
  const view = await (await get('/api/handover')).json();
  assert.equal(view.summary.pending, 1);
  const item = view.reviews[0];
  assert.deepEqual(item.readings.map(row => row.id), [1, 3]);
  assert.equal(item.impact.id, 1);
  assert.equal(item.effect.canContinue, true);
  assert.match(item.effect.link, /view=ledger/);
  assert.ok(item.before.some(row => row.kind === 'issue'));
  const blocked = await (await get('/api/overview')).json();
  assert.equal(blocked.handover.pending, 1);
  assert.equal(blocked.plots.find(row => row.id === 'ridge').risk.code, 'disputed');
  const settled = await post('resolve', 'review-settle-1', {
    id: 1, reading: 1, reviewer: '交班复核', note: '坡面仍干',
  });
  assert.equal(settled.status, 201);
  const value = (await settled.json()).value;
  assert.equal(value.decision, 'dry');
  assert.equal(value.before.length >= 2, true);
  const ledger = await (await get('/api/reviews')).json();
  assert.equal(ledger.reviews[0].status, 'resolved');
  assert.equal(ledger.reviews[0].decision, 'dry');
  const trail = await (await get('/api/trace?plot=ridge')).json();
  assert.ok(trail.events.some(row => row.kind === 'review'), '台账记录了交班结论');
  assert.equal((await post('resolve', 'review-settle-2', { id: 1, decision: 'watered' })).status, 409);
  assert.equal((await post('resolve', 'review-settle-3', { id: 9, decision: 'dry' })).status, 404);
  assert.equal((await post('resolve', 'review-settle-4', { id: 1 })).status, 409,
    '已复核的争议不接受第二次结论');
});
