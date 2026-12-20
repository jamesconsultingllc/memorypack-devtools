import { MemoryPackWriter } from "./MemoryPackWriter";
import { MemoryPackReader } from "./MemoryPackReader";
import { IShape } from "./IShape";

export class SquareShape implements IShape {
    side: number;

    constructor() {
        this.side = 0;

    }

    static serialize(value: SquareShape | null): Uint8Array {
        const writer = MemoryPackWriter.getSharedInstance();
        this.serializeCore(writer, value);
        return writer.toArray();
    }

    static serializeCore(writer: MemoryPackWriter, value: SquareShape | null): void {
        if (value == null) {
            writer.writeNullObjectHeader();
            return;
        }

        writer.writeObjectHeader(1);
        writer.writeFloat64(value.side);

    }

    static serializeArray(value: (SquareShape | null)[] | null): Uint8Array {
        const writer = MemoryPackWriter.getSharedInstance();
        this.serializeArrayCore(writer, value);
        return writer.toArray();
    }

    static serializeArrayCore(writer: MemoryPackWriter, value: (SquareShape | null)[] | null): void {
        writer.writeArray(value, (writer, x) => SquareShape.serializeCore(writer, x));
    }

    static deserialize(buffer: ArrayBuffer): SquareShape | null {
        return this.deserializeCore(new MemoryPackReader(buffer));
    }

    static deserializeCore(reader: MemoryPackReader): SquareShape | null {
        const [ok, count] = reader.tryReadObjectHeader();
        if (!ok) {
            return null;
        }

        const value = new SquareShape();
        if (count == 1) {
            value.side = reader.readFloat64();

        }
        else if (count > 1) {
            throw new Error("Current object's property count is larger than type schema, can't deserialize about versioning.");
        }
        else {
            if (count == 0) return value;
            value.side = reader.readFloat64(); if (count == 1) return value;

        }
        return value;
    }

    static deserializeArray(buffer: ArrayBuffer): (SquareShape | null)[] | null {
        return this.deserializeArrayCore(new MemoryPackReader(buffer));
    }

    static deserializeArrayCore(reader: MemoryPackReader): (SquareShape | null)[] | null {
        return reader.readArray(reader => SquareShape.deserializeCore(reader));
    }
}
