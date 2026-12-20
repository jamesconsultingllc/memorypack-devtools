# Regenerating fixtures

Install the .NET 10 SDK, then run `dotnet run --project tools/fixture-gen/Codegen.csproj`
from the repository root. This restores MemoryPack from nuget.org, generates the
TypeScript codecs and writes the binary fixtures under
`packages/memorypack-devtools/test/fixtures/`. Review the generated changes
before committing. CI uses the checked-in files and does not require .NET.
