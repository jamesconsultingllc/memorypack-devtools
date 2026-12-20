'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const plugin = require('../main');

function makeTempDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-memorypack-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function writeBundle(directory, source = `
  module.exports = {
    formatVersion: 1,
    decodeResponse({ method, url, bytes }) {
      return {
        outcome: 'decoded',
        body: { method, url, bytesAreUint8Array: bytes instanceof Uint8Array, bytes: Array.from(bytes) },
      };
    },
  };
`) {
  const bundlePath = path.join(directory, 'bundle.cjs');
  fs.writeFileSync(bundlePath, source);
  return bundlePath;
}

function makeRequest(requestId, bundlePath, method = 'GET', url = 'https://example.test/widgets') {
  return {
    getId: () => requestId,
    getMethod: () => method,
    getUrl: () => url,
    getEnvironmentVariable: (name) => name === 'memorypack_bundle' ? bundlePath : undefined,
  };
}

async function sendRequest(request, requestHook = plugin.requestHooks[0]) {
  await requestHook({ request });
}

function makeResponse(requestId, {
  body = Uint8Array.from([1, 2, 3]),
  status = 200,
  contentType = 'application/x-memorypack',
} = {}) {
  let replacement;
  let headerName;
  return {
    response: {
      getRequestId: () => requestId,
      getStatusCode: () => status,
      getHeader: (name) => {
        headerName = name;
        return name === 'content-type' ? contentType : undefined;
      },
      getBody: async () => body,
      setBody: async (value) => { replacement = value; },
    },
    get replacement() { return replacement; },
    get headerName() { return headerName; },
  };
}

async function sendResponse(response) {
  await plugin.responseHooks[0]({ response });
}

test('decodes supported bodies into the bundle envelope and accepts supported byte representations', async (t) => {
  const directory = makeTempDirectory(t);
  const bundlePath = writeBundle(directory);
  const inputs = [
    Uint8Array.from([4, 5]),
    Buffer.from([4, 5]),
    Uint8Array.from([4, 5]).buffer,
    { type: 'Buffer', data: [4, 5] },
  ];

  for (const [index, body] of inputs.entries()) {
    const requestId = `byte-format-${index}`;
    await sendRequest(makeRequest(requestId, bundlePath, 'POST', 'https://example.test/items?secret=hidden'));
    const response = makeResponse(requestId, {
      body,
      contentType: ' Application/X-MemoryPack ; charset=binary',
    });
    await sendResponse(response.response);

    assert.ok(response.replacement, 'decoded body should replace the response');
    assert.equal(response.headerName, 'content-type');
    const envelope = JSON.parse(response.replacement.toString('utf8'));
    assert.deepEqual(envelope, {
      method: 'POST',
      url: 'https://example.test/items?secret=hidden',
      bytesAreUint8Array: true,
      bytes: [4, 5],
    });
  }
});

test('passes a fresh byte copy to the decoder', async (t) => {
  const directory = makeTempDirectory(t);
  const bundlePath = writeBundle(directory, `
    module.exports = {
      formatVersion: 1,
      decodeResponse({ bytes }) {
        bytes.fill(0);
        return { outcome: 'decoded', body: { decoded: true } };
      },
    };
  `);
  const originalBytes = Uint8Array.of(7, 8, 9);

  await sendRequest(makeRequest('copy-check', bundlePath));
  const response = makeResponse('copy-check', { body: originalBytes });
  await sendResponse(response.response);

  assert.deepEqual(originalBytes, Uint8Array.of(7, 8, 9));
  assert.deepEqual(JSON.parse(response.replacement.toString()), { decoded: true });
});

test('successful decoding is silent on the console', async (t) => {
  const directory = makeTempDirectory(t);
  const bundlePath = writeBundle(directory);
  const calls = [];
  const originals = new Map();
  for (const method of ['debug', 'info', 'log', 'warn', 'error']) {
    originals.set(method, console[method]);
    console[method] = (...args) => calls.push([method, ...args]);
  }
  t.after(() => {
    for (const [method, original] of originals) console[method] = original;
  });

  await sendRequest(makeRequest('silent-success', bundlePath));
  const response = makeResponse('silent-success');
  await sendResponse(response.response);

  assert.ok(response.replacement);
  assert.deepEqual(calls, []);
});

