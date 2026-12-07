// Scrape iş kayıt defteri — google-maps-scraper repo'sundaki "job" modelinin
// bellek içi karşılığı. Tarama SUNUCU TARAFINDA arka planda yürür; istemci
// sayfayı yeniden yüklerse bile iş kesilmez ve yeniden bağlanılabilir.
//
// Bellek cache yeterlidir (proje kuralı: local memory cache, ekstra
// middleware yok). Kullanıcı başına tek aktif iş; geçmiş 5 iş tutulur.

import { scrapeGoogleMaps, type ScrapeResultEntry } from '@/lib/gmaps-scraper'
import { db } from '@/lib/db'
import { writeAuditLog } from '@/lib/auth'
import type { MapsResult } from '@/types'

export interface ScrapeJobParams {
  keywords: string[]
  city: string
  lang: string
  zoom: number
  depth: number
  radiusM: number
  withEmail: boolean
  country: string
}

export type ScrapePhase = 'geocode' | 'scrape' | 'email' | 'done' | 'error'

export interface ScrapeJob {
  id: string
  tenantId: string
  userId: string
  status: 'running' | 'done' | 'error'
  phase: ScrapePhase
  params: ScrapeJobParams
  // canlı ilerleme durumu
  geocoded: { lat: number; lng: number; displayName: string } | null
  totals: Record<string, number>
  activeKeyword: string | null
  batch: number
  emailCurrent: number
  emailTotal: number
  emailName: string | null
  errorMessage: string | null
  // sonuçlar
  results: MapsResult[]
  searchId: string | null
  durationMs: number | null
  createdAt: number
}

const MAX_JOBS_PER_USER = 5

const registry = new Map<string, ScrapeJob[]>() // key: `${tenantId}:${userId}`
const runningControllers = new Map<string, AbortController>() // key: jobId

function registryKey(tenantId: string, userId: string): string {
  return `${tenantId}:${userId}`
}

export function getJobById(jobId: string): ScrapeJob | null {
  for (const jobs of registry.values()) {
    const job = jobs.find((j) => j.id === jobId)
    if (job) return job
  }
  return null
}

/** Kullanıcının aktif (çalışan) işi — yoksa en son tamamlanan iş */
export function getLatestJob(tenantId: string, userId: string): ScrapeJob | null {
  const jobs = registry.get(registryKey(tenantId, userId))
  if (!jobs || jobs.length === 0) return null
  return jobs[0] // en yeni (unshift ile eklenir)
}

export function cancelJob(jobId: string, tenantId: string, userId: string): boolean {
  const job = getJobById(jobId)
  if (!job || job.tenantId !== tenantId || job.userId !== userId) return false
  if (job.status !== 'running') return false
  runningControllers.get(jobId)?.abort()
  job.status = 'error'
  job.phase = 'error'
  job.errorMessage = 'İş iptal edildi'
  return true
}

export interface StartJobOptions {
  tenantId: string
  userId: string
  params: ScrapeJobParams
  // mevcut CRM placeId'leri — existsInCrm işaretleme
  existingPlaceIds: Set<string>
  lat: number
  lng: number
  displayName: string
}

