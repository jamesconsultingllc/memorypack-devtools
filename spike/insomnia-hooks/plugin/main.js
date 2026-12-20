'use strict';

// Insomnia hook spike. Throwaway: answers the gate questions, not production code.
//
// Gate questions:
//   1. Does the request hook see the rendered URL (env vars and path params expanded)?
//   2. Can the request hook read an environment variable (memorypack_bundle)?
//   3. Does response.getRequestId() equal request.getId() so requests correlate?
//   4. Does response.setBody(Buffer) change what Insomnia displays, and does the
//      JSON pretty-print and search even though Content-Type stays MemoryPack?
//   5. Does the correlation map drain on errors and cancellations?
//
// Diagnostics go to SPIKE_LOG (one JSON line per event): ids, method, URL path,
// status, content type and outcome. Never headers, query strings or bodies.

const fs = require('fs');
const os = require('os');
const path = require('path');

const MEDIA_TYPE = 'application/x-memorypack';
const BUNDLE_VAR = 'memorypack_bundle';
const TTL_MS = 5 * 60 * 1000;
const MAX_ENTRIES = 500;
const SPIKE_LOG = process.env.MEMORYPACK_SPIKE_LOG || path.join(os.tmpdir(), 'memorypack-spike.log');

// requestId -> { method, url, bundlePath, at }
const pending = new Map();
const bundles = new Map();

function log(event) {
  try {
    fs.appendFileSync(SPIKE_LOG, JSON.stringify({ t: new Date().toISOString(), ...event }) + '\n');
  } catch {
    // Diagnostics must never break a request.
  }
}

function urlPath(url) {
  try {
    return new URL(url).pathname;
  } catch {
    return '<unparseable>';
  }
}

function prune(now) {
  for (const [id, entry] of pending) {
    if (now - entry.at > TTL_MS) pending.delete(id);
  }
  while (pending.size > MAX_ENTRIES) {
    pending.delete(pending.keys().next().value); // Map keeps insertion order: oldest first
  }
}

function loadBundle(bundlePath) {
  if (!bundles.has(bundlePath)) {
    // eslint-disable-next-line import/no-dynamic-require
    bundles.set(bundlePath, require(bundlePath));
  }
  return bundles.get(bundlePath);
}

function matchRoute(bundle, method, url) {
  let segments;
  try {
    segments = new URL(url).pathname.split('/').filter(Boolean);
  } catch {
    return null;
  }
  const prefix = (bundle.routePrefix || '').split('/').filter(Boolean);
  if (prefix.some((p, i) => segments[i] !== p)) return null;
  const rest = segments.slice(prefix.length);
  return bundle.routes.find(r => {
    if (r.method !== method.toUpperCase()) return false;
    const parts = r.template.split('/').filter(Boolean);
    return parts.length === rest.length && parts.every((p, i) => /^\{[^}]+\}$/.test(p) || p === rest[i]);
  }) || null;
}

// Inside Insomnia, response.getBody() is not always a Node Buffer with a
// backing ArrayBuffer. Normalize whatever it returns to a standalone Uint8Array.
function describeBody(body) {
  if (body == null) return String(body);
  const ctor = body.constructor ? body.constructor.name : 'none';
  return `${typeof body}/${ctor}/isBuffer=${Buffer.isBuffer(body)}/hasBuffer=${body.buffer !== undefined}/length=${body.length}`;
}

function toBytes(body) {
  if (body == null) return null;
  if (typeof body === 'string') return null; // already text: not raw MemoryPack bytes
  if (body.type === 'Buffer' && Array.isArray(body.data)) return Uint8Array.from(body.data); // JSON-serialized Buffer
  if (typeof body.length === 'number') return Uint8Array.from(body); // Buffer, Uint8Array or array-like
  return null;
}

function toJsonSafe(value) {
  return JSON.parse(JSON.stringify(value, (key, v) => {
    if (typeof v === 'bigint') return v.toString();
    if (v instanceof Uint8Array) return Buffer.from(v).toString('base64');
    return v;
  }));
}

module.exports.requestHooks = [
  context => {
    const now = Date.now();
    prune(now);
    const req = context.request;
    const id = req.getId();
    const method = req.getMethod();
    const url = req.getUrl();
    let bundlePath = null;
    try {
      bundlePath = req.getEnvironmentVariable(BUNDLE_VAR) || null;
    } catch (err) {
      log({ event: 'env-read-error', id, error: String(err && err.message) });
    }
    pending.set(id, { method, url, bundlePath, at: now });
    log({
      event: 'request',
      id,
      method,
      path: urlPath(url),
      rawUrlHasTemplate: /\{\{|\{%/.test(url), // true means the hook saw an unrendered URL
      bundleVarSet: Boolean(bundlePath),
      pending: pending.size,
    });
  },
];

module.exports.responseHooks = [
  async context => {
    const res = context.response;
    const id = res.getRequestId();
    const entry = pending.get(id);
    pending.delete(id);
    const status = res.getStatusCode();
    const contentType = (res.getHeader('content-type') || '').toString();
    const base = { event: 'response', id, correlated: Boolean(entry), status, contentType, pending: pending.size };

    if (!entry) return log({ ...base, outcome: 'skip:not-correlated' });
    if (!entry.bundlePath) return log({ ...base, outcome: 'skip:no-bundle-var' });
    if (status < 200 || status > 299) return log({ ...base, outcome: 'skip:status' });
    if (contentType.split(';')[0].trim().toLowerCase() !== MEDIA_TYPE) return log({ ...base, outcome: 'skip:content-type' });

    let bundle;
    try {
      bundle = loadBundle(entry.bundlePath);
    } catch (err) {
      return log({ ...base, outcome: 'skip:bundle-load-error', error: String(err && err.message) });
    }
    const route = matchRoute(bundle, entry.method, entry.url);
    if (!route) return log({ ...base, outcome: 'skip:unmapped', path: urlPath(entry.url) });

    // Insomnia 13: getBody() returns a Promise. Awaiting also works if it is sync.
    const body = await res.getBody();
    const bodyType = describeBody(body);
    const u8 = toBytes(body);
    if (!u8 || u8.length === 0) return log({ ...base, outcome: 'skip:empty-or-unusable-body', bodyType });

    try {
      const decoded = route.decode(u8.buffer); // u8 is a fresh copy, so its buffer is exactly the payload
      const envelope = {
        decoded: toJsonSafe(decoded),
        raw: { contentType: MEDIA_TYPE, byteLength: u8.length, base64: Buffer.from(u8).toString('base64') },
      };
      await res.setBody(Buffer.from(JSON.stringify(envelope, null, 2), 'utf8'));
      log({ ...base, outcome: 'decoded', route: route.template, shape: route.shape, bodyType });
    } catch (err) {
      log({ ...base, outcome: 'skip:decode-error', route: route.template, bodyType, error: String(err && err.message) });
    }
  },
];

// Exposed for the spike harness only.
module.exports._spike = { pending, matchRoute, SPIKE_LOG };
