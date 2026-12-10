import { plot } from '../land/plots.js';
import { history, integer, label, need } from './records.js';

// Claims about the same phase are compared only when they were measured within
// an hour of one another; otherwise they describe separate visits.
const window = 60 * 60 * 1000;

export function reviews(state) {
  return state.reviews ?? [];
}

export function wet(row) {
  return row.moisture > 28;
}

export function orderFor(state, site) {
  return state.orders.filter(job => job.picks.some(pick => pick.id === site)).at(-1) ?? null;
}

export function basisFor(state, site, job = orderFor(state, site)) {
  const pick = job?.picks.find(row => row.id === site);
  const row = pick ? state.observations[pick.basis - 1] : null;
  return row?.plot === site ? row : null;
}

export function stageFor(state, row, job = orderFor(state, row.plot)) {
  if (!job) return 'patrol';
  const at = Date.parse(row.at);
  const issued = Date.parse(job.issuedAt);
  if (at < issued - window) return 'patrol';
  if (at < issued) return 'before-issue';
  if (job.status === 'issued') return 'operation';
  if (job.status === 'cancelled') return at < Date.parse(job.closedAt) ? 'operation' : 'after-cancel';
  return at < Date.parse(job.wateredAt) ? 'operation' : 'after-water';
}

export function pendingFor(state, site) {
  return reviews(state).find(row => row.plot === site && row.status === 'pending') ?? null;
}

// Unresolved claims stay each observer's claim. The basis the crew was sent on
// remains the applicable evidence, so receipt order alone can neither withdraw
// a pending dispatch nor pass a just-watered crew off as having done a follow-up.
export function held(state, site) {
  const ids = new Set();
  for (const review of reviews(state)) {
    if (review.plot !== site) continue;
    const keep = review.status === 'resolved' ? review.reading : review.basis;
    for (const id of review.readings) if (id !== keep) ids.add(id);
  }
  return ids;
}

export function applicable(state, site) {
  const excluded = held(state, site);
  return history(state, site).filter(row => !excluded.has(row.id));
}

function claim(state, row, job) {
  return {
    id: row.id, observer: row.observer, at: row.at, receivedAt: row.receivedAt,
    moisture: row.moisture, symptoms: row.symptoms, note: row.note,
    stage: stageFor(state, row, job), basis: false,
  };
}

function within(row, job, other) {
  const at = Date.parse(row.at);
  const target = Date.parse(other.at);
  if (Math.abs(at - target) > window) return false;
  const start = Date.parse(job.issuedAt) - window;
  const end = job.status === 'watered' ? Date.parse(job.wateredAt) + window : Infinity;
  return target >= start && target <= end && at >= start && at <= end;
}

// A dispatch is contested when a claim that can make its decision no longer
// hold arrives. After water is out, the claim matters only if another crew
// member gives the opposite account for the same operation; a single observer
// who records dry before and wet after is simply the follow-up, not a
// contradiction.
export function contested(state, row, job = orderFor(state, row.plot)) {
  if (!job) return false;
  const basis = basisFor(state, row.plot, job);
  const flips = (other) => other && other.id !== row.id && other.observer !== row.observer &&
    wet(other) !== wet(row) && within(row, job, other);
  if (job.status === 'issued') {
    return Boolean(basis && basis.id !== row.id && wet(basis) !== wet(row) &&
      Date.parse(row.at) >= Date.parse(job.issuedAt) - window &&
      row.at >= basis.at);
  }
  if (job.status !== 'watered') return false;
  const pool = applicable(state, row.plot).filter(other => other.id !== row.id);
  if (pool.some(flips)) return true;
  // A pre-water claim by another crew member may arrive after the delivery is
  // already recorded; it still asks whether that water should have gone out.
  return Boolean(basis && basis.id !== row.id && wet(basis) !== wet(row) &&
    basis.observer !== row.observer && Date.parse(row.at) < Date.parse(job.wateredAt) &&
    row.at >= basis.at && Date.parse(row.at) >= Date.parse(job.issuedAt) - window);
}

