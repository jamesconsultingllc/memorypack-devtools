import { MemoryPackWriter } from "./MemoryPackWriter";
import { MemoryPackReader } from "./MemoryPackReader";
import { IShape } from "./IShape";

export class CircleShape implements IShape {
    radius: number;

    constructor() {
        this.radius = 0;

    }

    static serialize(value: CircleShape | null): Uint8Array {
        const writer = MemoryPackWriter.getSharedInstance();
        this.serializeCore(writer, value);
        return writer.toArray();
    }

    static serializeCore(writer: MemoryPackWriter, value: CircleShape | null): void {
        if (value == null) {
            writer.writeNullObjectHeader();
            return;
        }

        writer.writeObjectHeader(1);
        writer.writeFloat64(value.radius);

    }

    static serializeArray(value: (CircleShape | null)[] | null): Uint8Array {
        const writer = MemoryPackWriter.getSharedInstance();
        this.serializeArrayCore(writer, value);
        return writer.toArray();
    }

    static serializeArrayCore(writer: MemoryPackWriter, value: (CircleShape | null)[] | null): void {
        writer.writeArray(value, (writer, x) => CircleShape.serializeCore(writer, x));
    }

    static deserialize(buffer: ArrayBuffer): CircleShape | null {
        return this.deserializeCore(new MemoryPackReader(buffer));
    }

    static deserializeCore(reader: MemoryPackReader): CircleShape | null {
        const [ok, count] = reader.tryReadObjectHeader();
        if (!ok) {
            return null;
        }

        const value = new CircleShape();
        if (count == 1) {
            value.radius = reader.readFloat64();

        }
        else if (count > 1) {
            throw new Error("Current object's property count is larger than type schema, can't deserialize about versioning.");
        }
        else {
            if (count == 0) return value;
            value.radius = reader.readFloat64(); if (count == 1) return value;

        }
        return value;
    }

    static deserializeArray(buffer: ArrayBuffer): (CircleShape | null)[] | null {
        return this.deserializeArrayCore(new MemoryPackReader(buffer));
    }

    static deserializeArrayCore(reader: MemoryPackReader): (CircleShape | null)[] | null {
        return reader.readArray(reader => CircleShape.deserializeCore(reader));
    }
}
