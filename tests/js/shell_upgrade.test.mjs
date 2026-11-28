import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

// Run the shipped worker handlers with separate HTTP and service-worker caches.
test('a returning client gets the new footer stylesheet offline', async () => {
  const origin = 'https://test.invalid';
  const key = input => new URL(input.url ?? input, origin).href;
  const oldUrl = key('/static/style.css?v=44');
  const stale = new Response('/* previously shipped stylesheet */');
  const stores = new Map([['psyfi-shell-v45', new Map([[oldUrl, stale]])]]);
  const httpCache = new Map([[oldUrl, stale]]);
  let online = true;
  const fetchAsset = async req => {
    if (!online) throw new Error('offline');
    if (req.cache !== 'reload' && httpCache.has(key(req))) return httpCache.get(key(req)).clone();
    const path = new URL(key(req)).pathname;
    const file = path === '/' ? 'psyfi_api/templates/index.html' : path.startsWith('/assets/icons/')
      ? path.replace('/assets/', 'docs/') : `psyfi_api${path}`;
    return new Response(readFileSync(file));
  };
  const caches = {
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); },
    async match(req) {
      for (const store of stores.values()) {
        const hit = store.get(key(req));
        if (hit) return hit.clone();
      }
    },
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      return { async addAll(requests) {
        for (const req of requests) stores.get(name).set(key(req), await fetchAsset(req));
      } };
    },
  };
  const handlers = {};
  runInNewContext(readFileSync('psyfi_api/static/sw.js', 'utf8'), {
    URL, Response, caches, fetch: fetchAsset,
    Request: class extends Request { constructor(url, init) { super(key(url), init); } },
    self: { clients: { claim() {} }, skipWaiting() {}, addEventListener(type, fn) { handlers[type] = fn; } },
  });
  function dispatch(type, request) {
    let result;
    const capture = promise => { result = promise; };
    handlers[type]({ request, waitUntil: capture, respondWith: capture });
    assert.ok(result);
    return result;
  }
  await dispatch('install');
  await dispatch('activate');
  online = false;
  const root = await dispatch('fetch', { url: key('/'), method: 'GET', mode: 'navigate' });
  const [, href] = (await root.text()).match(/href="(\/static\/style\.css[^" ]*)"/);
  const response = await dispatch('fetch', new Request(key(href)));
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.deepEqual(bytes, readFileSync('psyfi_api/static/style.css'));
  assert.ok(bytes.includes('.front-footer .footer-links a:focus-visible'));
  assert.notEqual(key(href), oldUrl, 'returning browsers need a new HTTP cache key');
  assert.deepEqual(await caches.keys(), ['psyfi-shell-v46']);
});
