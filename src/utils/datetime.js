import { config } from '../config/index.js';

export function isValidTimeZone(timeZone) {
  if (!timeZone || typeof timeZone !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

function partsToMap(parts) {
  const map = {};
  for (const part of parts) map[part.type] = part.value;
  return map;
}

/** Returns the current time in a given IANA timezone as structured data. */
export function getCurrentDatetime(timeZone = config.agent.timezone) {
  const zone = timeZone || config.agent.timezone;
  if (!isValidTimeZone(zone)) throw new Error(`Unknown timezone: ${zone}`);

  const now = new Date();

  const localParts = partsToMap(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(now)
  );

  const offsetName =
    new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
      .formatToParts(now)
      .find((part) => part.type === 'timeZoneName')?.value ?? 'GMT+00:00';
  const offset = offsetName.replace('GMT', '') || '+00:00';

  const hour = localParts.hour === '24' ? '00' : localParts.hour;
  const localIso = `${localParts.year}-${localParts.month}-${localParts.day}T${hour}:${localParts.minute}:${localParts.second}${offset}`;

  const human = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(now);

  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'long' }).format(now);

  return {
    timezone: zone,
    isoUtc: now.toISOString(),
    localIso,
    human,
    weekday,
    unixSeconds: Math.floor(now.getTime() / 1000),
  };
}

/** Formats an ISO timestamp in a human-friendly way for the configured timezone. */
export function formatDateTime(iso, timeZone = config.agent.timezone) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: timeZone || config.agent.timezone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}
