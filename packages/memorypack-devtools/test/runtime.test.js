'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createBundle, toJsonSafe } = require('../runtime');
const { compileRoutes, matchCompiledRoute } = require('../routes');

function codecFor(value, { serialize, deserialize } = {}) {
  class Codec {}
  Codec.deserialize = deserialize || (() => value);
  if (serialize !== false) Codec.serialize = serialize || (() => Uint8Array.of(1, 2));
  return Codec;
}

test('matches ASP.NET templates with prefix, constraints, optional and catch-all parameters', () => {
  const compiled = compileRoutes({
    routePrefix: 'api',
    routes: [
      { method: 'GET', template: 'widgets/{id:guid}', type: 'WidgetDto', shape: 'single' },
      { method: 'GET', template: 'reports/{year:int}/{month?}/{day?}', type: 'WidgetDto', shape: 'single' },
      { method: 'GET', template: 'files/{*path}', type: 'WidgetDto', shape: 'single' },
    ],
  });

  const widget = matchCompiledRoute(compiled, 'get', 'https://example.test/API/widgets/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/?x=1');
  assert.equal(widget.route.template, 'widgets/{id:guid}');
  assert.deepEqual(widget.params, { id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' });
  assert.equal(matchCompiledRoute(compiled, 'GET', '/api/widgets/not-a-guid'), null);
  assert.deepEqual(matchCompiledRoute(compiled, 'GET', '/api/reports/2026').params, { year: '2026' });
  assert.deepEqual(matchCompiledRoute(compiled, 'GET', '/api/reports/2026/12/20').params, {
    year: '2026',
    month: '12',
    day: '20',
  });
  assert.deepEqual(matchCompiledRoute(compiled, 'GET', '/API/files/a%20b/c').params, { path: 'a b/c' });
});

test('matches Guid.TryParse formats, whitespace and X component values', () => {
  const compiled = compileRoutes({
    routes: [{ method: 'GET', template: 'guid/{value:guid}', type: 'WidgetDto', shape: 'single' }],
  });
  const values = [
    ['3F2B8C1E5A7D4E2F9B106C4D8E2A1F00', true],
    ['3F2B8C1E-5A7D-4E2F-9B10-6C4D8E2A1F00', true],
    ['  3f2b8c1e-5a7d-4e2f-9b10-6c4d8e2a1f00  ', true],
    ['3f2b8c1e-5a7d-4e2f-9b10-6c4d8e2a1f00\n', true],
    ['\u00853f2b8c1e-5a7d-4e2f-9b10-6c4d8e2a1f00\u0085', true],
    ['\ufeff3f2b8c1e-5a7d-4e2f-9b10-6c4d8e2a1f00\ufeff', false],
    ['{3f2b8c1e-5a7d-4e2f-9b10-6c4d8e2a1f00}', true],
    ['(3f2b8c1e-5a7d-4e2f-9b10-6c4d8e2a1f00)', true],
    ['{3f2b8c1e5a7d4e2f9b106c4d8e2a1f00}', false],
    ['{0x3f2b8c1e,0x5a7d,0x4e2f,{0x9b,0x10,0x6c,0x4d,0x8e,0x2a,0x1f,0x00}}', true],
    ['{0X1,0X2,0X3,{0X4,0X5,0X6,0X7,0X8,0X9,0XA,0XB}}', true],
    ['{0x+1,0x+2,0x+3,{0x+4,0x+5,0x+6,0x+7,0x+8,0x+9,0xa,0xb}}', true],
    ['{0x0x1,0x0x2,0x0x3,{0x0x4,0x0x5,0x0x6,0x0x7,0x0x8,0x0x9,0xa,0xb}}', true],
    ['{0x+,0x2,0x3,{0x4,0x5,0x6,0x7,0x8,0x9,0xa,0xb}}', true],
    ['{0x1,0x2,0x3,{0x4,0x5,0x6,0x7,0x8,0x9,0xa,0xb}}', true],
    ['{0x0,0x0,0x0,{0x0,0x0,0x0,0x0,0x0,0x0,0x0,0x0}}', true],
    ['{ 0x1, 0x2,0x3,{0x4,0x5,0x6,0x7,0x8,0x9,0xa,0xb}}', true],
    ['{0x1,0x12345,0x3,{0x4,0x5,0x6,0x7,0x8,0x9,0xa,0xb}}', true],
    ['{0x1,0x2,0x3,{0x4,0x5,0x6,0x7,0x8,0x9,0xa,0x0b}}', true],
    ['{0x123456789,0x2,0x3,{0x4,0x5,0x6,0x7,0x8,0x9,0xa,0xb}}', false],
    ['{0x1,0x2,0x3,{0x4,0x5,0x6,0x7,0x8,0x9,0xa,0x123}}', false],
    ['3f2b8c1e5a7d4e2f9b106c4d8e2a1f0', false],
    ['3f2b8c1e-5a7d-4e2f-9b1-6c4d8e2a1f00', false],
    ['{0x1,0x2,0x3,{0x4,0x5,0x6,0x7,0x8,0x9,0xa}}', false],
  ];

  for (const [value, shouldMatch] of values) {
    assert.equal(Boolean(matchCompiledRoute(compiled, 'GET', `/guid/${encodeURIComponent(value)}`)), shouldMatch, value);
  }
});

test('accepts and rejects each supported constraint, and refuses empty path segments', () => {
  const compiled = compileRoutes({
    routes: [
      { method: 'GET', template: 'int/{value:int}', type: 'WidgetDto', shape: 'single' },
      { method: 'GET', template: 'long/{value:long}', type: 'WidgetDto', shape: 'single' },
      { method: 'GET', template: 'guid/{value:guid}', type: 'WidgetDto', shape: 'single' },
      { method: 'GET', template: 'bool/{value:bool}', type: 'WidgetDto', shape: 'single' },
      { method: 'GET', template: 'alpha/{value:alpha}', type: 'WidgetDto', shape: 'single' },
      { method: 'GET', template: 'required/{value}', type: 'WidgetDto', shape: 'single' },
      { method: 'GET', template: 'widgets', type: 'WidgetDto', shape: 'single' },
    ],
  });
  const cases = [
    ['/int/2147483647', true],
    ['/int/2147483648', false],
    ['/int/%2042', true],
    ['/int/42%20', true],
    ['/int/%0942', true],
    ['/int/42%0A', true],
    ['/int/42%00', true],
    ['/int/42%00%00', true],
    ['/int/42%20%00', true],
    ['/int/42%00%20', false],
    ['/int/%0042', false],
    ['/int/4%002', false],
    ['/int/%00', false],
    ['/int/+42', true],
    ['/int/007', true],
    ['/int/-2147483648', true],
    ['/int/-2147483649', false],
    ['/int/-', false],
    ['/int/%2B', false],
    ['/int/%20', false],
    ['/int/-%200', false],
    ['/int/%2D5', true],
    ['/int/0000000000000000000000000000000000000000000000000002147483648', false],
    ['/int/-0000000000000000000000000000000000000000000000002147483648', true],
    [`/int/${'0'.repeat(32)}`, true],
    ['/int/4%202', false],
    ['/int/1.0', false],
    ['/int/1e3', false],
    ['/int/0x10', false],
    ['/int/%D9%A1', false],
    ['/long/9223372036854775807', true],
    ['/long/9223372036854775808', false],
    ['/long/-9223372036854775808', true],
    ['/long/-9223372036854775809', false],
    ['/long/%201', true],
    ['/long/42%00', true],
    ['/long/42%00%00', true],
    ['/long/42%20%00', true],
    ['/long/42%00%20', false],
    ['/long/%0042', false],
    ['/long/4%002', false],
    ['/long/%00', false],
    [`/long/${'0'.repeat(32)}`, true],
    ['/guid/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', true],
    [`/guid/${'a'.repeat(32)}`, true],
    ['/guid/not-a-guid', false],
    ['/bool/TRUE', true],
    ['/bool/%20true', true],
    ['/bool/true%20', true],
    ['/bool/true%0A', true],
    ['/bool/true%00', true],
    ['/bool/%00false', true],
    ['/bool/true%00x', false],
    ['/bool/tRuE', true],
    ['/bool/yes', false],
    ['/bool/1', false],
    ['/bool/0', false],
    ['/alpha/AbCd', true],
    ['/alpha/abc%0A', true],
    [`/alpha/${'a'.repeat(32)}`, true],
    ['/alpha/abc1', false],
    ['/alpha/%C3%A9', false],
    ['/alpha/%C3%9F', false],
  ];
  for (const [url, shouldMatch] of cases) {
    assert.equal(Boolean(matchCompiledRoute(compiled, 'GET', url)), shouldMatch, url);
  }
  assert.equal(matchCompiledRoute(compiled, 'GET', '/required//value'), null);
  assert.equal(matchCompiledRoute(compiled, 'GET', 'https://host//widgets'), null);
  assert.ok(matchCompiledRoute(compiled, 'GET', '/widgets/'));
});

test('prefers routes by total literal count, then total constrained count', () => {
  const literalRoutes = compileRoutes({
    routes: [
      { method: 'GET', template: '{x}/fixed/end', type: 'WidgetDto', shape: 'single' },
      { method: 'GET', template: 'fixed/{y}/{z}', type: 'WidgetDto', shape: 'single' },
    ],
  });
  assert.equal(matchCompiledRoute(literalRoutes, 'GET', '/fixed/fixed/end').route.template, '{x}/fixed/end');

  const constrainedRoutes = compileRoutes({
    routes: [
      { method: 'GET', template: 'widgets/{id}', type: 'WidgetDto', shape: 'single' },
      { method: 'GET', template: 'widgets/{id:int}', type: 'WidgetDto', shape: 'single' },
    ],
  });
  assert.equal(matchCompiledRoute(constrainedRoutes, 'GET', '/widgets/42').route.template, 'widgets/{id:int}');
});

test('rejects duplicate normalized routes and unsupported route syntax', () => {
  const route = (template) => ({
    method: 'GET',
    template,
    type: 'WidgetDto',
    shape: 'single',
  });
  assert.throws(() => compileRoutes({ routes: [route('widgets/{id}'), route('widgets/{name}')] }), /Ambiguous route/);
  assert.doesNotThrow(() => compileRoutes({ routes: [route('widgets/{id:int}'), route('widgets/{name:long}')] }));
  assert.throws(() => compileRoutes({ routes: [route('widgets/{id:regex}')] }), /unsupported route constraint/);
  assert.throws(() => compileRoutes({ routes: [route('widgets?expand=true')] }), /query or fragment/);
  assert.throws(() => compileRoutes({ routes: [route('widgets/{id?}/details')] }), /trailing segments/);
  assert.throws(() => compileRoutes({ routePrefix: 0, routes: [route('widgets')] }), /routePrefix must be a string/);
});

test('rejects optional routes that overlap GUID, alpha, int and long constraints in either order', () => {
  const route = (template) => ({
    method: 'GET',
    template,
    type: 'WidgetDto',
    shape: 'single',
  });
  for (const constraint of ['alpha', 'int', 'long']) {
    const guidOptional = route(`items/{id:guid?}`);
    const other = route(`items/{id:${constraint}}`);
    assert.throws(() => compileRoutes({ routes: [guidOptional, other] }), /Ambiguous route/);
    assert.throws(() => compileRoutes({ routes: [other, guidOptional] }), /Ambiguous route/);
  }
});

test('GUID and integer constraints both accept zero-padded numeric GUIDs', () => {
  const compiled = compileRoutes({
    routes: ['guid', 'int', 'long'].map((constraint) => ({
      method: 'GET',
      template: `${constraint}/{id:${constraint}}`,
      type: 'WidgetDto',
      shape: 'single',
    })),
  });
  // Leading zeros make these valid GUIDs without exceeding integer limits.
  for (const value of ['00000000000000000000000000000000', '00000000000000000000000000000001',
    '00000000000000000000000000000042']) {
    for (const constraint of ['guid', 'int', 'long']) {
      assert.ok(matchCompiledRoute(compiled, 'GET', `/${constraint}/${value}`), `${constraint}: ${value}`);
    }
  }
});

test('decodes with the mapped generated-style codec and includes the versioned envelope', () => {
  class WidgetDto {
    constructor() {
      this.id = 'sample';
      this.bigNumber = 9007199254740993n;
      this.createdAt = new Date('2026-01-02T03:04:05.000Z');
      this.tags = new Set(['one', 'two']);
    }
  }
  WidgetDto.deserialize = (bytes) => {
    assert.ok(bytes instanceof ArrayBuffer);
    return new WidgetDto();
  };
  WidgetDto.serialize = () => Uint8Array.of(8, 9);

  const bundle = createBundle({
    routePrefix: 'api',
    routes: [{ method: 'GET', template: 'widgets/{id:guid}', type: 'WidgetDto', shape: 'single' }],
  }, { WidgetDto });
  const bytes = Buffer.from([8, 9]);
  const result = bundle.decodeResponse({
    method: 'GET',
    url: 'https://example.test/api/widgets/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee?secret=ignored',
    bytes,
  });

  assert.equal(bundle.formatVersion, 1);
  assert.equal(bundle.toolVersion, '0.1.0-alpha.0');
  assert.deepEqual(bundle.routes, [{
    method: 'GET',
    template: 'widgets/{id:guid}',
    type: 'WidgetDto',
    shape: 'single',
  }]);
  assert.equal(bundle.matchRoute('GET', '/api/widgets/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee').route.template, 'widgets/{id:guid}');
  assert.deepEqual(result, {
    outcome: 'decoded',
    body: {
      decoded: {
        $type: 'WidgetDto',
        id: 'sample',
        bigNumber: '9007199254740993',
        createdAt: '2026-01-02T03:04:05.000Z',
        tags: ['one', 'two'],
      },
      raw: {
        contentType: 'application/x-memorypack',
        byteLength: 2,
        base64: 'CAk=',
      },
      meta: {
        route: 'GET widgets/{id:guid}',
        type: 'WidgetDto',
        shape: 'single',
        warnings: [],
      },
    },
  });
});

test('returns unmapped and error outcomes without throwing', () => {
  const bundle = createBundle({
    routes: [{ method: 'GET', template: 'items', type: 'WidgetDto', shape: 'single' }],
  }, {
    WidgetDto: codecFor(null, {
      deserialize: () => { throw new Error('bad payload'); },
    }),
  });
  assert.deepEqual(bundle.decodeResponse({ method: 'POST', url: '/items', bytes: Uint8Array.of() }), { outcome: 'unmapped' });
  assert.deepEqual(bundle.decodeResponse({ method: 'GET', url: '/other', bytes: [] }), { outcome: 'unmapped' });
  assert.deepEqual(bundle.decodeResponse({ method: 'GET', url: '/items', bytes: Uint8Array.of() }), {
    outcome: 'error',
    route: { method: 'GET', template: 'items', type: 'WidgetDto', shape: 'single' },
    message: 'bad payload',
  });
  assert.deepEqual(bundle.decodeResponse({ method: 'GET', url: '/items', bytes: 'not bytes' }).outcome, 'error');
});

test('contains hostile error objects in decoder and serializer failures', () => {
  const hostileError = Object.create(null);
  Object.defineProperty(hostileError, 'message', {
    get() { throw new Error('hostile getter'); },
  });
  const routes = {
    routes: [{ method: 'GET', template: 'items', type: 'WidgetDto', shape: 'single' }],
  };
  const decoderError = createBundle(routes, {
    WidgetDto: codecFor(null, { deserialize: () => { throw hostileError; } }),
  }).decodeResponse({ method: 'GET', url: '/items', bytes: Uint8Array.of(1) });
  assert.equal(decoderError.outcome, 'error');
  assert.equal(decoderError.message, 'MemoryPack decoding failed.');

  const serializerError = createBundle(routes, {
    WidgetDto: codecFor({}, { serialize: () => { throw hostileError; } }),
  }).decodeResponse({ method: 'GET', url: '/items', bytes: Uint8Array.of(1) });
  assert.equal(serializerError.outcome, 'decoded');
  assert.deepEqual(serializerError.body.meta.warnings, [
    'Re-encoding failed: Unknown serializer error.',
  ]);
});

test('compares round-trip lengths only and warns when serialization is unavailable or fails', () => {
  const routes = { routes: [{ method: 'GET', template: 'items', type: 'WidgetDto', shape: 'single' }] };
  const mismatch = createBundle(routes, {
    WidgetDto: codecFor({}, { serialize: () => Uint8Array.of(1) }),
  }).decodeResponse({ method: 'GET', url: '/items', bytes: Uint8Array.of(1, 2, 3) });
  assert.deepEqual(mismatch.body.meta.warnings, [
    'Re-encoded length 1 differs from payload length 3; the payload may be truncated, padded or a different type.',
  ]);

  const noSerializer = createBundle(routes, { WidgetDto: codecFor({}, { serialize: false }) })
    .decodeResponse({ method: 'GET', url: '/items', bytes: Uint8Array.of(1) });
  assert.match(noSerializer.body.meta.warnings[0], /Re-encoding failed: Serializer is unavailable/);

  const throwingSerializer = createBundle(routes, {
    WidgetDto: codecFor({}, { serialize: () => { throw new Error('serialize error'); } }),
  }).decodeResponse({ method: 'GET', url: '/items', bytes: Uint8Array.of(1) });
  assert.match(throwingSerializer.body.meta.warnings[0], /Re-encoding failed: serialize error/);
  assert.equal(throwingSerializer.outcome, 'decoded');
});

test('converts special values safely, including dangerous map keys and cycles', () => {
  const circular = { value: undefined, score: Infinity, bytes: Uint8Array.of(1, 2) };
  circular.self = circular;
  const map = new Map([
    ['__proto__', 'safe'],
    [NaN, 'not-a-number'],
    [{ key: true }, 'entry'],
  ]);
  const warnings = [];
  const safe = toJsonSafe({
    invalidDate: new Date(Number.NaN),
    circular,
    map,
  }, warnings);
  assert.equal(safe.invalidDate, null);
  assert.equal(safe.circular.value, null);
  assert.equal(safe.circular.score, 'Infinity');
  assert.equal(safe.circular.bytes, 'AQI=');
  assert.equal(safe.circular.self, null);
  assert.equal(safe.map[0][0], '__proto__');
  assert.equal(safe.map[1][0], 'NaN');
  assert.equal(safe.map[2][0].key, true);
  assert.ok(warnings.some((warning) => warning.includes('Invalid Date')));
  assert.ok(warnings.some((warning) => warning.includes('Circular value')));

  const simpleMap = toJsonSafe(new Map([['__proto__', 1], [4, 2]]), []);
  assert.equal(Object.hasOwn(simpleMap, '__proto__'), true);
  assert.equal(simpleMap.__proto__, 1);
  assert.equal(simpleMap['4'], 2);
});

test('preserves object Map keys without stringifying them', () => {
  const nullPrototypeKey = Object.create(null);
  const nonCallableToStringKey = { toString: 1 };
  const safe = toJsonSafe(new Map([
    [nullPrototypeKey, 'null prototype'],
    [nonCallableToStringKey, 'non-callable toString'],
  ]), []);

  assert.deepEqual(safe, [
    [{}, 'null prototype'],
    [{ toString: 1 }, 'non-callable toString'],
  ]);
});

test('uses the prototype constructor when an instance shadows it', () => {
  class Shape {
    constructor() {
      this.constructor = 'not a constructor';
      this.radius = 2;
    }
  }
  assert.deepEqual(toJsonSafe(new Shape(), []), {
    $type: 'Shape',
    constructor: 'not a constructor',
    radius: 2,
  });

  const prototype = Object.create(Object.prototype, {
    constructor: { get() { throw new Error('inaccessible'); } },
  });
  assert.deepEqual(toJsonSafe(Object.create(prototype), []), { $type: 'Object' });
});

test('validates required shape-specific decoder methods at bundle creation', () => {
  assert.throws(() => createBundle({
    routes: [{ method: 'GET', template: 'items', type: 'WidgetDto', shape: 'array' }],
  }, { WidgetDto: class WidgetDto { static deserialize() {} } }), /deserializeArray/);
});
