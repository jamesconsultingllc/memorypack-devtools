'use strict';

const { compileRoutes, matchCompiledRoute } = require('./routes');

const FORMAT_VERSION = 1;
const TOOL_VERSION = '0.1.0-alpha.0';
const CONTENT_TYPE = 'application/x-memorypack';

/**
 * @typedef {object} RouteConfig
 * @property {string} method HTTP method.
 * @property {string} template ASP.NET route template, without routePrefix.
 * @property {string} type Exported generated codec class name.
 * @property {'single'|'array'} shape Codec payload shape.
 */

/**
 * @typedef {object} DecodeInput
 * @property {string} method HTTP method.
 * @property {string} url Absolute or relative request URL.
 * @property {ArrayBuffer|ArrayBufferView} bytes MemoryPack payload bytes.
 */

function codecMethod(codec, name) {
  const method = codec && codec[name];
  return typeof method === 'function' ? method.bind(codec) : null;
}

function bytesFrom(value) {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new TypeError('Expected MemoryPack bytes as an ArrayBuffer or typed array.');
}

function toBase64(bytes) {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

function safeErrorText(error, fallback) {
  try {
    const message = error && error.message;
    if (typeof message === 'string' && message) return message;
  } catch {
    // Error-like objects may have hostile message accessors.
  }
  try {
    return String(error);
  } catch {
    return fallback;
  }
}

function defineValue(target, key, value) {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function mapToJsonSafe(value, warnings, active, path) {
  const entries = Array.from(value.entries());
  const keysAreSimple = entries.every(([key]) => typeof key === 'string' || typeof key === 'number');
  if (!keysAreSimple) {
    return entries.map(([key, item], index) => [
      toJsonSafe(key, warnings, active, `${path}[${index}][0]`),
      toJsonSafe(item, warnings, active, `${path}[${index}][1]`),
    ]);
  }
  const names = entries.map(([key]) => String(key));
  if (new Set(names).size === names.length) {
    const result = {};
    entries.forEach(([, item], index) => {
      defineValue(result, names[index], toJsonSafe(item, warnings, active, `${path}.${names[index]}`));
    });
    return result;
  }
  return entries.map(([key, item], index) => [
    toJsonSafe(key, warnings, active, `${path}[${index}][0]`),
    toJsonSafe(item, warnings, active, `${path}[${index}][1]`),
  ]);
}

function objectToJsonSafe(value, warnings, active, path) {
  let prototype;
  try {
    prototype = Object.getPrototypeOf(value);
  } catch {
    prototype = Object.prototype;
  }
  const isClassInstance = prototype !== null && prototype !== Object.prototype;
  const result = {};
  if (isClassInstance) {
    let constructorName;
    try {
      constructorName = prototype?.constructor?.name;
    } catch {
      // Some objects have a throwing constructor accessor on their prototype.
    }
    defineValue(result, '$type', typeof constructorName === 'string' && constructorName ? constructorName : 'Object');
  }
  for (const key of Object.keys(value)) {
    if (isClassInstance && key === '$type') continue;
    try {
      defineValue(result, key, toJsonSafe(value[key], warnings, active, `${path}.${key}`));
    } catch {
      defineValue(result, key, null);
      warnings.push(`Unreadable value at ${path}.${key} was converted to null.`);
    }
  }
  return result;
}

function collectionToJsonSafe(value, warnings, active, path) {
  if (value instanceof Set) {
    return Array.from(value, (item, index) => toJsonSafe(item, warnings, active, `${path}[${index}]`));
  }
  if (value instanceof Map) return mapToJsonSafe(value, warnings, active, path);
  if (Array.isArray(value)) {
    return value.map((item, index) => toJsonSafe(item, warnings, active, `${path}[${index}]`));
  }
  return objectToJsonSafe(value, warnings, active, path);
}

/**
 * Convert generated codec values into JSON-safe values, collecting conversion warnings.
 * @param {*} value Value returned by a generated MemoryPack codec.
 * @param {string[]} warnings Warnings appended during conversion.
 * @param {WeakSet<object>} [active] Objects on the current recursion path.
 * @param {string} [path] Value path used in warning messages.
 * @returns {*} JSON-safe representation.
 */
function toJsonSafe(value, warnings, active = new WeakSet(), path = '$') {
  if (value === undefined || value === null) return null;
  if (typeof value === 'bigint') return value.toString(10);
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value);
  if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'function' || typeof value === 'symbol') return null;

  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) {
      warnings.push(`Invalid Date at ${path} was converted to null.`);
      return null;
    }
    return value.toISOString();
  }
  if (value instanceof ArrayBuffer) return toBase64(new Uint8Array(value));
  if (ArrayBuffer.isView(value)) {
    return toBase64(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
  }

  if (active.has(value)) {
    warnings.push(`Circular value at ${path} was converted to null.`);
    return null;
  }
  active.add(value);

  const result = collectionToJsonSafe(value, warnings, active, path);
  active.delete(value);
  return result;
}

