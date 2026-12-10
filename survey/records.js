import { plot } from '../land/plots.js';
import { audit } from './reviews.js';

export class Problem extends Error {
  constructor(code, message, status = 400, details) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function need(ok, code, message, status, details) {
  if (!ok) throw new Problem(code, message, status, details);
}

export function integer(value, min, max, label) {
  need(Number.isSafeInteger(value) && value >= min && value <= max, 'number', label + '超出范围');
  return value;
}

export function label(value, max, name) {
  need(typeof value === 'string' && value.trim() && value.length <= max &&
    !/[\u0000-\u001f\u007f]/u.test(value), 'text', name + '不能为空或包含控制字符');
  return value.trim().normalize('NFC');
}

export function instant(value, labelName) {
  const iso = typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value);
  const millis = iso ? Date.parse(value) : NaN;
  need(Number.isFinite(millis) && new Date(millis).toISOString() === value, 'time', labelName + '时间不合法');
  return millis;
}

export function ordinal(a, b) {
  return a.at.localeCompare(b.at) || a.id - b.id;
}

export function observe(state, raw, receivedAt) {
  const site = plot(raw.plot);
  need(site, 'plot', '未登记的样地', 404);
  const at = instant(raw.at, '巡查');
  const received = instant(receivedAt, '接收');
  need(at <= received + 120000, 'time', '巡查时间超前过多');
  const id = state.observations.length + 1;
  const row = {
    id, plot: site.id, at: raw.at, receivedAt,
    sampled: integer(raw.sampled, 1, site.planted, '观察株数'),
    alive: integer(raw.alive, 0, raw.sampled, '存活株数'),
    moisture: integer(raw.moisture, 0, 100, '土壤湿度'),
    symptoms: integer(raw.symptoms, 0, raw.alive, '病斑株数'),
    observer: label(raw.observer, 28, '巡查员'),
    note: label(raw.note, 160, '巡查备注'),
  };
  state.observations.push(row);
  const review = audit(state, row, received);
  const latest = history(state, site.id).at(-1);
  return { record: row, latest: latest.id === row.id, review: review?.id ?? null };
}

export function history(state, site) {
  need(plot(site), 'plot', '未登记的样地', 404);
  return state.observations.filter(row => row.plot === site).sort(ordinal);
}

export function trend(state, site, limit) {
  const rows = history(state, site);
  const recent = rows.slice(-limit);
  return {
    plot: site,
    total: rows.length,
    records: recent.map(record => ({ ...record,
      survival: Math.round(record.alive * 1000 / record.sampled) / 10,
      lagMinutes: Math.max(0, Math.round((Date.parse(record.receivedAt) - Date.parse(record.at)) / 60000)),
    })),
  };
}
