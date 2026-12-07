// Google Maps Fast-Mode Scraper — gosom/google-maps-scraper repo'sunun
// fast-mode yaklaşımının TypeScript portu. API anahtarı GEREKTİRMEZ.
//
//   - search:  maps.google.com/search?tbm=map&... (repo: gmaps/searchjob.go)
//   - parse:   results[0][1] listesi + işletme dizini [14] (repo: gmaps/multiple.go)
//   - dedupe:  placeId → dataId → title+address+coords (repo: searchEntryIdentity)
//   - radius:  haversine mesafe filtresi + mesafeye göre sıralama (repo: filterAndSortEntriesWithinRadius)
//   - email:   web sitesi ana sayfa + contact/hakkımızda bağlantılarından regex (repo: gmaps/emailfetch.go, contactpages.go)
//
// Not: HTTP istekleri Next dev fetch enstrümantasyonunu atlamak için node:https
// üzerinden yapılır (maps-osm.ts ile aynı desen).

import http from 'node:http'
import https from 'node:https'

// ----------------------------------------------------------------------------
// Tipler
// ----------------------------------------------------------------------------

export interface GmapsEntry {
  placeId: string
  dataId: string
  cid: string
  title: string
  categories: string[]
  category: string
  address: string
  lat: number
  lng: number
  phone: string | null
  web: string | null
  rating: number | null
  reviewCount: number | null
  timezone: string | null
  link: string
}

export interface ScrapeSearchParams {
  query: string
  lat: number
  lng: number
  zoom: number
  lang: string
  /** offset = batch * 20 (repo: searchBatchSize) */
  offset: number
}

export interface ScrapeOptions {
  keywords: string[]
  lat: number
  lng: number
  /** Google Maps zoom seviyesi (5–19) */
  zoom: number
  /** Arama dili (hl) — 'tr', 'en', 'de'… */
  lang: string
  /** Anahtar kelime başına maksimum batch (1 batch = 20 sonuç) */
  depth: number
  /** Metre cinsinden yarıçap filtresi; 0 → filtre yok (mesafe sıralaması yine yapılır) */
  radiusM: number
  /** Her işletmenin web sitesinden e-posta çıkar */
  withEmail?: boolean
  /** Batch/kelime ilerlemesi bildirimi */
  onBatch?: (keyword: string, batch: number, foundNew: number) => void | Promise<void>
  /** Kelime tamamlandığında filtrelenmiş kayıtları bildirir — canlı sonuç akışı */
  onKeywordResults?: (keyword: string, entries: ScrapeResultEntry[]) => void | Promise<void>
  /** E-posta çıkarma ilerlemesi (withEmail açıkken) */
  onEmail?: (current: number, total: number, name: string) => void | Promise<void>
  /** İş iptali */
  signal?: AbortSignal
}

const SEARCH_BATCH_SIZE = 20
const FETCH_TIMEOUT_MS = 20_000
const EMAIL_TIMEOUT_MS = 10_000
const MAX_EMAIL_PAGE_BYTES = 2 << 20 // 2 MiB (repo: maxEmailPageBytes)
const MAX_CONTACT_PAGES = 3 // repo: maxContactPages

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

// ----------------------------------------------------------------------------
// Timeout'lu HTTP (node:http/https — Next dev fetch sarmalayıcısını atlar)
// ----------------------------------------------------------------------------

function requestRaw(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  maxBytes?: number,
  signal?: AbortSignal,
): Promise<{ status: number; body: string; finalUrl: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('İş iptal edildi'))
      return
    }
    let redirects = 0
    const doRequest = (target: string) => {
      if (redirects > 6) {
        reject(new Error('Çok fazla yönlendirme'))
        return
      }
      const u = new URL(target)
      const mod = u.protocol === 'http:' ? http : https
      const req = mod.request(
        u,
        {
          method: 'GET',
          headers,
          timeout: timeoutMs,
        },
        (res) => {
          // yönlendirme takibi
          if (
            res.statusCode &&
            res.statusCode >= 300 &&
            res.statusCode < 400 &&
            res.headers.location
          ) {
            redirects++
            res.resume()
            const next = new URL(res.headers.location, target).toString()
            doRequest(next)
            return
          }
          const status = res.statusCode ?? 0
          const chunks: Buffer[] = []
          let total = 0
          let aborted = false
          res.on('data', (chunk: Buffer) => {
            total += chunk.length
            if (maxBytes && total > maxBytes) {
              aborted = true
              chunks.push(chunk.subarray(0, Math.max(0, maxBytes - (total - chunk.length))))
              req.destroy()
              return
            }
            chunks.push(chunk)
          })
          res.on('end', () => {
            resolve({ status, body: Buffer.concat(chunks).toString('utf8'), finalUrl: target })
          })
          res.on('error', (e) => {
            if (aborted) {
              // boyut limiti nedeniyle kesilen cevap — elde edilen kısmı döndür
              resolve({ status, body: Buffer.concat(chunks).toString('utf8'), finalUrl: target })
            } else {
              reject(e)
            }
          })
        },
      )
      req.on('timeout', () => {
        req.destroy(new Error('İstek zaman aşımı'))
      })
      req.on('error', (e) => reject(e))
      const onAbort = () => {
        req.destroy(new Error('İş iptal edildi'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      req.end()
    }
    doRequest(url)
  })
}

