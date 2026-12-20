import { MemoryPackWriter } from "./MemoryPackWriter";
import { MemoryPackReader } from "./MemoryPackReader";
import { IShape } from "./IShape";

export class WidgetDto {
    id: string;
    name: string;
    count: number;
    bigNumber: bigint;
    price: number;
    createdAt: Date;
    tags: string[] | null;
    blob: Uint8Array | null;
    note: string | null;
    shape: IShape | null;

    constructor() {
        this.id = "00000000-0000-0000-0000-000000000000";
        this.name = "";
        this.count = 0;
        this.bigNumber = 0n;
        this.price = 0;
        this.createdAt = new Date(0);
        this.tags = null;
        this.blob = null;
        this.note = null;
        this.shape = null;

    }

    static serialize(value: WidgetDto | null): Uint8Array {
        const writer = MemoryPackWriter.getSharedInstance();
        this.serializeCore(writer, value);
        return writer.toArray();
    }

    static serializeCore(writer: MemoryPackWriter, value: WidgetDto | null): void {
        if (value == null) {
            writer.writeNullObjectHeader();
            return;
        }

        writer.writeObjectHeader(10);
        writer.writeGuid(value.id);
        writer.writeString(value.name);
        writer.writeInt32(value.count);
        writer.writeInt64(value.bigNumber);
        writer.writeFloat64(value.price);
        writer.writeDate(value.createdAt);
        writer.writeArray(value.tags, (writer, x) => writer.writeString(x));
        writer.writeUint8Array(value.blob);
        writer.writeString(value.note);
        IShape.serializeCore(writer, value.shape);

    }

    static serializeArray(value: (WidgetDto | null)[] | null): Uint8Array {
        const writer = MemoryPackWriter.getSharedInstance();
        this.serializeArrayCore(writer, value);
        return writer.toArray();
    }

    static serializeArrayCore(writer: MemoryPackWriter, value: (WidgetDto | null)[] | null): void {
        writer.writeArray(value, (writer, x) => WidgetDto.serializeCore(writer, x));
    }

    static deserialize(buffer: ArrayBuffer): WidgetDto | null {
        return this.deserializeCore(new MemoryPackReader(buffer));
    }

    static deserializeCore(reader: MemoryPackReader): WidgetDto | null {
        const [ok, count] = reader.tryReadObjectHeader();
        if (!ok) {
            return null;
        }

        const value = new WidgetDto();
        if (count == 10) {
            value.id = reader.readGuid();
            value.name = reader.readString();
            value.count = reader.readInt32();
            value.bigNumber = reader.readInt64();
            value.price = reader.readFloat64();
            value.createdAt = reader.readDate();
            value.tags = reader.readArray(reader => reader.readString());
            value.blob = reader.readUint8Array();
            value.note = reader.readString();
            value.shape = IShape.deserializeCore(reader);

        }
        else if (count > 10) {
            throw new Error("Current object's property count is larger than type schema, can't deserialize about versioning.");
        }
        else {
            if (count == 0) return value;
            value.id = reader.readGuid(); if (count == 1) return value;
            value.name = reader.readString(); if (count == 2) return value;
            value.count = reader.readInt32(); if (count == 3) return value;
            value.bigNumber = reader.readInt64(); if (count == 4) return value;
            value.price = reader.readFloat64(); if (count == 5) return value;
            value.createdAt = reader.readDate(); if (count == 6) return value;
            value.tags = reader.readArray(reader => reader.readString()); if (count == 7) return value;
            value.blob = reader.readUint8Array(); if (count == 8) return value;
            value.note = reader.readString(); if (count == 9) return value;
            value.shape = IShape.deserializeCore(reader); if (count == 10) return value;

        }
        return value;
    }

    static deserializeArray(buffer: ArrayBuffer): (WidgetDto | null)[] | null {
        return this.deserializeArrayCore(new MemoryPackReader(buffer));
    }

    static deserializeArrayCore(reader: MemoryPackReader): (WidgetDto | null)[] | null {
        return reader.readArray(reader => WidgetDto.deserializeCore(reader));
    }
}
