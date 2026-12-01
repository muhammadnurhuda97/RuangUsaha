import { describe, it, expect } from 'vitest';
import {
  buildServiceTimeSlotsList,
  getBlockedRangesForMonth,
  getBlockedSlotsForMonth,
  isTimeBlockedForDate,
  parseBlockedScheduleJson,
} from '../../common/service-availability.helper';

describe('service-availability.helper', () => {
  it('blocks 08:00-12:00 and 13:00-14:00 while keeping 15:00-16:00 open', () => {
    const raw = JSON.stringify({
      '2026-12-02': {
        slots: [],
        ranges: [
          { start: '08:00', end: '12:00' },
          { start: '13:00', end: '14:00' },
        ],
        note: 'Teknisi luar kota',
      },
    });

    const map = parseBlockedScheduleJson(raw);
    expect(isTimeBlockedForDate(map, '2026-12-02', '08:00')).toBe(true);
    expect(isTimeBlockedForDate(map, '2026-12-02', '09:30')).toBe(true);
    expect(isTimeBlockedForDate(map, '2026-12-02', '12:00')).toBe(true);
    expect(isTimeBlockedForDate(map, '2026-12-02', '12:30')).toBe(false);
    expect(isTimeBlockedForDate(map, '2026-12-02', '13:00')).toBe(true);
    expect(isTimeBlockedForDate(map, '2026-12-02', '13:45')).toBe(true);
    expect(isTimeBlockedForDate(map, '2026-12-02', '14:00')).toBe(true);
    expect(isTimeBlockedForDate(map, '2026-12-02', '15:00')).toBe(false);
    expect(isTimeBlockedForDate(map, '2026-12-02', '16:00')).toBe(false);

    const operatingSlots = buildServiceTimeSlotsList('08:00', '16:00');
    const blockedSlots = getBlockedSlotsForMonth(map, '2026-12', operatingSlots);
    expect(blockedSlots['2026-12-02']).toEqual(['08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00']);

    const ranges = getBlockedRangesForMonth(map, '2026-12');
    expect(ranges['2026-12-02']).toEqual([
      { start: '08:00', end: '12:00' },
      { start: '13:00', end: '14:00' },
    ]);
  });

  it('handles invalid JSON and individual slot toggles safely', () => {
    expect(parseBlockedScheduleJson('{invalid-json')).toEqual({});
    const map = parseBlockedScheduleJson(JSON.stringify({
      '2026-12-05': { slots: ['10:00', '11:00'], ranges: [] },
    }));
    expect(isTimeBlockedForDate(map, '2026-12-05', '10:00')).toBe(true);
    expect(isTimeBlockedForDate(map, '2026-12-05', '12:00')).toBe(false);
  });
});
