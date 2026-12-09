import { createHash } from 'node:crypto';
import { plots, station } from '../land/plots.js';
import { insertion } from '../land/routes.js';
import { assessment, priority } from '../survey/risk.js';
import { need } from '../survey/records.js';
import { activePlots, resources } from './stock.js';

export function plan(state, id, at) {
  const base = station(id);
  need(base, 'station', '未登记的水站', 404);
  const pool = resources(state, id);
  let remaining = pool.budget;
  const active = activePlots(state);
  const candidates = plots.map(site => ({ id: site.id, name: site.name, risk: assessment(state, site, at) }));
  const eligibles = candidates.filter(item => item.risk.liters && !active.has(item.id)).sort(priority);
  const excluded = candidates.filter(item => !item.risk.liters || active.has(item.id)).map(item =>
    ({ id: item.id, reason: active.has(item.id) ? 'active' : item.risk.code, basis: item.risk.basis }));
  const included = new Map();
  let stops = [];
  let route = null;
  for (const site of eligibles) {
    if (remaining < site.risk.liters) {
      excluded.push({ id: site.id, reason: 'budget', basis: site.risk.basis });
      continue;
    }
    const next = insertion(id, stops, site.id);
    if (!next) {
      excluded.push({ id: site.id, reason: 'route', basis: site.risk.basis });
      continue;
    }
    remaining -= site.risk.liters;
    stops = next.stops;
    route = next.route;
    included.set(site.id, { id: site.id, name: site.name, basis: site.risk.basis, liters: site.risk.liters });
  }
  const picks = stops.map(site => included.get(site));
  const basis = { station: id, revision: state.revision, picks, route, excluded, pool };
  const stamp = createHash('sha256').update(JSON.stringify(basis)).digest('hex');
  return { ...basis, stamp, liters: pool.budget - remaining };
}
