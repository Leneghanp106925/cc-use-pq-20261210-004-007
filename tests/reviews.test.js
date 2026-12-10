import assert from 'node:assert/strict';
import test from 'node:test';
import { openBook } from '../logbook/database.js';
import { assessment } from '../survey/risk.js';
import { plan } from '../water/planning.js';
import { balance } from '../water/stock.js';
import { effects, handover, pendingFor } from '../survey/reviews.js';

const t0 = '2026-12-01T10:00:00.000Z';
const ridge = { planned: 48 };

function site(id) {
  return { id, planted: 48, name: id };
}

function sample(plot, extra = {}) {
  return { plot, at: '2026-12-01T09:00:00.000Z', sampled: 10, alive: 8, moisture: 12,
    symptoms: 0, observer: '甲班', note: '现场记录', ...extra };
}

function machine(clock = { at: t0 }) {
  const book = openBook(':memory:', () => new Date(clock.at));
  return { book, clock };
}

test('派工签发后到达相反读数：保留原依据，不因收件先后撤单或误判已复查', () => {
  const clock = { at: t0 };
  const book = openBook(':memory:', () => new Date(clock.at));
  book.perform('observe', 'survey-first', sample('ridge'));
  const preview = plan(book.snapshot(), 'west', book.now());
  const issued = book.perform('issue', 'dispatch-first', {
    station: 'west', stamp: preview.stamp, crew: '西坡班',
  });
  assert.equal(issued.value.picks[0].basis, 1);
  clock.at = '2026-12-01T10:04:00.000Z';
  const dry = book.perform('observe', 'survey-before', sample('ridge', {
    at: '2026-12-01T09:58:00.000Z', moisture: 10, observer: '甲班', note: '这次作业前仍干',
  }));
  assert.equal(dry.value.review, null, '同样是干的读数不构成相反说法');
  clock.at = '2026-12-01T10:05:00.000Z';
  const wet = book.perform('observe', 'survey-after', sample('ridge', {
    at: '2026-12-01T10:01:00.000Z', moisture: 46, observer: '乙班', note: '水已浇到坡面',
  }));
  assert.equal(wet.value.review, 1);
  const state = book.snapshot();
  const review = state.reviews[0];
  assert.equal(review.status, 'pending');
  assert.deepEqual(review.readings, [1, 3]);
  assert.equal(review.basis, 1);
  assert.equal(state.orders[0].status, 'issued');
  // Receipt order alone does not overturn the evidence the crew was sent on.
  assert.equal(assessment(state, site('ridge'), book.now()).basis, 1);
  assert.equal(assessment(state, site('ridge'), book.now()).code, 'disputed');
  // The old plan can no longer be issued as it stood; a fresh check is needed.
  assert.equal(plan(state, 'west', book.now()).picks.length, 0);
  assert.throws(() => book.perform('issue', 'dispatch-again', {
    station: 'west', stamp: preview.stamp, crew: '西坡班',
  }), { code: 'stale' });
});

test('待出水争议中班组仍可找到原安排，其他地块继续服务', () => {
  const clock = { at: t0 };
  const book = openBook(':memory:', () => new Date(clock.at));
  book.perform('observe', 'survey-ridge', sample('ridge'));
  book.perform('observe', 'survey-saddle', sample('saddle', {
    at: '2026-12-01T09:20:00.000Z', moisture: 9,
  }));
  const preview = plan(book.snapshot(), 'west', book.now());
  const issued = book.perform('issue', 'dispatch-west', {
    station: 'west', stamp: preview.stamp, crew: '西坡班',
  });
  clock.at = '2026-12-01T10:03:00.000Z';
  book.perform('observe', 'survey-late-dry', sample('ridge', {
    at: '2026-12-01T10:00:00.000Z', moisture: 8,
  }));
  clock.at = '2026-12-01T10:04:00.000Z';
  book.perform('observe', 'survey-late-wet', sample('ridge', {
    at: '2026-12-01T10:02:30.000Z', moisture: 44,
  }));
  const state = book.snapshot();
  const view = handover(state, book.now());
  assert.equal(view.summary.pending, 1);
  const card = view.reviews[0];
  assert.equal(card.plot, 'ridge');
  assert.equal(card.impact.id, issued.value.id);
  assert.equal(card.impact.liters, issued.value.picks.find(row => row.id === 'ridge').liters);
  assert.ok(card.effect.link, '待出水派工有原安排入口');
  assert.ok(card.before.some(row => row.kind === 'issue'));
  assert.ok(card.before.every(row => row.at <= book.now()));
  // The west order still holds its water, while an unaffected station keeps
  // serving the plots whose readings nobody disputes.
  assert.equal(plan(state, 'west', book.now()).picks.length, 0, '原安排仍占着这一趟的水');
  const east = plan(state, 'east', book.now());
  assert.deepEqual(east.picks.map(row => row.id), ['saddle'], '不受争议的地块继续服务');
  assert.equal(assessment(state, site('saddle'), book.now()).code, 'urgent');
});

