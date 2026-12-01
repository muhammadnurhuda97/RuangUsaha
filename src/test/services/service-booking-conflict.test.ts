import { describe, it, expect, vi, afterEach } from 'vitest';
import { ServiceOrderService } from '../../services/service-order.service';
import { db } from '../../db';

describe('ServiceOrderService 1-Hour Booking Conflict Validation', () => {
  const origSelect = db.select;

  afterEach(() => {
    (db as any).select = origSelect;
  });

  function mockExistingSlots(times: string[]) {
    (db as any).select = vi.fn().mockReturnValue({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockResolvedValue(
          times.map((t, idx) => ({ id: `id-${idx}`, scheduledTime: t })),
        ),
      }),
    });
  }

  it('blocks bookings within < 60 minutes before or after an existing 23:00 booking', async () => {
    const svc = new ServiceOrderService();
    mockExistingSlots(['23:00']);

    expect(await svc.isSlotBooked('2026-12-01', '23:00')).toBe(true);
    expect(await svc.isSlotBooked('2026-12-01', '23:15')).toBe(true);
    expect(await svc.isSlotBooked('2026-12-01', '23:59')).toBe(true);
    expect(await svc.isSlotBooked('2026-12-01', '22:30')).toBe(true);
    expect(await svc.isSlotBooked('2026-12-01', '22:01')).toBe(true);
    // Tepat 60 menit sebelumnya (22:00) diperbolehkan
    expect(await svc.isSlotBooked('2026-12-01', '22:00')).toBe(false);
  });

  it('allows bookings >= 60 minutes apart from an existing 13:00 booking', async () => {
    const svc = new ServiceOrderService();
    mockExistingSlots(['13:00']);

    expect(await svc.isSlotBooked('2026-12-02', '13:45')).toBe(true);
    expect(await svc.isSlotBooked('2026-12-02', '12:15')).toBe(true);
    expect(await svc.isSlotBooked('2026-12-02', '14:00')).toBe(false);
    expect(await svc.isSlotBooked('2026-12-02', '12:00')).toBe(false);
  });
});
