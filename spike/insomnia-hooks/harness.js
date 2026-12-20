'use strict';

// Drives the spike plugin's hooks with Insomnia-shaped mock contexts against the
// local test server. Proves the plugin logic; the in-app checks still need Insomnia.
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.MEMORYPACK_SPIKE_LOG = path.join(os.tmpdir(), 'memorypack-spike-harness.log');
fs.rmSync(process.env.MEMORYPACK_SPIKE_LOG, { force: true });

const server = require('./server');
const plugin = require('./plugin/main');
const BUNDLE = path.join(__dirname, 'dist', 'memorypack-bundle.cjs');
const BASE = 'http://127.0.0.1:' + (process.env.PORT || 5099);
const fixture = name => fs.readFileSync(path.join(__dirname, 'fixtures', name));

let nextId = 0;
function requestContext(method, url, env) {
  const id = `req_spike_${++nextId}`;
  return {
    id,
    context: {
      request: {
        getId: () => id,
        getMethod: () => method,
        getUrl: () => url,
        getEnvironmentVariable: name => env[name],
      },
    },
  };
}

async function responseContext(id, url) {
  const r = await fetch(url);
  let body = Buffer.from(await r.arrayBuffer());
  const original = body;
  return {
    original,
    current: () => body,
    context: {
      response: {
        getRequestId: () => id,
        getStatusCode: () => r.status,
        getHeader: name => r.headers.get(name),
        getBody: async () => body, // Insomnia 13 returns a Promise
        setBody: async b => { body = b; },
      },
    },
  };
}

async function send(pathAndQuery, env = { memorypack_bundle: BUNDLE }) {
  const url = BASE + pathAndQuery;
  const { id, context } = requestContext('GET', url, env);
  plugin.requestHooks[0](context);
  const res = await responseContext(id, url);
  await plugin.responseHooks[0](res.context);
  return { body: res.current(), original: res.original, changed: res.current() !== res.original };
}

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push(['PASS', name]);
  } catch (err) {
    results.push(['FAIL', name, err.message]);
  }
}

(async () => {
  await new Promise(r => server.listening ? r() : server.once('listening', r));

  await check('single DTO decodes into the envelope', async () => {
    const { body, changed } = await send('/api/widgets/abc');
    assert.ok(changed);
    const env = JSON.parse(body.toString('utf8'));
    assert.equal(env.decoded.name, 'Sample widget');
    assert.equal(env.decoded.count, 42);
    assert.equal(env.decoded.bigNumber, '9007199254740993', 'bigint as exact string');
    assert.equal(env.decoded.createdAt, '2026-12-19T15:30:00.000Z');
    assert.equal(env.decoded.blob, Buffer.from([1, 2, 3, 250]).toString('base64'));
    assert.equal(env.decoded.note, null);
    assert.deepEqual(env.decoded.shape, { radius: 2.5 });
    assert.equal(env.raw.contentType, 'application/x-memorypack');
    assert.ok(body.toString('utf8').includes('\n  "decoded"'), 'pretty-printed');
  });

  await check('raw base64 round-trips to the original bytes', async () => {
    const { body } = await send('/api/widgets/abc');
    const env = JSON.parse(body.toString('utf8'));
    assert.deepEqual(Buffer.from(env.raw.base64, 'base64'), fixture('widget.bin'));
    assert.equal(env.raw.byteLength, fixture('widget.bin').length);
  });

  await check('array route decodes to a JSON array', async () => {
    const env = JSON.parse((await send('/api/widgets')).body.toString('utf8'));
    assert.equal(env.decoded.length, 2);
    assert.deepEqual(env.decoded[1].shape, { side: 4 });
  });

  await check('empty array decodes to []', async () => {
    const env = JSON.parse((await send('/api/widgets?empty=1')).body.toString('utf8'));
    assert.deepEqual(env.decoded, []);
  });

  for (const [name, p] of [
    ['malformed bytes leave the body untouched', '/api/malformed/abc'],
    ['unmapped route is left untouched', '/api/unmapped'],
    ['JSON response is left untouched', '/api/json'],
    ['non-2xx response is left untouched', '/api/error'],
  ]) {
    await check(name, async () => assert.equal((await send(p)).changed, false));
  }

  await check('no memorypack_bundle variable leaves the body untouched', async () => {
    assert.equal((await send('/api/widgets/abc', {})).changed, false);
  });

  await check('concurrent requests correlate to their own responses', async () => {
    const paths = Array.from({ length: 30 }, (_, i) => [
      `/api/widgets/${i}?delay=${(i * 37) % 200}`,
      `/api/widgets?delay=${(i * 53) % 200}`,
      `/api/json?delay=${(i * 29) % 200}`,
    ][i % 3]);
    // All request hooks fire first (like Insomnia sending many requests), then
    // responses arrive in whatever order the delays produce.
    const started = paths.map(p => {
      const url = BASE + p;
      const { id, context } = requestContext('GET', url, { memorypack_bundle: BUNDLE });
      plugin.requestHooks[0](context);
      return { p, id, url };
    });
    const outcomes = await Promise.all(started.map(async s => {
      const res = await responseContext(s.id, s.url);
      await plugin.responseHooks[0](res.context);
      return { p: s.p, body: res.current(), changed: res.current() !== res.original };
    }));
    for (const o of outcomes) {
      if (o.p.startsWith('/api/json')) {
        assert.equal(o.changed, false, o.p);
      } else {
        const decoded = JSON.parse(o.body.toString('utf8')).decoded;
        assert.equal(Array.isArray(decoded), o.p.startsWith('/api/widgets?'), o.p);
      }
    }
    assert.equal(plugin._spike.pending.size, 0, 'map drained');
  });

  await check('pending map is capped when responses never arrive', async () => {
    for (let i = 0; i < 700; i++) plugin.requestHooks[0](requestContext('GET', BASE + '/api/json', {}).context);
    plugin.requestHooks[0](requestContext('GET', BASE + '/api/json', {}).context); // triggers prune
    assert.ok(plugin._spike.pending.size <= 501, `size ${plugin._spike.pending.size}`);
  });

  await check('pending entries expire after the TTL', async () => {
    const realNow = Date.now;
    try {
      Date.now = () => realNow() + 6 * 60 * 1000;
      plugin.requestHooks[0](requestContext('GET', BASE + '/api/json', {}).context);
      assert.equal(plugin._spike.pending.size, 1, 'only the newest entry survives');
    } finally {
      Date.now = realNow;
    }
  });

  await check('route matching ignores host and query, honors the prefix', async () => {
    const bundle = require(BUNDLE);
    const m = (u, method = 'GET') => plugin._spike.matchRoute(bundle, method, u)?.template ?? null;
    assert.equal(m('https://other.example/api/widgets/7?x=1'), 'widgets/{id}');
    assert.equal(m('http://h/api/widgets/'), 'widgets');
    assert.equal(m('http://h/widgets/7'), null, 'missing prefix');
    assert.equal(m('http://h/api/widgets/7/extra'), null, 'extra segment');
    assert.equal(m('http://h/api/widgets/7', 'POST'), null, 'wrong method');
  });

  server.close();
  const log = fs.readFileSync(process.env.MEMORYPACK_SPIKE_LOG, 'utf8');
  for (const r of results) console.log(r.join('  '));
  console.log(`\n${results.filter(r => r[0] === 'PASS').length}/${results.length} passed`);
  console.log('log lines:', log.trim().split('\n').length, '| any query string or header logged:', /\?|authorization/i.test(log));
  process.exit(results.some(r => r[0] === 'FAIL') ? 1 : 0);
})();
