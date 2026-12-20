'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { build, parseArgs, validateCodecFiles } = require('../cli');

const packageRoot = path.resolve(__dirname, '..');
const cliPath = path.join(packageRoot, 'cli.js');

function runCli(args) {
  return spawnSync(process.execPath, [cliPath, ...args], { encoding: 'utf8' });
}

function makeTempDirectory(t) {
  const directory = fs.mkdtempSync(path.join(__dirname, '.cli-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('supports the required command and help-first invocation', () => {
  assert.equal(parseArgs(['--help']).help, true);
  assert.equal(parseArgs(['build', '--codecs', 'generated', '--routes', 'routes.json', '--out', 'bundle.cjs']).command, 'build');
  const help = runCli(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--codecs <dir>/);
  const missing = runCli(['build', '--codecs', 'generated', '--routes', 'routes.json']);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /requires --codecs, --routes, and --out/);
});

test('rejects codec files without the correct exported static decoder', (t) => {
  const directory = makeTempDirectory(t);
  const codecs = path.join(directory, 'codecs');
  fs.mkdirSync(codecs);
  fs.writeFileSync(path.join(codecs, 'Wrong.ts'), `
    export class Other { static deserialize() {} }
    export class Wrong { /* static deserialize() {} */ }
  `);
  const routes = path.join(directory, 'routes.json');
  fs.writeFileSync(routes, JSON.stringify({
    routes: [{ method: 'GET', template: 'items', type: 'Wrong', shape: 'single' }],
  }));
  const result = runCli(['build', '--codecs', codecs, '--routes', routes, '--out', path.join(directory, 'bundle.cjs')]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /must declare static deserialize/);
});

test('reports clear build errors for ambiguous routes, invalid schemas, and invalid codecs', (t) => {
  const directory = makeTempDirectory(t);
  const codecs = path.join(directory, 'codecs');
  fs.mkdirSync(codecs);
  const routes = path.join(directory, 'routes.json');
  const output = path.join(directory, 'bundle.cjs');
  const runBuild = (configuration) => {
    fs.writeFileSync(routes, JSON.stringify(configuration));
    return runCli(['build', '--codecs', codecs, '--routes', routes, '--out', output]);
  };
  const route = { method: 'GET', template: 'items', type: 'Widget', shape: 'single' };

  const ambiguous = runBuild({ routes: [route, { ...route }] });
  assert.notEqual(ambiguous.status, 0);
  assert.match(ambiguous.stderr, /memorypack-devtools: Ambiguous route: GET items\./);

  const invalidSchema = runBuild({ routes: [{ ...route, shape: 'many' }] });
  assert.notEqual(invalidSchema.status, 0);
  assert.match(invalidSchema.stderr, /memorypack-devtools: Route at index 0 shape must be "single" or "array"\./);

  const missingCodec = runBuild({ routes: [route] });
  assert.notEqual(missingCodec.status, 0);
  assert.match(missingCodec.stderr, /memorypack-devtools: Codec file not found for type "Widget":/);

  fs.writeFileSync(path.join(codecs, 'Widget.ts'), `
    export class Widget {
      static deserialize(_bytes: ArrayBuffer): Widget { return new Widget(); }
    }
  `);
  const missingArrayDecoder = runBuild({ routes: [{ ...route, shape: 'array' }] });
  assert.notEqual(missingArrayDecoder.status, 0);
  assert.match(missingArrayDecoder.stderr, /memorypack-devtools: .*must declare static deserializeArray\(\) for shape "array"\./);
});

test('requires implemented direct static decoders at build time without executing codec code', async () => {
  const directory = path.join(packageRoot, 'in-memory-codecs');
  const sourcePath = path.join(directory, 'Nested.ts');
  const routesPath = path.join(directory, 'routes.json');
  const originals = {
    existsSync: fs.existsSync,
    statSync: fs.statSync,
    readFileSync: fs.readFileSync,
  };
  let source = `
    export class Nested {
      helper() { class Inner { static deserialize() {} } }
      static { class InnerArray { static deserializeArray() {} } }
    }
  `;
  const routes = {
    routes: [{ method: 'GET', template: 'items', type: 'Nested', shape: 'single' }],
  };
  fs.existsSync = (file) => file === directory || file === sourcePath || originals.existsSync(file);
  fs.statSync = (file, ...args) => file === directory ? { isDirectory: () => true } :
    file === sourcePath ? { isFile: () => true } : originals.statSync(file, ...args);
  fs.readFileSync = (file, ...args) => file === sourcePath ? source :
    file === routesPath ? JSON.stringify(routes) : originals.readFileSync(file, ...args);
  try {
    await assert.rejects(
      build({ codecs: directory, routes: routesPath, out: path.join(directory, 'bundle.cjs') }),
      /must declare static deserialize\(\)/,
    );
    routes.routes[0].shape = 'array';
    await assert.rejects(
      build({ codecs: directory, routes: routesPath, out: path.join(directory, 'bundle.cjs') }),
      /must declare static deserializeArray\(\)/,
    );
    source = `export class Nested {
      static deserialize(bytes: ArrayBuffer): Nested;
      static deserializeArray(bytes: ArrayBuffer): Nested[];
    }`;
    for (const shape of ['single', 'array']) {
      routes.routes[0].shape = shape;
      await assert.rejects(
        build({ codecs: directory, routes: routesPath, out: path.join(directory, 'bundle.cjs') }),
        /must declare static deserialize/,
      );
    }

    source = `export class Nested {
      static deserialize(bytes: ArrayBuffer): Nested;
      static deserialize(bytes: ArrayBuffer): Nested { return new Nested(); }
      static deserializeArray(bytes: ArrayBuffer): Nested[];
      static deserializeArray(bytes: ArrayBuffer): Nested[] { return []; }
    }`;
    for (const shape of ['single', 'array']) {
      routes.routes[0].shape = shape;
      assert.doesNotThrow(() => validateCodecFiles(directory, [{ route: routes.routes[0] }]));
    }
  } finally {
    Object.assign(fs, originals);
  }
});

