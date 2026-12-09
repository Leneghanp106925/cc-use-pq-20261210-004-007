import assert from 'node:assert/strict';
import test from 'node:test';
import { layout, plot } from '../land/plots.js';
import { cart, dispatchRoute, foot, insertion, shortest } from '../land/routes.js';
import { observe, history, instant, trend } from '../survey/records.js';
import { assessment, overview, priority } from '../survey/risk.js';
import { plan } from '../water/planning.js';
import { balance, activePlots } from '../water/stock.js';
import { chartPoints } from '../field/graphics.js';

const now = '2026-12-01T10:00:00.000Z';

function blank() {
  return { revision: 0, orders: [], observations: [] };
}

function reading(id, changes = {}) {
  return {
    plot: id, at: '2026-12-01T09:00:00.000Z',
    sampled: 10, alive: 8, moisture: 12, symptoms: 0,
    observer: '北线巡查', note: '检查幼苗', ...changes,
  };
}

test('路网同一路段在行走和推车工况给出不同路线', () => {
  const topo = layout();
  assert.equal(topo.plots.length, 6);
  assert.equal(topo.stations.length, 2);
  assert.deepEqual(shortest('terrace', 'saddle', foot), { minutes: 12, path: ['terrace', 'saddle'] });
  const limited = shortest('terrace', 'saddle', cart);
  assert.deepEqual(limited.path, ['terrace', 'grove', 'hollow', 'bank', 'saddle']);
  assert.equal(limited.minutes, 41);
  const blocked = shortest('terrace', 'saddle', { ...cart, blocked: ['bank:saddle'] });
  assert.equal(blocked, null);
  assert.equal(shortest('outside', 'ridge'), null);
  assert.deepEqual(shortest('ridge', 'ridge'), { minutes: 0, path: ['ridge'] });
  assert.equal(dispatchRoute('west', ['ridge']).minutes, 22);
  assert.equal(dispatchRoute('west', ['saddle']).feasible, false);
  assert.equal(dispatchRoute('east', ['saddle']).feasible, true);
  assert.equal(dispatchRoute('west', ['ridge', 'ridge']), null);
});

test('路线插入保持确定顺序，限制工况保留原有可服务样地', () => {
  const picks = ['ridge'];
  const next = insertion('west', picks, 'terrace');
  assert.deepEqual(picks, ['ridge']);
  assert.deepEqual(next.stops, ['ridge', 'terrace']);
  assert.equal(next.route.minutes, 33);
  assert.equal(next.route.legs[0].from, 'west');
  assert.equal(next.route.legs.at(-1).to, 'west');
  assert.equal(insertion('west', picks, 'saddle'), undefined);
  const other = insertion('east', [], 'saddle');
  assert.deepEqual(other.stops, ['saddle']);
  assert.equal(other.route.legs.length, 2);
  assert.ok(other.route.feasible);
});

test('乱序读数按现场时间排序，延迟传入未覆盖当前评估', () => {
  const state = blank();
  const first = observe(state, reading('ridge'), now);
  const late = observe(state, reading('ridge', {
    at: '2026-12-01T07:00:00.000Z', sampled: 9, alive: 6, moisture: 58,
  }), now);
  assert.equal(first.latest, true);
  assert.equal(late.latest, false);
  assert.deepEqual(history(state, 'ridge').map(row => row.id), [2, 1]);
  const set = trend(state, 'ridge', 2);
  assert.equal(set.total, 2);
  assert.equal(set.records[0].lagMinutes, 180);
  assert.equal(set.records[0].survival, 66.7);
  assert.equal(set.records[1].lagMinutes, 60);
  assert.equal(trend(state, 'ridge', 1).records[0].id, first.record.id);
  assert.equal(assessment(state, plot('ridge'), now).basis, first.record.id);
  assert.equal(assessment(state, plot('ridge'), now).liters, 117);
});

test('时间、病斑和取样范围联动，失败不进入观察序列', () => {
  const state = blank();
  assert.throws(() => instant('2026-02-30T00:00:00.000Z', '现场'), { code: 'time' });
  assert.throws(() => instant('2026-12-01T09:00:00Z', '现场'), { code: 'time' });
  assert.throws(() => observe(state, reading('unknown'), now), { code: 'plot', status: 404 });
  assert.throws(() => observe(state, reading('ridge', { sampled: 49 }), now), { code: 'number' });
  assert.throws(() => observe(state, reading('ridge', { alive: 0, symptoms: 1 }), now), { code: 'number' });
  assert.throws(() => observe(state, reading('ridge', { moisture: 105 }), now), { code: 'number' });
  assert.throws(() => observe(state, reading('ridge', { note: '\u0007提醒' }), now), { code: 'text' });
  assert.throws(() => observe(state, reading('ridge', { at: '2026-12-01T10:02:01.000Z' }), now), { code: 'time' });
  assert.deepEqual(state.observations, []);
  const tolerated = observe(state, reading('ridge', { at: '2026-12-01T10:02:00.000Z' }), now);
  assert.equal(tolerated.record.id, 1);
  assert.equal(tolerated.record.receivedAt, now);
  assert.equal(trend(state, 'ridge', 1).records[0].lagMinutes, 0);
});