// ----------------------------------------------------------------------------
// URL oluşturucu — repo: gmaps/searchjob.go buildGoogleMapsParams (birebir)
// ----------------------------------------------------------------------------

export function buildSearchUrl(params: ScrapeSearchParams): string {
  const pb =
    `!4m12!1m3!1d3826.902183192154!2d${params.lng.toFixed(4)}!3d${params.lat.toFixed(4)}` +
    `!2m3!1f0!2f0!3f0!3m2!1i600!2i800!4f${params.zoom.toFixed(1)}!7i20!8i${params.offset}` +
    `!10b1!12m22!1m3!18b1!30b1!34e1!2m3!5m1!6e2!20e3!4b0!10b1!12b1!13b1!16b1!17m1!3e1!20m3!5e2!6b1!14b1!46m1!1b0` +
    `!96b1!19m4!2m3!1i360!2i120!4i8`

  const qs = new URLSearchParams({
    tbm: 'map',
    authuser: '0',
    hl: params.lang,
    q: params.query,
    pb,
  })

  return `https://maps.google.com/search?${qs.toString()}`
}

// ----------------------------------------------------------------------------
// Parser — repo: gmaps/multiple.go ParseSearchResults (birebir index haritası)
// ----------------------------------------------------------------------------

type Json = unknown

function getN<T = Json>(obj: Json, ...path: number[]): T | null {
  let cur: unknown = obj
  for (const p of path) {
    if (!Array.isArray(cur) || cur.length <= p) return null
    cur = cur[p]
  }
  return (cur as T) ?? null
}

function toStringArr(v: Json): string[] {
  if (!Array.isArray(v)) return []
  return v.map((x) => (x == null ? '' : String(x))).filter(Boolean)
}

/** dataID "0xA:0xB" → cid = dec(B) (repo: cidFromDataID) */
function cidFromDataID(dataId: string): string {
  const [location, feature] = dataId.split(':')
  if (!location?.startsWith('0x') || !feature?.startsWith('0x')) return ''
  const feat = parseInt(feature.slice(2), 16)
  return Number.isNaN(feat) ? '' : String(feat)
}

export function parseSearchResults(raw: string): GmapsEntry[] {
  let data: Json
  try {
    data = JSON.parse(raw)
  } catch {
    throw new Error('JSON ayrıştırma başarısız')
  }

  const container = getN<unknown[]>(data, 0)
  if (!Array.isArray(container) || container.length < 2) {
    // sonuç yok (boş sayfa) — hata değil
    return []
  }

  const items = container[1]
  if (!Array.isArray(items) || items.length < 2) {
    return []
  }

  const entries: GmapsEntry[] = []

  for (let i = 1; i < items.length; i++) {
    const arr = items[i]
    if (!Array.isArray(arr)) continue
    const b = arr[14]
    if (!Array.isArray(b)) continue

    const title = getN<string>(b, 11)
    if (!title) continue

    const categories = toStringArr(getN(b, 13))
    const dataId = getN<string>(b, 10) ?? ''
    const placeId = getN<string>(b, 78) ?? ''
    const cid = cidFromDataID(dataId)

    const lat = getN<number>(b, 9, 2)
    const lng = getN<number>(b, 9, 3)
    const phoneRaw = getN<string>(b, 178, 0, 0)
    const web = getN<string>(b, 7, 0)
    const rating = getN<number>(b, 4, 7)
    const reviewCount = getN<number>(b, 4, 8)

    let link = ''
    if (placeId) {
      const qs = new URLSearchParams({
        api: '1',
        query: title,
        query_place_id: placeId,
      })
      link = `https://www.google.com/maps/search/?${qs.toString()}`
    } else if (cid) {
      link = `https://www.google.com/maps?cid=${cid}`
    }

    entries.push({
      placeId,
      dataId,
      cid,
      title,
      categories,
      category: categories[0] ?? '',
      address: toStringArr(getN(b, 2)).join(', '),
      lat: typeof lat === 'number' ? lat : 0,
      lng: typeof lng === 'number' ? lng : 0,
      phone: phoneRaw ? phoneRaw.replace(/\s+/g, '') : null,
      web: typeof web === 'string' && web.trim() ? web.trim() : null,
      rating: typeof rating === 'number' ? rating : null,
      reviewCount: typeof reviewCount === 'number' ? Math.round(reviewCount) : null,
      timezone: getN<string>(b, 30),
      link,
    })
  }

  return entries
}

