'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAX_PENDING_REQUESTS = 500;
const MAX_WARNED_BUNDLE_PATHS = 500;
const MAX_CACHED_BUNDLES = 16;
const MAX_RESPONSE_BODY_BYTES = 16 * 1024 * 1024;
const REQUEST_TTL_MS = 5 * 60 * 1000;
/** @type {Map<string, PendingRequest>} */
const pendingRequests = new Map();
/** @type {Map<string, LoadedBundle>} */
const loadedBundles = new Map();
/** @type {Map<string, number>} */
const failedBundles = new Map();
/** @type {Map<string, {mtimeMs: number | string, reasons: Set<string>}>} */
const failedBundleWarnings = new Map();
/** @type {Set<string>} */
const oversizedBodyWarnings = new Set();
const arrayBufferByteLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength').get;
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);
const typedArrayTag = Object.getOwnPropertyDescriptor(typedArrayPrototype, Symbol.toStringTag).get;
const typedArrayByteLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'byteLength').get;

/**
 * @typedef {{method: string, url: string, bundlePath: string, at: number}} PendingRequest
 * @typedef {{outcome: 'decoded', body: object} | {outcome: 'unmapped'} | {outcome: 'error', route: object, message: string}} DecodeResult
 * @typedef {{formatVersion: 1, decodeResponse: (input: {method: string, url: string, bytes: Uint8Array}) => DecodeResult | Promise<DecodeResult>}} DecoderBundle
 * @typedef {{mtimeMs: number, resolvedPath: string, bundle: DecoderBundle, warnedFailures: Set<string>}} LoadedBundle
 * @typedef {{request: {getId: () => string, getMethod: () => string, getUrl: () => string, getEnvironmentVariable: (name: string) => string | undefined}}} RequestHookContext
 * @typedef {{response: {getRequestId: () => string, getStatusCode: () => number, getHeader: (name: string) => string | undefined, getBody: () => Promise<Uint8Array | ArrayBuffer | {type: 'Buffer', data: number[]}>, setBody: (body: import('node:buffer').Buffer) => Promise<void>}}} ResponseHookContext
 */

/**
 * Warn once for each failure reason in a loaded bundle; retain only a bounded
 * number of failed-path diagnostic records.
 * @param {string} bundlePath
 * @param {number | string} mtimeMs
 * @param {string} reason
 * @param {LoadedBundle} [loadedBundle]
 */
function warnOnce(bundlePath, mtimeMs, reason, loadedBundle) {
  let reasons;
  if (loadedBundle) {
    reasons = loadedBundle.warnedFailures;
  } else {
    const previous = failedBundleWarnings.get(bundlePath);
    const state = previous && previous.mtimeMs === mtimeMs
      ? previous
      : { mtimeMs, reasons: new Set() };
    if (previous) failedBundleWarnings.delete(bundlePath);
    failedBundleWarnings.set(bundlePath, state);
    while (failedBundleWarnings.size > MAX_WARNED_BUNDLE_PATHS) {
      failedBundleWarnings.delete(failedBundleWarnings.keys().next().value);
    }
    reasons = state.reasons;
  }
  if (reasons.has(reason)) return;
  reasons.add(reason);

  try {
    console.warn(`[insomnia-plugin-memorypack] ${reason}`);
  } catch {
    // Logging must not interfere with the host hook.
  }
}

/** @param {number} now */
function prunePendingRequests(now) {
  for (const [requestId, entry] of pendingRequests) {
    if (now - entry.at >= REQUEST_TTL_MS) pendingRequests.delete(requestId);
  }

  while (pendingRequests.size > MAX_PENDING_REQUESTS) {
    pendingRequests.delete(pendingRequests.keys().next().value);
  }
}

function invalidateBundleModule(resolvedPath) {
  delete require.cache[resolvedPath];
  for (let index = module.children.length - 1; index >= 0; index -= 1) {
    if (module.children[index].filename === resolvedPath) module.children.splice(index, 1);
  }
}