/** Yeni tarama işi başlat — hemen döner, iş arka planda yürür */
export function startScrapeJob(opts: StartJobOptions): ScrapeJob {
  const key = registryKey(opts.tenantId, opts.userId)
  const jobs = registry.get(key) ?? []

  // Önceki çalışan işi iptal et (kullanıcı başına tek iş)
  const prevRunning = jobs.find((j) => j.status === 'running')
  if (prevRunning) {
    runningControllers.get(prevRunning.id)?.abort()
    prevRunning.status = 'error'
    prevRunning.phase = 'error'
    prevRunning.errorMessage = 'Yeni tarama başlatıldı'
  }

  const job: ScrapeJob = {
    id: `job_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    tenantId: opts.tenantId,
    userId: opts.userId,
    status: 'running',
    phase: 'scrape',
    params: opts.params,
    geocoded: { lat: opts.lat, lng: opts.lng, displayName: opts.displayName },
    totals: Object.fromEntries(opts.params.keywords.map((k) => [k, 0])),
    activeKeyword: null,
    batch: 0,
    emailCurrent: 0,
    emailTotal: 0,
    emailName: null,
    errorMessage: null,
    results: [],
    searchId: null,
    durationMs: null,
    createdAt: Date.now(),
  }

  jobs.unshift(job)
  if (jobs.length > MAX_JOBS_PER_USER) jobs.pop()
  registry.set(key, jobs)

  const controller = new AbortController()
  runningControllers.set(job.id, controller)

  // Arka planda yürüt — istemci koparsa bile tamamlanır
  void runJob(job, opts, controller).finally(() => {
    runningControllers.delete(job.id)
  })

  return job
}

async function runJob(job: ScrapeJob, opts: StartJobOptions, controller: AbortController): Promise<void> {
  const startedAt = Date.now()

  // Ham kaydı MapsResult'a çevir (placeId türetme + existsInCrm işaretleme)
  const mapEntry = (r: ScrapeResultEntry): MapsResult => {
    const pid = r.placeId || r.dataId || `${r.title}|${r.address}|${r.lat},${r.lng}`
    return {
      placeId: pid,
      name: r.title,
      category: r.category,
      address: r.address,
      city: opts.params.city || '',
      phone: r.phone,
      web: r.web,
      email: r.email ?? null,
      cid: r.cid,
      link: r.link,
      keyword: r.keyword,
      rating: r.rating,
      reviewCount: r.reviewCount,
      lat: r.lat,
      lng: r.lng,
      existsInCrm: opts.existingPlaceIds.has(pid),
    }
  }

  try {
    const scraped = await scrapeGoogleMaps({
      keywords: opts.params.keywords,
      lat: opts.lat,
      lng: opts.lng,
      zoom: opts.params.zoom,
      lang: opts.params.lang,
      depth: opts.params.depth,
      radiusM: opts.params.radiusM,
      withEmail: opts.params.withEmail,
      signal: controller.signal,
      onBatch: (keyword, batch, foundNew) => {
        job.totals[keyword] = (job.totals[keyword] ?? 0) + foundNew
        job.activeKeyword = keyword
        job.batch = batch
      },
      // Canlı sonuç akışı — repo CSV'ye satır satır yazması gibi: kelime
      // tamamlandıkça kısmi sonuçlar job.results'a akar; istemci anında görür
      onKeywordResults: (_keyword, entries) => {
        job.results.push(...entries.map(mapEntry))
      },
      onEmail: (current, total, name) => {
        job.phase = 'email'
        job.emailCurrent = current
        job.emailTotal = total
        job.emailName = name
      },
    })

    // İstemci kopmuş/iptal edilmiş olabilir — yine de tamamla
    const mapped: MapsResult[] = scraped.map(mapEntry)

    // MapsSearch kaydı — iptal edildiyse bile sonuç varsa kaydet
    // (resultsJson: kalıcı sonuç arşivi — repo'nun results.csv çıktısı gibi,
    // geçmiş aramaların sonuçları sonradan tekrar yüklenebilir)
    if (mapped.length > 0) {
      const search = await db.mapsSearch.create({
        data: {
          tenantId: opts.tenantId,
          userId: opts.userId,
          query: opts.params.keywords.join(' | '),
          keywords: opts.params.keywords.join('\n'),
          lang: opts.params.lang,
          zoom: opts.params.zoom,
          depth: opts.params.depth,
          withEmail: opts.params.withEmail,
          provider: 'google',
          city: opts.params.city || null,
          country: opts.params.country,
          radius: opts.params.radiusM,
          resultCount: mapped.length,
          resultsJson: JSON.stringify(mapped),
        },
        select: { id: true },
      })
      job.searchId = search.id

      await writeAuditLog({
        tenantId: opts.tenantId,
        actorId: opts.userId,
        action: 'create',
        entity: 'maps_search',
        entityId: search.id,
        after: {
          keywords: opts.params.keywords,
          city: opts.params.city,
          lang: opts.params.lang,
          zoom: opts.params.zoom,
          depth: opts.params.depth,
          withEmail: opts.params.withEmail,
          resultCount: mapped.length,
          durationMs: Date.now() - startedAt,
        },
      })
    }

    job.results = mapped
    job.status = controller.signal.aborted ? 'error' : 'done'
    job.phase = controller.signal.aborted ? 'error' : 'done'
    job.durationMs = Date.now() - startedAt
    if (controller.signal.aborted && !job.errorMessage) {
      job.errorMessage = 'İş iptal edildi'
    }
  } catch (e) {
    job.status = 'error'
    job.phase = 'error'
    job.errorMessage = e instanceof Error ? e.message : String(e)
    job.durationMs = Date.now() - startedAt
  }
}
