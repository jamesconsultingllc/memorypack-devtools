'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { performance } = require('node:perf_hooks');
const { compileRoutes, decodeUrlPath, matchCompiledRoute } = require('../routes');

function route(method, template) {
  return { method, template, type: 'WidgetDto', shape: 'single' };
}

test('extracts paths from absolute, host:port, and schemeless URLs', () => {
  const compiled = compileRoutes({
    routes: [route('GET', 'api/widgets/{id}')],
  });
  const urls = [
    'http://example.test:8443/api/widgets/a%2Fb?expand=true#details',
    'localhost:5000/api/widgets/a%2Fb?expand=true#details',
    'example.com/api/widgets/a%2Fb?expand=true#details',
    '/api/widgets/a%2Fb?expand=true#details',
    'localhost/api/widgets/a%2Fb?expand=true#details',
    'myhost/api/widgets/a%2Fb?expand=true#details',
    '[::1]/api/widgets/a%2Fb?expand=true#details',
  ];
  for (const url of urls) {
    assert.deepEqual(matchCompiledRoute(compiled, 'GET', url).params, { id: 'a/b' }, url);
  }
  assert.deepEqual(decodeUrlPath('http://example.test:8443/api/widgets/a%2Fb?x=1#part'), [
    'api', 'widgets', 'a/b',
  ]);
  assert.deepEqual(decodeUrlPath('myhost/api/widgets/a%2Fb'), ['api', 'widgets', 'a/b']);
});

test('requires a leading slash for schemeless relative paths', () => {
  const compiled = compileRoutes({
    routes: [
      route('GET', 'api/widgets/{id}'),
      route('GET', 'widgets/{id}'),
    ],
  });
  assert.equal(
    matchCompiledRoute(compiled, 'GET', 'api/widgets/abc').route.template,
    'widgets/{id}',
  );
  assert.equal(
    matchCompiledRoute(compiled, 'GET', '/api/widgets/abc').route.template,
    'api/widgets/{id}',
  );
  const hostRoute = compileRoutes({ routes: [route('GET', 'evilhost/api/widgets/{id}')] });
  assert.equal(
    matchCompiledRoute(hostRoute, 'GET', 'evilhost/api/widgets/abc'),
    null,
  );
  assert.equal(
    matchCompiledRoute(hostRoute, 'GET', '/evilhost/api/widgets/abc').route.template,
    'evilhost/api/widgets/{id}',
  );
});

test('ignores query and fragment while keeping encoded slashes inside their segment', () => {
  const compiled = compileRoutes({
    routes: [route('GET', 'widgets/{*path}')],
  });
  assert.deepEqual(
    matchCompiledRoute(compiled, 'GET', '/widgets/part%2Fname/more?ignored=1#ignored').params,
    { path: 'part/name/more' },
  );
  assert.equal(matchCompiledRoute(compiled, 'POST', '/widgets/part%2Fname'), null);
});

test('rejects same-method optional route collisions but permits different methods', () => {
  assert.throws(() => compileRoutes({
    routes: [route('GET', 'widgets'), route('GET', 'widgets/{id?}')],
  }), /Ambiguous route/);
  assert.doesNotThrow(() => compileRoutes({
    routes: [route('GET', 'widgets'), route('POST', 'widgets/{id?}')],
  }));
  assert.doesNotThrow(() => compileRoutes({
    routes: [route('GET', 'widgets/{id:int?}'), route('GET', 'widgets/{name:alpha}')],
  }));
});

test('allows routes with overlapping-looking but disjoint path patterns', () => {
  const routePairs = [
    [route('GET', 'items/{id:guid}'), route('GET', 'items/{id:int}/details')],
    [route('GET', '{x:alpha}'), route('GET', '{x:int}')],
    [route('GET', 'items/{id:guid?}'), route('GET', 'items/{b:bool}')],
  ];

  for (const routes of routePairs) {
    assert.doesNotThrow(() => compileRoutes({ routes }));
  }
});

test('detects optional constraint overlaps in either declaration order', () => {
  for (const [optional, required] of [
    ['x/{a:int?}', 'x/{b:long}'],
    ['x/{a:bool?}', 'x/{b:alpha}'],
  ]) {
    const routes = [route('GET', optional), route('GET', required)];
    assert.throws(() => compileRoutes({ routes }), /Ambiguous route/);
    assert.throws(() => compileRoutes({ routes: routes.reverse() }), /Ambiguous route/);
  }
  const disjoint = [route('GET', 'x/{a:int}/y'), route('GET', 'x/{b:alpha?}')];
  assert.doesNotThrow(() => compileRoutes({ routes: disjoint }));
  assert.doesNotThrow(() => compileRoutes({ routes: disjoint.reverse() }));
});

