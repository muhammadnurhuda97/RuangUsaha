import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  haversineDistanceKm,
  calculateRoadDistance,
  calculateLocalDeliveryCost,
} from '../../common/distance.helper';

describe('distance.helper', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('calculates haversine distance with road factor accurately', () => {
    const km = haversineDistanceKm(-8.1335, 113.2248, -8.1700, 113.2248, 1.25);
    expect(km).toBeGreaterThan(4);
    expect(km).toBeLessThan(6);
  });

  it('calculates local delivery cost within base km', () => {
    const res = calculateLocalDeliveryCost(2.4, {
      baseKm: 3,
      baseCost: 5000,
      perKmCost: 2000,
      maxRadiusKm: 15,
    });
    expect(res).toEqual({ inRange: true, cost: 5000, extraKm: 0 });
  });

  it('calculates local delivery cost with extra km rounded up', () => {
    const res = calculateLocalDeliveryCost(5.2, {
      baseKm: 3,
      baseCost: 5000,
      perKmCost: 2000,
      maxRadiusKm: 15,
    });
    expect(res).toEqual({ inRange: true, cost: 11000, extraKm: 3 });
  });

  it('marks delivery out of range when exceeding maxRadiusKm', () => {
    const res = calculateLocalDeliveryCost(18.5, {
      baseKm: 3,
      baseCost: 5000,
      perKmCost: 2000,
      maxRadiusKm: 15,
    });
    expect(res).toEqual({ inRange: false, cost: 0, extraKm: 0 });
  });

  it('uses OSRM distance when API responds with valid route', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        routes: [{ distance: 6420, duration: 780 }],
      }),
    } as any);

    const res = await calculateRoadDistance(
      { lat: -8.1335, lng: 113.2248 },
      { lat: -8.165, lng: 113.245 },
    );
    expect(res).toEqual({ distanceKm: 6.42, durationMin: 13, source: 'osrm' });
  });

  it('falls back to haversine when OSRM fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network error'));

    const res = await calculateRoadDistance(
      { lat: -8.1335, lng: 113.2248 },
      { lat: -8.1700, lng: 113.2248 },
    );
    expect(res.source).toBe('haversine');
    expect(res.distanceKm).toBeGreaterThan(4);
    expect(res.durationMin).toBeGreaterThanOrEqual(5);
  });
});
