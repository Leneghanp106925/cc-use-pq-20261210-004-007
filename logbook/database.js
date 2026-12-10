import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { need, observe } from '../survey/records.js';
import { resolve as settle } from '../survey/reviews.js';
import { issue, deliver, cancel, followup } from '../water/orders.js';
import { hold, resume } from '../water/hold.js';
import { plot, station, stations } from '../land/plots.js';
import { balance } from '../water/stock.js';

const commands = { observe, issue, deliver, cancel, followup, resolve: settle, hold, resume };
const initial = { revision: 0, observations: [], orders: [], reviews: [] };
const schema = `
CREATE TABLE IF NOT EXISTS state (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  value TEXT NOT NULL CHECK(json_valid(value))
) STRICT;
CREATE TABLE IF NOT EXISTS operation (
  request TEXT PRIMARY KEY,
  seal TEXT NOT NULL,
  result TEXT NOT NULL CHECK(json_valid(result))
) STRICT;
`;

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

function signature(action, raw) {
  return createHash('sha256').update(JSON.stringify(canonical({ action, raw }))).digest('hex');
}

function orderIntegrity(job, records) {
  const depot = station(job.station);
  const pick = Array.isArray(job.picks) && job.picks.length && new Set(job.picks.map(row => row.id)).size === job.picks.length
    && job.picks.every(row => plot(row.id) && records[row.basis - 1]?.plot === row.id &&
      Number.isSafeInteger(row.liters) && row.liters > 0);
  need(depot && pick && job.picks.reduce((n, item) => n + item.liters, 0) <= depot.shift,
    'storage', '派工依据或预留水量无法核验', 500);
  if (job.held) {
    need(job.status === 'issued' && Number.isSafeInteger(job.held.review) && plot(job.held.plot) &&
      job.picks.some(row => row.id === job.held.plot) && typeof job.held.at === 'string',
    'storage', '暂缓记录无法核验', 500);
  }
  const worked = job.status === 'watered' || job.status === 'closed';
  if (worked) {
    need(Array.isArray(job.delivery) && job.delivery.length === job.picks.length &&
      job.delivery.some(row => row.liters > 0) &&
      job.delivery.every((row, index) => row.id === job.picks[index].id &&
        Number.isSafeInteger(row.liters) && row.liters >= 0 && row.liters <= job.picks[index].liters) &&
      typeof job.wateredAt === 'string' && job.wateredAt >= job.issuedAt,
    'storage', '实浇明细与原派工不一致', 500);
  } else {
    need(job.delivery === null, 'storage', '未出水的派工含有实浇明细', 500);
  }
  if (job.status === 'closed') {
    const decisions = job.delivery.filter(row => row.liters > 0);
    need(Array.isArray(job.evaluations) && job.evaluations.length === decisions.length &&
      job.evaluations.every((row, index) => {
        const evidence = records[row.record - 1];
        return evidence?.plot === decisions[index].id && row.id === evidence.plot &&
          evidence.at >= job.wateredAt && evidence.moisture === row.moisture &&
          row.result === (evidence.moisture > 28 ? 'recovered' : 'still-dry');
      }),
    'storage', '浇后复查与原巡查不一致', 500);
  }
}

function reviewIntegrity(review, records, orders) {
  need(review && Number.isSafeInteger(review.id) && plot(review.plot) &&
    Array.isArray(review.readings) && review.readings.length >= 2 &&
    review.readings.every(id => records[id - 1]?.plot === review.plot) &&
    review.readings.includes(review.basis) &&
    ['pending', 'resolved'].includes(review.status),
  'storage', '复核争议的依据无法核验', 500);
  if (review.status === 'resolved') {
    const chosen = records[review.reading - 1];
    need(review.readings.includes(review.reading) && chosen?.plot === review.plot &&
      review.decision === (chosen.moisture > 28 ? 'watered' : 'dry') &&
      typeof review.resolvedAt === 'string', 'storage', '复核结论与采用的读数不一致', 500);
    if (review.orderId !== null) {
      need(orders[review.orderId - 1], 'storage', '复核结论影响了不存在的派工', 500);
    }
  }
}

