import assert from 'node:assert/strict';
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import { NextRequest } from 'next/server.js';

register('./typescript-extension-loader.mjs', pathToFileURL('./scripts/'));
const { proxy } = await import('../proxy.ts');

const origin = 'http://127.0.0.1:4010';
const request = (method: string, headers: Record<string, string> = {}) => new NextRequest(
  `${origin}/api/shutdown`,
  { method, headers: { host: '127.0.0.1:4010', ...headers } },
);

assert.equal(proxy(request('POST')).status, 200, '本地无 Origin 调用保持可用');
assert.equal(proxy(request('POST', { origin })).status, 200, '同源浏览器调用可用');

const crossOrigin = proxy(request('POST', { origin: 'https://example.test' }));
assert.equal(crossOrigin.status, 403);
assert.equal((await crossOrigin.json() as { error: string }).error, 'cross_origin_request_denied');

assert.equal(proxy(request('GET', { origin: 'https://example.test' })).status, 200, '只拦截修改请求');

console.log('live-mixcut security proxy: local, same-origin, cross-origin and read-only requests passed');