function removeLoadedBundle(bundlePath) {
  const loaded = loadedBundles.get(bundlePath);
  loadedBundles.delete(bundlePath);
  if (loaded) invalidateBundleModule(loaded.resolvedPath);
}

function touchCacheEntry(cache, key) {
  const value = cache.get(key);
  cache.delete(key);
  cache.set(key, value);
}

function cacheFailedBundle(bundlePath, mtimeMs) {
  failedBundles.delete(bundlePath);
  failedBundles.set(bundlePath, mtimeMs);
  while (failedBundles.size > MAX_CACHED_BUNDLES) {
    const oldestPath = failedBundles.keys().next().value;
    failedBundles.delete(oldestPath);
  }
}

function cacheLoadedBundle(bundlePath, loaded) {
  loadedBundles.delete(bundlePath);
  loadedBundles.set(bundlePath, loaded);
  while (loadedBundles.size > MAX_CACHED_BUNDLES) {
    const oldestPath = loadedBundles.keys().next().value;
    removeLoadedBundle(oldestPath);
  }
}

/** @param {string} bundlePath @returns {LoadedBundle | null} */
function getBundle(bundlePath) {
  let mtimeMs;
  try {
    mtimeMs = fs.statSync(bundlePath).mtimeMs;
  } catch {
    removeLoadedBundle(bundlePath);
    failedBundles.delete(bundlePath);
    warnOnce(bundlePath, 'unavailable', 'Unable to load the configured decoder bundle.');
    return null;
  }

  const cached = loadedBundles.get(bundlePath);
  if (cached && cached.mtimeMs === mtimeMs) {
    touchCacheEntry(loadedBundles, bundlePath);
    return cached;
  }
  const cachedFailure = failedBundles.get(bundlePath);
  if (cachedFailure === mtimeMs) {
    touchCacheEntry(failedBundles, bundlePath);
    return null;
  }
  removeLoadedBundle(bundlePath);
  failedBundles.delete(bundlePath);

  let resolvedPath;
  try {
    resolvedPath = require.resolve(bundlePath);
    invalidateBundleModule(resolvedPath);
    const bundle = require(resolvedPath);
    if (!bundle || bundle.formatVersion !== 1 || typeof bundle.decodeResponse !== 'function') {
      invalidateBundleModule(resolvedPath);
      cacheFailedBundle(bundlePath, mtimeMs);
      warnOnce(bundlePath, mtimeMs, 'The configured decoder bundle is invalid or unsupported.');
      return null;
    }

    const loaded = { mtimeMs, resolvedPath, bundle, warnedFailures: new Set() };
    cacheLoadedBundle(bundlePath, loaded);
    return loaded;
  } catch {
    if (resolvedPath) invalidateBundleModule(resolvedPath);
    cacheFailedBundle(bundlePath, mtimeMs);
    warnOnce(bundlePath, mtimeMs, 'Unable to load the configured decoder bundle.');
    return null;
  }
}

/**
 * Inspect supported body formats without copying their contents.
 * @param {unknown} body
 * @returns {{kind: 'arraybuffer' | 'uint8array', byteLength: number} | {kind: 'buffer-json', byteLength: number, data: number[]} | null}
 */
function inspectBody(body) {
  if (body === null || (typeof body !== 'object' && typeof body !== 'function')) return null;

  try {
    return { kind: 'arraybuffer', byteLength: arrayBufferByteLength.call(body) };
  } catch {
    // Not an ArrayBuffer (including objects that only imitate its tag).
  }

  if (ArrayBuffer.isView(body)) {
    try {
      if (typedArrayTag.call(body) === 'Uint8Array') {
        return { kind: 'uint8array', byteLength: typedArrayByteLength.call(body) };
      }
    } catch {
      // Ignore detached or otherwise invalid views.
    }
    return null;
  }

  if (body.type === 'Buffer' && Array.isArray(body.data)) {
    return { kind: 'buffer-json', byteLength: body.data.length, data: body.data };
  }

  return null;
}