test('validates codecs after regex literals and postfix increment or decrement division', () => {
  const directory = path.join(packageRoot, 'in-memory-codecs');
  const sourcePath = path.join(directory, 'Widget.ts');
  const originals = {
    existsSync: fs.existsSync,
    statSync: fs.statSync,
    readFileSync: fs.readFileSync,
  };
  const sources = [`
    const leftBrace = /\\{/;
    const braces = /[{}\\/]/;
    const ratio = 8 / 2;
    export class Widget {
      static deserialize(bytes: ArrayBuffer): Widget { return new Widget(); }
    }
  `, `
    let count = 8;
    const half = count++ / 2;
    const otherHalf = count-- / 2;
    export class Widget {
      static deserialize(bytes: ArrayBuffer): Widget { return new Widget(); }
    }
  `, `
    let count = 8;
    export class Widget { static deserialize(bytes: ArrayBuffer): Widget { const half = count++ / 2; return new Widget(); } }
  `, `
    let count = 8;
    export class Widget { static deserialize(bytes: ArrayBuffer): Widget { const half = count-- / 2; return new Widget(); } }
  `];
  let source;
  fs.existsSync = (file) => file === sourcePath || originals.existsSync(file);
  fs.statSync = (file, ...args) => file === sourcePath ? { isFile: () => true } : originals.statSync(file, ...args);
  fs.readFileSync = (file, ...args) => file === sourcePath ? source : originals.readFileSync(file, ...args);
  try {
    for (source of sources) {
      assert.doesNotThrow(() => validateCodecFiles(directory, [{
        route: { type: 'Widget', shape: 'single' },
      }]));
    }
  } finally {
    Object.assign(fs, originals);
  }
});

test('rejects dynamic requires instead of emitting a runtime external dependency', (t) => {
  const directory = makeTempDirectory(t);
  const codecs = path.join(directory, 'codecs');
  fs.mkdirSync(codecs);
  fs.writeFileSync(path.join(codecs, 'Dynamic.ts'), `
    declare const dependencyName: string;
    export class Dynamic {
      static deserialize(_bytes: ArrayBuffer): Dynamic {
        require(dependencyName);
        return new Dynamic();
      }
    }
  `);
  const routes = path.join(directory, 'routes.json');
  fs.writeFileSync(routes, JSON.stringify({
    routes: [{ method: 'GET', template: 'items', type: 'Dynamic', shape: 'single' }],
  }));
  const result = runCli(['build', '--codecs', codecs, '--routes', routes, '--out', path.join(directory, 'bundle.cjs')]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /require|dynamic/i);
});

test('rejects unresolved non-builtin imports and permits builtin externals', (t) => {
  const directory = makeTempDirectory(t);
  const codecs = path.join(directory, 'codecs');
  fs.mkdirSync(codecs);
  const routes = path.join(directory, 'routes.json');

  fs.writeFileSync(path.join(codecs, 'External.ts'), `
    import { value } from 'not-a-builtin-package';
    export class External {
      static deserialize(_bytes: ArrayBuffer): External { return value; }
    }
  `);
  fs.writeFileSync(routes, JSON.stringify({
    routes: [{ method: 'GET', template: 'items', type: 'External', shape: 'single' }],
  }));
  const rejected = runCli(['build', '--codecs', codecs, '--routes', routes, '--out', path.join(directory, 'external.cjs')]);
  assert.notEqual(rejected.status, 0);

  fs.writeFileSync(path.join(codecs, 'Builtin.ts'), `
    import * as fs from 'node:fs';
    export class Builtin {
      static deserialize(_bytes: ArrayBuffer): Builtin { fs.existsSync('/not-used'); return new Builtin(); }
    }
  `);
  fs.writeFileSync(routes, JSON.stringify({
    routes: [{ method: 'GET', template: 'items', type: 'Builtin', shape: 'single' }],
  }));
  const output = path.join(directory, 'builtin.cjs');
  const accepted = runCli(['build', '--codecs', codecs, '--routes', routes, '--out', output]);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(fs.readFileSync(output, 'utf8'), /node:fs/);
});