test('accepts cross-realm ArrayBuffers and Uint8Arrays but rejects other typed arrays', async (t) => {
  const directory = makeTempDirectory(t);
  const bundlePath = writeBundle(directory);
  const foreign = vm.runInNewContext(`({
    arrayBuffer: Uint8Array.from([6, 7]).buffer,
    uint8array: Uint8Array.from([8, 9]),
    uint16array: Uint16Array.from([10, 11]),
  })`);

  for (const [index, body] of [foreign.arrayBuffer, foreign.uint8array].entries()) {
    const requestId = `cross-realm-${index}`;
    await sendRequest(makeRequest(requestId, bundlePath));
    const response = makeResponse(requestId, { body });
    await sendResponse(response.response);
    assert.deepEqual(
      JSON.parse(response.replacement.toString()).bytes,
      index === 0 ? [6, 7] : [8, 9],
    );
  }

  await sendRequest(makeRequest('unsupported-typed-array', bundlePath));
  const unsupported = makeResponse('unsupported-typed-array', { body: foreign.uint16array });
  await sendResponse(unsupported.response);
  assert.equal(unsupported.replacement, undefined);
});

test('rejects bodies over 16 MiB without decoding, allows exactly 16 MiB, and warns once', async (t) => {
  const directory = makeTempDirectory(t);
  const bundlePath = writeBundle(directory, `
    globalThis.__memorypackSizeDecodeCount = (globalThis.__memorypackSizeDecodeCount || 0) + 1;
    module.exports = { formatVersion: 1, decodeResponse({ bytes }) {
      return { outcome: 'decoded', body: { byteLength: bytes.byteLength } };
    } };
  `);
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(String(message));
  t.after(() => {
    console.warn = originalWarn;
    delete globalThis.__memorypackSizeDecodeCount;
  });

  const maxBytes = 16 * 1024 * 1024;
  await sendRequest(makeRequest('max-size', bundlePath));
  const exactSize = makeResponse('max-size', { body: new Uint8Array(maxBytes).buffer });
  await sendResponse(exactSize.response);
  assert.deepEqual(JSON.parse(exactSize.replacement.toString()), { byteLength: maxBytes });

  const oversizedBytes = new Uint8Array(maxBytes + 1);
  const oversizedArrayBuffer = new Uint8Array(maxBytes + 1).buffer;
  const oversizedBodies = [
    oversizedBytes,
    oversizedArrayBuffer,
    { type: 'Buffer', data: new Array(maxBytes + 1) },
  ];
  const NativeUint8Array = globalThis.Uint8Array;
  let oversizedCopies = 0;
  globalThis.Uint8Array = new Proxy(NativeUint8Array, {
    construct(target, args, newTarget) {
      if (args[0] === oversizedBytes || args[0] === oversizedArrayBuffer) oversizedCopies += 1;
      return Reflect.construct(target, args, newTarget);
    },
  });
  try {
    for (const [index, body] of oversizedBodies.entries()) {
      const requestId = `oversized-${index}`;
      await sendRequest(makeRequest(requestId, bundlePath, 'GET', '/private?token=hidden'));
      const response = makeResponse(requestId, { body });
      await sendResponse(response.response);
      assert.equal(response.replacement, undefined);
    }
  } finally {
    globalThis.Uint8Array = NativeUint8Array;
  }

  assert.equal(oversizedCopies, 0);
  assert.equal(globalThis.__memorypackSizeDecodeCount, 1);
  assert.equal(warnings.length, 1);
  assert.doesNotMatch(warnings[0], /private|token|bundle\.cjs/);
});

