import { button, el, field, formatTime, heading } from './ui.js';

const stageNames = { patrol: '巡查', 'before-issue': '派工前', operation: '本次作业',
  'after-water': '实浇后', 'after-cancel': '撤单后' };
const kinds = { observation: '现场巡查', issue: '签发预留', delivery: '实浇', cancel: '撤销',
  followup: '浇后复查', review: '交班复核' };

function readingRow(row) {
  return el('li', { 'data-claim': row.id },
    '巡查 #' + row.id + ' · ' + row.observer + ' · 湿度 ' + row.moisture + '%',
    el('span', { class: 'muted' }, ' 现场 ' + formatTime(row.at) + ' · 收件 ' + formatTime(row.receivedAt)),
    row.basis ? el('strong', { 'data-basis': row.id }, ' 原派工依据') : null);
}

function beforeRow(row) {
  return el('li', { 'data-before': row.kind },
    kinds[row.kind] + ' #' + row.number + ' · ' + formatTime(row.at) +
    (row.liters !== undefined ? ' · ' + row.liters + ' 升' : '') +
    (row.moisture !== undefined ? ' · 湿度 ' + row.moisture + '%' : ''));
}

function reviewCard(item, submit, focused = false) {
  const status = item.status;
  const readings = el('ul', {}, item.readings.map(readingRow));
  const reviewer = el('input', { name: 'reviewer', maxlength: 28, value: '交班复核', required: true });
  const note = el('input', { name: 'note', maxlength: 160, value: '交班复核' });
  const actions = status === 'pending' ? item.readings.map(row => button(
    '采用 #' + row.id + '（' + (row.moisture > 28 ? '水已到坡面' : '仍需出水') + '）',
    () => {
      if (!reviewer.reportValidity()) return;
      void submit('resolve', { id: item.id, reading: row.id, reviewer: reviewer.value,
        note: note.value || '交班复核' });
    }, 'secondary')) : [];
  const form = status === 'pending' ? el('div', { 'data-review-form': item.id },
    el('h3', {}, '交复核结论'),
    field('复核员', reviewer), field('复核说明', note),
    el('p', { class: 'muted' }, '采用哪条读数，就以此判断接下来是否出水。'),
    el('div', { class: 'line' }, actions)) : null;
  const conclusion = item.conclusion ? el('section', { 'data-conclusion': item.id },
    el('p', {}, '复核结论：' + item.conclusion.text + ' · 采用巡查 #' + item.conclusion.reading +
      ' · 湿度 ' + item.conclusion.moisture + '% · ' + item.conclusion.reviewer + ' · ' +
      formatTime(item.conclusion.at + 'Z')),
    el('a', { href: item.effect.link, 'data-continue': item.plot }, '正式继续办理')) : null;
  return el('article', { class: 'card', 'data-review': item.id, 'data-review-status': status,
    'data-plot': item.plot, ...(focused ? { 'data-focused': 'yes' } : {}) },
  el('h2', {}, item.name + ' · ' + (status === 'pending' ? '待核争议' : '已复核')),
  el('p', {}, (item.sameStage === false ? '作业阶段' : '同一阶段（' + (stageNames[item.stage] ?? item.stage) + '）') +
    '出现相反说法。' + item.readings.map(row => '巡查 #' + row.id + '：' + row.moisture + '%').join('；')),
  readings,
  item.impact ? el('p', { 'data-impact': item.impact.id ?? '' }, item.impact.text +
    (item.impact.crew ? ' · ' + item.impact.crew : '') +
    (item.impact.liters ? ' · 预留 ' + item.impact.liters + ' 升' : '') +
    (item.impact.wateredAt ? ' · 实浇于 ' + formatTime(item.impact.wateredAt) : '')) : null,
  el('p', { 'data-continue-state': item.effect.canContinue ? 'yes' : 'no' }, item.effect.text),
  el('div', { class: 'line' }, item.effect.link ? el('a', { href: item.effect.link, 'data-arrangement': item.plot },
    '找到原安排') : null,
    status === 'pending' && item.impact.status === 'issued' && !item.impact.held ?
      el('a', { href: '/?view=ledger&plot=' + item.plot + '&hold=' + item.impact.id +
        '&review=' + item.id, 'data-hold': item.impact.id }, '暂缓这一处，保留原安排') : null),
  el('section', { 'data-before-list': item.id }, el('h3', {}, '判定之前已办成'),
    item.before.length ? el('ul', {}, item.before.map(beforeRow)) : el('p', { class: 'muted' }, '暂无已办事项。')),
  form, conclusion);
}

export async function render({ read, write, query, report, refresh, current }) {
  const result = await read('handover');
  const focus = query.get('review');
  let writing = false;
  const submit = async (action, data) => {
    if (writing) return;
    writing = true;
    try {
      await write(action, data);
      refresh();
    } catch (error) {
      report(error.message, true);
      writing = false;
    }
  };
  return [heading('交班入口', '数据时点 ' + formatTime(result.at) + ' UTC · 待核 ' +
    result.summary.pending + ' 处'),
  el('nav', { 'aria-label': '交班导航' }, el('a', { href: '/' }, '返回目录')),
  result.reviews.length ? el('section', { class: 'stack' }, result.reviews.map(item =>
    reviewCard(item, submit, item.id === Number(focus)))) :
    el('section', { class: 'card' }, el('p', {}, '当前没有待核争议，其他地块可继续服务。'))];
}
