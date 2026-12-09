import { segments, station, plot } from './plots.js';

export const cart = Object.freeze({ grade: 38, tourMinutes: 90 });
export const foot = Object.freeze({ grade: 100, tourMinutes: 130 });

export function shortest(origin, destination, { grade = cart.grade, blocked = [] } = {}) {
  const excluded = new Set(blocked);
  const nodes = new Set(segments.flatMap(([a, b]) => [a, b]));
  if (!nodes.has(origin) || !nodes.has(destination)) return null;
  const minutes = new Map([[origin, 0]]);
  const previous = new Map();
  while (nodes.size) {
    const at = [...nodes].filter(name => minutes.has(name))
      .sort((a, b) => minutes.get(a) - minutes.get(b) || a.localeCompare(b))[0];
    if (at === undefined) return null;
    if (at === destination) {
      const path = [at];
      while (previous.has(path.at(-1))) path.push(previous.get(path.at(-1)));
      return { minutes: minutes.get(at), path: path.reverse() };
    }
    nodes.delete(at);
    for (const [a, b, cost, slope] of segments) {
      const other = a === at ? b : b === at ? a : undefined;
      const key = [a, b].sort().join(':');
      if (!nodes.has(other) || slope > grade || excluded.has(key)) continue;
      const sum = minutes.get(at) + cost;
      if (sum < (minutes.get(other) ?? Infinity)) {
        minutes.set(other, sum);
        previous.set(other, at);
      }
    }
  }
  return null;
}

export function dispatchRoute(base, stops, limits = cart) {
  if (!station(base) || !stops.length || stops.some(site => !plot(site))) return null;
  if (new Set(stops).size !== stops.length) return null;
  const legs = [];
  const sites = [base, ...stops, base];
  for (const [i, site] of sites.slice(1).entries()) {
    const leg = shortest(sites[i], site, limits);
    if (!leg) return null;
    legs.push({ from: sites[i], to: site, ...leg });
  }
  const minutes = legs.reduce((sum, leg) => sum + leg.minutes, 0);
  return { minutes, legs, feasible: minutes <= limits.tourMinutes };
}

export function insertion(base, current, id) {
  return Array.from({ length: current.length + 1 }, (_, index) => {
    const stops = [...current.slice(0, index), id, ...current.slice(index)];
    return { stops, route: dispatchRoute(base, stops) };
  }).filter(candidate => candidate.route?.feasible)
    .sort((a, b) => a.route.minutes - b.route.minutes || a.stops.join(',').localeCompare(b.stops.join(',')))[0];
}
