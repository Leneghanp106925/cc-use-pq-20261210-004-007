import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { discard, drafts, enqueue, flush } from '../field/outbox.js';
import { build } from '../lab/bundle.js';
import { compare, coverageEntries, layoutScore, summarize } from '../lab/metric.js';

function local() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key: index => [...map.keys()][index],
    setItem: (key, value) => map.set(key, value),
    getItem: key => map.get(key) ?? null,
    removeItem: key => map.delete(key),
  };
}

test('连接中断保留原办理号，验证失败草稿留台，恢复可补传剩余内容', async () => {
  const storage = local();
  storage.setItem('unrelated', 'caution');
  enqueue(storage, 'request-late', { at: '2026-12-01', plot: 'ridge' });
  enqueue(storage, 'request-invalid', { at: '2026-11-30', plot: 'grove' });
  enqueue(storage, 'request-good', { at: '2026-11-29', plot: 'hollow' });
  assert.deepEqual(drafts(storage).map(row => row.key), ['request-good', 'request-invalid', 'request-late']);
  const sent = [];
  const first = await flush(storage, async (action, data, key) => {
    assert.equal(action, 'observe');
    if (key === 'request-late') throw new TypeError('连接丢失');
    if (key === 'request-invalid') throw Object.assign(new Error('状态不合法'), { status: 400 });
    sent.push([key, data.plot]);
  });
  assert.deepEqual(first, { sent: 1, waiting: true, reviews: [] });
  assert.deepEqual(sent, [['request-good', 'hollow']]);
  assert.deepEqual(drafts(storage).map(row => [row.key, row.error]), [
    ['request-invalid', '状态不合法'], ['request-late', null],
  ]);
  const second = await flush(storage, async (action, data, key) => sent.push([key, data.plot]));
  assert.deepEqual(second, { sent: 1, waiting: false, reviews: [] });
  assert.deepEqual(sent.at(-1), ['request-late', 'ridge']);
  const [bad] = drafts(storage);
  assert.equal(bad.error, '状态不合法');
  discard(storage, 'unrelated');
  assert.equal(storage.getItem('unrelated'), 'caution');
  discard(storage, bad.id);
  assert.equal(drafts(storage).length, 0);
});

test('重复点击补传不会在同一个页面并行处理同一办件', async () => {
  const storage = local();
  enqueue(storage, 'wait-managed', { at: '2026-12-02', plot: 'grove' });
  let unlock;
  const first = flush(storage, async () => new Promise(resolve => { unlock = resolve; }));
  const next = await flush(storage, async () => assert.fail('不应再次发送'));
  assert.deepEqual(next, { sent: 0, waiting: true, active: true });
  unlock();
  assert.deepEqual(await first, { sent: 1, waiting: false, reviews: [] });
  storage.setItem('hill-survey:corrupt', '{x');
  const [bad] = drafts(storage);
  assert.equal(bad.error, '本机草稿格式无法读取');
  assert.deepEqual(await flush(storage, () => assert.fail()), { sent: 0, waiting: false, reviews: [] });
});

test('实际构建拆出地形绘制和离线队列，整包包含同一组工作区', async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'hill-build-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const split = await build(join(scratch, 'split'), 'split');
  const total = await build(join(scratch, 'single'), 'single');
  const primary = split.chunks.find(row => row.entry);
  assert.equal(primary.dynamic.length, 5);
  assert.equal(total.chunks.length, 1);
  assert.ok(primary.brotli < total.chunks[0].brotli);
  assert.ok(primary.bytes < total.chunks[0].bytes);
  assert.ok(!primary.sources.includes('field/graphics.js'));
  assert.ok(!primary.sources.includes('field/outbox.js'));
  assert.ok(split.chunks.some(row => row.sources.includes('field/graphics.js')));
  assert.ok(total.chunks[0].sources.includes('field/outbox.js'));
  const html = await readFile(join(scratch, 'split', 'index.html'), 'utf8');
  assert.ok(html.includes(primary.path));
  const stored = await readFile(join(scratch, 'split', 'manifest.json'), 'utf8');
  assert.deepEqual(JSON.parse(stored), split);
  for (const chunk of split.chunks) {
    assert.equal((await readFile(join(scratch, 'split', chunk.path))).byteLength, chunk.bytes);
  }
  await assert.rejects(build(scratch, 'invalid'), RangeError);
});

test('阶段归因按资源完成时间分离脚本和 API，布局位移窗口保留最大累计值', () => {
  const observe = (path, responseEnd, encodedBodySize, transferSize) => ({
    name: 'http://local.test' + path, responseEnd, encodedBodySize, transferSize,
  });
  const entries = [
    observe('/assets/start-1.js', 8, 5500, 5800),
    observe('/api/overview', 10, 2100, 2400),
    observe('/field.css', 11, 700, 1000),
    observe('/assets/terrain-1.js', 20, 390, 690),
    observe('/api/trend?plot=ridge', 22, 555, 855),
  ];
  const initial = summarize(entries, 0, 10);
  const detail = summarize(entries, 10, 22);
  assert.equal(initial.scripts.response, 5500);
  assert.equal(initial.api.response, 2100);
  assert.equal(detail.scripts.transfer, 690);
  assert.deepEqual(detail.api.paths, ['/api/trend']);
  assert.equal(detail.api.requests, 1);
  assert.deepEqual(compare({ stages: [initial] }, { stages: [{ scripts: { response: 22000 } }] }),
    { split: 5500, single: 22000, saved: 16500, percent: 75 });
  assert.equal(layoutScore([{ value: 0.125, startTime: 2 }, { value: 0.125, startTime: 999 },
    { value: 0.5, startTime: 1000, hadRecentInput: true }, { value: 0.125, startTime: 2100 }]), 0.25);
  const modules = coverageEntries([{ url: 'http://local.test/assets/start.js',
    functions: [{ ranges: [{ count: 5 }] }, { ranges: [{ count: 0 }] }] }], 'http://local.test');
  assert.deepEqual(modules, [{ path: '/assets/start.js', total: 2, called: 1 }]);
});

test('窄屏冷开预算按实际传输计入目录脚本、交班脚本和两个接口', () => {
  const entry = { responseEnd: 8, encodedBodySize: 6891, transferSize: 7191, name: 'http://local.test/assets/main-1.js' };
  const overview = { responseEnd: 9, encodedBodySize: 1995, transferSize: 2321, name: 'http://local.test/api/overview' };
  const sheet = { responseEnd: 12, encodedBodySize: 1470, transferSize: 1843, name: 'http://local.test/api/handover' };
  const directory = summarize([entry, overview], 0, 10);
  assert.equal(directory.scripts.transfer, 7191);
  assert.equal(directory.api.transfer, 2321);
  assert.ok(directory.scripts.transfer <= 8500);
  const dispute = summarize([entry, overview, sheet], 0, 14);
  assert.equal(dispute.scripts.transfer + dispute.api.transfer, 11355);
  assert.ok(dispute.scripts.transfer + dispute.api.transfer <= 20500);
  assert.deepEqual(dispute.api.paths.sort(), ['/api/handover', '/api/overview']);
  assert.equal(layoutScore([]), 0);
});
