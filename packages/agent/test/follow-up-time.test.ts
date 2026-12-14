import { expect, test } from "bun:test";
import { firstDue, formatDue, nextDaily } from "../src/follow-ups/time";

const now = Date.parse("2025-01-01T00:00:00Z");
const year = 365 * 24 * 60;
const ny = "America/New_York";

test("requires exactly one schedule", () => {
  const at = "2025-01-02T00:00Z";
  const daily = "09:00";
  for (const when of [{}, { at, daily }, { at, delayMinutes: 1 }, { daily, delayMinutes: 1 }]) {
    expect(() => firstDue(now, when)).toThrow("exactly one");
  }
});

test("delay accepts whole minutes from one through 365 days", () => {
  expect(firstDue(now + 123, { delayMinutes: 1 })).toBe(now + 60_123);
  expect(firstDue(now, { delayMinutes: year })).toBe(Date.parse("2026-01-01T00:00Z"));
  for (const delayMinutes of [-1, 0, 1.5, Number.NaN, Number.POSITIVE_INFINITY, year + 1]) {
    expect(() => firstDue(now, { delayMinutes })).toThrow("delayMinutes");
  }
});

test("at applies offsets and enforces the window on the instant", () => {
  expect(firstDue(now, { at: "2025-01-01T05:31+05:30" })).toBe(now + 60_000);
  expect(firstDue(now, { at: "2024-12-31T19:00:00.123-05:00" })).toBe(now + 123);
  expect(firstDue(now, { at: "2026-01-01T00:00Z" })).toBe(now + year * 60_000);
  for (const at of ["2025-01-01T01:00+01:00", "2024-12-31T23:59Z", "2026-01-01T00:00:00.001Z"]) {
    expect(() => firstDue(now, { at })).toThrow("future");
  }
});

test("at rejects invalid dates, clocks and non-RFC3339 forms", () => {
  for (const at of [
    "2025-02-29T00:00Z", "2025-04-31T12:00Z", "2025-01-02T24:00Z", "2025-01-02T12:00:60Z",
    "2025-01-02", "2025-01-02T12:00", "2025-01-02 12:00Z", "2025-01-02T12:00+0800",
    "2025-01-02T12:00+24:00", "2025-01-02T12:00+00:60", "2025-01-02T12:00Z ",
  ]) {
    expect(() => firstDue(now, { at })).toThrow("RFC3339");
  }
});

test("daily requires a named zone and an exact HH:mm clock", () => {
  for (const timeZone of [undefined, "", "+08:00", "Private/Invalid"]) {
    expect(() => firstDue(now, { daily: "09:00", timeZone })).toThrow(/^timeZone must be a valid IANA time zone name\.$/);
  }
  for (const daily of ["9:00", "24:00", "03:60", "12:00:00", " 09:00"]) {
    expect(() => nextDaily(now, daily, "UTC")).toThrow("HH:mm");
  }
});

test("daily uses the local date and is strictly future", () => {
  const when = { daily: "05:45", timeZone: "Asia/Kathmandu" };
  expect(firstDue(now - 1, when)).toBe(now);
  expect(firstDue(now, when)).toBe(now + 86_400_000);
});

test("spring gap skips the missing wall time instead of shifting it", () => {
  expect(nextDaily(Date.parse("2025-03-09T05:00Z"), "02:30", ny)).toBe(Date.parse("2025-03-10T06:30Z"));
});

test("fall fold fires only on the first occurrence, even after the clock rolls back", () => {
  const first = Date.parse("2025-11-02T05:30Z");
  expect(nextDaily(first - 1, "01:30", ny)).toBe(first);
  for (const start of [first, Date.parse("2025-11-02T06:15Z")]) {
    expect(nextDaily(start, "01:30", ny)).toBe(Date.parse("2025-11-03T06:30Z"));
  }
});

test("formatDue shows the zone and offset, defaulting to UTC", () => {
  expect(formatDue(now)).toBe("2025-01-01T00:00:00+00:00[UTC]");
  expect(formatDue(now, ny)).toBe("2024-12-31T19:00:00-05:00[America/New_York]");
  expect(() => formatDue(now, "Private/Invalid")).toThrow("IANA");
  expect(() => formatDue(Number.NaN)).toThrow("epoch");
});
