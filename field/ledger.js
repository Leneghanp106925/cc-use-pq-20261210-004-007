import { button, el, field, formatTime, heading, statuses } from './ui.js';
import { timeline } from './timeline.js';

function reading(data) {
  const time = new Date(data + 'Z');
  return time.toISOString();
}

function process(job, now, submit) {
  const boxes = job.picks.map(pick => [pick, el('input', {
    name: pick.id, type: 'number', min: 0, max: pick.liters, value: pick.liters, required: true,
  })]);
  const timestamp = el('input', { name: 'at', type: 'datetime-local', step: '0.001', value: now.slice(0, 23), required: true });
  timestamp.addEventListener('input', () => timestamp.setCustomValidity(''));
  const note = el('input', { name: 'note', maxlength: 160, required: true });
  const deliver = el('button', { type: 'submit' }, '登记实浇量');
  const cancel = button('撤销派工', async () => {
    if (!note.reportValidity()) return;
    cancel.disabled = true;
    await submit('cancel', { id: job.id, note: note.value });
    cancel.disabled = false;
  }, 'secondary');
  return el('form', { onsubmit: async event => {
    event.preventDefault();
    deliver.disabled = true;
    try {
      await submit('deliver', { id: job.id, note: note.value, at: reading(timestamp.value),
        delivery: boxes.map(([pick, input]) => ({ id: pick.id, liters: Number(input.value) })) });
    } catch {
      timestamp.setCustomValidity('请输入有效的浇灌时间');
      timestamp.reportValidity();
    } finally {
      deliver.disabled = false;
    }
  } }, field('浇灌时间（UTC）', timestamp),
  boxes.map(([pick, input]) => field(pick.name + '实浇（升）', input)),
  field('办理说明', note), el('div', { class: 'line' }, deliver, cancel));
}

function workCard(job, now, submit, input = {}) {
  const headings = new Map(job.picks.map(pick => [pick.id, pick.name]));
  const held = job.held ? job.picks.find(row => row.id === job.held.plot) : null;
  const details = job.delivery?.map(item => el('li', { 'data-delivered': item.id },
    headings.get(item.id) + ' · 实浇 ' + item.liters + ' 升')) ??
    job.picks.map(item => el('li', {}, item.name + ' · 预留 ' + item.liters + ' 升'));
  const holding = input.hold === job.id ? el('section', { 'data-holding': job.id }, el('h3', {}, '暂缓这一处'),
    field('复核员', input.reviewer), field('说明', input.note),
    el('p', { class: 'muted' }, '暂缓只记录待核，水仍为原安排保留；复核后可恢复。'),
    el('div', { class: 'line' }, button('确认暂缓', () => {
      if (!input.reviewer.reportValidity()) return;
      void submit('hold', { id: job.id, review: input.review, by: input.reviewer.value, note: input.note.value });
    }, 'secondary'))) : null;
  return el('article', { class: 'card', 'data-order': job.id, 'data-order-status': job.status },
    el('h2', {}, '派工 #' + job.id + ' · ' + statuses[job.status]),
    el('p', {}, job.crew + ' · 签发 ' + formatTime(job.issuedAt) + ' UTC'),
    el('ul', {}, details),
    job.deliveryNote ? el('p', {}, job.deliveryNote) : null,
    job.cancelReason ? el('p', {}, '撤单原因：' + job.cancelReason) : null,
    holding,
    held ? el('section', { 'data-order-held': job.held.review, class: 'line' },
      el('p', {}, '这处读数待交班复核，原安排仍保留；复核后可继续出水。'),
      el('a', { href: '/?view=handover&review=' + job.held.review }, '查看交班复核'),
      el('a', { href: '/?view=dispatch&station=' + job.station }, '找到原安排'),
      button('恢复原安排', () => submit('resume', { id: job.id }), 'secondary')) : null,
    job.status === 'issued' ? process(job, now, submit) : null,
    job.status === 'watered' ? el('section', { class: 'line' },
      el('a', { href: '/?view=handover&plot=' + (job.delivery.find(row => row.liters > 0)?.id ?? '') }, '查看交班复核'),
      button('核对浇后复查', () => submit('followup', { id: job.id }))) : null,
    job.evaluations ? el('ul', {}, job.evaluations.map(row => el('li', { 'data-followup': row.id },
      headings.get(row.id) + ' · 巡查 #' + row.record + ' · ' +
      (row.result === 'recovered' ? '湿度恢复' : '仍干燥') + ' · 湿度 ' + row.moisture + '%'))) : null);
}

export async function render({ read, write, query, report, refresh }) {
  const status = query.get('status');
  const [{ orders, at }, { plots }] = await Promise.all([
    read('orders', status ? { status } : {}), read('layout'),
  ]);
  const selected = plots.find(row => row.id === query.get('plot')) ?? plots[0];
  const trail = await read('trace', { plot: selected.id });
  const hold = query.get('hold');
  let writing = false;
  const review = query.get('review');
  const reviewer = el('input', { name: 'reviewer', maxlength: 28, value: '交班复核', required: true });
  const note = el('input', { name: 'note', maxlength: 160, value: '交班复核中' });
  const input = { hold: hold ? Number(hold) : null, reviewer, note,
    review: review ? Number(review) : null };
  const submit = async (action, data) => {
    if (writing) return;
    writing = true;
    try {
      await write(action, data);
      refresh();
      return;
    } catch (error) {
      report(error.message, true);
    } finally {
      writing = false;
    }
  };
  return [heading('作业台账', '出水记录保留逐样地实浇量。复查必须发生在浇灌后。'),
    el('nav', { 'aria-label': '派工状态' }, el('a', { href: '/?view=ledger' }, '全部'),
      Object.entries(statuses).map(([key, title]) =>
        el('a', { href: '/?view=ledger&status=' + key, 'aria-current': status === key ? 'page' : null }, title))),
    timeline(plots, query, trail),
    el('section', { class: 'stack' }, orders.length ?
      orders.map(job => workCard(job, at, submit, input)) : el('p', {}, '没有符合条件的派工。'))];
}
