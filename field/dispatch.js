import { el, excluded, field, heading, list } from './ui.js';

function numbered(picks) {
  return picks.map((pick, index) => el('span', { 'data-pick': pick.id },
    (index + 1) + ' · ' + pick.name + ' · ' + pick.liters + ' 升 · 巡查 #' + pick.basis));
}

function stationTabs(stations, selected) {
  return el('nav', { 'aria-label': '选择水站' }, stations.map(row =>
    el('a', { href: '/?view=dispatch&station=' + row.id, 'aria-current': row.id === selected ? 'page' : null },
      row.name)));
}

export async function render({ read, write, query, report, refresh }) {
  const { stations, plots } = await read('layout');
  const base = stations.find(row => row.id === query.get('station')) ?? stations[0];
  const result = await read('plan', { station: base.id });
  const lookup = new Map([...stations, ...plots].map(item => [item.id, item.name]));
  const routes = result.route?.legs.map(row => row.path.map(site => lookup.get(site)).join(' → ') +
    ' · ' + row.minutes + ' 分钟') ?? [];
  const crew = el('input', { name: 'crew', required: true, maxlength: 28 });
  const confirm = el('button', { type: 'submit', disabled: !result.picks.length }, '签发补水派工');
  const proposal = el('form', { 'data-plan': result.revision, onsubmit: async event => {
    event.preventDefault();
    confirm.disabled = true;
    try {
      await write('issue', { station: base.id, stamp: result.stamp, crew: crew.value });
      refresh();
    } catch (error) {
      report(error.message, true);
      confirm.disabled = false;
    }
  } },
  el('h2', {}, '拟派工'),
  el('p', { 'data-budget': result.liters }, '配水 ' + result.liters + ' 升 · 往返 ' +
    (result.route?.minutes ?? 0) + ' 分钟'),
  field('班组名称', crew), confirm, el('a', { href: '/?view=ledger' }, '打开作业台账'));
  return [heading('补水派工', base.name + ' · 修订 ' + result.revision),
    stationTabs(stations, base.id),
    el('section', { class: 'card', 'aria-label': '站点水量' },
      el('p', { 'data-water': result.pool.available }, '可用 ' + result.pool.available +
        ' 升 · 已预留 ' + result.pool.reserved + ' 升 · 已浇 ' + result.pool.used + ' 升'),
      el('p', {}, '单趟容量 ' + result.pool.shift + ' 升')),
    el('div', { class: 'columns' }, proposal,
      el('div', { class: 'stack' },
        list('配水次序', numbered(result.picks), '当前无可服务样地。'),
        list('走行路段', routes, '暂无路线。'),
        list('本次未安排', result.excluded.map(row => el('span', { 'data-excluded': row.id },
          lookup.get(row.id) + ' · ' + excluded[row.reason])), '全部候选已安排。')))];
}
