'use strict';

const SUPPORTED_CONSTRAINTS = new Set(['int', 'long', 'guid', 'bool', 'alpha']);
const OVERLAPPING_CONSTRAINTS = new Set(['alpha:bool', 'alpha:guid', 'guid:int', 'guid:long', 'int:long']);
const METHOD_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const PARAMETER_PATTERN = /^\{(\*)?([A-Za-z_][A-Za-z0-9_]*)(?::([A-Za-z][A-Za-z0-9]*))?(\?)?\}$/;
const GUID_N_PATTERN = /^[0-9a-f]{32}$/i;
const GUID_D_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GUID_B_PATTERN = /^\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}$/i;
const GUID_P_PATTERN = /^\([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\)$/i;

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

function trimSlashes(path, trimRepeatedTrailing = true) {
  let start = 0;
  let end = path.length;
  while (start < end && path[start] === '/') start += 1;
  if (trimRepeatedTrailing) {
    while (end > start && path[end - 1] === '/') end -= 1;
  } else if (end > start && path[end - 1] === '/') {
    end -= 1;
  }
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
      return integerConstraintMatches(value, '2147483647', '2147483648');
    case 'long':
      return integerConstraintMatches(value, '9223372036854775807', '9223372036854775808');
    case 'guid':
      return guidMatches(value);
    case 'bool':
      return /^(true|false)$/i.test(trimBooleanWhitespace(value));
    case 'alpha':
      return alphaMatches(value);
    default:
      return false;
  }
}

function integerConstraintMatches(value, maximum, minimumMagnitude) {
  let start = 0;
  let end = value.length;
  while (start < end && isNumberStyleWhitespace(value.charCodeAt(start))) start += 1;
  while (end > start && value.charCodeAt(end - 1) === 0) end -= 1;
  while (end > start && isNumberStyleWhitespace(value.charCodeAt(end - 1))) end -= 1;

  let negative = false;
  if (value[start] === '+' || value[start] === '-') {
    negative = value[start] === '-';
    start += 1;
  }
  if (start === end) return false;

  const firstNonZero = findFirstNonZeroDigit(value, start, end);
  if (firstNonZero === -1) return false;
  if (firstNonZero === end) return true;

  const limit = negative ? minimumMagnitude : maximum;
  const significantLength = end - firstNonZero;
  return significantLength < limit.length ||
    (significantLength === limit.length && value.slice(firstNonZero, end) <= limit);
}

function findFirstNonZeroDigit(value, start, end) {
  let firstNonZero = end;
  for (let index = start; index < end; index += 1) {
    const digit = value.charCodeAt(index);
    if (digit < 0x30 || digit > 0x39) return -1;
    if (digit !== 0x30 && firstNonZero === end) firstNonZero = index;
  }
  return firstNonZero;
}

function isNumberStyleWhitespace(code) {
  return (code >= 0x0009 && code <= 0x000d) || code === 0x0020;
}

function alphaMatches(value) {
  let end = value.length;
  if (value[end - 1] === '\n') end -= 1;
  for (let index = 0; index < end; index += 1) {
    const character = value.charCodeAt(index);
    if (!((character >= 0x41 && character <= 0x5a) ||
        (character >= 0x61 && character <= 0x7a))) return false;
  }
  return true;
}

function guidMatches(value) {
  const trimmed = trimDotNetWhitespace(value);
  if (GUID_N_PATTERN.test(trimmed) || GUID_D_PATTERN.test(trimmed) ||
      GUID_B_PATTERN.test(trimmed) || GUID_P_PATTERN.test(trimmed)) return true;
  return guidXMatches(trimmed);
}

function isDotNetWhitespace(code) {
  return (code >= 0x0009 && code <= 0x000d) || code === 0x0020 || code === 0x0085 || code === 0x00a0 ||
    code === 0x1680 || (code >= 0x2000 && code <= 0x200a) || code === 0x2028 ||
    code === 0x2029 || code === 0x202f || code === 0x205f || code === 0x3000;
}

function trimBooleanWhitespace(value) {
  let start = 0;
  let end = value.length;
  while (start < end && (value.charCodeAt(start) === 0 || isDotNetWhitespace(value.charCodeAt(start)))) start += 1;
  while (end > start && (value.charCodeAt(end - 1) === 0 || isDotNetWhitespace(value.charCodeAt(end - 1)))) end -= 1;
  return value.slice(start, end);
}

function trimDotNetWhitespace(value) {
  let start = 0;
  let end = value.length;
  while (start < end && isDotNetWhitespace(value.charCodeAt(start))) start += 1;
  while (end > start && isDotNetWhitespace(value.charCodeAt(end - 1))) end -= 1;
  return value.slice(start, end);
}

function skipGuidWhitespace(value, cursor) {
  while (cursor.index < value.length && isDotNetWhitespace(value.charCodeAt(cursor.index))) cursor.index += 1;
  return cursor.index;
}