test('validates dollar-suffixed codec identifiers and does not require serialization', (t) => {
  const directory = makeTempDirectory(t);
  const codecs = path.join(directory, 'codecs');
  fs.mkdirSync(codecs);
  fs.writeFileSync(path.join(codecs, '$Widget.ts'), `
    export class $Widget {
      static deserialize(_bytes: ArrayBuffer): $Widget { return new $Widget(); }
    }
  `);
  const routes = path.join(directory, 'routes.json');
  fs.writeFileSync(routes, JSON.stringify({
    routes: [{ method: 'GET', template: 'items', type: '$Widget', shape: 'single' }],
  }));
  const output = path.join(directory, 'bundle.cjs');
  const result = runCli(['build', '--codecs', codecs, '--routes', routes, '--out', output]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(require(output).routes[0].type, '$Widget');
});

test('builds a self-contained fixture bundle and decodes each supplied binary shape', (t) => {
  const directory = makeTempDirectory(t);
  const codecs = path.join(packageRoot, 'test/fixtures/generated');
  const routes = path.resolve(packageRoot, '../../examples/routes.json');
  const output = path.join(directory, 'fixture-runtime.cjs');
  const build = runCli(['build', '--codecs', codecs, '--routes', routes, '--out', output]);
  assert.equal(build.status, 0, build.stderr);

  const bundle = require(output);
  const bundleSource = fs.readFileSync(output, 'utf8');
  assert.doesNotMatch(bundleSource, /\brequire\(["'](?!node:)/);
  assert.equal(bundle.formatVersion, 1);
  assert.equal(bundle.toolVersion, '0.1.0-alpha.0');
  assert.deepEqual(bundle.routes, [
    { method: 'GET', template: 'widgets', type: 'WidgetDto', shape: 'array' },
    { method: 'GET', template: 'widgets/{id:guid}', type: 'WidgetDto', shape: 'single' },
  ]);
  assert.deepEqual(bundle.matchRoute('GET', '/API/widgets/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/'), {
    route: bundle.routes[1],
    params: { id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' },
  });

  const fixtures = path.join(packageRoot, 'test/fixtures/fixtures');
  const widgetsBytes = Uint8Array.from(fs.readFileSync(path.join(fixtures, 'widgets.bin')));
  const widgetBytes = Uint8Array.from(fs.readFileSync(path.join(fixtures, 'widget.bin')));
  const emptyBytes = Uint8Array.from(fs.readFileSync(path.join(fixtures, 'empty.bin')));
  const widgets = bundle.decodeResponse({ method: 'GET', url: '/api/widgets', bytes: widgetsBytes });
  const widget = bundle.decodeResponse({
    method: 'GET',
    url: '/api/widgets/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    bytes: widgetBytes,
  });
  const empty = bundle.decodeResponse({ method: 'GET', url: '/api/widgets', bytes: emptyBytes });

  for (const result of [widgets, widget, empty]) {
    assert.equal(result.outcome, 'decoded', result.message);
    assert.equal(result.body.raw.contentType, 'application/x-memorypack');
    assert.equal(result.body.raw.base64, Buffer.from(result.body.raw.base64, 'base64').toString('base64'));
  }
  assert.ok(Array.isArray(widgets.body.decoded));
  assert.deepEqual(widget.body.decoded, {
    $type: 'WidgetDto',
    id: '3f2b8c1e-5a7d-4e2f-9b10-6c4d8e2a1f00',
    name: 'Sample widget',
    count: 42,
    bigNumber: '9007199254740993',
    price: 19.99,
    createdAt: '2026-12-19T15:30:00.000Z',
    tags: ['alpha', 'beta'],
    blob: 'AQID+g==',
    note: null,
    shape: { $type: 'CircleShape', radius: 2.5 },
  });
  assert.equal(widgets.body.decoded[1].shape.$type, 'SquareShape');
  assert.deepEqual(empty.body.decoded, []);

  const truncated = bundle.decodeResponse({
    method: 'GET',
    url: '/api/widgets/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    bytes: widgetBytes.slice(0, -1),
  });
  assert.equal(truncated.outcome, 'error');
  const paddedBytes = Uint8Array.from([...widgetBytes, 1, 2, 3]);
  const padded = bundle.decodeResponse({
    method: 'GET',
    url: '/api/widgets/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    bytes: paddedBytes,
  });
  assert.equal(padded.outcome, 'decoded');
  assert.deepEqual(padded.body.meta.warnings, [
    `Re-encoded length ${widgetBytes.byteLength} differs from payload length ${paddedBytes.byteLength}; the payload may be truncated, padded or a different type.`,
  ]);
});