/**
 * Create the versioned runtime API exported by the generated CommonJS bundle.
 * @param {{routePrefix?: string, routes: RouteConfig[]}} configuration ASP.NET route mapping.
 * @param {Record<string, Function>} codecs Generated codec class exports keyed by type name.
 * @returns {{formatVersion: number, toolVersion: string, routes: RouteConfig[], matchRoute: Function, decodeResponse: Function}}
 */
function createBundle(configuration, codecs) {
  const compiled = compileRoutes(configuration);
  const routeEntries = compiled.map(({ route }) => {
    const codec = codecs && codecs[route.type];
    if (!codec || typeof codec !== 'function') {
      throw new TypeError(`Codec export "${route.type}" must be a class or constructor.`);
    }
    const deserialize = codecMethod(codec, route.shape === 'array' ? 'deserializeArray' : 'deserialize');
    if (!deserialize) {
      throw new TypeError(`Codec "${route.type}" must expose static ${route.shape === 'array' ? 'deserializeArray' : 'deserialize'}().`);
    }
    const serialize = codecMethod(codec, route.shape === 'array' ? 'serializeArray' : 'serialize');
    return { route, codec, deserialize, serialize };
  });
  const routes = routeEntries.map(({ route }) => ({ ...route }));

  /**
   * Match a method and URL pathname to the most specific configured route.
   * @param {string} method HTTP method.
   * @param {string} url Absolute or relative request URL.
   * @returns {{route: RouteConfig, params: Record<string, string>}|null}
   */
  function matchRoute(method, url) {
    return matchCompiledRoute(compiled, method, url);
  }

  /**
   * Decode a mapped response without throwing; malformed payloads produce an error outcome.
   * @param {DecodeInput} input Method, URL, and raw response bytes.
   * @returns {{outcome: 'decoded', body: object}|{outcome: 'unmapped'}|{outcome: 'error', route: RouteConfig, message: string}}
   */
  function decodeResponse(input) {
    let matched;
    try {
      if (!input || typeof input !== 'object') return { outcome: 'unmapped' };
      matched = matchRoute(input.method, input.url);
      if (!matched) return { outcome: 'unmapped' };
      const entry = routeEntries.find(({ route }) => route === matched.route);
      const bytes = Uint8Array.from(bytesFrom(input.bytes));
      const decoded = entry.deserialize(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      const warnings = [];
      try {
        if (!entry.serialize) throw new Error('Serializer is unavailable.');
        const serialized = bytesFrom(entry.serialize(decoded));
        if (serialized.byteLength !== bytes.byteLength) {
          warnings.push(`Re-encoded length ${serialized.byteLength} differs from payload length ${bytes.byteLength}; the payload may be truncated, padded or a different type.`);
        }
      } catch (error) {
        warnings.push(`Re-encoding failed: ${safeErrorText(error, 'Unknown serializer error')}.`);
      }

      return {
        outcome: 'decoded',
        body: {
          decoded: toJsonSafe(decoded, warnings),
          raw: {
            contentType: CONTENT_TYPE,
            byteLength: bytes.byteLength,
            base64: toBase64(bytes),
          },
          meta: {
            route: `${entry.route.method} ${entry.route.template}`,
            type: entry.route.type,
            shape: entry.route.shape,
            warnings,
          },
        },
      };
    } catch (error) {
      if (!matched) return { outcome: 'unmapped' };
      const route = matched.route;
      return {
        outcome: 'error',
        route,
        message: safeErrorText(error, 'MemoryPack decoding failed.'),
      };
    }
  }

  return {
    formatVersion: FORMAT_VERSION,
    toolVersion: TOOL_VERSION,
    routes,
    matchRoute,
    decodeResponse,
  };
}

module.exports = {
  CONTENT_TYPE,
  FORMAT_VERSION,
  TOOL_VERSION,
  createBundle,
  toJsonSafe,
};