test('rejects leading and repeated trailing empty path segments', () => {
  const compiled = compileRoutes({ routes: [route('GET', 'widgets')] });

  assert.equal(matchCompiledRoute(compiled, 'GET', '//widgets'), null);
  assert.equal(matchCompiledRoute(compiled, 'GET', '/widgets//'), null);
  assert.equal(matchCompiledRoute(compiled, 'GET', 'localhost:5000/widgets').route.template, 'widgets');
  assert.equal(matchCompiledRoute(compiled, 'GET', '/widgets/').route.template, 'widgets');
  assert.equal(decodeUrlPath('/a//../b'), null);
  assert.doesNotThrow(() => compileRoutes({
    routePrefix: 'api//',
    routes: [route('GET', 'widgets//')],
  }));
});

test('matches long untrusted paths in linear time', () => {
  const compiled = compileRoutes({ routes: [route('GET', 'widgets/{id:guid}')] });
  const longGuidSegment = `/widgets/${'a'.repeat(1_000_000)}`;
  let started = performance.now();
  assert.equal(matchCompiledRoute(compiled, 'GET', longGuidSegment), null);
  assert.ok(performance.now() - started < 500, 'long GUID segment should match in under 500 ms');

  const manySegments = `/widgets/${Array(500_000).fill('x').join('/')}`;
  started = performance.now();
  assert.equal(matchCompiledRoute(compiled, 'GET', manySegments), null);
  assert.ok(performance.now() - started < 500, '500,000 path segments should match in under 500 ms');
});

test('matches long integer constraint inputs in linear time', () => {
  const inputs = [
    [encodeURIComponent(`${' '.repeat(999_999)}1`), true, 'whitespace'],
    ['0'.repeat(1_000_000), true, 'zero digits'],
    ['9'.repeat(1_000_000), false, 'overflowing digits'],
    ['+'.repeat(1_000_000), false, 'signs'],
  ];
  for (const constraint of ['int', 'long']) {
    const compiled = compileRoutes({ routes: [route('GET', `values/{id:${constraint}}`)] });
    for (const [value, expected, label] of inputs) {
      const url = `/values/${value}`;
      const started = performance.now();
      assert.equal(Boolean(matchCompiledRoute(compiled, 'GET', url)), expected, `${constraint}: ${label}`);
      assert.ok(performance.now() - started < 500, `${constraint} ${label} should match in under 500 ms`);
    }
  }
});

test('preserves deterministic literal and constrained precedence for optional routes', () => {
  const literalRoutes = compileRoutes({
    routes: [route('GET', 'widgets/{id?}'), route('GET', 'widgets/new')],
  });
  assert.equal(matchCompiledRoute(literalRoutes, 'GET', '/widgets/new').route.template, 'widgets/new');

  const constrainedRoutes = compileRoutes({
    routes: [route('GET', 'widgets/{id?}'), route('GET', 'widgets/{value:int}')],
  });
  assert.equal(
    matchCompiledRoute(constrainedRoutes, 'GET', '/widgets/42').route.template,
    'widgets/{value:int}',
  );
});

test('allows disjoint constrained routes and returns null for a wrong method', () => {
  const compiled = compileRoutes({
    routes: [route('GET', 'values/{id:int}'), route('GET', 'values/{name:alpha}')],
  });
  assert.equal(matchCompiledRoute(compiled, 'POST', '/values/123'), null);
  assert.equal(matchCompiledRoute(compiled, 'GET', '/values/123').route.template, 'values/{id:int}');
  assert.equal(matchCompiledRoute(compiled, 'GET', '/values/abc').route.template, 'values/{name:alpha}');
});

test('normalizes literal and percent-encoded dot segments without decoding path separators', () => {
  assert.deepEqual(decodeUrlPath('/api/./widgets/a/../b'), ['api', 'widgets', 'b']);
  assert.deepEqual(decodeUrlPath('/api/%2e/widgets/%2E%2e/widgets/a%2Fb'), [
    'api', 'widgets', 'a/b',
  ]);
  const compiled = compileRoutes({ routes: [route('GET', 'api/widgets/{id}') ] });
  assert.deepEqual(
    matchCompiledRoute(compiled, 'GET', '/api/./widgets/a%2Fb').params,
    { id: 'a/b' },
  );
});

test('rejects raw control characters in URLs but permits percent-encoded controls', () => {
  const compiled = compileRoutes({
    routes: [route('GET', 'ab'), route('GET', 'widgets/{id}')],
  });
  assert.equal(matchCompiledRoute(compiled, 'GET', 'http://host/a\nb'), null);
  assert.equal(matchCompiledRoute(compiled, 'GET', 'host/a\nb'), null);
  assert.equal(matchCompiledRoute(compiled, 'GET', 'http://host/a\u2028b'), null);
  assert.equal(matchCompiledRoute(compiled, 'GET', 'host/a\u2029b'), null);
  assert.deepEqual(matchCompiledRoute(compiled, 'GET', '/widgets/a%0Ab').params, {
    id: 'a\nb',
  });
  assert.deepEqual(matchCompiledRoute(compiled, 'GET', '/widgets/a%E2%80%A8b').params, {
    id: 'a\u2028b',
  });
});