function health(state) {
  need(Number.isSafeInteger(state.revision) &&
    Array.isArray(state.observations) && Array.isArray(state.orders) && Array.isArray(state.reviews) &&
    state.observations.every((row, index) => row.id === index + 1 && plot(row.plot)) &&
    state.orders.every((row, index) => row.id === index + 1 &&
      ['issued', 'watered', 'cancelled', 'closed'].includes(row.status)),
  'storage', '巡查账册的编号或状态无法核验', 500);
  for (const job of state.orders) orderIntegrity(job, state.observations);
  for (const [index, review] of state.reviews.entries()) {
    need(review.id === index + 1, 'storage', '复核编号无法核验', 500);
    reviewIntegrity(review, state.observations, state.orders);
  }
  const orders = new Map(state.orders.map(row => [row.id, row]));
  for (const review of state.reviews.filter(row => row.status === 'pending')) {
    const job = review.orderId ? orders.get(review.orderId) : null;
    need(!job || ['issued', 'watered', 'closed'].includes(job.status),
    'storage', '待核争议对应的派工状态不一致', 500);
  }
  for (const depot of stations) {
    need(balance(state, depot.id).available >= 0, 'storage', '水站库存无法核验', 500);
  }
  return state;
}

export function openBook(filename, clock = () => new Date()) {
  if (filename !== ':memory:') mkdirSync(dirname(resolve(filename)), { recursive: true });
  const db = new DatabaseSync(filename);
  try {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    need([0, 1, 2].includes(version), 'storage', '巡查账册版本不受支持', 500);
    db.exec('BEGIN IMMEDIATE;' + schema);
    db.prepare('INSERT OR IGNORE INTO state(singleton,value) VALUES (1,?)').run(JSON.stringify(initial));
    if (version < 2) {
      const stored = JSON.parse(db.prepare('SELECT value FROM state WHERE singleton=1').get()?.value ?? 'null');
      if (stored && !Array.isArray(stored.reviews)) {
        stored.reviews = [];
        db.prepare('UPDATE state SET value=? WHERE singleton=1').run(JSON.stringify(stored));
      }
      db.exec('PRAGMA user_version=2');
    }
    db.exec('COMMIT');
    need(db.prepare('PRAGMA quick_check').get().quick_check === 'ok', 'storage', '巡查账册完整性核验失败', 500);
    health(JSON.parse(db.prepare('SELECT value FROM state WHERE singleton=1').get().value));
  } catch (error) {
    db.close();
    throw error;
  }
  const read = db.prepare('SELECT value FROM state WHERE singleton=1');
  const store = db.prepare('UPDATE state SET value=? WHERE singleton=1');
  const lookup = db.prepare('SELECT seal,result FROM operation WHERE request=?');
  const save = db.prepare('INSERT INTO operation(request,seal,result) VALUES (?,?,?)');
  const snapshot = () => JSON.parse(read.get().value);
  const now = () => clock().toISOString();

  function perform(action, request, raw) {
    need(Object.hasOwn(commands, action), 'action', '操作不存在', 404);
    need(typeof request === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(request),
      'request', '办理号不合法');
    need(raw && typeof raw === 'object' && !Array.isArray(raw), 'input', '办理内容应为对象');
    const key = signature(action, raw);
    db.exec('BEGIN IMMEDIATE');
    try {
      const previous = lookup.get(request);
      if (previous) {
        need(previous.seal === key, 'request', '办理号已经用于其他工作', 409);
        db.exec('COMMIT');
        return { ...JSON.parse(previous.result), replayed: true };
      }
      const state = snapshot();
      const value = commands[action](state, raw, now());
      state.revision++;
      health(state);
      const result = { revision: state.revision, value, replayed: false };
      store.run(JSON.stringify(state));
      save.run(request, key, JSON.stringify(result));
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return { snapshot, now, perform, close: () => db.close() };
}