test('leaves responses unchanged when no bundle is configured or a response is ineligible', async (t) => {
  const directory = makeTempDirectory(t);
  const bundlePath = writeBundle(directory);
  await sendRequest({
    ...makeRequest('no-config', undefined),
    getEnvironmentVariable: () => undefined,
  });
  const noConfig = makeResponse('no-config');
  await sendResponse(noConfig.response);
  assert.equal(noConfig.replacement, undefined);

  await sendRequest(makeRequest('overridden-no-config', bundlePath));
  await sendRequest({
    ...makeRequest('overridden-no-config', undefined),
    getEnvironmentVariable: () => undefined,
  });
  const overriddenNoConfig = makeResponse('overridden-no-config');
  await sendResponse(overriddenNoConfig.response);
  assert.equal(overriddenNoConfig.replacement, undefined);

  await sendRequest(makeRequest('overridden-invalid-path', bundlePath));
  await sendRequest(makeRequest('overridden-invalid-path', 'relative-bundle.cjs'));
  const overriddenInvalidPath = makeResponse('overridden-invalid-path');
  await sendResponse(overriddenInvalidPath.response);
  assert.equal(overriddenInvalidPath.replacement, undefined);

  const cases = [
    { requestId: 'not-2xx', status: 404 },
    { requestId: 'not-memorypack', contentType: 'application/json' },
    { requestId: 'empty', body: new Uint8Array() },
  ];
  for (const options of cases) {
    await sendRequest(makeRequest(options.requestId, bundlePath));
    const response = makeResponse(options.requestId, options);
    await sendResponse(response.response);
    assert.equal(response.replacement, undefined, options.requestId);
  }
});

test('does not replace unmapped or failed decodes and contains bundle failures in a generic warning', async (t) => {
  const directory = makeTempDirectory(t);
  const bundlePath = writeBundle(directory, `
    module.exports = {
      formatVersion: 1,
      decodeResponse({ bytes }) {
        if (bytes[0] === 1) return { outcome: 'unmapped' };
        if (bytes[0] === 2) return { outcome: 'error', message: 'private decode detail' };
        throw new Error('private thrown detail');
      },
    };
  `);
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(String(message));
  t.after(() => { console.warn = originalWarn; });

  for (const [requestId, value] of [['unmapped', 1], ['error-result', 2], ['thrown', 3]]) {
    await sendRequest(makeRequest(requestId, bundlePath, 'GET', '/items?private=query'));
    const body = value === 3 ? Buffer.from('private-body') : Uint8Array.of(value);
    const response = makeResponse(requestId, { body });
    await sendResponse(response.response);
    assert.equal(response.replacement, undefined);
  }

  assert.equal(warnings.length, 2, 'each failure reason is warned once per bundle load');
  assert.doesNotMatch(warnings.join('\n'), /private|query|1,2,3/);

  const invalidPath = path.join(directory, 'invalid.cjs');
  fs.writeFileSync(invalidPath, 'module.exports = { formatVersion: 99 };');
  await sendRequest(makeRequest('invalid-bundle', invalidPath));
  const invalidResponse = makeResponse('invalid-bundle', { body: Uint8Array.of(1) });
  await sendResponse(invalidResponse.response);
  assert.equal(invalidResponse.replacement, undefined);
  assert.equal(warnings.length, 3);

  await sendRequest(makeRequest('missing-bundle', path.join(directory, 'missing.cjs'), 'GET', '/items?token=private-query'));
  const missingResponse = makeResponse('missing-bundle', { body: Buffer.from('private-body') });
  await sendResponse(missingResponse.response);
  assert.equal(missingResponse.replacement, undefined);
  assert.equal(warnings.length, 4);
  assert.doesNotMatch(warnings.join('\n'), /invalid\.cjs|missing\.cjs|private|query/);
});

test('rejects a version 1 bundle without decodeResponse', async (t) => {
  const directory = makeTempDirectory(t);
  const bundlePath = writeBundle(directory, 'module.exports = { formatVersion: 1 };');
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(String(message));
  t.after(() => { console.warn = originalWarn; });

  await sendRequest(makeRequest('missing-decoder-method', bundlePath));
  const response = makeResponse('missing-decoder-method');
  await sendResponse(response.response);

  assert.equal(response.replacement, undefined);
  assert.equal(warnings.length, 1);
  assert.doesNotMatch(warnings[0], /bundle\.cjs/);
});