test('复核采干读数后，后续出水不受影响；采湿读数则不再派这一处', () => {
  const clock = { at: t0 };
  const book = openBook(':memory:', () => new Date(clock.at));
  book.perform('observe', 'seed-ridge', sample('ridge'));
  const preview = plan(book.snapshot(), 'west', book.now());
  book.perform('issue', 'dispatch-seed', { station: 'west', stamp: preview.stamp, crew: '西坡班' });
  clock.at = '2026-12-01T10:03:00.000Z';
  book.perform('observe', 'claim-dry', sample('ridge', { at: '2026-12-01T10:00:00.000Z', moisture: 9 }));
  clock.at = '2026-12-01T10:04:00.000Z';
  book.perform('observe', 'claim-wet', sample('ridge', { at: '2026-12-01T10:02:00.000Z', moisture: 45 }));
  clock.at = '2026-12-01T10:06:00.000Z';
  const settled = book.perform('resolve', 'review-dry', { id: 1, decision: 'dry', reviewer: '交班复核' });
  assert.equal(settled.value.reading, 1);
  const state = book.snapshot();
  assert.equal(assessment(state, site('ridge'), book.now()).basis, 1);
  assert.equal(assessment(state, site('ridge'), book.now()).code, 'urgent');
  assert.equal(plan(state, 'west', book.now()).picks.length, 0, '原安排仍占水');
});

test('已领水地块先接到相反读数：实浇不回退，复查按实浇时点判断', () => {
  const clock = { at: t0 };
  const book = openBook(':memory:', () => new Date(clock.at));
  book.perform('observe', 'seed-dry', sample('ridge'));
  const preview = plan(book.snapshot(), 'west', book.now());
  book.perform('issue', 'dispatch-water', { station: 'west', stamp: preview.stamp, crew: '南坡班' });
  clock.at = '2026-12-01T10:03:00.000Z';
  book.perform('deliver', 'deliver-water', {
    id: 1, at: '2026-12-01T10:01:00.000Z', note: '实浇 117 升',
    delivery: [{ id: 'ridge', liters: 117 }],
  });
  // Two field staff give opposite accounts for the same applied-water window.
  // Two field staff give opposite accounts for the same applied-water window.
  book.perform('observe', 'claim-still-dry', sample('ridge', {
    at: '2026-12-01T10:00:30.000Z', moisture: 12, observer: '甲班', note: '作业前仍干',
  }));
  clock.at = '2026-12-01T10:04:00.000Z';
  book.perform('observe', 'claim-wet-slope', sample('ridge', {
    at: '2026-12-01T10:02:00.000Z', moisture: 47, observer: '乙班', note: '水已浇到坡面',
  }));
  const pending = pendingFor(book.snapshot(), 'ridge');
  assert.ok(pending, '浇灌窗口内的相反读数进入复核');
  assert.equal(book.snapshot().orders[0].status, 'watered', '实浇不回退');
  assert.deepEqual(book.snapshot().orders[0].delivery, [{ id: 'ridge', liters: 117 }]);
  // Water that has gone out is never rewound, so the plot stays out of new
  // dispatch even while the claim about that delivery is unresolved.
  assert.equal(plan(book.snapshot(), 'west', book.now()).excluded
    .find(row => row.id === 'ridge').reason, 'active');
  assert.equal(effects(book.snapshot(), pending).canContinue, false);
  // Follow-up cannot run until the reviewer settles which claim applies.
  assert.throws(() => book.perform('followup', 'early-followup', { id: 1 }), { code: 'followup' });
  clock.at = '2026-12-01T10:06:00.000Z';
  book.perform('resolve', 'review-wet', { id: 1, decision: 'watered', reviewer: '交班复核', reading: 3 });
  assert.equal(book.snapshot().orders[0].status, 'watered', '结论不重写实浇');
  const closed = book.perform('followup', 'followup-water', { id: 1 });
  assert.equal(closed.value.status, 'closed');
  assert.equal(closed.value.evaluations[0].record, 3);
  assert.equal(closed.value.evaluations[0].result, 'recovered');
});