export function audit(state, row, receivedAt) {
  const list = state.reviews ??= [];
  const job = orderFor(state, row.plot);
  if (!job) return null;
  const basis = basisFor(state, row.plot, job);
  const pending = list.find(item => item.plot === row.plot && item.status === 'pending');
  if (pending) {
    if (!pending.readings.includes(row.id) &&
        (contested(state, row, job) ||
         pending.readings.some(id => {
           const other = state.observations[id - 1];
           return other && other.id !== row.id && wet(other) !== wet(row) &&
             Math.abs(Date.parse(other.at) - Date.parse(row.at)) <= window;
         }))) {
      pending.readings.push(row.id);
      pending.updatedAt = receivedAt;
    }
    return pending;
  }
  if (!contested(state, row, job)) return null;
  const readings = [...new Set([basis?.id, row.id].filter(Boolean))].slice(0, 6);
  const review = {
    id: list.length + 1, plot: row.plot, orderId: job.id,
    stage: stageFor(state, row, job),
    readings, basis: basis?.id ?? null,
    status: 'pending', openedAt: receivedAt, updatedAt: receivedAt,
    note: '与派工依据相反，待交班复核',
  };
  list.push(review);
  return review;
}

const findings = {
  dry: 'dry', 'still-dry': 'dry', watered: 'watered', wet: 'watered',
  recovered: 'watered', 'water-applied': 'watered',
};

export function resolve(state, raw, at) {
  const list = state.reviews ??= [];
  const id = raw.id ?? raw.review ?? raw.dispute;
  need(id !== undefined, 'review', '需要复核编号');
  integer(id, 1, Number.MAX_SAFE_INTEGER, '复核编号');
  const review = list.find(row => row.id === id);
  need(review, 'review', '未找到该复核', 404);
  need(review.status === 'pending', 'review', '该争议已经复核', 409);
  let decision = findings[raw.decision ?? raw.finding];
  let reading = raw.reading ?? raw.record;
  if (!decision && reading !== undefined) {
    integer(reading, 1, state.observations.length, '采用读数');
    decision = wet(state.observations[reading - 1]) ? 'watered' : 'dry';
  }
  need(decision, 'decision', '复核结论须为确认仍干或确认水已浇到');
  if (reading === undefined) {
    const match = review.readings.map(id => state.observations[id - 1])
      .filter(row => row && wet(row) === (decision === 'watered'))
      .sort((a, b) => a.at.localeCompare(b.at) || a.id - b.id).at(-1);
    need(match, 'review', '没有与结论相符的读数可供采用');
    reading = match.id;
  }
  integer(reading, 1, state.observations.length, '采用读数');
  need(review.readings.includes(reading), 'review', '采用的读数不属于该争议');
  need(wet(state.observations[reading - 1]) === (decision === 'watered'),
    'review', '采用的读数与结论相互矛盾');
  review.status = 'resolved';
  review.resolvedAt = at;
  review.reviewer = label(raw.reviewer ?? raw.by ?? '交班复核', 28, '复核员');
  review.decision = decision;
  review.reading = reading;
  review.note = raw.note === undefined || raw.note === null ? '交班复核' : label(raw.note, 160, '复核说明');
  review.before = completed(state, review.plot, at);
  const job = orderFor(state, review.plot);
  if (job) {
    review.orderId ??= job.id;
    if (job.status === 'watered') review.afterWater = true;
  }
  return review;
}

export function completed(state, site, at) {
  const events = [];
  for (const row of state.observations) {
    if (row.plot !== site || row.at > at) continue;
    events.push({ kind: 'observation', number: row.id, at: row.at,
      moisture: row.moisture, note: row.observer });
  }
  for (const job of state.orders) {
    const pick = job.picks.find(row => row.id === site);
    if (!pick || job.issuedAt > at) continue;
    events.push({ kind: 'issue', number: job.id, at: job.issuedAt, liters: pick.liters, note: job.crew });
    const delivered = job.delivery?.find(row => row.id === site);
    if (delivered && job.wateredAt <= at) {
      events.push({ kind: 'delivery', number: job.id, at: job.wateredAt, liters: delivered.liters,
        note: job.deliveryNote });
    }
    if (job.status === 'cancelled' && job.closedAt <= at) {
      events.push({ kind: 'cancel', number: job.id, at: job.closedAt, note: job.cancelReason });
    }
    const checked = job.evaluations?.find(row => row.id === site);
    if (checked && job.closedAt <= at) {
      events.push({ kind: 'followup', number: job.id, at: job.closedAt,
        moisture: checked.moisture, note: checked.result === 'recovered' ? '湿度恢复' : '仍干燥' });
    }
  }
  return events.sort((a, b) => a.at.localeCompare(b.at) || a.number - b.number).slice(-10);
}

