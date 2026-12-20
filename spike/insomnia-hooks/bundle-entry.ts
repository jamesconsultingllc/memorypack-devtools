// Spike stand-in for what `memorypack-devtools build` will generate from a
// project's codecs + routes.json: one CommonJS bundle the plugin can require().
import { WidgetDto } from "./generated/WidgetDto";

export type Shape = "single" | "array";
export interface RouteEntry {
  method: string;
  template: string; // relative to the route prefix, e.g. "widgets/{id}"
  dto: string;
  shape: Shape;
  decode(bytes: ArrayBuffer): unknown;
}

export const routePrefix = "api";

export const routes: RouteEntry[] = [
  { method: "GET", template: "widgets", dto: "WidgetDto", shape: "array", decode: b => WidgetDto.deserializeArray(b) },
  { method: "GET", template: "widgets/{id}", dto: "WidgetDto", shape: "single", decode: b => WidgetDto.deserialize(b) },
  { method: "GET", template: "malformed/{id}", dto: "WidgetDto", shape: "single", decode: b => WidgetDto.deserialize(b) },
];
