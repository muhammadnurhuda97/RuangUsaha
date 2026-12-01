export interface Coordinates {
  lat: number;
  lng: number;
}

export interface RoadDistanceResult {
  distanceKm: number;
  durationMin: number;
  source: 'osrm' | 'haversine';
}

export interface LocalDeliveryConfig {
  baseKm: number;
  baseCost: number;
  perKmCost: number;
  maxRadiusKm: number;
}

export interface GeoAddressResult {
  addressLine: string;
  city: string;
  province: string;
  postalCode: string;
  displayName: string;
  lat: string;
  lng: string;
}

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Hitung jarak Haversine (km) dengan faktor koreksi jalan raya.
 */
export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
  roadFactor = 1.25,
): number {
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const rawKm = R * c;
  return Math.round(rawKm * roadFactor * 100) / 100;
}

/**
 * Hitung jarak tempuh jalan raya via OSRM gratis (tanpa API key),
 * dengan fallback otomatis ke Haversine jika OSRM timeout/error.
 */
export async function calculateRoadDistance(
  origin: Coordinates,
  dest: Coordinates,
  roadFactor = 1.25,
): Promise<RoadDistanceResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);

  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${origin.lng},${origin.lat};${dest.lng},${dest.lat}?overview=false`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'RuangUsaha/1.0' },
    });
    if (res.ok) {
      const data = (await res.json()) as any;
      const route = data?.routes?.[0];
      if (route && typeof route.distance === 'number' && route.distance >= 0) {
        const distanceKm = Math.round((route.distance / 1000) * 100) / 100;
        const durationMin = Math.max(1, Math.round((Number(route.duration) || 0) / 60));
        return { distanceKm, durationMin, source: 'osrm' };
      }
    }
  } catch {
    // Fallback ke Haversine di bawah
  } finally {
    clearTimeout(timer);
  }

  const distanceKm = haversineDistanceKm(origin.lat, origin.lng, dest.lat, dest.lng, roadFactor);
  const durationMin = Math.max(5, Math.round((distanceKm / 25) * 60));
  return { distanceKm, durationMin, source: 'haversine' };
}

/**
 * Hitung ongkos kirim Kurir Toko berdasarkan jarak (km), tarif dasar, tarif per km, dan radius maksimal.
 */
export function calculateLocalDeliveryCost(
  distanceKm: number,
  cfg: LocalDeliveryConfig,
): { inRange: boolean; cost: number; extraKm: number } {
  const maxRadius = Math.max(0, Number(cfg.maxRadiusKm) || 0);
  if (maxRadius > 0 && distanceKm > maxRadius) {
    return { inRange: false, cost: 0, extraKm: 0 };
  }

  const baseKm = Math.max(0, Number(cfg.baseKm) || 0);
  const baseCost = Math.max(0, Math.round(Number(cfg.baseCost) || 0));
  const perKmCost = Math.max(0, Math.round(Number(cfg.perKmCost) || 0));

  const extraKm = Math.max(0, Math.ceil(distanceKm - baseKm));
  const cost = baseCost + extraKm * perKmCost;
  return { inRange: true, cost, extraKm };
}

function mapNominatimAddress(item: any, fallbackLat?: number, fallbackLng?: number): GeoAddressResult {
  const addr = item?.address || {};
  const streetParts = [
    addr.road || addr.pedestrian || addr.footway || addr.residential || '',
    addr.house_number || '',
  ].filter(Boolean);
  const areaParts = [
    addr.village || addr.suburb || addr.neighbourhood || addr.hamlet || '',
    addr.city_district || addr.subdistrict || '',
  ].filter(Boolean);

  const addressLine = [streetParts.join(' '), areaParts.join(', ')]
    .filter(Boolean)
    .join(', ') || String(item?.display_name || '').split(',').slice(0, 3).join(',').trim();

  const city = String(
    addr.city || addr.town || addr.regency || addr.county || addr.municipality || '',
  ).trim();
  const province = String(addr.state || addr.province || addr.region || '').trim();
  const postalCode = String(addr.postcode || '').trim();

  return {
    addressLine,
    city,
    province,
    postalCode,
    displayName: String(item?.display_name || addressLine || ''),
    lat: String(item?.lat ?? fallbackLat ?? ''),
    lng: String(item?.lon ?? fallbackLng ?? ''),
  };
}

/**
 * Reverse geocoding gratis via Nominatim OpenStreetMap.
 */
export async function reverseGeocodeNominatim(lat: number, lng: number): Promise<GeoAddressResult | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);

  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&addressdetails=1&accept-language=id`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'RuangUsaha/1.0 (storefront-checkout)' },
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || data.error) return null;
    return mapNominatimAddress(data, lat, lng);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Pencarian alamat/lokasi gratis di Indonesia via Nominatim OpenStreetMap.
 */
export async function searchGeocodeNominatim(query: string): Promise<GeoAddressResult[]> {
  const q = String(query || '').trim();
  if (q.length < 2) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);

  try {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=id&addressdetails=1&limit=5&accept-language=id&q=${encodeURIComponent(q)}`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'RuangUsaha/1.0 (storefront-checkout)' },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as any[];
    if (!Array.isArray(data)) return [];
    return data.map((item) => mapNominatimAddress(item));
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