export function summary(state) {
  const pending = reviews(state).filter(row => row.status === 'pending');
  return {
    pending: pending.length,
    plots: pending.map(row => row.plot),
    ...(pending.length ? { since: pending.map(row => row.openedAt).sort()[0] } : {}),
  };
}

export function claims(state, review) {
  const job = review.orderId ? state.orders[review.orderId - 1] : orderFor(state, review.plot);
  return review.readings.map(id => state.observations[id - 1]).filter(Boolean).map(row => ({
    ...claim(state, row, job), basis: row.id === review.basis,
  }));
}

export function effects(state, review) {
  const job = review.orderId ? state.orders[review.orderId - 1] : orderFor(state, review.plot);
  const link = '/?view=ledger&plot=' + review.plot;
  if (!job) return { canContinue: false, action: 'wait', link: null,
    text: '结论前这处补水判断暂不下发' };
  if (job.status === 'issued') {
    const parked = job.held && job.held.review === review.id;
    return { canContinue: !parked, action: 'ledger', link,
      text: parked ? '原安排 #' + job.id + ' 已暂缓，水仍预留；复核后可恢复'
        : '原安排 #' + job.id + ' 保留，仍可继续出水；结论只影响是否继续补水' };
  }
  if (job.status === 'watered') {
    if (review.status !== 'resolved') {
      return { canContinue: false, action: 'wait', link,
        text: '实浇 #' + job.id + ' 不回退；浇后复查须先复核这处读数' };
    }
    return { canContinue: true, action: 'followup', link,
      text: '实浇 #' + job.id + ' 不回退；可按实浇时点办理浇后复查' };
  }
  return { canContinue: true, action: 'record', link, text: '按正式台账继续核对' };
}

export function impact(state, review) {
  const job = review.orderId ? state.orders[review.orderId - 1] : orderFor(state, review.plot);
  if (!job) return { id: null, text: '影响后续补水建议' };
  const pick = job.picks.find(row => row.id === review.plot);
  return {
    id: job.id, status: job.status, crew: job.crew, issuedAt: job.issuedAt,
    wateredAt: job.wateredAt ?? null, liters: pick?.liters ?? 0,
    held: Boolean(job.held && job.held.review === review.id),
    text: (job.status === 'issued' ? '影响待出水派工 #' :
      job.status === 'watered' ? '影响已出水派工 #' : '影响派工 #') + job.id,
  };
}

export function handover(state, at) {
  const open = reviews(state).filter(row => row.status === 'pending' ||
    (row.status === 'resolved' && row.resolvedAt.slice(0, 10) === at.slice(0, 10))).slice(-8);
  return {
    at, revision: state.revision,
    summary: summary(state),
    reviews: open.map(review => {
      const site = plot(review.plot);
      const chosen = review.status === 'resolved' ? state.observations[review.reading - 1] : null;
      return {
        id: review.id, plot: review.plot, name: site.name,
        stage: review.stage, sameStage: review.sameStage, status: review.status,
        openedAt: review.openedAt, updatedAt: review.updatedAt,
        readings: claims(state, review),
        impact: impact(state, review),
        effect: effects(state, review),
        before: review.before ?? completed(state, review.plot,
          review.status === 'resolved' ? review.resolvedAt : at),
        conclusion: chosen ? {
          decision: review.decision, reading: review.reading, reviewer: review.reviewer,
          at: review.resolvedAt, note: review.note, moisture: chosen.moisture,
          text: review.decision === 'watered' ? '确认水已浇到坡面' : '确认仍需出水',
        } : null,
      };
    }),
  };
}

export function ledger(state) {
  return reviews(state).map(row => ({
    id: row.id, plot: row.plot, order: row.orderId, status: row.status,
    orderStatus: row.orderId ? state.orders[row.orderId - 1]?.status ?? null : null,
    decision: row.decision ?? null, reading: row.reading ?? null,
    openedAt: row.openedAt, resolvedAt: row.resolvedAt ?? null,
  }));
}
