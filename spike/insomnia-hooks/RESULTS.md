# Insomnia hook spike: results

**Verdict: the gate passes.** An Insomnia plugin can decode MemoryPack responses in place and Insomnia displays the result as searchable, pretty-printed JSON.

- **Tested on:** Insomnia 13.5.0, macOS, 2026-12-20
- **Plugin:** [`plugin/main.js`](plugin/main.js)
- **Test API:** [`server.js`](server.js) on `127.0.0.1:5099`
- **Requests:** [`insomnia-spike-collection.json`](insomnia-spike-collection.json)

## Gate questions

| Question | Result | Evidence |
|---|---|---|
| Does the request hook see the rendered URL? | ✅ Yes | The hook logged `/api/widgets/abc-123` for `{{ _.base_url }}/widgets/{{ _.widget_id }}` |
| Can the request hook read an environment variable? | ✅ Yes | `request.getEnvironmentVariable('memorypack_bundle')` returned the bundle path |
| Does `response.getRequestId()` match `request.getId()`? | ✅ Yes | Same id on every request/response pair |
| Does `response.setBody(Buffer)` change what Insomnia shows? | ✅ Yes | Requests 01 (single, 117 B) and 03 (array, 231 B) were replaced with the envelope |
| Does the replaced JSON pretty-print and search with a MemoryPack `Content-Type`? | ✅ Yes | Confirmed in the app |
| Do path parameters (`:id`) render before the hook? | ✅ Yes | Request 02 logged `/api/widgets/from-path-param` and decoded |
| Empty array | ✅ Decoded | Request 04 (`?empty=1`) decoded on the `widgets` route |
| Skip cases in the app | ✅ All left untouched | JSON → `skip:content-type`; 500 → `skip:status`; unmapped → `skip:unmapped`; malformed → `skip:decode-error` ("Offset is outside the bounds of the DataView") |
| Pending map stays bounded | ✅ In the app; cap and TTL in the harness | The collection run of 11 requests never held more than one entry and ended at 0 |
| Concurrent sends and cancel | ⬜ Not exercised in the app | The collection runner sends one request at a time and request 11 completed rather than being cancelled. The harness covers 30 out-of-order concurrent requests, the cap and the TTL |

## Findings that change the design

1. **`response.getBody()` returns a Promise in Insomnia 13.** It resolves to a plain `Uint8Array`, not a Node `Buffer`, so `.toString('base64')` and `.buffer.slice` patterns break. The response hook must be `async` and `await getBody()`. Insomnia awaits async hooks.
2. **`request.getId()` identifies the saved request, not one send.** Sending the same request twice gives the same id. Correlation still works because Insomnia won't run the same saved request concurrently, but the map must treat a repeated id as "latest send wins". It must not assume ids are unique per send.
3. **The plugin's temp folder is the per-user `$TMPDIR`**, not `/tmp`. Any diagnostics need a documented location, or should go through Insomnia's own logging.
4. **Codec input is an `ArrayBuffer`.** Copy the body into a fresh `Uint8Array` and pass its `.buffer`, so a pooled or shared backing buffer can never leak extra bytes into the decode.
5. **Union members decode without a type tag.** `IShape` comes back as `{ "radius": 2.5 }` with no sign that it's a `CircleShape`. The envelope should add a `$type` (union case name) for union values. That needs the build step to know the union cases.
6. **Truncated payloads may decode partially.** The 20-byte cut threw an error here, but a cut at a field boundary could return a partly filled object. The core should check that the reader consumed exactly the payload length.
7. **`long` decodes as `bigint`.** It is serialized as an exact decimal string (`"9007199254740993"`), as planned.

## Environment notes

- A machine-level private NuGet feed returned HTML instead of a service index and broke restore. `codegen/nuget.config` pins nuget.org only, which a public repo should do anyway.
- Before importing `insomnia-spike-collection.json`, set `memorypack_bundle` in its environment to the absolute path of `dist/memorypack-bundle.cjs` in your clone.
- Computer use in this setup controls a separate Windows PC, so the in-app steps were run by hand on the Mac.
