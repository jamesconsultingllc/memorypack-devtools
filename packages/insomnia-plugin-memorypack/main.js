'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAX_PENDING_REQUESTS = 500;
const MAX_WARNED_BUNDLE_PATHS = 500;
const REQUEST_TTL_MS = 5 * 60 * 1000;
/** @type {Map<string, PendingRequest>} */
const pendingRequests = new Map();
/** @type {Map<string, LoadedBundle>} */
const loadedBundles = new Map();
/** @type {Map<string, {mtimeMs: number | string, reasons: Set<string>}>} */
const failedBundleWarnings = new Map();

/**
 * @typedef {{method: string, url: string, bundlePath: string, at: number}} PendingRequest
 * @typedef {{outcome: 'decoded', body: object} | {outcome: 'unmapped'} | {outcome: 'error', route: object, message: string}} DecodeResult
 * @typedef {{formatVersion: 1, decodeResponse: (input: {method: string, url: string, bytes: Uint8Array}) => DecodeResult | Promise<DecodeResult>}} DecoderBundle
 * @typedef {{mtimeMs: number, bundle: DecoderBundle, warnedFailures: Set<string>}} LoadedBundle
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

/** @param {string} bundlePath @returns {LoadedBundle | null} */
function getBundle(bundlePath) {
  let mtimeMs;
  try {
    mtimeMs = fs.statSync(bundlePath).mtimeMs;
  } catch {
    loadedBundles.delete(bundlePath);
    warnOnce(bundlePath, 'unavailable', 'Unable to load the configured decoder bundle.');
    return null;
  }

  const cached = loadedBundles.get(bundlePath);
  if (cached && cached.mtimeMs === mtimeMs) return cached;
  loadedBundles.delete(bundlePath);

  try {
    const resolvedPath = require.resolve(bundlePath);
    delete require.cache[resolvedPath];
    const bundle = require(resolvedPath);
    if (!bundle || bundle.formatVersion !== 1 || typeof bundle.decodeResponse !== 'function') {
      warnOnce(bundlePath, mtimeMs, 'The configured decoder bundle is invalid or unsupported.');
      return null;
    }

    const loaded = { mtimeMs, bundle, warnedFailures: new Set() };
    loadedBundles.set(bundlePath, loaded);
    return loaded;
  } catch {
    warnOnce(bundlePath, mtimeMs, 'Unable to load the configured decoder bundle.');
    return null;
  }
}

/** @param {unknown} body @returns {Uint8Array | null} */
function normalizeBytes(body) {
  if (body instanceof ArrayBuffer) return new Uint8Array(body.slice(0));
  if (body instanceof Uint8Array) return new Uint8Array(body);

  if (body && body.type === 'Buffer' && Array.isArray(body.data)) {
    return new Uint8Array(Buffer.from(body.data));
  }

  return null;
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

      const bytes = normalizeBytes(await response.getBody());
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
