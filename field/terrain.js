import { el, field, formatTime, heading, risks, select } from './ui.js';
import { paintMap, paintTrend } from './graphics.js';

function evidence(records) {
  return el('div', { class: 'table-scroll' }, el('table', {},
    el('thead', {}, el('tr', {}, ['巡查号', '现场时间 UTC', '湿度', '存活率', '延迟'].map(name =>
      el('th', { scope: 'col' }, name)))),
    el('tbody', {}, records.map(row => el('tr', { 'data-reading': row.id },
      [row.id, formatTime(row.at), row.moisture + '%', row.survival + '%', row.lagMinutes + ' 分钟']
        .map(value => el('td', {}, value)))))));
}

export async function render({ read, query, current, report }) {
  const [layout, overview] = await Promise.all([read('layout'), read('overview')]);
  const initial = layout.plots.find(item => item.id === query.get('plot')) ?? layout.plots[0];
  const site = select('plot', layout.plots.map(item => [item.id, item.name]), initial.id);
  const count = select('limit', [['10', '最近 10 次'], ['30', '最近 30 次'], ['60', '最近 60 次']], '30');
  const legend = el('input', { type: 'checkbox', checked: true });
  const map = el('canvas', { class: 'chart', width: 840, height: 380, 'aria-label': '样地与水站路线图' });
  const trend = el('canvas', { class: 'chart', width: 630, height: 215, 'aria-label': '湿度与成活趋势图' });
  const table = el('div', { 'data-series': '' });
  const status = el('p', { class: 'muted' });
  let generation = 0;
  function draw() {
    paintMap(map, layout, overview, site.value, legend.checked);
    const selected = overview.plots.find(row => row.id === site.value);
    status.textContent = selected.name + ' · ' + risks[selected.risk.code];
  }
  const update = async () => {
    const request = ++generation;
    const plot = site.value;
    draw();
    table.dataset.series = '';
    table.replaceChildren(el('p', {}, '读取巡查序列…'));
    paintTrend(trend, []);
    try {
      const series = await read('trend', { plot, limit: count.value });
      if (!current() || request !== generation) return;
      paintTrend(trend, series.records);
      table.replaceChildren(series.records.length ? evidence(series.records) : el('p', {}, '没有巡查记录。'));
      table.dataset.series = plot;
      table.dataset.count = String(series.records.length);
      performance.mark('trend:painted');
    } catch (error) {
      if (request === generation && error.name !== 'AbortError') report(error.message, true);
    }
  };
  site.addEventListener('change', () => void update());
  count.addEventListener('change', () => void update());
  legend.addEventListener('change', draw);
  await update();
  return [heading('地形与趋势', '虚线表示超出推车坡度限制的路段。'),
    el('div', { class: 'columns' },
      el('section', { class: 'card' }, field('查看样地', site), field('显示中文地名', legend), map, status),
      el('section', { class: 'card' }, field('巡查范围', count), trend,
        el('p', {}, '蓝线为湿度，绿线为成活率，巡查中断超过三天时保留断点。'), table))];
}
