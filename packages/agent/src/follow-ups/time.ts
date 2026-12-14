/// <reference lib="esnext.temporal" />

const maxMinutes = 365 * 24 * 60;
const minute = 60_000;
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

type When = { delayMinutes?: number; at?: string; daily?: string; timeZone?: string };

function instant(ms: number) {
  if (!Number.isInteger(ms) || Math.abs(ms) > 8_640_000_000_000_000) {
    throw new Error("Expected a valid epoch timestamp in milliseconds.");
  }
  return Temporal.Instant.fromEpochMilliseconds(ms);
}

function localTime(ms: number, timeZone: string) {
  const time = instant(ms);
  if (typeof timeZone === "string" && /^[A-Za-z]/.test(timeZone)) {
    try {
      return time.toZonedDateTimeISO(timeZone);
    } catch {
      // Temporal's error includes the supplied zone.
    }
  }
  throw new Error("timeZone must be a valid IANA time zone name.");
}

export function nextDaily(now: number, daily: string, timeZone: string): number {
  if (typeof daily !== "string" || !clock.test(daily)) {
    throw new Error("daily must be a 24-hour time in HH:mm format.");
  }
  let date = localTime(now, timeZone).toPlainDate();
  const plainTime = Temporal.PlainTime.from(daily);
  for (;;) {
    // Compatible disambiguation picks the first occurrence in a fold and shifts gaps forward.
    const due = date.toZonedDateTime({ timeZone, plainTime });
    if (due.epochMilliseconds > now && due.toPlainTime().equals(plainTime) && due.toPlainDate().equals(date)) {
      return due.epochMilliseconds;
    }
    date = date.add({ days: 1 });
  }
}

function parseAt(at: string): number {
  if (typeof at === "string" && timestamp.test(at)) {
    try {
      return Temporal.Instant.from(at).epochMilliseconds;
    } catch {
      // Reject invalid calendar dates without echoing the timestamp.
    }
  }
  throw new Error("at must be a valid RFC3339 timestamp with Z or a ±hh:mm offset.");
}

export function firstDue(now: number, when: When): number {
  const { delayMinutes, at, daily, timeZone } = when ?? {};
  if ([delayMinutes, at, daily].filter((value) => value !== undefined).length !== 1) {
    throw new Error("Specify exactly one of delayMinutes, at or daily.");
  }
  if (daily !== undefined) {
    return nextDaily(now, daily, timeZone ?? "");
  }
  if (timeZone !== undefined) {
    localTime(now, timeZone);
  } else {
    instant(now);
  }

  if (delayMinutes !== undefined) {
    if (!Number.isInteger(delayMinutes) || delayMinutes < 1 || delayMinutes > maxMinutes) {
      throw new Error("delayMinutes must be a positive integer no greater than 365 days in minutes.");
    }
    return instant(now + delayMinutes * minute).epochMilliseconds;
  }
  const due = parseAt(at ?? "");
  if (due <= now || due > now + maxMinutes * minute) {
    throw new Error("at must be in the future and within 365 days.");
  }
  return due;
}

export function formatDue(ms: number, timeZone = "UTC"): string {
  return localTime(ms, timeZone).toString();
}
