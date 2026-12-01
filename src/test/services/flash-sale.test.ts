import { describe, it, expect } from 'vitest';
import {
  computeFlashSalePrice,
  getFlashSaleStatus,
  type ActiveFlashSaleRule,
} from '../../services/flash-sale.service';

describe('FlashSaleService helpers', () => {
  const baseRule: ActiveFlashSaleRule = {
    flashSaleId: 'fs-1',
    eventName: 'Flash Sale Gajian',
    discountType: 'percent',
    discountValue: 20,
    customFlashPrice: null,
    startsAt: new Date('2026-11-01T00:00:00Z'),
    endsAt: new Date('2026-11-30T23:59:59Z'),
  };

  it('computes percent discount correctly', () => {
    const res = computeFlashSalePrice(100000, baseRule);
    expect(res).not.toBeNull();
    expect(res!.originalPrice).toBe(100000);
    expect(res!.finalPrice).toBe(80000);
    expect(res!.discountPercent).toBe(20);
  });

  it('computes fixed discount correctly and clamps at 0', () => {
    const fixedRule: ActiveFlashSaleRule = {
      ...baseRule,
      discountType: 'fixed',
      discountValue: 15000,
    };
    const res = computeFlashSalePrice(50000, fixedRule);
    expect(res).not.toBeNull();
    expect(res!.finalPrice).toBe(35000);
    expect(res!.discountPercent).toBe(30);

    const clamped = computeFlashSalePrice(10000, fixedRule);
    expect(clamped).not.toBeNull();
    expect(clamped!.finalPrice).toBe(0);
    expect(clamped!.discountPercent).toBe(100);
  });

  it('prefers customFlashPrice over default discount when provided', () => {
    const customRule: ActiveFlashSaleRule = {
      ...baseRule,
      customFlashPrice: 65000,
    };
    const res = computeFlashSalePrice(100000, customRule);
    expect(res).not.toBeNull();
    expect(res!.finalPrice).toBe(65000);
    expect(res!.discountPercent).toBe(35);
  });

  it('returns null when discount yields no price reduction', () => {
    const zeroRule: ActiveFlashSaleRule = {
      ...baseRule,
      discountValue: 0,
    };
    expect(computeFlashSalePrice(100000, zeroRule)).toBeNull();

    const higherCustom: ActiveFlashSaleRule = {
      ...baseRule,
      customFlashPrice: 120000,
    };
    expect(computeFlashSalePrice(100000, higherCustom)).toBeNull();
  });

  it('resolves lifecycle status accurately', () => {
    const now = new Date('2026-11-15T12:00:00Z');
    expect(getFlashSaleStatus({
      isActive: false,
      startsAt: new Date('2026-11-01T00:00:00Z'),
      endsAt: new Date('2026-11-30T00:00:00Z'),
    }, now)).toBe('inactive');

    expect(getFlashSaleStatus({
      isActive: true,
      startsAt: new Date('2026-11-20T00:00:00Z'),
      endsAt: new Date('2026-11-30T00:00:00Z'),
    }, now)).toBe('scheduled');

    expect(getFlashSaleStatus({
      isActive: true,
      startsAt: new Date('2026-11-01T00:00:00Z'),
      endsAt: new Date('2026-11-10T00:00:00Z'),
    }, now)).toBe('ended');

    expect(getFlashSaleStatus({
      isActive: true,
      startsAt: new Date('2026-11-01T00:00:00Z'),
      endsAt: new Date('2026-11-30T00:00:00Z'),
    }, now)).toBe('active');
  });
});
