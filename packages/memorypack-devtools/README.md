# memorypack-devtools

> **Unofficial.** This project is not affiliated with, endorsed by, or sponsored by Cysharp, Inc., the authors of [MemoryPack](https://github.com/Cysharp/MemoryPack), or Kong, the makers of Insomnia.

Build a self-contained Node.js runtime bundle that decodes MemoryPack HTTP response bodies with the TypeScript codecs generated for your own types.

## Install

```sh
npm install --save-dev memorypack-devtools@0.1.0-alpha.0
```

Node.js 18 or newer is required. The package uses esbuild to bundle your generated TypeScript codecs and its runtime into one CommonJS file.

## Generate TypeScript codecs

Generate TypeScript output for the MemoryPack types used by your API with MemoryPack's TypeScript generator. Annotate serializable C# types with `[MemoryPackable]` and `[GenerateTypeScript]`, and set the output directory in your project file:

```xml
<PropertyGroup>
  <MemoryPackGenerator_TypeScriptOutputDirectory>$(MSBuildProjectDirectory)/Generated/TypeScript</MemoryPackGenerator_TypeScriptOutputDirectory>
</PropertyGroup>
<ItemGroup>
  <CompilerVisibleProperty Include="MemoryPackGenerator_TypeScriptOutputDirectory" />
</ItemGroup>
```

The generated directory must contain a `<Type>.ts` file exporting that type, with `static deserialize()` for `single` routes or `static deserializeArray()` for `array` routes.

The matching static serializer is used for a best-effort integrity check when available. It is not required to build or decode.

## Route mapping

Create a JSON route map using ASP.NET route-template syntax:

```json
{
  "routePrefix": "api",
  "routes": [
    { "method": "GET", "template": "widgets", "type": "WidgetDto", "shape": "array" },
    { "method": "GET", "template": "widgets/{id:guid}", "type": "WidgetDto", "shape": "single" },
    { "method": "GET", "template": "reports/{year:int}/{month?}", "type": "WidgetDto", "shape": "single" }
  ]
}
```

`routePrefix` is optional and is used only while matching. Supported parameter constraints are `int`, `long`, `guid`, `bool`, and `alpha`. Optional parameters must be trailing segments; `{*path}` is supported as a final catch-all. Unsupported constraints, duplicate method/templates (parameter names ignored), and equally specific routes made ambiguous by optional segments are rejected. Routes are matched case-insensitively on decoded URL path segments, with trailing slashes ignored. When more than one route matches, routes with more literal segments win, then routes with more constrained segments; other ties keep the route declaration order.

Use a leading `/` for path-only URLs. URLs without a leading `/` are treated as
having a host, even when the scheme is omitted.

## Build

```sh
npx memorypack-devtools build \
  --codecs ./Generated/TypeScript \
  --routes ./routes.json \
  --out ./memorypack-runtime.cjs
```

The command validates route and codec mappings and writes a Node 18-compatible, self-contained CommonJS bundle. Codec imports are bundled; external non-builtin requires and dynamic requires are rejected. The bundle has no dependency on the installed `memorypack-devtools` package at runtime.

## Bundle API and decode results

The bundle exports:

- `formatVersion: 1` and `toolVersion: "0.1.0-alpha.0"`
- `routes`: the configured routes (`method`, original `template`, `type`, and `shape`)
- `matchRoute(method, url)`: `{ route, params }` or `null`
- `decodeResponse({ method, url, bytes })`: an outcome object; this function never throws

Unmatched routes return `{ outcome: "unmapped" }`. A decode failure returns `{ outcome: "error", route, message }`. Successful decodes return:

```js
{
  outcome: "decoded",
  body: {
    decoded: /* JSON-safe decoded value */,
    raw: {
      contentType: "application/x-memorypack",
      byteLength: 123,
      base64: "..."
    },
    meta: {
      route: "GET widgets/{id:guid}",
      type: "WidgetDto",
      shape: "single",
      warnings: []
    }
  }
}
```

Decoded values are converted recursively for JSON: `bigint` becomes a decimal string, valid `Date` values become ISO strings (invalid dates become `null` with a warning), byte arrays become base64, maps become objects for string/number keys and entry pairs otherwise, sets become arrays, non-finite numbers become strings, and `undefined` becomes `null`. Class instances include a leading `$type` property. Cycles are replaced by `null` with a warning. A round-trip serialization compares **byte lengths only**; a mismatch adds a warning, and a missing or throwing serializer does not prevent decoding.

## Limitations

The runtime only matches the explicit route map; it never guesses a type from bytes. This package does not make HTTP requests or decide response eligibility (such as status code or content type); adapters should apply those checks before invoking the bundle. Route matching supports only the listed ASP.NET template syntax and constraints. The round-trip check is not byte-for-byte validation and cannot prove that a payload matches a type.

## License

MIT © James Consulting LLC
