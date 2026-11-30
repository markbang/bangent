/** Values that survive the JSON wire format without conversion. */
export type JsonValue = null | boolean | number | string | ReadonlyArray<JsonValue> | JsonObject
export type JsonObject = { [key: string]: JsonValue }