test('awaits rejected decoder promises without leaking rejection, URL, or body details', async (t) => {
  const directory = makeTempDirectory(t);
  const bundlePath = writeBundle(directory, `
    module.exports = {
      formatVersion: 1,
      decodeResponse() {
        return Promise.reject(new Error('secret decoder rejection message'));
      },
    };
  `);
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(String(message));
  t.after(() => { console.warn = originalWarn; });

  await sendRequest(makeRequest(
    'async-rejection',
    bundlePath,
    'GET',
    '/items?access_token=secret-query',
  ));
  const response = makeResponse('async-rejection', {
    body: Buffer.from('secret-body-payload'),
  });
  await sendResponse(response.response);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(response.replacement, undefined);
  assert.equal(warnings.length, 1);
  assert.doesNotMatch(warnings.join('\n'), /secret|access_token/);
});

test('uses the latest request for a saved request id and reloads a changed bundle', async (t) => {
  const directory = makeTempDirectory(t);
  const bundlePath = writeBundle(directory, `
    module.exports = { formatVersion: 1, decodeResponse({ url }) {
      return { outcome: 'decoded', body: { url, version: 1 } };
    } };
  `);

  await sendRequest(makeRequest('reused-id', bundlePath, 'GET', '/first'));
  await sendRequest(makeRequest('reused-id', bundlePath, 'POST', '/latest'));
  const latest = makeResponse('reused-id');
  await sendResponse(latest.response);
  assert.deepEqual(JSON.parse(latest.replacement.toString()), { url: '/latest', version: 1 });

  const resolvedPath = require.resolve(bundlePath);
  const pluginModule = require.cache[require.resolve('../main')];
  assert.equal(pluginModule.children.filter((child) => child.filename === resolvedPath).length, 1);
  for (const version of [2, 3, 4]) {
    const before = fs.statSync(bundlePath).mtimeMs;
    fs.writeFileSync(bundlePath, `
      module.exports = { formatVersion: 1, decodeResponse() {
        return { outcome: 'decoded', body: { version: ${version} } };
      } };
    `);
    const later = new Date(Math.max(Date.now() + 5000, before + 5000));
    fs.utimesSync(bundlePath, later, later);

    await sendRequest(makeRequest(`reload-id-${version}`, bundlePath, 'GET', '/reloaded'));
    const reloaded = makeResponse(`reload-id-${version}`);
    await sendResponse(reloaded.response);
    assert.deepEqual(JSON.parse(reloaded.replacement.toString()), { version });
    assert.equal(pluginModule.children.filter((child) => child.filename === resolvedPath).length, 1);
  }
});

test('bounds bundle caches with LRU eviction and releases evicted modules', async (t) => {
  const directory = makeTempDirectory(t);
  const pluginModule = require.cache[require.resolve('../main')];
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(String(message));
  t.after(() => { console.warn = originalWarn; });

  const loadedPaths = Array.from({ length: 17 }, (_, index) => {
    const bundlePath = path.join(directory, `loaded-${index}.cjs`);
    fs.writeFileSync(bundlePath, `
      module.exports = { formatVersion: 1, decodeResponse() {
        return { outcome: 'decoded', body: { index: ${index} } };
      } };
    `);
    return bundlePath;
  });

  async function decode(bundlePath, requestId) {
    await sendRequest(makeRequest(requestId, bundlePath));
    const response = makeResponse(requestId);
    await sendResponse(response.response);
    return response;
  }

  for (const [index, bundlePath] of loadedPaths.slice(0, 16).entries()) {
    const response = await decode(bundlePath, `loaded-cache-${index}`);
    assert.ok(response.replacement);
  }
  assert.ok((await decode(loadedPaths[0], 'loaded-cache-touch')).replacement);
  assert.ok((await decode(loadedPaths[16], 'loaded-cache-overflow')).replacement);

  const resolvedPaths = loadedPaths.map((bundlePath) => require.resolve(bundlePath));
  assert.ok(pluginModule.children.some((child) => child.filename === resolvedPaths[0]));
  assert.ok(!pluginModule.children.some((child) => child.filename === resolvedPaths[1]));
  assert.ok(pluginModule.children.some((child) => child.filename === resolvedPaths[16]));
  assert.equal(
    pluginModule.children.filter((child) => resolvedPaths.includes(child.filename)).length,
    16,
  );
  assert.equal(require.cache[resolvedPaths[1]], undefined);

  globalThis.__memorypackFailedEvictionCount = 0;
  t.after(() => { delete globalThis.__memorypackFailedEvictionCount; });
  const failedPaths = Array.from({ length: 17 }, (_, index) => {
    const bundlePath = path.join(directory, `failed-${index}.cjs`);
    fs.writeFileSync(bundlePath, `
      globalThis.__memorypackFailedEvictionCount += 1;
      module.exports = { formatVersion: 99 };
    `);
    return bundlePath;
  });

  for (const [index, bundlePath] of failedPaths.slice(0, 16).entries()) {
    assert.equal((await decode(bundlePath, `failed-cache-${index}`)).replacement, undefined);
  }
  assert.equal((await decode(failedPaths[0], 'failed-cache-touch')).replacement, undefined);
  assert.equal((await decode(failedPaths[16], 'failed-cache-overflow')).replacement, undefined);
  assert.equal(globalThis.__memorypackFailedEvictionCount, 17);
  assert.equal((await decode(failedPaths[0], 'failed-cache-retained')).replacement, undefined);
  assert.equal(globalThis.__memorypackFailedEvictionCount, 17);
  assert.equal((await decode(failedPaths[1], 'failed-cache-evicted')).replacement, undefined);
  assert.equal(globalThis.__memorypackFailedEvictionCount, 18);
  assert.equal(warnings.length, 17);
});

