import { el, fetchJSON, formatTime, heading, risks } from './ui.js';

const loaders = {
  record: () => import('./record.js'),
  dispatch: () => import('./dispatch.js'),
  ledger: () => import('./ledger.js'),
  terrain: () => import('./terrain.js'),
  handover: () => import('./handover.js'),
};
const workspace = document.querySelector('#workspace');
const notice = document.querySelector('#notice');
let active;
const inFlight = new Map();

async function write(action, data, known) {
  if (known) return fetchJSON('write/' + action, {}, { data, request: known });
  const seal = JSON.stringify([action, data]);
  const request = inFlight.get(seal) ?? 'field-' + crypto.randomUUID();
  inFlight.set(seal, request);
  if (inFlight.size > 50) inFlight.delete(inFlight.keys().next().value);
  try {
    const result = await fetchJSON('write/' + action, {}, { data, request });
    inFlight.delete(seal);
    return result;
  } catch (error) {
    if (error.status >= 400 && error.status < 500) inFlight.delete(seal);
    throw error;
  }
}

async function home(read) {
  const result = await read('overview');
  return [heading('巡查概况', '数据时点 ' + formatTime(result.at) + ' UTC'),
    el('section', { class: 'grid', 'data-revision': result.revision },
      result.plots.map(site => el('article', { class: 'card', 'data-plot': site.id, 'data-risk': site.risk.code },
        el('h2', {}, site.name), el('p', {}, site.zone + ' · ' + site.species + ' · ' + site.planted + ' 株'),
        el('p', {}, risks[site.risk.code] + (site.latest ? ' · 湿度 ' + site.latest.moisture + '%' : '')),
        el('a', { href: '/?view=record&plot=' + site.id }, '记录' + site.name)))),
    el('section', { class: 'grid', 'aria-label': '水站余量' },
      result.stations.map(site => el('article', { class: 'card', 'data-station': site.id },
        el('h2', {}, site.name), el('p', {}, '可用 ' + site.pool.available + ' 升 · 已留 ' + site.pool.reserved + ' 升'),
        el('a', { href: '/?view=dispatch&station=' + site.id }, '查看' + site.name)))),
    el('section', { class: 'card', 'data-handover': result.handover.pending },
      el('h2', {}, '交班待办'),
      el('p', {}, result.handover.pending ? result.handover.pending + ' 处读数待核，需复核员给出结论。' : '暂无待核争议。'),
      el('a', { href: '/?view=handover' }, '进入交班入口'))];
}

async function render() {
  active?.abort();
  const controller = active = new AbortController();
  const current = () => active === controller;
  const query = new URL(location.href).searchParams;
  const view = Object.hasOwn(loaders, query.get('view')) ? query.get('view') : 'home';
  const read = (path, params) => fetchJSON(path, params, { signal: controller.signal });
  const report = (message, failure = false) => {
    if (!current()) return;
    notice.textContent = message;
    notice.classList.toggle('warning', failure);
  };
  const refresh = () => { if (current()) void render(); };
  workspace.replaceChildren();
  workspace.removeAttribute('data-view');
  workspace.setAttribute('aria-busy', 'true');
  report('');
  for (const link of document.querySelectorAll('[data-nav]')) {
    if (link.dataset.nav === view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  try {
    const result = view === 'home' ? await home(read) :
      await (await loaders[view]()).render({ read, write, query, current, report, refresh });
    if (!current()) return;
    workspace.replaceChildren(...result);
    workspace.dataset.view = view;
    performance.mark(view + ':ready');
  } catch (error) {
    if (current()) workspace.replaceChildren(heading('工作区暂未载入', error.message),
      el('a', { href: location.href }, '重新打开'));
  } finally {
    if (current()) workspace.setAttribute('aria-busy', 'false');
  }
}

document.addEventListener('click', event => {
  const link = event.target.closest('a[href]');
  if (!link || link.origin !== location.origin || link.target || link.hasAttribute('download') || event.button !== 0 ||
      event.defaultPrevented || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
  event.preventDefault();
  history.pushState(null, '', link.href);
  void render();
});
addEventListener('popstate', () => void render());
void render();