// ----------------------------------------------------------------------------
// Dedupe kimliği — repo: searchEntryIdentity
// ----------------------------------------------------------------------------

function entryIdentity(e: GmapsEntry): string {
  if (e.placeId) return `place:${e.placeId}`
  if (e.dataId) return `data:${e.dataId}`
  return `business:${e.title}:${e.address}:${e.lat.toFixed(7)}:${e.lng.toFixed(7)}`
}

// ----------------------------------------------------------------------------
// Haversine + yarıçap filtresi — repo: filterAndSortEntriesWithinRadius
// ----------------------------------------------------------------------------

function haversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000
  const p = Math.PI / 180
  const a =
    0.5 -
    Math.cos((lat2 - lat1) * p) / 2 +
    Math.cos(lat1 * p) * Math.cos(lat2 * p) * (1 - Math.cos((lon2 - lon1) * p)) / 2
  return 2 * R * Math.asin(Math.sqrt(a))
}

export function filterAndSortWithinRadius(
  entries: GmapsEntry[],
  lat: number,
  lng: number,
  radiusM: number,
): { entry: GmapsEntry; distance: number }[] {
  const withDistance = entries
    .map((entry) => ({ entry, distance: haversineDistance(lat, lng, entry.lat, entry.lng) }))
    .sort((a, b) => a.distance - b.distance)
  if (radiusM > 0) {
    return withDistance.filter((x) => x.distance <= radiusM)
  }
  return withDistance
}

// ----------------------------------------------------------------------------
// E-posta çıkarma — repo: gmaps/emailfetch.go + contactpages.go mantığı
// ----------------------------------------------------------------------------

const EMAIL_RE = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g
const MAILTO_RE = /mailto:([^"'?>\s]+)/gi

// retina srcset gibi sahte eşleşmeler ("name@2x.ext") — repo: invalidEmailExtensions
const INVALID_EMAIL_DOMAIN_RE = /\.(png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot)$/i

function extractEmailsFromHtml(html: string): string[] {
  const found = new Set<string>()

  for (const m of html.matchAll(EMAIL_RE)) {
    found.add(m[0])
  }
  for (const m of html.matchAll(MAILTO_RE)) {
    try {
      const email = decodeURIComponent(m[1]).replace(/\?.*$/, '')
      found.add(email)
    } catch {
      /* decode edilemeyen atla */
    }
  }

  const valid: string[] = []
  const seen = new Set<string>()
  for (const rawEmail of found) {
    const email = rawEmail.trim().toLowerCase()
    if (email.length < 5 || email.length > 254 || !email.includes('@')) continue
    const domain = email.slice(email.lastIndexOf('@') + 1)
    if (INVALID_EMAIL_DOMAIN_RE.test(domain)) continue
    if (/^noreply|no-reply|donotreply|postmaster|abuse@/.test(email)) continue
    if (seen.has(email)) continue
    seen.add(email)
    valid.push(email)
  }

  return valid
}

function sameSite(base: URL, target: URL): boolean {
  // www farkını yok say
  const norm = (h: string) => h.replace(/^www\./, '')
  return norm(base.hostname) === norm(target.hostname)
}

interface LinkCandidate {
  url: string
  rank: number
}

/** contact/hakkımızda sayfası keşfi — repo: discoverContactPages (basitleştirilmiş regex versiyonu) */
function discoverContactPages(html: string, base: URL): string[] {
  const baseOrigin = `${base.protocol}//${base.hostname}`
  const candidates: LinkCandidate[] = []
  const seen = new Set<string>()

  const linkRe = /<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]{0,120}?)<\/a>/gi
  let m: RegExpExecArray | null
  while ((m = linkRe.exec(html)) !== null) {
    const href = m[1].trim()
    if (!href || href.startsWith('javascript:')) continue
    let target: URL
    try {
      target = new URL(href, base)
    } catch {
      continue
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') continue
    if (!sameSite(base, target)) continue
    target.hash = ''
    const urlStr = target.toString()
    if (urlStr === base.toString()) continue
    const key = `${baseOrigin}${target.pathname}${target.search}`.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)

    const haystack = `${target.pathname} ${m[2].replace(/<[^>]*>/g, ' ').toLowerCase()}`
    let rank = 99
    if (/iletisim|iletişim|contact|kontakt|contact-us|contactus/.test(haystack)) rank = 1
    else if (/about|hakkimizda|hakkımızda|about-us|kurumsal|impressum/.test(haystack)) rank = 2

    if (rank < 99) candidates.push({ url: urlStr, rank })
  }

  candidates.sort((a, b) => a.rank - b.rank)
  return candidates.slice(0, MAX_CONTACT_PAGES).map((c) => c.url)
}

