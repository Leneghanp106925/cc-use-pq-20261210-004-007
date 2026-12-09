import { station } from '../land/plots.js';
import { need } from '../survey/records.js';

export function balance(state, id) {
  const depot = station(id);
  need(depot, 'station', '未登记的水站', 404);
  const jobs = state.orders.filter(row => row.station === id);
  const reserved = jobs.filter(row => row.status === 'issued')
    .reduce((sum, job) => sum + job.picks.reduce((liters, pick) => liters + pick.liters, 0), 0);
  const used = jobs.reduce((sum, job) => sum + (job.delivery ?? [])
    .reduce((liters, row) => liters + row.liters, 0), 0);
  return { capacity: depot.capacity, shift: depot.shift, reserved, used, available: depot.capacity - used - reserved };
}

export function activePlots(state) {
  return new Set(state.orders.flatMap(job => {
    if (job.status === 'issued') return job.picks.map(pick => pick.id);
    if (job.status === 'watered') return job.delivery.filter(row => row.liters > 0).map(row => row.id);
    return [];
  }));
}

export function resources(state, id) {
  const pool = balance(state, id);
  return { ...pool, budget: Math.min(pool.shift, pool.available) };
}
