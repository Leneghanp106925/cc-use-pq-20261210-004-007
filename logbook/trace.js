import { plot } from '../land/plots.js';
import { need } from '../survey/records.js';
import { stageFor } from '../survey/reviews.js';

const kinds = { observation: '现场巡查', issue: '签发预留', delivery: '实浇',
  cancel: '撤销', followup: '浇后复查', review: '交班复核' };

function timeOrder(a, b) {
  return a.at.localeCompare(b.at) || a.rank - b.rank || a.number - b.number;
}

export function trace(state, id) {
  const site = plot(id);
  need(site, 'plot', '未登记的样地', 404);
  const rows = state.observations.filter(row => row.plot === id).map(row => ({
    kind: 'observation', rank: 0, number: row.id, at: row.at, includedAt: row.receivedAt,
    actor: row.observer, moisture: row.moisture, note: row.note,
    stage: stageFor(state, row),
  }));
  for (const job of state.orders) {
    const pick = job.picks.find(entry => entry.id === id);
    if (!pick) continue;
    rows.push({ kind: 'issue', rank: 1, number: job.id, at: job.issuedAt,
      actor: job.crew, liters: pick.liters, basis: pick.basis });
    if (job.status === 'cancelled') {
      rows.push({ kind: 'cancel', rank: 2, number: job.id, at: job.closedAt,
        actor: job.crew, liters: pick.liters, note: job.cancelReason });
    }
    const delivered = job.delivery?.find(entry => entry.id === id);
    if (delivered) {
      rows.push({ kind: 'delivery', rank: 2, number: job.id, at: job.wateredAt,
        actor: job.crew, liters: delivered.liters, note: job.deliveryNote });
    }
    const checked = job.evaluations?.find(entry => entry.id === id);
    if (checked) {
      rows.push({ kind: 'followup', rank: 3, number: job.id, at: job.closedAt,
        actor: job.crew, moisture: checked.moisture, basis: checked.record,
        note: checked.result === 'recovered' ? '湿度恢复' : '仍干燥' });
    }
    if (job.held?.plot === id) {
      rows.push({ kind: 'review', rank: 4, number: job.id, at: job.held.at,
        actor: job.held.by, note: '原安排暂缓，待复核' });
    }
  }
  for (const review of (state.reviews ?? []).filter(row => row.plot === id && row.status === 'resolved')) {
    const chosen = state.observations[review.reading - 1];
    const effect = review.decision === 'watered' ? '确认水已浇到坡面' : '确认仍需出水';
    // The next shift must be able to tell which dispatch the conclusion bears
    // on, from the formal ledger alone.
    const order = review.orderId ? ' · 影响派工 #' + review.orderId : '';
    rows.push({ kind: 'review', rank: 3, number: review.id, at: review.resolvedAt,
      actor: review.reviewer, moisture: chosen?.moisture, basis: review.reading,
      note: effect + order });
  }
  return { plot: id, name: site.name, revision: state.revision,
    events: rows.sort(timeOrder).map(({ rank, ...row }) => ({ ...row, name: kinds[row.kind] })) };
}

function cell(value) {
  if (value === undefined || value === null) return '';
  const str = String(value);
  const safe = typeof value === 'string' && /^[\s﻿]*[=+\-@]/u.test(str) ? "'" + str : str;
  return /["\r\n,]/u.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}

export function exportTrace(trace) {
  const header = ['样地', '事件', '编号', '事件时间 UTC', '收件时间 UTC', '人员', '升', '湿度%', '依据巡查', '说明'];
  const rows = trace.events.map(row => [trace.name, row.name, row.number, row.at, row.includedAt,
    row.actor, row.liters, row.moisture, row.basis, row.note]);
  return [header, ...rows].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
