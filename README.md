# memorypack-devtools

> **Unofficial.** This project is not affiliated with, endorsed by or sponsored by Cysharp, Inc., the authors of [MemoryPack](https://github.com/Cysharp/MemoryPack).

Developer tools for inspecting [MemoryPack](https://github.com/Cysharp/MemoryPack) HTTP responses: decode `application/x-memorypack` bodies into readable JSON with the TypeScript codecs MemoryPack generates for your own types.

**Status: pre-release.** The published packages are placeholders and don't decode anything yet.

## Packages

| Package | Purpose |
|---|---|
| [`memorypack-devtools`](packages/memorypack-devtools) | Core decoder and build tooling (planned) |
| [`insomnia-plugin-memorypack`](packages/insomnia-plugin-memorypack) | Insomnia plugin that shows decoded responses (planned) |

## Planned behavior

- Decodes only responses with the exact `application/x-memorypack` media type, a 2xx status and a route you have mapped to a type. The type is never guessed from the bytes.
- Shows the decoded value alongside the original bytes as base64.
- Leaves the response untouched on any decode failure.
- Uses your own generated codecs and route map from local configuration. It bundles no application types.

## License

[MIT](LICENSE) © James Consulting LLC
