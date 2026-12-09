import { plot } from '../land/plots.js';
import { history, instant, integer, label, need } from '../survey/records.js';
import { plan } from './planning.js';

function order(state, id) {
  integer(id, 1, Number.MAX_SAFE_INTEGER, '派工编号');
  const found = state.orders.find(row => row.id === id);
  need(found, 'order', '未找到该派工', 404);
  return found;
}

export function issue(state, raw, at) {
  const candidate = plan(state, raw.station, at);
  need(candidate.stamp === raw.stamp, 'stale', '巡查或水量已变化，请重新核对', 409);
  need(candidate.picks.length, 'empty', '当前没有可派工样地', 422);
  const value = {
    id: state.orders.length + 1,
    status: 'issued',
    station: raw.station,
    issuedAt: at,
    crew: label(raw.crew, 28, '班组'),
    picks: candidate.picks,
    route: candidate.route,
    delivery: null,
    closedAt: null,
  };
  state.orders.push(value);
  return value;
}

export function deliver(state, raw, at) {
  const job = order(state, raw.id);
  need(job.status === 'issued', 'status', '派工已办理出水或已撤单', 409);
  need(Array.isArray(raw.delivery) && raw.delivery.length === job.picks.length,
    'delivery', '须逐个填写派工样地的实浇量');
  const keys = new Set(raw.delivery.map(item => item?.id));
  need(keys.size === raw.delivery.length && job.picks.every(row => keys.has(row.id)),
    'delivery', '实浇样地应与派工相同且不得重复');
  const clock = instant(raw.at, '浇灌');
  need(clock >= Date.parse(job.issuedAt) && clock <= Date.parse(at), 'time', '浇灌须发生在签发后、提交前');
  const rows = job.picks.map(row => {
    const { liters } = raw.delivery.find(item => item.id === row.id);
    return { id: row.id, liters: integer(liters, 0, row.liters, '实浇量') };
  });
  need(rows.some(row => row.liters), 'delivery', '未实际出水时请撤单');
  job.status = 'watered';
  job.wateredAt = raw.at;
  job.delivery = rows;
  job.deliveryNote = label(raw.note, 160, '浇灌说明');
  return job;
}

export function cancel(state, raw, at) {
  const job = order(state, raw.id);
  need(job.status === 'issued', 'status', '只有待出水派工可以撤销', 409);
  job.status = 'cancelled';
  job.closedAt = at;
  job.cancelReason = label(raw.note, 160, '撤单原因');
  return job;
}

export function followup(state, raw, at) {
  const job = order(state, raw.id);
  need(job.status === 'watered', 'status', '目前无需登记该派工的复查', 409);
  const required = job.delivery.filter(row => row.liters > 0);
  const evaluations = required.map(row => {
    const latest = history(state, row.id).at(-1);
    need(latest && latest.at > job.wateredAt, 'followup', '仍缺少浇灌后的样地巡查', 422, { plot: row.id });
    return { id: row.id, record: latest.id, moisture: latest.moisture,
      result: latest.moisture > 28 ? 'recovered' : 'still-dry' };
  });
  job.status = 'closed';
  job.closedAt = at;
  job.evaluations = evaluations;
  return job;
}

export function orders(state, selected) {
  if (selected) return state.orders.filter(row => row.status === selected).toReversed();
  return state.orders.toReversed();
}