test('晚传且不影响适用证据的读数仍保留收件记录', () => {
  const clock = { at: t0 };
  const book = openBook(':memory:', () => new Date(clock.at));
  book.perform('observe', 'seed-late', sample('ridge', {
    at: '2026-12-01T09:40:00.000Z', moisture: 12,
  }));
  clock.at = '2026-12-01T10:00:00.000Z';
  book.perform('observe', 'seed-current', sample('ridge', {
    at: '2026-12-01T09:50:00.000Z', moisture: 10,
  }));
  clock.at = '2026-12-01T10:01:00.000Z';
  const late = book.perform('observe', 'seed-older-wet', sample('ridge', {
    at: '2026-12-01T07:00:00.000Z', moisture: 52, note: '较早哨点晚传',
  }));
  assert.equal(late.value.review, null);
  const latest = book.snapshot().observations.at(-1);
  assert.equal(latest.at, '2026-12-01T07:00:00.000Z');
  assert.equal(latest.receivedAt, '2026-12-01T10:01:00.000Z');
  assert.equal(book.snapshot().reviews.length, 0);
  assert.equal(assessment(book.snapshot(), site('ridge'), book.now()).basis, 2);
});

test('暂缓一处争议只记录待核，水仍预留，恢复后原安排可继续办理', () => {
  const clock = { at: t0 };
  const book = openBook(':memory:', () => new Date(clock.at));
  book.perform('observe', 'hold-seed-a', sample('ridge'));
  const preview = plan(book.snapshot(), 'west', book.now());
  book.perform('issue', 'hold-issue-a', { station: 'west', stamp: preview.stamp, crew: '西坡班' });
  clock.at = '2026-12-01T10:04:00.000Z';
  book.perform('observe', 'hold-claim-a', sample('ridge', {
    at: '2026-12-01T10:01:00.000Z', moisture: 46, observer: '乙班',
  }));
  const held = book.perform('hold', 'hold-mark-a', { id: 1, review: 1 });
  assert.equal(held.value.held.review, 1);
  assert.equal(held.value.status, 'issued');
  const state = book.snapshot();
  assert.equal(balance(state, 'west').reserved, 117, '暂缓不清空预留');
  assert.throws(() => book.perform('deliver', 'hold-deliver-a', {
    id: 1, at: '2026-12-01T10:02:00.000Z', note: '实浇',
    delivery: [{ id: 'ridge', liters: 100 }],
  }), { code: 'held' });
  clock.at = '2026-12-01T10:06:00.000Z';
  const resumed = book.perform('resume', 'hold-resume-a', { id: 1 });
  assert.equal(resumed.value.held, null);
  assert.equal(resumed.value.resumedAt, '2026-12-01T10:06:00.000Z');
  const delivered = book.perform('deliver', 'hold-deliver-b', {
    id: 1, at: '2026-12-01T10:02:00.000Z', note: '实浇',
    delivery: [{ id: 'ridge', liters: 117 }],
  });
  assert.equal(delivered.value.status, 'watered');
  assert.throws(() => book.perform('hold', 'hold-mark-b', { id: 1, review: 1 }), { code: 'status' });
});
