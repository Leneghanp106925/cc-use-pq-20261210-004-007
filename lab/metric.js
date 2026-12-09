export function summarize(resources, lower, upper) {
  const ledger = {
    scripts: { response: 0, transfer: 0, requests: 0, paths: [] },
    api: { response: 0, transfer: 0, requests: 0, paths: [] },
  };
  for (const resource of resources) {
    if (resource.responseEnd <= lower || resource.responseEnd > upper) continue;
    const key = new URL(resource.name).pathname;
    const row = key.startsWith('/assets/') ? ledger.scripts : key.startsWith('/api/') ? ledger.api : null;
    if (!row) continue;
    row.response += resource.encodedBodySize;
    row.transfer += resource.transferSize;
    row.requests++;
    row.paths.push(key);
  }
  return ledger;
}

export function coverageEntries(entries, origin) {
  return entries.filter(row => row.url.startsWith(origin + '/assets/')).map(row => ({
    path: new URL(row.url).pathname,
    total: row.functions.length,
    called: row.functions.filter(fn => fn.ranges.some(range => range.count > 0)).length,
  })).sort((a, b) => a.path.localeCompare(b.path));
}

export function layoutScore(shifts) {
  let peak = 0;
  let first = -Infinity;
  let prior = -Infinity;
  let total = 0;
  for (const shift of shifts.filter(row => !row.hadRecentInput).sort((a, b) => a.startTime - b.startTime)) {
    if (shift.startTime - prior > 1000 || shift.startTime - first > 5000) {
      first = shift.startTime;
      total = 0;
    }
    total += shift.value;
    prior = shift.startTime;
    peak = Math.max(peak, total);
  }
  return peak;
}

export function compare(split, single) {
  const first = split.stages[0].scripts.response;
  const full = single.stages[0].scripts.response;
  return { split: first, single: full, saved: full - first, percent: full ? Math.round((1 - first / full) * 1000) / 10 : 0 };
}
