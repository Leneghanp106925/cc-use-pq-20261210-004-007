const prefix = 'hill-survey:';
let working = false;

export function enqueue(storage, key, data) {
  const id = prefix + key;
  storage.setItem(id, JSON.stringify({ key, data, error: null }));
}

export function drafts(storage) {
  const keys = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  return keys.map(id => {
    const raw = storage.getItem(id);
    if (raw === null) return null;
    try {
      return { ...JSON.parse(raw), id };
    } catch {
      return { id, error: '本机草稿格式无法读取', data: {} };
    }
  }).filter(Boolean).sort((a, b) => (a.data.at ?? '').localeCompare(b.data.at ?? '') || a.id.localeCompare(b.id));
}

export function discard(storage, id) {
  if (id.startsWith(prefix)) storage.removeItem(id);
}

export async function flush(storage, write) {
  if (working) return { sent: 0, waiting: true, active: true };
  working = true;
  let sent = 0;
  const reviews = [];
  try {
    for (const item of drafts(storage)) {
      if (item.error) continue;
      try {
        const result = await write('observe', item.data, item.key);
        if (result?.value?.review) reviews.push(result.value.review);
        discard(storage, item.id);
        sent++;
      } catch (error) {
        if (!(error.status >= 400 && error.status < 500)) return { sent, waiting: true, reviews };
        if (storage.getItem(item.id) !== null) {
          storage.setItem(item.id, JSON.stringify({ key: item.key, data: item.data, error: error.message }));
        }
      }
    }
    return { sent, waiting: false, reviews };
  } finally {
    working = false;
  }
}
