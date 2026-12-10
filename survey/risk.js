import { plots } from '../land/plots.js';
import { applicable, orderFor, pendingFor } from './reviews.js';

const maxAge = 3 * 24 * 3600000;

export function assessment(state, site, at) {
  const rows = applicable(state, site.id);
  const last = rows.at(-1);
  const job = orderFor(state, site.id);
  const pick = job?.picks.find(row => row.id === site.id);
  const basis = pick ? state.observations[pick.basis - 1] : null;
  const pending = pendingFor(state, site.id);
  const source = job?.status === 'issued' && basis?.plot === site.id ? basis : last;
  // An unresolved claim against the dispatch basis blocks further water, but a
  // plot that already received water is decided by what actually happened.
  const blocked = pending && job?.status !== 'watered';
  if (!source) return blocked ? { code: 'disputed', liters: 0, basis: null, review: pending.id } :
    { code: 'unseen', liters: 0, basis: null };
  const result = classify(site, source, at);
  return blocked ? { ...result, code: 'disputed', liters: 0, review: pending.id } : result;
}

function classify(site, last, at) {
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
  return plots.map(site => {
    const latest = applicable(state, site.id).at(-1) ?? null;
    return {
      ...site,
      risk: assessment(state, site, at),
      review: pendingFor(state, site.id)?.id ?? null,
      latest,
    };
  });
}