function expectGuidCharacter(value, cursor, expected) {
  const index = skipGuidWhitespace(value, cursor);
  if (value[index]?.toLowerCase() !== expected) return false;
  cursor.index += 1;
  return true;
}

function parseGuidXComponent(value, cursor, maxHexDigits) {
  if (!expectGuidCharacter(value, cursor, '0') ||
      !expectGuidCharacter(value, cursor, 'x')) return false;

  const explicitZero = parseGuidXOptionalPrefix(value, cursor);
  let sawDigit = false;
  let significantDigits = 0;
  while (cursor.index < value.length) {
    const index = skipGuidWhitespace(value, cursor);
    const character = value[index]?.toLowerCase();
    if ((character >= '0' && character <= '9') || (character >= 'a' && character <= 'f')) {
      sawDigit = true;
      if (character !== '0' || significantDigits > 0) {
        significantDigits += 1;
        if (significantDigits > maxHexDigits) return false;
      }
      cursor.index += 1;
      continue;
    }
    return (sawDigit || explicitZero) && (character === ',' || character === '}');
  }
  return false;
}

function parseGuidXOptionalPrefix(value, cursor) {
  let explicitZero = false;
  let index = skipGuidWhitespace(value, cursor);
  if (value[index] === '+') {
    cursor.index += 1;
    explicitZero = true;
  }
  index = skipGuidWhitespace(value, cursor);
  if (value[index]?.toLowerCase() === '0') {
    const prefixIndex = cursor.index;
    cursor.index = index + 1;
    if (expectGuidCharacter(value, cursor, 'x')) {
      explicitZero = true;
    } else {
      cursor.index = prefixIndex;
    }
  }
  return explicitZero;
}

function guidXMatches(value) {
  const cursor = { index: 0 };
  if (!expectGuidCharacter(value, cursor, '{')) return false;
  for (let index = 0; index < 3; index += 1) {
    if (!parseGuidXComponent(value, cursor, 8) ||
        !expectGuidCharacter(value, cursor, ',')) return false;
  }
  if (!expectGuidCharacter(value, cursor, '{')) return false;
  for (let index = 0; index < 8; index += 1) {
    if (!parseGuidXComponent(value, cursor, 2)) return false;
    const separator = index === 7 ? '}' : ',';
    if (!expectGuidCharacter(value, cursor, separator)) return false;
  }
  if (!expectGuidCharacter(value, cursor, '}')) return false;
  return skipGuidWhitespace(value, cursor) === value.length;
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

function segmentPatternsOverlap(left, right) {
  if (left.kind === 'catchall' || right.kind === 'catchall' ||
      left.kind === 'parameter' || right.kind === 'parameter') return true;
  if (left.kind === 'literal' && right.kind === 'literal') {
    return left.value.toLowerCase() === right.value.toLowerCase();
  }
  if (left.kind === 'literal') return constraintMatches(right.constraint, left.value);
  if (right.kind === 'literal') return constraintMatches(left.constraint, right.value);
  if (left.constraint === right.constraint) return true;
  return OVERLAPPING_CONSTRAINTS.has(
    [left.constraint, right.constraint].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join(':'),
  );
}

function routePatternsOverlap(left, right) {
  const leftRange = routeLengthRange(left);
  const rightRange = routeLengthRange(right);
  const commonLength = Math.max(leftRange.minimum, rightRange.minimum);
  return commonLength <= leftRange.maximum && commonLength <= rightRange.maximum &&
    routePrefixesOverlap(left, right, commonLength);
}

function routeLengthRange(segments) {
  const catchallIndex = segments.findIndex((segment) => segment.kind === 'catchall');
  const optionalIndex = segments.findIndex((segment) => segment.optional);
  const minimum = optionalIndex === -1
    ? (catchallIndex === -1 ? segments.length : catchallIndex)
    : optionalIndex;
  return {
    minimum,
    maximum: catchallIndex === -1 ? segments.length : Infinity,
  };
}

function routePrefixesOverlap(left, right, length) {
  for (let index = 0; index < length; index += 1) {
    if (!segmentPatternsOverlap(segmentAt(left, index), segmentAt(right, index))) return false;
  }
  return true;
}

function segmentAt(segments, index) {
  const catchallIndex = segments.findIndex((segment) => segment.kind === 'catchall');
  return segments[indexCatchall(catchallIndex, index) ? catchallIndex : index];
}

function sameRouteSpecificity(left, right) {
  return left.literalCount === right.literalCount &&
    left.constrainedCount === right.constrainedCount;
}

function routesAreAmbiguous(candidate, other) {
  if (candidate.route.method !== other.route.method) return false;
  if (candidate.duplicateKey === other.duplicateKey) return true;
  return (candidate.hasOptional || other.hasOptional) &&
    sameRouteSpecificity(candidate, other) &&
    routePatternsOverlap(candidate.segments, other.segments);
}

function assertNoAmbiguousRoutes(compiled) {
  for (let index = 0; index < compiled.length; index += 1) {
    for (let previous = 0; previous < index; previous += 1) {
      if (routesAreAmbiguous(compiled[index], compiled[previous])) {
        throw new TypeError(
          `Ambiguous route: ${compiled[index].route.method} ${compiled[index].route.template}.`,
        );
      }
    }
  }
}

function indexCatchall(catchallIndex, index) {
  return catchallIndex !== -1 && index >= catchallIndex;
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
      hasOptional: segments.some((segment) => segment.optional),
    };
  });

  assertNoAmbiguousRoutes(compiled);
  return compiled;
}

