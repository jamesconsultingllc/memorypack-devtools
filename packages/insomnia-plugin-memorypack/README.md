# insomnia-plugin-memorypack

> **Unofficial.** This project is not affiliated with, endorsed by or sponsored by Cysharp, Inc., the authors of [MemoryPack](https://github.com/Cysharp/MemoryPack), or Kong, the makers of [Insomnia](https://insomnia.rest).

An Insomnia plugin that displays successful `application/x-memorypack` responses as readable JSON. It uses a local decoder bundle created from the MemoryPack TypeScript codecs generated for your own types.

## Installation and configuration

In Insomnia, open **Preferences → Plugins** and install `insomnia-plugin-memorypack` (or install the local package using the plugin directory supported by your Insomnia version). Build a decoder bundle first with [`memorypack-devtools`](../memorypack-devtools/README.md), then set the Insomnia environment variable `memorypack_bundle` to the bundle's **absolute file path**:

```json
{
  "memorypack_bundle": "/absolute/path/to/memorypack-bundle.cjs"
}
```

The plugin reads the variable when a request is sent. If it is unset or points to a missing or invalid bundle, the response is left unchanged. Updated bundles are picked up after the file's modification time changes; restarting Insomnia is not required.

**Trust the bundle before configuring it.** Decoder bundles are executable CommonJS code, and loading one runs that code inside Insomnia. Only use a bundle you built yourself or have reviewed and trust; never point `memorypack_bundle` at an untrusted file.

## Displayed envelope

For a mapped response that decodes successfully, the response body is replaced with a pretty-printed JSON envelope:

```json
{
  "decoded": {
    "$type": "WidgetDto"
  },
  "raw": {
    "contentType": "application/x-memorypack",
    "byteLength": 117,
    "base64": "..."
  },
  "meta": {
    "route": "GET widgets/{id:guid}",
    "type": "WidgetDto",
    "shape": "single",
    "warnings": []
  }
}
```

The `decoded`, `raw` and `meta` contents are produced by the configured bundle; see its documentation for JSON-safe type conversion and integrity warnings.

## Limitations

- Only 2xx responses with the `application/x-memorypack` media type and a non-empty body are considered.
- Responses larger than 16 MiB are left untouched.
- A route must be present in the bundle; the plugin never guesses a type from response bytes.
- The bundle must be a CommonJS file with `formatVersion: 1` and a `decodeResponse` function. It must include its codecs and runtime; this plugin has no runtime dependencies.
- Each saved request's most recent send is correlated with its response. Pending requests expire after five minutes and are limited to 500 entries.
- Decoding is best-effort. If a response is unmapped, decoding fails, or the bundle cannot be loaded, the original response is retained.

## License

MIT © James Consulting LLC
