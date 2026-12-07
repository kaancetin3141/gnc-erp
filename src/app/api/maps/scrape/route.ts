// /api/maps/scrape — google-maps-scraper repo'sundaki "job" modeli:
//   POST  → yeni tarama işi başlat (hemen jobId döner; iş arka planda yürür,
//           istemci koparsa/yeniden yüklenirse bile tamamlanır)
//   GET   → aktif/en son işin anlık durumu (ilerleme + sonuçlar)
//   DELETE→ çalışan işi iptal et
//
// Bellek içi iş kayıt defteri: src/lib/scrape-jobs.ts

import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { getSession, requirePermission, err, ok } from '@/lib/api-utils'
import { geocodePlace } from '@/lib/maps-osm'
import { CITY_COORDS } from '@/lib/maps-mock'
import {
  startScrapeJob, getLatestJob, getJobById, cancelJob,
} from '@/lib/scrape-jobs'

const MAX_KEYWORDS = 10
const MAX_DEPTH = 5 // 1 parti = 20 sonuç → max 100/keyword

function jobSnapshot(job: {
  id: string
  status: string
  phase: string
  geocoded: unknown
  totals: Record<string, number>
  activeKeyword: string | null
  batch: number
  emailCurrent: number
  emailTotal: number
  emailName: string | null
  errorMessage: string | null
  results: unknown[]
  searchId: string | null
  durationMs: number | null
  createdAt: number
}) {
  return {
    id: job.id,
    status: job.status,
    phase: job.phase,
    geocoded: job.geocoded,
    totals: job.totals,
    activeKeyword: job.activeKeyword,
    batch: job.batch,
    emailCurrent: job.emailCurrent,
    emailTotal: job.emailTotal,
    emailName: job.emailName,
    errorMessage: job.errorMessage,
    // Canlı akış: 'done'/'error'da tam sonuçlar; 'running'de kelime başına
    // akan kısmi sonuçlar (istemci bunları anlık tabloda gösterir)
    results: job.results,
    resultCount: job.results.length,
    searchId: job.searchId,
    durationMs: job.durationMs,
    createdAt: job.createdAt,
  }
}

// GET — aktif/en son iş (yeniden bağlanma: sayfa yeniden yüklendiğinde
// istemci mount'ta bu uçtan devam eden işi yakalar) veya ?id= ile tek iş
export async function GET(req: NextRequest) {
  const user = await getSession(req)
  const permErr = requirePermission(user, 'maps.search')
  if (permErr) return permErr

  const url = new URL(req.url)
  const id = url.searchParams.get('id')

  if (id) {
    const job = getJobById(id)
    if (!job || job.tenantId !== user!.tenantId || job.userId !== user!.id) {
      return err('İş bulunamadı', 404)
    }
    return ok({ job: jobSnapshot(job) })
  }

  const latest = getLatestJob(user!.tenantId, user!.id)
  return ok({ job: latest ? jobSnapshot(latest) : null })
}

// POST — yeni tarama işi başlat
export async function POST(req: NextRequest) {
  const user = await getSession(req)
  const permErr = requirePermission(user, 'maps.search')
  if (permErr) return permErr

  const body = await req.json()
  const rawKeywords: string[] = Array.isArray(body.keywords) ? body.keywords : []
  const keywords = rawKeywords
    .map((k: string) => String(k).trim())
    .filter(Boolean)
    .slice(0, MAX_KEYWORDS)

  if (keywords.length === 0) {
    return err('En az bir anahtar kelime gerekli', 400)
  }

  const lang: string = typeof body.lang === 'string' && body.lang ? body.lang.slice(0, 8) : 'tr'
  const zoom = Math.min(19, Math.max(5, Number(body.zoom) || 13))
  const depth = Math.min(MAX_DEPTH, Math.max(1, Number(body.depth) || 2))
  const radiusM = Math.min(100_000, Math.max(0, Number(body.radiusM) ?? 2000))
  const withEmail = Boolean(body.withEmail)
  const city: string = typeof body.city === 'string' ? body.city.trim() : ''
  const country: string =
    typeof body.country === 'string' && body.country ? body.country.slice(0, 2).toUpperCase() : 'TR'

  // Konum çözümleme: açık koordinat > şehir geocoding > şehir merkezi fallback
  // (şehir merkezini önce dene — "keyword, city" bir POI döndürebilir)
  let lat = Number(body.lat)
  let lng = Number(body.lng)
  let displayName = typeof body.displayName === 'string' ? body.displayName : ''

  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
    if (city) {
      const geo = (await geocodePlace(city)) ?? (await geocodePlace(`${keywords[0]}, ${city}`))
      if (geo) {
        lat = geo.lat
        lng = geo.lng
        displayName = geo.displayName
      }
    }
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
      const fallback = (city && CITY_COORDS[city]) || { lat: 39.0, lng: 35.0 }
      lat = fallback.lat
      lng = fallback.lng
      displayName = displayName || `${city || 'Türkiye'} (yaklaşık merkez)`
    }
  }

  // Mevcut CRM kayıtları — existsInCrm işaretleme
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
    ...(existingLeads.map((l) => l.placeId).filter(Boolean) as string[]),
    ...(existingCustomers.map((c) => c.placeId).filter(Boolean) as string[]),
  ])

  const job = startScrapeJob({
    tenantId: user!.tenantId,
    userId: user!.id,
    params: { keywords, city, lang, zoom, depth, radiusM, withEmail, country },
    existingPlaceIds,
    lat,
    lng,
    displayName,
  })

  return ok({ jobId: job.id, geocoded: { lat, lng, displayName } }, 202)
}

// DELETE — çalışan işi iptal et
export async function DELETE(req: NextRequest) {
  const user = await getSession(req)
  const permErr = requirePermission(user, 'maps.search')
  if (permErr) return permErr

  const url = new URL(req.url)
  const id = url.searchParams.get('id')
  if (!id) return err('id gerekli', 400)

  const cancelled = cancelJob(id, user!.tenantId, user!.id)
  if (!cancelled) return err('İş iptal edilemedi (bulunamadı veya çalışmıyor)', 400)

  return ok({ cancelled: true })
}
