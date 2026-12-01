export const SERVICE_BLOCKED_SCHEDULE_KEY = 'service_blocked_schedule_json';

export interface ServiceBlockedRange {
  start: string;
  end: string;
}

export interface ServiceDateBlock {
  slots: string[];
  ranges: ServiceBlockedRange[];
  note?: string;
}

export type ServiceBlockedMap = Record<string, ServiceDateBlock>;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function parseTimeToMinutes(hhmm: string): number | null {
  const m = String(hhmm || '').trim().match(TIME_RE);
  if (!m) return null;
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
}

export function buildServiceTimeSlotsList(openTime: string, closeTime: string): string[] {
  const startMin = parseTimeToMinutes(openTime);
  const endMin = parseTimeToMinutes(closeTime);
  if (startMin === null || endMin === null || endMin < startMin) {
    return ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00'];
  }
  const slots: string[] = [];
  for (let m = startMin; m <= endMin; m += 60) {
    const hh = String(Math.floor(m / 60)).padStart(2, '0');
    const mm = String(m % 60).padStart(2, '0');
    slots.push(`${hh}:${mm}`);
  }
  return slots;
}

export function parseBlockedScheduleJson(raw?: string | null): ServiceBlockedMap {
  if (!raw || typeof raw !== 'string') return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: ServiceBlockedMap = {};

    for (const [dateKey, entry] of Object.entries(parsed)) {
      if (!DATE_RE.test(dateKey) || !entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;

      const slotSet = new Set<string>();
      if (Array.isArray(e.slots)) {
        for (const s of e.slots) {
          const str = String(s || '').trim();
          if (TIME_RE.test(str)) slotSet.add(str);
        }
      }

      const ranges: ServiceBlockedRange[] = [];
      if (Array.isArray(e.ranges)) {
        for (const r of e.ranges) {
          if (!r || typeof r !== 'object') continue;
          const start = String((r as any).start || '').trim();
          const end = String((r as any).end || '').trim();
          const startMin = parseTimeToMinutes(start);
          const endMin = parseTimeToMinutes(end);
          if (startMin !== null && endMin !== null && startMin <= endMin) {
            ranges.push({ start, end });
          }
        }
      }

      const note = typeof e.note === 'string' && e.note.trim() ? e.note.trim() : undefined;
      if (slotSet.size > 0 || ranges.length > 0 || note) {
        result[dateKey] = {
          slots: Array.from(slotSet).sort(),
          ranges,
          ...(note ? { note } : {}),
        };
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function isTimeBlockedForDate(map: ServiceBlockedMap, dateIso: string, hhmm: string): boolean {
  if (!DATE_RE.test(String(dateIso || '').trim())) return false;
  const entry = map[dateIso];
  if (!entry) return false;
  const normalizedTime = String(hhmm || '').trim();
  const minVal = parseTimeToMinutes(normalizedTime);
  if (minVal === null) return false;

  if (Array.isArray(entry.slots) && entry.slots.includes(normalizedTime)) {
    return true;
  }
  if (Array.isArray(entry.ranges)) {
    for (const r of entry.ranges) {
      const sMin = parseTimeToMinutes(r.start);
      const eMin = parseTimeToMinutes(r.end);
      if (sMin !== null && eMin !== null && minVal >= sMin && minVal <= eMin) {
        return true;
      }
    }
  }
  return false;
}

export function getBlockedSlotsForMonth(
  map: ServiceBlockedMap,
  monthKey: string,
  operatingSlots: string[],
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!/^\d{4}-\d{2}$/.test(String(monthKey || '').trim())) return out;

  for (const dateIso of Object.keys(map)) {
    if (!dateIso.startsWith(monthKey)) continue;
    const blocked = operatingSlots.filter((slot) => isTimeBlockedForDate(map, dateIso, slot));
    if (blocked.length > 0) {
      out[dateIso] = blocked;
    }
  }
  return out;
}

export function getBlockedRangesForMonth(
  map: ServiceBlockedMap,
  monthKey: string,
): Record<string, ServiceBlockedRange[]> {
  const out: Record<string, ServiceBlockedRange[]> = {};
  if (!/^\d{4}-\d{2}$/.test(String(monthKey || '').trim())) return out;

  for (const [dateIso, entry] of Object.entries(map)) {
    if (!dateIso.startsWith(monthKey)) continue;
    if (Array.isArray(entry.ranges) && entry.ranges.length > 0) {
      out[dateIso] = entry.ranges;
    }
  }
  return out;
}
