import { label, need } from '../survey/records.js';
import { pendingFor } from '../survey/reviews.js';

export function pendingReview(state, raw) {
  if (raw.review !== undefined) {
    const found = (state.reviews ?? []).find(row => row.id === raw.review && row.status === 'pending');
    need(found, 'review', '未找到该待核争议', 404);
    return found;
  }
  const pending = pendingFor(state, raw.plot);
  need(pending, 'review', '该样地没有待核争议', 409);
  return pending;
}

// A crew that already carries water keeps its assignment. Parking the order
// only records that this pick is under review; the water stays reserved, so
// the crew can find the original arrangement and resume it afterwards.
export function hold(state, raw, at) {
  const job = state.orders.find(row => row.id === raw.id);
  need(job, 'order', '未找到该派工', 404);
  need(job.status === 'issued', 'status', '只有待出水派工可以暂缓这一处', 409);
  const review = pendingReview(state, raw);
  const pick = job.picks.find(row => row.id === review.plot);
  need(pick, 'pick', '该争议样地不在原派工内', 409);
  need(!job.held, 'status', '该派工已经暂缓', 409);
  const by = label(raw.by ?? '交班员', 28, '暂缓人');
  job.held = { review: review.id, plot: review.plot, by,
    note: raw.note === undefined || raw.note === null ? '交班复核中' : label(raw.note, 160, '暂缓说明'), at };
  return job;
}

export function resume(state, raw, at) {
  const job = state.orders.find(row => row.id === raw.id);
  need(job, 'order', '未找到该派工', 404);
  need(job.status === 'issued' && job.held, 'status', '该派工没有暂缓记录', 409);
  job.held = null;
  job.resumedAt = at;
  return job;
}

export function heldPick(state, site) {
  const job = state.orders.find(row => row.picks.some(pick => pick.id === site));
  return job?.held?.plot === site ? job.held : null;
}
