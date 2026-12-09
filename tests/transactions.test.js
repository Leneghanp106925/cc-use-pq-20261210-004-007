import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { openBook } from '../logbook/database.js';
import { trace, exportTrace } from '../logbook/trace.js';
import { plan } from '../water/planning.js';
import { activePlots, balance } from '../water/stock.js';
import { orders } from '../water/orders.js';

const start = '2026-12-01T10:00:00.000Z';
const work = '2026-12-01T10:08:00.000Z';
const end = '2026-12-01T10:15:00.000Z';

function sample(id, extra = {}) {
  return {
    plot: id, at: '2026-12-01T09:00:00.000Z',
    sampled: 10, alive: 5, moisture: 12, symptoms: 0,
    observer: '西线巡查', note: '幼苗抽查', ...extra,
  };
}

function simulator(path = ':memory:') {
  let at = start;
  const book = openBook(path, () => new Date(at));
  const advance = next => { at = next; };
  const preview = (station = 'west') => plan(book.snapshot(), station, book.now());
  const issue = (key, current = preview()) => book.perform('issue', key, {
    crew: '西沟作业队', station: current.station, stamp: current.stamp,
  });
  return { book, advance, preview, issue };
}

async function pathFor(t) {
  const root = await mkdtemp(join(tmpdir(), 'hill-book-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return join(root, 'state.sqlite3');
}

test('水量守恒贯通预留、低用量返还、完工复查和轨迹', t => {
  const { book, advance, preview, issue } = simulator();
  t.after(() => book.close());
  book.perform('observe', 'survey_ridge', sample('ridge'));
  book.perform('observe', 'survey_terrace', sample('terrace', { moisture: 20 }));
  const candidate = preview();
  assert.equal(candidate.liters, 132);
  assert.deepEqual(candidate.picks.map(row => row.id), ['ridge', 'terrace']);
  const issued = issue('dispatch_001', candidate);
  assert.equal(issued.value.id, 1);
  assert.deepEqual(issued.value.picks, candidate.picks);
  assert.equal(balance(book.snapshot(), 'west').reserved, 132);
  assert.equal(balance(book.snapshot(), 'west').available, 288);
  assert.deepEqual([...activePlots(book.snapshot())], ['ridge', 'terrace']);
  assert.equal(preview('east').excluded.find(row => row.id === 'ridge').reason, 'active');
  advance(end);
  const delivery = { id: 1, at: work, note: '台地不可达，退回余量',
    delivery: [{ id: 'terrace', liters: 0 }, { id: 'ridge', liters: 64 }] };
  const documented = book.perform('deliver', 'delivery_001', delivery);
  assert.equal(documented.value.status, 'watered');
  assert.deepEqual(documented.value.delivery, [{ id: 'ridge', liters: 64 }, { id: 'terrace', liters: 0 }]);
  assert.deepEqual(balance(book.snapshot(), 'west'),
    { capacity: 420, shift: 210, available: 356, reserved: 0, used: 64 });
  assert.deepEqual([...activePlots(book.snapshot())], ['ridge']);
  assert.equal(preview().picks[0].id, 'terrace');
  assert.throws(() => book.perform('followup', 'followup_001', { id: 1 }), { code: 'followup', status: 422 });
  const evidence = book.perform('observe', 'followup_obs', sample('ridge', {
    at: '2026-12-01T10:12:00.000Z', moisture: 42,
  }));
  const resolved = book.perform('followup', 'followup_001', { id: 1 });
  assert.equal(resolved.value.status, 'closed');
  assert.deepEqual(resolved.value.evaluations, [{
    id: 'ridge', record: evidence.value.record.id, moisture: 42, result: 'recovered',
  }]);
  assert.deepEqual([...activePlots(book.snapshot())], []);
  const trail = trace(book.snapshot(), 'ridge');
  assert.deepEqual(trail.events.map(row => row.kind), ['observation', 'issue', 'delivery', 'observation', 'followup']);
  assert.equal(trail.events[1].basis, 1);
  assert.equal(trail.events[2].liters, 64);
  assert.match(exportTrace(trail), /浇后复查,1,/);
  assert.equal(orders(book.snapshot(), 'closed').length, 1);
});

test('两个会话不能用过期方案预留同一身水，旧命令跨重启重放', async t => {
  const path = await pathFor(t);
  const a = simulator(path);
  const b = simulator(path);
  const first = a.book.perform('observe', 'observation_a', sample('ridge'));
  const old = b.preview('east');
  const candidate = a.preview('west');
  const accepted = a.issue('dispatch_first', candidate);
  assert.equal(accepted.revision, 2);
  assert.throws(() => b.issue('dispatch_race', old), { code: 'stale', status: 409 });
  assert.equal(b.book.snapshot().orders.length, 1);
  assert.equal(b.preview('east').excluded.find(row => row.id === 'ridge').reason, 'active');
  assert.throws(() => b.issue('dispatch_race', b.preview('east')), { code: 'empty', status: 422 });
  assert.equal(balance(a.book.snapshot(), 'west').reserved, 72);
  a.book.close();
  b.book.close();
  const reopened = simulator(path);
  t.after(() => reopened.book.close());
  const replay = reopened.issue('dispatch_first', candidate);
  assert.deepEqual(replay, { ...accepted, replayed: true });
  const reordered = Object.fromEntries(Object.entries(sample('ridge')).reverse());
  assert.deepEqual(reopened.book.perform('observe', 'observation_a', reordered), { ...first, replayed: true });
  assert.throws(() => reopened.book.perform('observe', 'observation_a', sample('ridge', { alive: 7 })),
    { code: 'request', status: 409 });
  assert.deepEqual(reopened.book.snapshot().observations.map(row => row.id), [1]);
});

test('错误浇灌不扣库存，撤销可以释放预留且同一记录仍可再次派工', t => {
  const { book, issue, advance, preview } = simulator();
  t.after(() => book.close());
  book.perform('observe', 'survey_first', sample('ridge'));
  book.perform('observe', 'survey_other', sample('terrace', { moisture: 23 }));
  issue('first_dispatch');
  advance(end);
  const valid = { id: 1, at: work, note: '实到记录', delivery: [
    { id: 'ridge', liters: 50 }, { id: 'terrace', liters: 10 },
  ] };
  for (const override of [
    { delivery: [{ id: 'ridge', liters: 1 }, { id: 'ridge', liters: 2 }] },
    { delivery: [{ id: 'ridge', liters: 0 }, { id: 'terrace', liters: 0 }] },
    { delivery: [{ id: 'ridge', liters: 300 }, { id: 'terrace', liters: 1 }] },
    { at: '2026-12-01T09:59:59.000Z' },
    { at: '2026-12-01T10:20:00.000Z' },
    { note: ' ' },
  ]) {
    assert.throws(() => book.perform('deliver', 'bad_delivery', { ...valid, ...override }));
    assert.equal(book.snapshot().orders[0].status, 'issued');
    assert.equal(balance(book.snapshot(), 'west').reserved, 132);
    assert.equal(balance(book.snapshot(), 'west').used, 0);
  }
  assert.equal(book.snapshot().revision, 3);
  const cancelled = book.perform('cancel', 'cancel_shift', { id: 1, note: '当天停止走行' });
  assert.equal(cancelled.value.status, 'cancelled');
  assert.equal(cancelled.value.closedAt, end);
  assert.equal(balance(book.snapshot(), 'west').available, 420);
  assert.equal(preview().liters, 132);
  assert.equal(issue('second_dispatch').value.id, 2);
  assert.throws(() => book.perform('deliver', 'late_cancelled', valid), { code: 'status' });
  assert.deepEqual(trace(book.snapshot(), 'ridge').events.map(row => row.kind), ['observation', 'issue', 'issue', 'cancel']);
});

test('浇灌时间相等的观测不能核销，干旱复查可以重新进入补水建议', t => {
  const { book, issue, advance, preview } = simulator();
  t.after(() => book.close());
  book.perform('observe', 'starting_obs', sample('ridge'));
  issue('first_order_1');
  advance(end);
  book.perform('deliver', 'first_delivery', { id: 1, at: work, note: '使用四十升',
    delivery: [{ id: 'ridge', liters: 40 }] });
  book.perform('observe', 'during_work', sample('ridge', { at: work, moisture: 16 }));
  assert.throws(() => book.perform('followup', 'check_work', { id: 1 }), { code: 'followup' });
  assert.equal(preview().excluded.find(row => row.id === 'ridge').reason, 'active');
  book.perform('observe', 'after_water', sample('ridge', { at: '2026-12-01T10:09:00.000Z', moisture: 20 }));
  const result = book.perform('followup', 'check_work', { id: 1 });
  assert.equal(result.value.evaluations[0].result, 'still-dry');
  assert.equal(preview().picks[0].basis, 3);
  assert.equal(preview().picks[0].liters, 48);
  assert.equal(preview().pool.used, 40);
  assert.equal(preview().pool.available, 380);
});

test('启动检查拦截外部损坏的订单依据，保留现场供恢复', async t => {
  const path = await pathFor(t);
  const { book, issue } = simulator(path);
  book.perform('observe', 'seed_reading', sample('ridge'));
  issue('signed_order');
  const good = book.snapshot();
  book.close();
  const edit = new DatabaseSync(path);
  const damaged = structuredClone(good);
  damaged.orders[0].picks[0].basis = 101;
  edit.prepare('UPDATE state SET value=? WHERE singleton=1').run(JSON.stringify(damaged));
  assert.throws(() => openBook(path), { code: 'storage', status: 500 });
  const original = edit.prepare('SELECT value FROM state WHERE singleton=1').get().value;
  assert.equal(JSON.parse(original).orders[0].picks[0].basis, 101);
  edit.prepare('UPDATE state SET value=? WHERE singleton=1').run(JSON.stringify(good));
  edit.close();
  const reopened = openBook(path);
  try {
    assert.deepEqual(reopened.snapshot(), good);
    assert.equal(balance(reopened.snapshot(), 'west').reserved, 72);
  } finally {
    reopened.close();
  }
});