function extractPathname(url) {
  let pathname = url;
  const queryIndex = pathname.indexOf('?');
  const fragmentIndex = pathname.indexOf('#');
  const suffixIndex = [queryIndex, fragmentIndex].filter((index) => index !== -1).reduce(
    (first, index) => Math.min(first, index),
    pathname.length,
  );
  pathname = pathname.slice(0, suffixIndex);

  const scheme = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/]*)(.*)$/.exec(pathname);
  if (scheme) {
    return scheme[1] ? scheme[2] : null;
  }
  if (pathname.startsWith('//')) {
    const networkPath = stripNetworkAuthority(pathname);
    return networkPath;
  }
  if (pathname.startsWith('/')) return pathname;
  // Without a leading slash, the first segment is always treated as the host.
  return stripSchemelessAuthority(pathname) || '';
}

function stripNetworkAuthority(pathname) {
  const networkPath = /^\/\/([^/]+)(.*)$/.exec(pathname);
  return networkPath ? networkPath[2] : null;
}

function stripSchemelessAuthority(pathname) {
  const authority = /^([^/?#]+)(\/.*|$)/.exec(pathname);
  return authority ? authority[2] : null;
}

function isDotSegment(segment) {
  return segment === '.' || /^%2e$/i.test(segment);
}

function isDotDotSegment(segment) {
  return segment === '..' || /^(?:\.%2e|%2e\.|%2e%2e)$/i.test(segment);
}

function normalizePathSegments(pathname) {
  if (pathname.startsWith('//')) return null;
  const segments = trimSlashes(pathname, false).split('/');
  if (segments.length === 1 && !segments[0]) return [];
  if (segments.some((segment) => segment === '')) return null;
  const normalized = [];
  try {
    for (const segment of segments) {
      if (isDotSegment(segment)) continue;
      if (isDotDotSegment(segment)) {
        normalized.pop();
        continue;
      }
      normalized.push(decodeURIComponent(segment));
    }
    return normalized.some((segment) => segment === '') ? null : normalized;
  } catch {
    return null;
  }
}

function decodeUrlPath(url) {
  if (typeof url !== 'string') return null;
  if (/[\u0000-\u001F\u007F\u2028\u2029]/.test(url)) return null;
  const pathname = extractPathname(url);
  return pathname === null ? null : normalizePathSegments(pathname);
}

function matchCandidate(candidate, pathSegments) {
  const params = {};
  let pathIndex = 0;
  for (const segment of candidate.segments) {
    if (segment.kind === 'catchall') {
      Object.defineProperty(params, segment.name, {
        value: pathSegments.slice(pathIndex).join('/'),
        enumerable: true,
        configurable: true,
        writable: true,
      });
      pathIndex = pathSegments.length;
      break;
    }
    if (pathIndex >= pathSegments.length) {
      if (segment.optional) continue;
      return null;
    }
    const value = pathSegments[pathIndex];
    if (!routeMatchesSegment(segment, value)) return null;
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
  return pathIndex === pathSegments.length ? params : null;
}

/**
 * Match a method and URL against compiled routes.
 * @param {Array<object>} compiled Output from {@link compileRoutes}.
 * @param {string} method HTTP method.
 * @param {string} url Absolute or relative URL.
 * @returns {{route: object, params: Record<string, string>}|null}
 */
function matchCandidates(compiled, methodUpper, pathSegments) {
  const matches = [];

  for (const candidate of compiled) {
    if (candidate.route.method !== methodUpper) continue;
    const params = matchCandidate(candidate, pathSegments);
    if (params) matches.push({ candidate, params });
  }
  if (!matches.length) return null;
  matches.sort((left, right) => {
    return right.candidate.literalCount - left.candidate.literalCount ||
      right.candidate.constrainedCount - left.candidate.constrainedCount;
  });
  return { route: matches[0].candidate.route, params: matches[0].params };
}

function matchCompiledRoute(compiled, method, url) {
  if (typeof method !== 'string') return null;
  const pathSegments = decodeUrlPath(url);
  if (!pathSegments) return null;
  const methodUpper = method.toUpperCase();
  return matchCandidates(compiled, methodUpper, pathSegments);
}

module.exports = {
  compileRoutes,
  decodeUrlPath,
  matchCompiledRoute,
  parseTemplate,
};