/** Tek sayfadan e-posta çek (10sn timeout, 2 MiB limit — repo ile aynı) */
async function fetchEmailsFromPage(pageUrl: string): Promise<{ emails: string[]; html: string } | null> {
  try {
    const res = await requestRaw(
      pageUrl,
      { 'User-Agent': BROWSER_UA, Accept: 'text/html,*/*' },
      EMAIL_TIMEOUT_MS,
      MAX_EMAIL_PAGE_BYTES,
    )
    if (res.status !== 200 || !res.body) return null
    return { emails: extractEmailsFromHtml(res.body), html: res.body }
  } catch {
    return null
  }
}

/** İşletme web sitesinden e-posta: ana sayfa → contact/hakkımızda bağlantıları */
export async function extractEmailForWebsite(website: string): Promise<string | null> {
  let base: URL
  try {
    base = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`)
  } catch {
    return null
  }

  const first = await fetchEmailsFromPage(base.toString())
  if (!first) return null
  if (first.emails.length > 0) return first.emails[0]

  const pages = discoverContactPages(first.html, base)
  for (const page of pages) {
    const res = await fetchEmailsFromPage(page)
    if (res && res.emails.length > 0) return res.emails[0]
  }

  return null
}

// ----------------------------------------------------------------------------
// Ana tarama döngüsü — repo: SearchJob batch zinciri (birebir davranış)
// ----------------------------------------------------------------------------

export interface ScrapeResultEntry extends GmapsEntry {
  distance: number
  email?: string | null
  /** kaydın hangi anahtar kelimeden geldiği */
  keyword: string
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function scrapeGoogleMaps(opts: ScrapeOptions): Promise<ScrapeResultEntry[]> {
  const all: ScrapeResultEntry[] = []
  const seen = new Set<string>()

  for (const keyword of opts.keywords) {
    const kwEntries: GmapsEntry[] = []
    let batch = 0
    let rawCount = 0

    while (batch < Math.max(1, opts.depth)) {
      if (opts.signal?.aborted) break
      const url = buildSearchUrl({
        query: keyword,
        lat: opts.lat,
        lng: opts.lng,
        zoom: opts.zoom,
        lang: opts.lang,
        offset: batch * SEARCH_BATCH_SIZE,
      })

      const res = await requestRaw(
        url,
        { 'User-Agent': BROWSER_UA, Referer: 'https://www.google.com/' },
        FETCH_TIMEOUT_MS,
        undefined,
        opts.signal,
      )
      if (res.status !== 200) {
        throw new Error(`Google araması HTTP ${res.status} döndürdü`)
      }

      // ilk satır ")]}'" — atla (repo: removeFirstLine)
      const nl = res.body.indexOf('\n')
      const body = nl !== -1 ? res.body.slice(nl + 1) : ''
      if (!body) throw new Error('Boş yanıt gövdesi')

      const entries = parseSearchResults(body)
      rawCount = entries.length

      let foundNew = 0
      for (const e of entries) {
        const id = entryIdentity(e)
        if (seen.has(id)) continue
        seen.add(id)
        kwEntries.push(e)
        foundNew++
      }

      if (opts.onBatch) {
        await opts.onBatch(keyword, batch + 1, foundNew)
      }

      // repo koşulu: rawCount >= 20 ve yeni kayıt varsa sonraki batch
      if (rawCount < SEARCH_BATCH_SIZE || foundNew === 0) break
      batch++
      // Google'a nazik davran: batch'ler arasında kısa bekleme
      await sleep(350)
    }

    const filtered = filterAndSortWithinRadius(kwEntries, opts.lat, opts.lng, opts.radiusM)
    for (const { entry, distance } of filtered) {
      all.push({ ...entry, distance, keyword })
    }

    // canlı sonuç akışı — repo CSV'ye satır satır yazması gibi, kelime
    // tamamlandıkça istemciye kısmi sonuçlar akar
    if (opts.onKeywordResults) {
      await opts.onKeywordResults(
        keyword,
        filtered.map(({ entry, distance }) => ({ ...entry, distance, keyword })),
      )
    }
  }

  // e-posta çıkarma (opsiyonel) — sırayla, her site için contact sayfalarıyla
  if (opts.withEmail && !opts.signal?.aborted) {
    const withSite = all.filter((e): e is ScrapeResultEntry & { web: string } => Boolean(e.web))
    const total = withSite.length
    let current = 0
    for (const e of withSite) {
      if (opts.signal?.aborted) break
      current++
      if (opts.onEmail) {
        await opts.onEmail(current, total, e.title)
      }
      e.email = await extractEmailForWebsite(e.web)
    }
  }

  return all
}
