using MemoryPack;

// Writes sample MemoryPack payloads for the spike's test server:
//   ../fixtures/widget.bin   one WidgetDto
//   ../fixtures/widgets.bin  List<WidgetDto>
//   ../fixtures/empty.bin    empty List<WidgetDto>
var outDir = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "../../../../fixtures"));
Directory.CreateDirectory(outDir);

var widget = new WidgetDto
{
    Id = Guid.Parse("3f2b8c1e-5a7d-4e2f-9b10-6c4d8e2a1f00"),
    Name = "Sample widget",
    Count = 42,
    BigNumber = 9_007_199_254_740_993L, // > Number.MAX_SAFE_INTEGER
    Price = 19.99,
    CreatedAt = new DateTime(2026, 12, 19, 15, 30, 0, DateTimeKind.Utc),
    Tags = ["alpha", "beta"],
    Blob = [1, 2, 3, 250],
    Note = null,
    Shape = new CircleShape { Radius = 2.5 },
};
var second = widget with { Id = Guid.Parse("00000000-0000-0000-0000-000000000002"), Name = "Second", Shape = new SquareShape { Side = 4 } };

File.WriteAllBytes(Path.Combine(outDir, "widget.bin"), MemoryPackSerializer.Serialize(widget));
File.WriteAllBytes(Path.Combine(outDir, "widgets.bin"), MemoryPackSerializer.Serialize(new List<WidgetDto> { widget, second }));
File.WriteAllBytes(Path.Combine(outDir, "empty.bin"), MemoryPackSerializer.Serialize(new List<WidgetDto>()));
Console.WriteLine($"Wrote fixtures to {outDir}");

[MemoryPackable]
[GenerateTypeScript]
public partial record WidgetDto
{
    public Guid Id { get; init; }
    public string Name { get; init; } = "";
    public int Count { get; init; }
    public long BigNumber { get; init; }
    public double Price { get; init; }
    public DateTime CreatedAt { get; init; }
    public List<string> Tags { get; init; } = [];
    public byte[] Blob { get; init; } = [];
    public string? Note { get; init; }
    public IShape? Shape { get; init; }
}

[MemoryPackable]
[MemoryPackUnion(0, typeof(CircleShape))]
[MemoryPackUnion(1, typeof(SquareShape))]
[GenerateTypeScript]
public partial interface IShape;

[MemoryPackable]
[GenerateTypeScript]
public partial class CircleShape : IShape
{
    public double Radius { get; set; }
}

[MemoryPackable]
[GenerateTypeScript]
public partial class SquareShape : IShape
{
    public double Side { get; set; }
}