/** @param {unknown} body @param {ReturnType<typeof inspectBody>} inspected @returns {Uint8Array | null} */
function normalizeBytes(body, inspected) {
  if (!inspected) return null;
  if (inspected.kind === 'arraybuffer') return new Uint8Array(body).slice();
  if (inspected.kind === 'uint8array') return new Uint8Array(body);
  return Uint8Array.from(inspected.data);
}

/** @param {string} bundlePath */
function warnOversizedBodyOnce(bundlePath) {
  if (oversizedBodyWarnings.has(bundlePath)) return;
  oversizedBodyWarnings.add(bundlePath);
  while (oversizedBodyWarnings.size > MAX_WARNED_BUNDLE_PATHS) {
    oversizedBodyWarnings.delete(oversizedBodyWarnings.values().next().value);
  }
  try {
    console.warn('[insomnia-plugin-memorypack] Response body exceeds the 16 MiB decoding limit.');
  } catch {
    // Logging must not interfere with the host hook.
  }
}

/** @param {ResponseHookContext['response']} response @returns {string} */
function getContentType(response) {
  const value = response.getHeader('content-type');
  if (typeof value !== 'string') return '';
  return value.split(';', 1)[0].trim().toLowerCase();
}

/** @type {Array<(context: RequestHookContext) => Promise<void>>} */
module.exports.requestHooks = [
  async (context) => {
    try {
      const request = context.request;
      const requestId = request.getId();
      if (requestId == null) return;

      const now = Date.now();
      prunePendingRequests(now);
      pendingRequests.delete(requestId);
      const bundlePath = request.getEnvironmentVariable('memorypack_bundle');
      if (typeof bundlePath !== 'string' || !path.isAbsolute(bundlePath)) return;

      pendingRequests.set(requestId, {
        method: request.getMethod(),
        url: request.getUrl(),
        bundlePath,
        at: now,
      });
      prunePendingRequests(now);
    } catch {
      // Requests that cannot be inspected are intentionally left alone.
    }
  },
];

/** @type {Array<(context: ResponseHookContext) => Promise<void>>} */
module.exports.responseHooks = [
  async (context) => {
    let entry;
    try {
      const requestId = context.response.getRequestId();
      entry = pendingRequests.get(requestId);
      if (entry) pendingRequests.delete(requestId);
    } catch {
      return;
    }
    if (!entry || Date.now() - entry.at >= REQUEST_TTL_MS) return;

    try {
      const response = context.response;
      const status = response.getStatusCode();
      if (!Number.isInteger(status) || status < 200 || status >= 300) return;
      if (getContentType(response) !== 'application/x-memorypack') return;

      const body = await response.getBody();
      const inspected = inspectBody(body);
      if (inspected && inspected.byteLength > MAX_RESPONSE_BODY_BYTES) {
        warnOversizedBodyOnce(entry.bundlePath);
        return;
      }
      const bytes = normalizeBytes(body, inspected);
      if (!bytes || bytes.byteLength === 0) return;

      const loaded = getBundle(entry.bundlePath);
      if (!loaded) return;

      let result;
      try {
        result = await loaded.bundle.decodeResponse({
          method: entry.method,
          url: entry.url,
          bytes,
        });
      } catch {
        warnOnce(entry.bundlePath, loaded.mtimeMs, 'The decoder bundle failed to decode a response.', loaded);
        return;
      }

      if (result && result.outcome === 'error') {
        warnOnce(entry.bundlePath, loaded.mtimeMs, 'The decoder bundle could not decode a response.', loaded);
        return;
      }
      if (!result || result.outcome !== 'decoded') return;
      const json = JSON.stringify(result.body, null, 2);
      if (typeof json !== 'string') return;
      await response.setBody(Buffer.from(json));
    } catch {
      // Decoding is best-effort; do not alter or break the original response.
    }
  },
];
