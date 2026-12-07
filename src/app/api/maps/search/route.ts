import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import {
  getSession, requireAuth, requirePermission, ok, err,
} from '@/lib/api-utils'
import { writeAuditLog } from '@/lib/auth'
import { geocodePlace, searchBusinesses, searchBusinessesGoogle } from '@/lib/maps-osm'
import { mockMapsSearch, CITY_COORDS } from '@/lib/maps-mock'
import type { MapsResult } from '@/types'

// GET — harita arama geçmişi
//   ?id=X   → tek arama + kalıcı sonuç arşivi (resultsJson'dan)
//   ?limit= → son N arama (arşiv hariç — hafif liste)
export async function GET(req: NextRequest) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr

  const url = new URL(req.url)
  const id = url.searchParams.get('id')
  const limit = parseInt(url.searchParams.get('limit') || '20')

  // Tek arama + arşivlenmiş sonuçlar — geçmişten yeniden yükleme/içe aktarma
  if (id) {
    const search = await db.mapsSearch.findFirst({
      where: { id, tenantId: user!.tenantId },
      include: { user: { select: { id: true, name: true } } },
    })
    if (!search) return err('Arama kaydı bulunamadı', 404)

    let results: MapsResult[] = []
    try {
      const parsed = search.resultsJson ? JSON.parse(search.resultsJson) : []
      if (Array.isArray(parsed)) results = parsed as MapsResult[]
    } catch {
      results = []
    }

    return ok({ search, results })
  }

  // Liste — resultsJson hariç (payload hafif kalsın)
  const searches = await db.mapsSearch.findMany({
    where: { tenantId: user!.tenantId },
    select: {
      id: true,
      tenantId: true,
      userId: true,
      query: true,
      keywords: true,
      lang: true,
      zoom: true,
      depth: true,
      withEmail: true,
      provider: true,
      city: true,
      country: true,
      radius: true,
      resultCount: true,
      importedCount: true,
      createdAt: true,
      user: { select: { id: true, name: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: Math.min(100, Math.max(1, limit)),
  })

  return ok({ items: searches })
}

// DELETE — arama geçmişi kaydını sil (repo: geçmiş temizliği)
export async function DELETE(req: NextRequest) {
  const user = await getSession(req)
  const permErr = requirePermission(user, 'maps.search')
  if (permErr) return permErr

  const url = new URL(req.url)
  const id = url.searchParams.get('id')
  if (!id) return err('id gerekli', 400)

  const existing = await db.mapsSearch.findFirst({
    where: { id, tenantId: user!.tenantId },
    select: { id: true, query: true, resultCount: true },
  })
  if (!existing) return err('Arama kaydı bulunamadı', 404)

  // Lead'ler mapsSearchId ile SetNull ile bağlarını korur; sadece geçmiş kaydı silinir
  await db.mapsSearch.delete({ where: { id } })

  await writeAuditLog({
    tenantId: user!.tenantId,
    actorId: user!.id,
    action: 'delete',
    entity: 'maps_search',
    entityId: id,
    before: { query: existing.query, resultCount: existing.resultCount },
  })

  return ok({ deleted: true })
}

// POST — yeni harita araması (GERÇEK OpenStreetMap verisi + çevrimdışı fallback)
export async function POST(req: NextRequest) {
  const user = await getSession(req)
  const permErr = requirePermission(user, 'maps.search')
  if (permErr) return permErr

  const body = await req.json()
  const { query, city, country, radius, category } = body

  if (!query) return err('Arama sorgusu gerekli', 400)
  if (!city) return err('Şehir gerekli', 400)

  const radiusM = Math.min(100_000, Math.max(300, Number(radius) || 2000))

  // Mevcut placeId'leri topla (lead + customer) — existsInCrm işaretle
  const [existingLeads, existingCustomers] = await Promise.all([
    db.lead.findMany({
      where: { tenantId: user!.tenantId, placeId: { not: null } },
      select: { placeId: true },
    }),
    db.customer.findMany({
      where: { tenantId: user!.tenantId, placeId: { not: null } },
      select: { placeId: true },
    }),
  ])
  const existingPlaceIds = new Set<string>([
    ...existingLeads.map((l) => l.placeId).filter(Boolean) as string[],
    ...existingCustomers.map((c) => c.placeId).filter(Boolean) as string[],
  ])
  const existingArr = Array.from(existingPlaceIds)

  // ---- GERÇEK ARAMA: Google (anahtar varsa) → OSM → mock fallback ----
  let results: MapsResult[]
  let provider: 'google' | 'osm' | 'fallback' = 'osm'
  let geocoded: { lat: number; lng: number; displayName: string } | null = null
  let resolvedCountry: string | null = null
  let searchError: string | null = null

  try {
    // 1) Konum çözümleme: "sorgu, şehir" → bulunamazsa sadece şehir
    //    (Nominatim KÜRESELDİR — Berlin, Paris, Dubai… hepsi çözülür)
    const geo =
      (await geocodePlace(`${query}, ${city}`)) ??
      (await geocodePlace(city))
    if (!geo) throw new Error('Konum çözümlenemedi (Nominatim boş döndü)')

    geocoded = { lat: geo.lat, lng: geo.lng, displayName: geo.displayName }
    resolvedCountry = geo.countryCode?.toUpperCase() ?? null

    // 2) Veri kaynağı: Google anahtarı varsa önce Google, hata olursa OSM
    if (process.env.GOOGLE_MAPS_API_KEY) {
      try {
        results = await searchBusinessesGoogle({
          query,
          lat: geo.lat,
          lng: geo.lng,
          radiusM,
          existingPlaceIds: existingArr,
          categoryLabel: category || undefined,
        })
        provider = 'google'
      } catch (gErr) {
        console.error(`[maps/search] Google Places başarısız, OSM'e geçiliyor:`, gErr)
        const osmResults = await searchBusinesses({
          query,
          category: category || undefined,
          lat: geo.lat,
          lng: geo.lng,
          radiusM,
          existingPlaceIds: existingArr,
        })
        results = osmResults
        provider = 'osm'
      }
    } else {
      const osmResults = await searchBusinesses({
        query,
        category: category || undefined,
        lat: geo.lat,
        lng: geo.lng,
        radiusM,
        existingPlaceIds: existingArr,
      })
      results = osmResults
      provider = 'osm'
    }
  } catch (e) {
    // FALLBACK: sandbox ağ engeli / servis erişilemez → mock veri
    searchError = e instanceof Error ? e.message : String(e)
    console.error('[maps/search] OSM araması başarısız, fallback kullanılıyor:', searchError)
    provider = 'fallback'
    const cityCoord = CITY_COORDS[city] ?? { lat: 39.0, lng: 35.0 }
    geocoded = {
      lat: cityCoord.lat,
      lng: cityCoord.lng,
      displayName: `${city} (yaklaşık merkez)`,
    }
    results = mockMapsSearch({
      query,
      city,
      country: country || 'TR',
      radius: radiusM,
      existingPlaceIds: existingArr,
    })
  }

  // MapsSearch kaydı oluştur — ülke kodu geocoding'den türetilir (küresel arama)
  const search = await db.mapsSearch.create({
    data: {
      tenantId: user!.tenantId,
      userId: user!.id,
      query,
      city,
      country: resolvedCountry || country || 'TR',
      radius: radiusM,
      resultCount: results.length,
    },
    include: { user: { select: { id: true, name: true } } },
  })

  await writeAuditLog({
    tenantId: user!.tenantId,
    actorId: user!.id,
    action: 'create',
    entity: 'maps_search',
    entityId: search.id,
    after: { query, city, resultCount: results.length, provider },
  })

  return ok({
    results,
    searchId: search.id,
    search,
    provider,
    geocoded,
    ...(searchError ? { notice: 'OpenStreetMap servisine ulaşılamadı, örnek veri gösteriliyor' } : {}),
  })
}
