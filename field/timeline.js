import { el, field, formatTime, select } from './ui.js';

function eventRow(row) {
  return el('tr', { 'data-event': row.kind },
    el('td', {}, row.name + ' #' + row.number),
    el('td', {}, formatTime(row.at)),
    el('td', {}, row.liters !== undefined ? row.liters + ' 升' :
      row.moisture !== undefined ? row.moisture + '%' : '—'),
    el('td', {}, row.basis ? '巡查 #' + row.basis : row.note ?? '—'));
}

export function timeline(plots, query, trail) {
  const first = plots.find(row => row.id === query.get('plot')) ?? plots[0];
  const nav = select('site', plots.map(row => [row.id, row.name]), first.id);
  const form = el('form', { onsubmit: event => {
    event.preventDefault();
    const link = el('a', { href: '/?view=ledger&plot=' + encodeURIComponent(nav.value) });
    form.append(link);
    link.click();
  } }, field('追溯样地', nav), el('button', { type: 'submit' }, '查看现场记录'));
  const section = el('section', { class: 'card' },
    el('div', { class: 'line' }, el('h2', {}, trail.name + ' · 事件轨迹'),
      el('a', { href: '/api/trace.csv?plot=' + trail.plot, download: trail.plot + '-patrol.csv' }, '下载轨迹 CSV')),
    trail.events.length ? el('div', { class: 'table-scroll' }, el('table', {},
      el('thead', {}, el('tr', {}, ['事件', '现场时间 UTC', '读数', '依据或说明'].map(title =>
        el('th', { scope: 'col' }, title)))),
      el('tbody', {}, trail.events.toReversed().slice(0, 30).map(eventRow)))) :
      el('p', {}, '该样地暂无作业或巡查。'),
    trail.events.length > 30 ? el('p', { class: 'muted' }, '近 30 条事件，完整清单可下载。') : null);
  return el('div', { class: 'columns' }, form, section);
}