test('does not reuse a stale cached bundle after a failed load and mtime reversion', async (t) => {
  const directory = makeTempDirectory(t);
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(String(message));
  t.after(() => { console.warn = originalWarn; });

  const bundlePath = writeBundle(directory, `
    module.exports = { formatVersion: 1, decodeResponse() {
      return { outcome: 'decoded', body: { version: 1 } };
    } };
  `);
  const originalMtime = fs.statSync(bundlePath).mtime;

  await sendRequest(makeRequest('cache-prime', bundlePath));
  const original = makeResponse('cache-prime');
  await sendResponse(original.response);
  assert.deepEqual(JSON.parse(original.replacement.toString()), { version: 1 });

  fs.writeFileSync(bundlePath, 'module.exports = { formatVersion: 99 };');
  const changedMtime = new Date(originalMtime.getTime() + 5000);
  fs.utimesSync(bundlePath, changedMtime, changedMtime);
  await sendRequest(makeRequest('invalid-reload', bundlePath));
  const invalid = makeResponse('invalid-reload');
  await sendResponse(invalid.response);
  assert.equal(invalid.replacement, undefined);

  fs.writeFileSync(bundlePath, `
    module.exports = { formatVersion: 1, decodeResponse() {
      return { outcome: 'decoded', body: { version: 3 } };
    } };
  `);
  fs.utimesSync(bundlePath, originalMtime, originalMtime);
  await sendRequest(makeRequest('mtime-reverted', bundlePath));
  const reverted = makeResponse('mtime-reverted');
  await sendResponse(reverted.response);
  assert.deepEqual(JSON.parse(reverted.replacement.toString()), { version: 3 });
  assert.equal(warnings.length, 1);
  assert.doesNotMatch(warnings[0], /bundle\.cjs/);
});

test('caches failed bundle loads by path and mtime, then reloads after a change', async (t) => {
  const directory = makeTempDirectory(t);
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(String(message));
  t.after(() => { console.warn = originalWarn; });
  const bundlePath = writeBundle(directory, `
    globalThis.__memorypackFailedLoadCount = (globalThis.__memorypackFailedLoadCount || 0) + 1;
    throw new Error('private load failure detail');
  `);
  t.after(() => { delete globalThis.__memorypackFailedLoadCount; });

  for (const requestId of ['failed-cache-1', 'failed-cache-2']) {
    await sendRequest(makeRequest(requestId, bundlePath));
    const response = makeResponse(requestId);
    await sendResponse(response.response);
    assert.equal(response.replacement, undefined);
  }
  assert.equal(globalThis.__memorypackFailedLoadCount, 1);

  const before = fs.statSync(bundlePath).mtime;
  fs.writeFileSync(bundlePath, `
    globalThis.__memorypackFailedLoadCount = (globalThis.__memorypackFailedLoadCount || 0) + 1;
    module.exports = { formatVersion: 1, decodeResponse() {
      return { outcome: 'decoded', body: { reloaded: true } };
    } };
  `);
  const changed = new Date(Math.max(Date.now() + 5000, before.getTime() + 5000));
  fs.utimesSync(bundlePath, changed, changed);

  await sendRequest(makeRequest('failed-cache-reloaded', bundlePath));
  const reloaded = makeResponse('failed-cache-reloaded');
  await sendResponse(reloaded.response);
  assert.deepEqual(JSON.parse(reloaded.replacement.toString()), { reloaded: true });
  assert.equal(globalThis.__memorypackFailedLoadCount, 2);
  assert.equal(warnings.length, 1);
  assert.doesNotMatch(warnings[0], /private|bundle\.cjs/);
});

