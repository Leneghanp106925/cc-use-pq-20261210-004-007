import { createServer } from 'node:http';
import { extname, resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { layout, stations } from './land/plots.js';
import { overview } from './survey/risk.js';
import { trend, need, Problem } from './survey/records.js';
import { balance } from './water/stock.js';
import { plan } from './water/planning.js';
import { orders } from './water/orders.js';
import { openBook } from './logbook/database.js';
import { exportTrace, trace } from './logbook/trace.js';
import { handover, ledger, summary } from './survey/reviews.js';

const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};

function reply(response, status, payload, type, cache = 'no-store') {
  response.writeHead(status, { 'Content-Type': type, 'Cache-Control': cache,
    'X-Content-Type-Options': 'nosniff' });
  response.end(payload);
}

function json(response, status, value) {
  reply(response, status, JSON.stringify(value), 'application/json; charset=utf-8');
}

async function body(request) {
  need(request.headers['content-type']?.split(';')[0] === 'application/json', 'media', '需要 JSON 请求', 415);
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= 8192) chunks.push(chunk);
  }
  need(size <= 8192, 'size', '提交超过大小限制', 413);
  let input;
  try {
    input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Problem('json', '无法读取 JSON');
  }
  need(input && typeof input === 'object' && !Array.isArray(input), 'body', '需要对象请求');
  return input;
}

function readBook(book, path, query) {
  if (path === '/api/layout') return layout();
  const state = book.snapshot();
  const at = book.now();
  if (path === '/api/overview') {
    return { revision: state.revision, at, plots: overview(state, at),
      stations: stations.map(row => ({ ...row, pool: balance(state, row.id) })), handover: summary(state) };
  }
  if (path === '/api/handover') return handover(state, at);
  if (path === '/api/reviews') return { at, reviews: ledger(state) };
  if (path === '/api/trend') {
    const limit = query.get('limit') ?? '30';
    need(/^(?:[1-9]|[1-5]\d|60)$/.test(limit), 'limit', '趋势条数须在 1 到 60 之间');
    return trend(state, query.get('plot'), Number(limit));
  }
  if (path === '/api/trace') return trace(state, query.get('plot'));
  if (path === '/api/plan') return plan(state, query.get('station'), at);
  if (path === '/api/orders') {
    const status = query.get('status');
    need(status === null || ['issued', 'watered', 'closed', 'cancelled'].includes(status),
      'status', '派工过滤条件无效');
    return { at, orders: orders(state, status) };
  }
  throw new Problem('path', '接口不存在', 404);
}

async function assets(request, response, directory, path) {
  need(request.method === 'GET', 'method', '请求方法不受支持', 405);
  const name = path === '/' ? 'index.html' : path.slice(1);
  need(['index.html', 'field.css'].includes(name) || /^assets\/[a-z\d-]+\.js$/i.test(name),
    'path', '资源不存在', 404);
  let data;
  try {
    data = await readFile(resolve(directory, name));
  } catch (error) {
    if (error.code === 'ENOENT') throw new Problem('path', '尚未构建该工作区', 404);
    throw error;
  }
  reply(response, 200, data, types[extname(name)], name.startsWith('assets/') ?
    'public, max-age=31536000, immutable' : 'no-cache');
}

export function createField(book, directory) {
  return createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      const path = url.pathname;
      if (!path.startsWith('/api/')) {
        await assets(request, response, directory, path);
      } else if (request.method === 'GET' && path === '/api/trace.csv') {
        const data = trace(book.snapshot(), url.searchParams.get('plot'));
        response.setHeader('Content-Disposition', 'attachment; filename="' + data.plot + '-patrol.csv"');
        reply(response, 200, exportTrace(data), 'text/csv; charset=utf-8');
      } else if (request.method === 'GET') {
        json(response, 200, readBook(book, path, url.searchParams));
      } else {
        need(request.method === 'POST', 'method', '请求方法不受支持', 405);
        const parsed = /^\/api\/write\/([a-z]+)$/.exec(path);
        need(parsed, 'path', '接口不存在', 404);
        const { request: key, data } = await body(request);
        const result = book.perform(parsed[1], key, data);
        json(response, result.replayed ? 200 : 201, result);
      }
    } catch (error) {
      if (error instanceof Problem) json(response, error.status, {
        code: error.code, message: error.message, details: error.details,
      });
      else {
        console.error(error);
        json(response, 500, { code: 'server', message: '巡查台处理失败' });
      }
    }
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const book = openBook(process.env.PATROL_DB ?? 'var/field.sqlite3');
  const app = createField(book, process.env.FIELD_BUILD ?? 'build/split');
  app.on('close', () => book.close());
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => app.close());
  app.listen(Number(process.env.PORT ?? 4192), '127.0.0.1', () => {
    console.log('http://127.0.0.1:' + app.address().port);
  });
}