test('相同时间点保留两张凭证，以收件号打破并列并改变风险', () => {
  const state = blank();
  observe(state, reading('ridge', { moisture: 18 }), now);
  assert.equal(assessment(state, plot('ridge'), now).code, 'dry');
  const next = observe(state, reading('ridge', { moisture: 15, symptoms: 2 }), now);
  assert.equal(next.latest, true);
  assert.equal(next.record.id, 2);
  assert.deepEqual(history(state, 'ridge').map(row => row.id), [1, 2]);
  assert.deepEqual(assessment(state, plot('ridge'), now), { code: 'review', liters: 0, basis: 2 });
  assert.equal(trend(state, 'ridge', 1).records[0].id, 2);
});

test('风险区分潮湿、病斑和死亡，三日边界不依赖机器时间', () => {
  const state = blank();
  observe(state, reading('ridge', { at: '2026-11-28T10:00:00.000Z', moisture: 15 }), now);
  observe(state, reading('saddle', { alive: 0, moisture: 9 }), now);
  observe(state, reading('bank', { moisture: 29 }), now);
  observe(state, reading('grove', { moisture: 8, symptoms: 2 }), now);
  assert.equal(assessment(state, plot('ridge'), now).code, 'dry');
  assert.equal(assessment(state, plot('ridge'), '2026-12-01T10:00:00.001Z').code, 'stale');
  assert.equal(assessment(state, plot('saddle'), now).code, 'replacement');
  assert.equal(assessment(state, plot('bank'), now).code, 'normal');
  assert.equal(assessment(state, plot('grove'), now).code, 'review');
  assert.equal(assessment(state, plot('hollow'), now).code, 'unseen');
  assert.equal(overview(state, now).length, 6);
  assert.equal(overview(state, now).find(row => row.id === 'hollow').latest, null);
  assert.equal(priority({ risk: { code: 'urgent' } }, { risk: { code: 'dry' } }), -1);
});

test('方案同时裁决时序、风险、单趟容量和往返时限', () => {
  const state = blank();
  observe(state, reading('saddle', { alive: 1, moisture: 4 }), now);
  observe(state, reading('ridge', { moisture: 10 }), now);
  observe(state, reading('terrace', { moisture: 22 }), now);
  observe(state, reading('bank', { moisture: 5, symptoms: 3 }), now);
  const result = plan(state, 'west', now);
  assert.deepEqual(result.picks.map(row => row.id), ['ridge']);
  assert.equal(result.excluded.find(row => row.id === 'saddle').reason, 'route');
  assert.equal(result.excluded.find(row => row.id === 'terrace').reason, 'budget');
  assert.equal(result.excluded.find(row => row.id === 'bank').reason, 'review');
  assert.equal(result.pool.budget, 210);
  assert.equal(result.liters, 117);
  assert.equal(result.route.minutes, 22);
  assert.match(result.stamp, /^[a-f0-9]{64}$/);
  assert.equal(plan(state, 'west', now).stamp, result.stamp);
  assert.notEqual(plan(state, 'east', now).stamp, result.stamp);
  assert.deepEqual(balance(state, 'west'), { capacity: 420, shift: 210, reserved: 0, used: 0, available: 420 });
  assert.deepEqual([...activePlots(state)], []);
});

test('趋势按实际时间间隔布点，超过三天保留断线', () => {
  const records = [
    { at: '2026-11-22T10:00:00.000Z', moisture: 50, survival: 95 },
    { at: '2026-11-24T10:00:00.000Z', moisture: 30, survival: 90 },
    { at: '2026-12-01T10:00:00.000Z', moisture: 20, survival: 87 },
  ];
  const coords = chartPoints(records, 630, 215);
  assert.equal(coords[0].x, 37);
  assert.equal(coords[2].x, 611);
  assert.equal(coords[1].gap, false);
  assert.equal(coords[2].gap, true);
  assert.ok(coords[1].x - coords[0].x < coords[2].x - coords[1].x);
  assert.ok(coords[0].moisture < coords[2].moisture);
  assert.ok(coords[0].survival < coords[2].survival);
  assert.deepEqual(chartPoints([], 630, 215), []);
});
