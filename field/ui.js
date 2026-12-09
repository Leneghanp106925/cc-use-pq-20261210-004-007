export const risks = {
  unseen: '待首巡', stale: '需更新巡查', review: '病斑待核查', replacement: '需核实补植',
  normal: '湿度正常', urgent: '紧急补水', dry: '待补水',
};
export const statuses = { issued: '待出水', watered: '待复查', closed: '已复查', cancelled: '已撤销' };
export const excluded = { ...risks, active: '已有派工', budget: '单趟水量不足', route: '往返路线超限或不可达' };

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (value !== null && value !== undefined && value !== false) node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat(Infinity).filter(value => value !== null && value !== undefined && value !== false));
  return node;
}

export function field(name, control) {
  control.setAttribute('aria-label', name);
  return el('label', {}, el('span', {}, name), control);
}

export function select(name, choices, current) {
  return el('select', { name }, choices.map(([id, text]) =>
    el('option', { value: id, selected: current === id }, text)));
}

export function heading(title, description) {
  return el('div', {}, el('h1', {}, title), description ? el('p', { class: 'muted' }, description) : null);
}

export function button(name, fun, cls) {
  return el('button', { type: 'button', class: cls, onclick: fun }, name);
}

export function list(title, rows, empty) {
  return el('section', { class: 'card' }, el('h2', {}, title),
    rows.length ? el('ul', {}, rows.map(row => el('li', {}, row))) : el('p', {}, empty));
}

export async function fetchJSON(path, params, options = {}) {
  const url = new URL('/api/' + path, location.origin);
  for (const [key, value] of Object.entries(params ?? {})) url.searchParams.set(key, value);
  const { signal, request, data } = options;
  const response = await fetch(url, {
    signal,
    ...(request ? { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ request, data }) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.message), {
    code: result.code, status: response.status, details: result.details,
  });
  return result;
}

export function formatTime(value) {
  return value?.replace('T', ' ').slice(0, 16) ?? '无';
}
