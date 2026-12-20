import { MemoryPackWriter } from "./MemoryPackWriter";
import { MemoryPackReader } from "./MemoryPackReader";

import { CircleShape } from "./CircleShape"; 
import { SquareShape } from "./SquareShape"; 

export abstract class IShape {
    static serialize(value: IShape | null): Uint8Array {
        const writer = MemoryPackWriter.getSharedInstance();
        this.serializeCore(writer, value);
        return writer.toArray();
    }

    static serializeCore(writer: MemoryPackWriter, value: IShape | null): void {
        if (value == null) {
            writer.writeNullObjectHeader();
            return;
        }
        else if (value instanceof CircleShape) {
            writer.writeUnionHeader(0);
            CircleShape.serializeCore(writer, value);
            return;
        }
        else if (value instanceof SquareShape) {
            writer.writeUnionHeader(1);
            SquareShape.serializeCore(writer, value);
            return;
        }

        else {
            throw new Error("Concrete type is not in MemoryPackUnion");
        }
    }

    static serializeArray(value: IShape[] | null): Uint8Array {
        const writer = MemoryPackWriter.getSharedInstance();
        this.serializeArrayCore(writer, value);
        return writer.toArray();
    }

    static serializeArrayCore(writer: MemoryPackWriter, value: IShape[] | null): void {
        writer.writeArray(value, (writer, x) => IShape.serializeCore(writer, x));
    }

    static deserialize(buffer: ArrayBuffer): IShape | null {
        return this.deserializeCore(new MemoryPackReader(buffer));
    }

    static deserializeCore(reader: MemoryPackReader): IShape | null {
        const [ok, tag] = reader.tryReadUnionHeader();
        if (!ok) {
            return null;
        }

        switch (tag) {
            case 0:
                return CircleShape.deserializeCore(reader);
            case 1:
                return SquareShape.deserializeCore(reader);

            default:
                throw new Error("Tag is not found in this MemoryPackUnion");
        }
    }

    static deserializeArray(buffer: ArrayBuffer): (IShape | null)[] | null {
        return this.deserializeArrayCore(new MemoryPackReader(buffer));
    }

    static deserializeArrayCore(reader: MemoryPackReader): (IShape | null)[] | null {
        return reader.readArray(reader => IShape.deserializeCore(reader));
    }
}
