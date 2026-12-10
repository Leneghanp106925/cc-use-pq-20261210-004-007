import { button, el, field, formatTime, heading, select } from './ui.js';
import { discard, drafts, enqueue, flush } from './outbox.js';

const cached = 'hill-plot-options';
const number = (name, value, min, max) =>
  el('input', { name, value, type: 'number', min, max, required: true });

function rawDate(value) {
  const time = new Date(value + 'Z');
  if (Number.isNaN(time.valueOf())) throw new Error('巡查时间无效');
  return time.toISOString();
}

async function directory(read) {
  try {
    const current = await read('overview');
    const copy = current.plots.map(({ id, name, planted }) => ({ id, name, planted }));
    localStorage.setItem(cached, JSON.stringify(copy));
    return { plots: copy, time: current.at };
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    const stored = localStorage.getItem(cached);
    if (!stored) throw error;
    return { plots: JSON.parse(stored), time: new Date().toISOString() };
  }
}

export async function render({ read, write, report, query, current }) {
  const { plots, time } = await directory(read);
  const pending = el('section', { class: 'card', 'data-outbox': '0' });
  let syncing = false;
  const update = () => {
    if (!current()) return;
    const rows = drafts(localStorage);
    pending.dataset.outbox = String(rows.length);
    pending.replaceChildren(el('h2', {}, '本机待传记录'), el('p', {}, rows.length + ' 条'),
      button('补传记录', sync, 'secondary'), rows.length ? el('ul', {}, rows.map(row =>
        el('li', { 'data-local': row.id }, (plots.find(item => item.id === row.data.plot)?.name ?? '未识别样地') +
          ' · ' + formatTime(row.data.at) + ' · ' + (row.error ?? '待确认'),
        row.error ? el('div', { class: 'line' }, button('移除失败草稿', () => {
          discard(localStorage, row.id);
          update();
        }, 'secondary')) : null))) : null);
  };
  async function sync() {
    if (syncing) return;
    syncing = true;
    try {
      const result = await flush(localStorage, write);
      update();
      report(result.waiting ? '本机草稿已保留，恢复连接后可补传' : '已确认上传 ' + result.sent +
        ' 条' + (result.reviews.length ? '，' + result.reviews.length + ' 处读数待交班复核' : ''), result.waiting);
    } catch (error) {
      report(error.message, true);
    } finally {
      syncing = false;
    }
  }
  const plot = select('plot', plots.map(row => [row.id, row.name]), query.get('plot') ?? plots[0].id);
  const sampled = number('sampled', 10, 1, plots.find(row => row.id === plot.value)?.planted ?? 100);
  plot.addEventListener('change', () => { sampled.max = String(plots.find(row => row.id === plot.value).planted); });
  const form = el('form', { onsubmit: async event => {
    event.preventDefault();
    const data = new FormData(form);
    try {
      enqueue(localStorage, 'patrol-' + crypto.randomUUID(), {
        plot: data.get('plot'), at: rawDate(data.get('at')), sampled: Number(data.get('sampled')),
        alive: Number(data.get('alive')), moisture: Number(data.get('moisture')),
        symptoms: Number(data.get('symptoms')), observer: data.get('observer'), note: data.get('note'),
      });
      update();
      await sync();
    } catch (error) {
      report(error.message, true);
    }
  } }, el('h2', {}, '新增巡查'),
  field('样地', plot),
  field('巡查时间（UTC）', el('input', { name: 'at', type: 'datetime-local', value: time.slice(0, 16), required: true })),
  el('div', { class: 'pair' }, field('观察株数', sampled), field('存活株数', number('alive', 8, 0, 100))),
  el('div', { class: 'pair' }, field('湿度（%）', number('moisture', 20, 0, 100)),
    field('病斑株数', number('symptoms', 0, 0, 100))),
  field('巡查员', el('input', { name: 'observer', maxlength: 28, required: true })),
  field('现场备注', el('input', { name: 'note', maxlength: 160, required: true })),
  el('button', { type: 'submit' }, '保存巡查'));
  update();
  return [heading('巡查记录', '已打开的工作区可以先把记录保存在本机。'),
    el('div', { class: 'columns' }, form, pending)];
}
