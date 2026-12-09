import { plots } from '../land/plots.js';
import { history } from './records.js';

const maxAge = 3 * 24 * 3600000;

export function assessment(state, site, at) {
  const last = history(state, site.id).at(-1);
  if (!last) return { code: 'unseen', liters: 0, basis: null };
  const age = Date.parse(at) - Date.parse(last.at);
  if (age > maxAge) return { code: 'stale', liters: 0, basis: last.id };
  if (last.symptoms * 5 >= last.alive && last.symptoms) {
    return { code: 'review', liters: 0, basis: last.id };
  }
  if (last.alive === 0) return { code: 'replacement', liters: 0, basis: last.id };
  if (last.moisture > 28) return { code: 'normal', liters: 0, basis: last.id };
  const rate = last.moisture < 15 ? 3 : 2;
  const living = Math.ceil(site.planted * last.alive / last.sampled);
  return {
    code: rate === 3 ? 'urgent' : 'dry',
    liters: Math.min(rate * living, 180),
    basis: last.id,
    moisture: last.moisture,
  };
}

export function priority(a, b) {
  return (a.risk.code === 'urgent' ? 0 : 1) - (b.risk.code === 'urgent' ? 0 : 1) ||
    a.risk.moisture - b.risk.moisture || a.id.localeCompare(b.id);
}

export function overview(state, at) {
  return plots.map(site => ({
    ...site,
    risk: assessment(state, site, at),
    latest: history(state, site.id).at(-1) ?? null,
  }));
}
