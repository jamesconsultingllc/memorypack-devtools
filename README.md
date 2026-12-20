# memorypack-devtools

**Unofficial:** This project is not affiliated with, endorsed by, or sponsored
by Cysharp, Inc. or Kong Inc.

Decode `application/x-memorypack` HTTP responses using your application's
MemoryPack-generated TypeScript codecs. The
[`memorypack-devtools`](packages/memorypack-devtools) CLI builds a self-contained
decoder bundle; [`insomnia-plugin-memorypack`](packages/insomnia-plugin-memorypack)
uses it to display responses in Insomnia.

Version `0.1.0-alpha.0` is a prerelease; installation from npm requires that
the release has been published.

## Setup

Install Node.js 18 or later and the CLI:

```sh
npm install --save-dev memorypack-devtools@0.1.0-alpha.0
```

In your C# project, annotate your MemoryPack types with `[MemoryPackable]` and
`[GenerateTypeScript]`, then configure the generator in the project file:

```xml
<PropertyGroup>
  <MemoryPackGenerator_TypeScriptOutputDirectory>$(MSBuildProjectDirectory)/generated</MemoryPackGenerator_TypeScriptOutputDirectory>
</PropertyGroup>
<ItemGroup>
  <CompilerVisibleProperty Include="MemoryPackGenerator_TypeScriptOutputDirectory" />
</ItemGroup>
```

Build the C# project to generate the codecs. Create a route map such as
[`examples/routes.json`](examples/routes.json), associating methods and ASP.NET
Core-style route templates with codec types and `single` or `array` shapes:

```json
{
  "routePrefix": "api",
  "routes": [
    { "method": "GET", "template": "widgets", "type": "WidgetDto", "shape": "array" },
    { "method": "GET", "template": "widgets/{id:guid}", "type": "WidgetDto", "shape": "single" }
  ]
}
```

Build a bundle:

```sh
npx memorypack-devtools build --codecs ./generated --routes ./routes.json --out ./bundle.cjs
```

Install `insomnia-plugin-memorypack` in Insomnia's plugin preferences and set
the `memorypack_bundle` environment variable to the bundle's **absolute path**.
Rebuild the bundle after changing codecs or routes.

For a mapped, successful MemoryPack response, the displayed JSON contains
`decoded`, `raw` (media type, byte length and base64 original bytes), and
`meta` (route, type, shape and warnings). Big integers are decimal strings,
binary values are base64, and class instances include `$type`.

## Limitations

Only 2xx responses with the `application/x-memorypack` media type and a
matching route are decoded. Unmapped responses and failures remain untouched.
Generated codecs must match the server's types: length-based re-encoding
warnings can detect some mismatches but do not guarantee payload correctness.
The response's original content type remains unchanged. Bundles are executable
JavaScript; use only bundles and codecs you trust.

See the package READMEs for supported routes, configuration and details.

## License

[MIT](LICENSE) © James Consulting LLC
