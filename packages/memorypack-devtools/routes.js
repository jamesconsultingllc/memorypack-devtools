'use strict';

const SUPPORTED_CONSTRAINTS = new Set(['int', 'long', 'guid', 'bool', 'alpha']);
const METHOD_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const PARAMETER_PATTERN = /^\{(\*)?([A-Za-z_][A-Za-z0-9_]*)(?::([A-Za-z][A-Za-z0-9]*))?(\?)?\}$/;

function splitTemplate(template, label) {
  if (typeof template !== 'string') throw new TypeError(`${label} must be a string.`);
  const clean = trimSlashes(template);
  if (!clean) return [];
  const segments = clean.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    throw new TypeError(`${label} contains an empty or invalid path segment.`);
  }
  return segments;
}

function trimSlashes(path) {
  let start = 0;
  let end = path.length;
  while (start < end && path[start] === '/') start += 1;
  while (end > start && path[end - 1] === '/') end -= 1;
  return path.slice(start, end);
}

function parseTemplate(template, label = 'Route template') {
  if (/[?#]/.test(template.replace(/\{[^{}]*\}/g, ''))) {
    throw new TypeError(`${label} cannot contain query or fragment syntax.`);
  }
  const segments = splitTemplate(template, label);
  const parsed = segments.map((segment, index) => {
    if (!segment.includes('{') && !segment.includes('}')) return { kind: 'literal', value: segment };
    const match = PARAMETER_PATTERN.exec(segment);
    if (!match) throw new TypeError(`${label} contains unsupported segment "${segment}".`);
    const [, catchallMark, name, constraint, optionalMark] = match;
    const catchall = Boolean(catchallMark);
    const optional = Boolean(optionalMark);
    if (constraint && !SUPPORTED_CONSTRAINTS.has(constraint.toLowerCase())) {
      throw new TypeError(`${label} uses unsupported route constraint "${constraint}".`);
    }
    if (catchall && (constraint || optional || index !== segments.length - 1)) {
      throw new TypeError(`${label} catch-all parameters must be unconstrained and last.`);
    }
    if (optional && catchall) {
      throw new TypeError(`${label} catch-all parameters cannot be optional.`);
    }
    return {
      kind: catchall ? 'catchall' : constraint ? 'constrained' : 'parameter',
      name,
      constraint: constraint && constraint.toLowerCase(),
      optional,
    };
  });

  const names = new Set();
  let sawOptional = false;
  for (const segment of parsed) {
    if (sawOptional && !segment.optional) {
      throw new TypeError(`${label} optional parameters must be trailing segments.`);
    }
    if (segment.optional) sawOptional = true;
    if (segment.name && names.has(segment.name.toLowerCase())) {
      throw new TypeError(`${label} contains duplicate parameter "${segment.name}".`);
    }
    if (segment.name) names.add(segment.name.toLowerCase());
  }
  return parsed;
}

function combinePrefix(prefix, template) {
  const prefixSegments = splitTemplate(prefix || '', 'routePrefix');
  for (const segment of prefixSegments) {
    if (segment.includes('{') || segment.includes('}')) {
      throw new TypeError('routePrefix must contain literal path segments only.');
    }
  }
  const routeSegments = splitTemplate(template, 'Route template');
  return [...prefixSegments, ...routeSegments].join('/');
}

function constraintMatches(constraint, value) {
  switch (constraint) {
    case 'int':
      return /^[+-]?\d+$/.test(value) && BigInt(value) >= -2147483648n && BigInt(value) <= 2147483647n;
    case 'long':
      return /^[+-]?\d+$/.test(value) && BigInt(value) >= -9223372036854775808n && BigInt(value) <= 9223372036854775807n;
    case 'guid':
      return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
    case 'bool':
      return /^(true|false)$/i.test(value);
    case 'alpha':
      return /^[a-z]+$/i.test(value);
    default:
      return false;
  }
}

function routeMatchesSegment(segment, value) {
  if (segment.kind === 'literal') return segment.value.toLowerCase() === value.toLowerCase();
  if (segment.kind === 'constrained') return constraintMatches(segment.constraint, value);
  return true;
}

function normalizedTemplate(segments) {
  return segments.map((segment) => {
    if (segment.kind === 'literal') return segment.value.toLowerCase();
    const prefix = segment.kind === 'catchall' ? '*' : '';
    const constraint = segment.constraint ? `:${segment.constraint}` : '';
    const optional = segment.optional ? '?' : '';
    return `{${prefix}:${constraint}:${optional}}`;
  }).join('/');
}

/**
 * Validate route JSON and compile its ASP.NET route templates for matching.
 * @param {{routePrefix?: string, routes: Array<{method: string, template: string, type: string, shape: 'single'|'array'}>}} configuration
 * @returns {Array<object>} Validated route records with private matching metadata.
 * @throws {TypeError} If a route is invalid, unsupported, or ambiguous.
 */
function compileRoutes(configuration) {
  if (!configuration || typeof configuration !== 'object' || Array.isArray(configuration)) {
    throw new TypeError('Routes file must contain a JSON object.');
  }
  if (!Array.isArray(configuration.routes)) throw new TypeError('Routes file must contain a routes array.');
  const prefix = configuration.routePrefix === undefined ? '' : configuration.routePrefix;
  if (typeof prefix !== 'string') throw new TypeError('routePrefix must be a string when specified.');
  const compiled = configuration.routes.map((route, index) => {
    const label = `Route at index ${index}`;
    if (!route || typeof route !== 'object' || Array.isArray(route)) throw new TypeError(`${label} must be an object.`);
    if (typeof route.method !== 'string' || !METHOD_PATTERN.test(route.method)) {
      throw new TypeError(`${label} must specify a valid HTTP method.`);
    }
    if (typeof route.template !== 'string' || !route.template.trim()) {
      throw new TypeError(`${label} must specify a template.`);
    }
    if (typeof route.type !== 'string' || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(route.type)) {
      throw new TypeError(`${label} must specify a TypeScript codec type name.`);
    }
    if (route.shape !== 'single' && route.shape !== 'array') {
      throw new TypeError(`${label} shape must be "single" or "array".`);
    }
    const fullTemplate = combinePrefix(prefix, route.template);
    const segments = parseTemplate(fullTemplate, `${label} template`);
    return {
      route: {
        method: route.method.toUpperCase(),
        template: route.template,
        type: route.type,
        shape: route.shape,
      },
      segments,
      duplicateKey: `${route.method.toUpperCase()} ${normalizedTemplate(segments)}`,
      literalCount: segments.filter((segment) => segment.kind === 'literal').length,
      constrainedCount: segments.filter((segment) => segment.kind === 'constrained').length,
    };
  });

  const seen = new Set();
  for (const candidate of compiled) {
    if (seen.has(candidate.duplicateKey)) {
      throw new TypeError(
        `Ambiguous route: ${candidate.route.method} ${candidate.route.template}.`,
      );
    }
    seen.add(candidate.duplicateKey);
  }
  return compiled;
}

function decodeUrlPath(url) {
  if (typeof url !== 'string') return null;
  let pathname;
  try {
    pathname = new URL(url, 'http://memorypack.invalid').pathname;
  } catch {
    return null;
  }
  const clean = trimSlashes(pathname);
  if (!clean) return [];
  try {
    const segments = clean.split('/').map((segment) => decodeURIComponent(segment));
    return segments.some((segment) => segment === '') ? null : segments;
  } catch {
    return null;
  }
}

/**
 * Match a method and URL against compiled routes.
 * @param {Array<object>} compiled Output from {@link compileRoutes}.
 * @param {string} method HTTP method.
 * @param {string} url Absolute or relative URL.
 * @returns {{route: object, params: Record<string, string>}|null}
 */
function matchCompiledRoute(compiled, method, url) {
  if (typeof method !== 'string') return null;
  const pathSegments = decodeUrlPath(url);
  if (!pathSegments) return null;
  const methodUpper = method.toUpperCase();
  const matches = [];

  for (const candidate of compiled) {
    if (candidate.route.method !== methodUpper) continue;
    const params = {};
    let pathIndex = 0;
    let matched = true;
    for (let index = 0; index < candidate.segments.length; index += 1) {
      const segment = candidate.segments[index];
      if (segment.kind === 'catchall') {
        const captured = pathSegments.slice(pathIndex);
        Object.defineProperty(params, segment.name, {
          value: captured.join('/'),
          enumerable: true,
          configurable: true,
          writable: true,
        });
        pathIndex = pathSegments.length;
        break;
      }
      if (pathIndex >= pathSegments.length) {
        if (segment.optional) {
          continue;
        }
        matched = false;
        break;
      }
      const value = pathSegments[pathIndex];
      if (!routeMatchesSegment(segment, value)) {
        matched = false;
        break;
      }
      if (segment.name) {
        Object.defineProperty(params, segment.name, {
          value,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
      pathIndex += 1;
    }

    if (matched && pathIndex === pathSegments.length) {
      matches.push({ candidate, params });
    }
  }
  if (!matches.length) return null;
  matches.sort((left, right) => {
    return right.candidate.literalCount - left.candidate.literalCount ||
      right.candidate.constrainedCount - left.candidate.constrainedCount;
  });
  return { route: matches[0].candidate.route, params: matches[0].params };
}

module.exports = {
  compileRoutes,
  decodeUrlPath,
  matchCompiledRoute,
  parseTemplate,
};
