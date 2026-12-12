// ============================================================
// Adres → koordinat (ücretsiz, anahtarsız)
//   1) Photon (komoot) — Türkiye adreslerinde Nominatim'den daha iyi
//   2) Nominatim (OSM) — yedek
// GNC Randevu haritası ve "en yakın" sıralaması lat/lng ister.
// İstek başına tek sorgu; toplu işlerde çağıran taraf ≥1 sn aralık koymalı.
// ============================================================

const USER_AGENT = 'GNC-CRM/1.0 (GNC Randevu konum servisi)'
const PHOTON_URL = 'https://photon.komoot.io/api/'
const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search'

export interface GeoHit {
  lat: number
  lng: number
  label: string
}

async function photon(query: string): Promise<GeoHit | null> {
  const url = `${PHOTON_URL}?q=${encodeURIComponent(query)}&limit=1`
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'tr' },
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`Photon HTTP ${res.status}`)
  const data = (await res.json()) as {
    features?: Array<{
      geometry?: { coordinates?: [number, number] }
      properties?: Record<string, unknown>
    }>
  }
  const f = data.features?.[0]
  const c = f?.geometry?.coordinates
  if (!c || c.length < 2) return null
  const [lng, lat] = c
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  const p = f?.properties ?? {}
  const label = [p.name, p.street, p.housenumber, p.district, p.city, p.state, p.country]
    .filter((v) => typeof v === 'string' && v.trim().length > 0)
    .join(', ')
  return { lat, lng, label: label || query }
}

async function nominatim(query: string): Promise<GeoHit | null> {
  const url = `${NOMINATIM_URL}?format=json&limit=1&countrycodes=tr&q=${encodeURIComponent(query)}`
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'tr' },
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`)
  const rows = (await res.json()) as Array<{ lat: string; lon: string; display_name: string }>
  if (!Array.isArray(rows) || rows.length === 0) return null
  const lat = Number.parseFloat(rows[0].lat)
  const lng = Number.parseFloat(rows[0].lon)
  if (Number.isNaN(lat) || Number.isNaN(lng)) return null
  return { lat, lng, label: rows[0].display_name }
}

export async function geocodeAddress(query: string): Promise<GeoHit | null> {
  const q = query.trim()
  if (q.length < 3) return null

  // Photon birincil
  try {
    const hit = await photon(q)
    if (hit) return hit
  } catch (e) {
    console.warn('[geocode] photon başarısız, nominatim denenecek:', e instanceof Error ? e.message : e)
  }

  // Yedek: Nominatim
  try {
    return await nominatim(q)
  } catch (e) {
    console.error('[geocode] nominatim başarısız:', e instanceof Error ? e.message : e)
    return null
  }
}

/** Adres parçalarından sorgu üretir (boşları atlar). */
export function addressQuery(parts: Array<string | null | undefined>): string {
  return parts.filter((p) => !!p && String(p).trim().length > 0).join(', ')
}