test('expires pending requests and evicts the oldest entry above the cap', async (t) => {
  const directory = makeTempDirectory(t);
  const bundlePath = writeBundle(directory);
  const originalNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  t.after(() => { Date.now = originalNow; });

  await sendRequest(makeRequest('expired-id', bundlePath));
  now += 5 * 60 * 1000;
  const expired = makeResponse('expired-id');
  await sendResponse(expired.response);
  assert.equal(expired.replacement, undefined);

  for (let index = 0; index <= 500; index += 1) {
    await sendRequest(makeRequest(`bounded-${index}`, bundlePath));
  }
  const evicted = makeResponse('bounded-0');
  await sendResponse(evicted.response);
  assert.equal(evicted.replacement, undefined);

  const retained = makeResponse('bounded-500');
  await sendResponse(retained.response);
  assert.ok(retained.replacement);
});

test('builds a real fixture bundle with the CLI and decodes it through the plugin', async (t) => {
  const directory = makeTempDirectory(t);
  const root = path.resolve(__dirname, '../../..');
  const codecs = path.join(root, 'packages/memorypack-devtools/test/fixtures/generated');
  const routes = path.join(root, 'examples/routes.json');
  const fixtureDirectory = path.join(root, 'packages/memorypack-devtools/test/fixtures/fixtures');
  const bundlePath = path.join(directory, 'fixture-bundle.cjs');
  const cli = path.join(root, 'packages/memorypack-devtools/cli.js');
  const build = spawnSync(process.execPath, [
    cli, 'build', '--codecs', codecs, '--routes', routes, '--out', bundlePath,
  ], { encoding: 'utf8' });

  assert.equal(build.status, 0, build.stderr);
  const cases = [
    {
      requestId: 'fixture-single',
      file: 'widget.bin',
      url: 'https://localhost/api/widgets/00000000-0000-0000-0000-000000000001',
      route: 'GET widgets/{id:guid}',
      shape: 'single',
    },
    {
      requestId: 'fixture-array',
      file: 'widgets.bin',
      url: 'https://localhost/api/widgets?view=all',
      route: 'GET widgets',
      shape: 'array',
    },
    {
      requestId: 'fixture-empty-array',
      file: 'empty.bin',
      url: 'https://localhost/api/widgets',
      route: 'GET widgets',
      shape: 'array',
      empty: true,
    },
  ];

  for (const fixtureCase of cases) {
    const bytes = Uint8Array.from(fs.readFileSync(path.join(fixtureDirectory, fixtureCase.file)));
    await sendRequest(makeRequest(fixtureCase.requestId, bundlePath, 'GET', fixtureCase.url));
    const response = makeResponse(fixtureCase.requestId, { body: bytes });
    await sendResponse(response.response);

    assert.ok(response.replacement, fixtureCase.file);
    const envelope = JSON.parse(response.replacement.toString('utf8'));
    if (fixtureCase.shape === 'array') {
      assert.ok(Array.isArray(envelope.decoded), fixtureCase.file);
      if (fixtureCase.empty) assert.equal(envelope.decoded.length, 0);
    } else {
      assert.equal(envelope.decoded.$type, 'WidgetDto');
    }
    assert.equal(envelope.raw.contentType, 'application/x-memorypack');
    assert.equal(envelope.raw.byteLength, bytes.byteLength);
    assert.equal(envelope.raw.base64, Buffer.from(bytes).toString('base64'));
    assert.equal(envelope.meta.route, fixtureCase.route);
    assert.equal(envelope.meta.type, 'WidgetDto');
    assert.equal(envelope.meta.shape, fixtureCase.shape);
  }
});
