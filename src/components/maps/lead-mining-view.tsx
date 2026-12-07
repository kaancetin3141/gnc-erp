'use client'

import { useState, useMemo, useCallback, useEffect, useRef } from 'react'
import dynamic from 'next/dynamic'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  MapPin, Search, Download, Plus, Star, Phone, Globe, Check, X,
  Loader2, Users, Eye, UserPlus, Layers, History,
  Clock, Building2, Filter, FileSpreadsheet, AlertCircle,
  CheckCircle2, UserCircle, Sparkles, MessageCircle,
  Stethoscope, Scissors, UtensilsCrossed, Pill, Wrench, Dumbbell,
  Scale, Calculator, ShoppingCart, BedDouble, PawPrint, GraduationCap, Home,
  ShieldCheck, CloudOff, Coffee, Mail, Zap,
  Upload, Trash2, Database, Radio, PlayCircle,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

import { apiGet, apiPost, apiPatch, apiDelete, qk } from '@/lib/api-client'
import { CITIES, MAPS_CATEGORIES, LEAD_STATUSES, getLabel, getColor } from '@/lib/constants'
import {
  formatPhone, formatDate, formatRelative, telLink, toCSV, downloadFile, whatsappLink, todayLocalISO,
} from '@/lib/format'
import { hasPermission } from '@/lib/rbac'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store/app-store'
import type { MapsResult, Lead, MapsSearch, UserListItem } from '@/types'

import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Button, buttonVariants } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select'
import { Checkbox } from '@/components/ui/checkbox'
import { Progress } from '@/components/ui/progress'
import { Textarea } from '@/components/ui/textarea'
import {
  Table, TableHeader, TableBody, TableHead, TableRow, TableCell,
} from '@/components/ui/table'
import { Badge } from '@/components/ui/badge'
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
  DialogFooter, DialogClose,
} from '@/components/ui/dialog'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import type { CustomerPoint } from '@/components/maps/osm-map'

// GERÇEK harita — Leaflet + OpenStreetMap (API anahtarsız). Yalnızca tarayıcıda yüklenir.
const OsmMap = dynamic(
  () => import('@/components/maps/osm-map').then((m) => m.OsmMap),
  {
    ssr: false,
    loading: () => (
      <div className="w-full h-[420px] sm:h-[480px] lg:h-[560px] rounded-xl border border-border bg-muted/40 flex items-center justify-center">
        <div className="flex items-center gap-2 text-muted-foreground">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span className="text-sm">Harita yükleniyor…</span>
        </div>
      </div>
    ),
  },
)

// ----------------------------------------------------------------------------
// Constants
// ----------------------------------------------------------------------------

// Yarıçap önayarları (metre) — 0.5–10 km + sınırsız (repo -depth davranışı mesafe sıralı)
const RADII_M = [500, 1000, 2000, 3000, 5000, 10000] as const
const DEFAULT_RADIUS_M = 2000
const DAILY_LIMIT = 50

// google-maps-scraper parametreleri
const DEPTH_MAX = 5 // 1 parti = 20 sonuç → max 100 kayıt/anahtar kelime
const ZOOM_MIN = 5
const ZOOM_MAX = 19
const LANGUAGES = [
  { value: 'tr', label: 'Türkçe' },
  { value: 'en', label: 'English' },
  { value: 'de', label: 'Deutsch' },
  { value: 'fr', label: 'Français' },
  { value: 'es', label: 'Español' },
  { value: 'it', label: 'Italiano' },
  { value: 'ru', label: 'Русский' },
  { value: 'ar', label: 'العربية' },
] as const

// Kategori chip ikonları — MAPS_CATEGORIES.query sırasına göre
const CATEGORY_ICONS: Record<string, LucideIcon> = {
  'diş kliniği': Stethoscope,
  'kuaför': Scissors,
  'restoran': UtensilsCrossed,
  'eczane': Pill,
  'otomotiv': Wrench,
  'gym fitness': Dumbbell,
  'avukat': Scale,
  'muhasebe': Calculator,
  'cafe': Coffee,
  'market': ShoppingCart,
  'otel': BedDouble,
  'veteriner': PawPrint,
  'eğitim': GraduationCap,
  'emlak': Home,
}

// ----------------------------------------------------------------------------
// API response shapes
// ----------------------------------------------------------------------------

// --- Tarama işi (sunucu tarafında yürür — sayfa yeniden yüklense bile tamamlanır) ---
interface ScrapeJobSnapshot {
  id: string
  status: 'running' | 'done' | 'error'
  phase: 'geocode' | 'scrape' | 'email' | 'done' | 'error'
  geocoded: { lat: number; lng: number; displayName: string } | null
  totals: Record<string, number>
  activeKeyword: string | null
  batch: number
  emailCurrent: number
  emailTotal: number
  emailName: string | null
  errorMessage: string | null
  results?: MapsResult[]
  resultCount?: number
  searchId: string | null
  durationMs: number | null
  createdAt: number
}

interface ScrapeProgressState {
  phase: 'geocode' | 'scrape' | 'email' | 'done' | 'error'
  totals: Record<string, number>
  activeKeyword: string | null
  batch: number
  emailCurrent: number
  emailTotal: number
  emailName: string | null
}

const INITIAL_PROGRESS: ScrapeProgressState = {
  phase: 'geocode',
  totals: {},
  activeKeyword: null,
  batch: 0,
  emailCurrent: 0,
  emailTotal: 0,
  emailName: null,
}

// Job → UI progress durumu
function jobToProgress(job: ScrapeJobSnapshot): ScrapeProgressState {
  return {
    phase: job.phase === 'done' ? 'scrape' : job.phase === 'error' ? 'error' : job.phase,
    totals: job.totals ?? {},
    activeKeyword: job.activeKeyword,
    batch: job.batch,
    emailCurrent: job.emailCurrent,
    emailTotal: job.emailTotal,
    emailName: job.emailName,
  }
}

// Google Maps derin bağlantısı — API anahtarsız resmî URL (pin = koordinat)
function googleMapsHref(lat: number, lng: number): string {
  return `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`
}

interface ImportResponse {
  created: Lead[]
  skipped: number
  searchId: string
}
interface UsersResponse {
  items: UserListItem[]
}
interface LeadsResponse {
  items: Lead[]
  total: number
}
interface MapsSearchesResponse {
  items: MapsSearch[]
}
interface CustomerPointsResponse {
  items: CustomerPoint[]
}

// ----------------------------------------------------------------------------
// Small UI helpers
// ----------------------------------------------------------------------------

function StarRating({
  rating,
  reviewCount,
  className,
}: {
  rating: number | null
  reviewCount?: number | null
  className?: string
}) {
  if (rating === null || rating === undefined) {
    return <span className={cn('text-xs text-muted-foreground', className)}>—</span>
  }
  return (
    <div className={cn('flex items-center gap-1', className)}>
      <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400 shrink-0" />
      <span className="text-xs font-medium tabular-nums">{rating.toFixed(1)}</span>
      {reviewCount !== null && reviewCount !== undefined && reviewCount > 0 && (
        <span className="text-[10px] text-muted-foreground">({reviewCount})</span>
      )}
    </div>
  )
}

function webHref(web: string | null): string | null {
  if (!web) return null
  if (/^https?:\/\//i.test(web)) return web
  return `https://${web}`
}

// Çevrimdışı örnek (mock) veri tespiti — maps-mock.ts üreticisi placeId'lere
// 'mock_' öneki ekler. POST /api/maps/search yanıtı bunu provider: 'fallback'
// ve notice alanlarıyla da taşır; arşiv/geçmiş kayıtlarında provider alanı
// her zaman dolu olmadığından bu önek tek güvenilir işarettir.
function isMockResult(r: Pick<MapsResult, 'placeId'>): boolean {
  return typeof r.placeId === 'string' && r.placeId.startsWith('mock_')
}

// Sonuç setine göre harita kaynağı rozeti — tüm sonuçlar mock ise 'fallback'
function providerForResults(rs: MapsResult[]): 'google' | 'fallback' {
  return rs.length > 0 && rs.every(isMockResult) ? 'fallback' : 'google'
}

// Import dialog
// ----------------------------------------------------------------------------

interface ImportDialogProps {
  open: boolean
  onOpenChange: (o: boolean) => void
  selectedResults: MapsResult[]
  searchId: string | null
  onImported: () => void
}

function ImportDialog({
  open, onOpenChange, selectedResults, searchId, onImported,
}: ImportDialogProps) {
  const { user } = useAppStore()
  const qc = useQueryClient()
  // Initialize owner to the current user from the store (sync, persisted).
  // No effect needed — the store is hydrated synchronously via zustand/persist
  // and this component only mounts after login.
  const [ownerId, setOwnerId] = useState<string>(
    () => useAppStore.getState().user?.id ?? '',
  )

  const { data: usersData, isLoading: usersLoading } = useQuery({
    queryKey: qk.users,
    queryFn: () => apiGet<UsersResponse>('/api/users'),
    enabled: open,
  })

  const importMutation = useMutation({
    mutationFn: () =>
      apiPost<ImportResponse>('/api/maps/import', {
        searchId,
        items: selectedResults,
        ownerId,
      }),
    onSuccess: (data) => {
      const createdCount = data.created.length
      const skippedCount = data.skipped
      if (createdCount > 0) {
        toast.success(`${createdCount} lead içe aktarıldı`, {
          description: skippedCount > 0 ? `${skippedCount} kayıt zaten mevcut, atlandı.` : undefined,
        })
      } else {
        toast.info('İçe aktarılacak yeni kayıt yok', {
          description: `${skippedCount} kayıt zaten CRM'de mevcut.`,
        })
      }
      qc.invalidateQueries({ queryKey: qk.leads({ source: 'google_maps' }) })
      qc.invalidateQueries({ queryKey: qk.mapsSearches })
      onImported()
      onOpenChange(false)
    },
    onError: (e: Error) => toast.error('İçe aktarma başarısız', { description: e.message }),
  })

  const users = usersData?.items ?? []

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Lead Olarak Aktar</DialogTitle>
          <DialogDescription>
            {selectedResults.length} kayıt seçili. Bir sahibi atayın ve içe aktarın.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">Seçili kayıt</span>
              <span className="font-semibold">{selectedResults.length}</span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">CRM'de var (atlanacak)</span>
              <span className="font-semibold text-amber-600">
                {selectedResults.filter((r) => r.existsInCrm).length}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">Yeni eklenecek</span>
              <span className="font-semibold text-emerald-600">
                {selectedResults.filter((r) => !r.existsInCrm).length}
              </span>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-sm font-medium">Sahip</label>
            <Select value={ownerId} onValueChange={setOwnerId} disabled={usersLoading}>
              <SelectTrigger className="w-full">
                <SelectValue placeholder="Kullanıcı seçin" />
              </SelectTrigger>
              <SelectContent>
                {users.map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    <span className="flex items-center gap-2">
                      <UserCircle className="w-3.5 h-3.5 text-muted-foreground" />
                      {u.name}
                      {u.id === user?.id && (
                        <span className="text-[10px] text-muted-foreground">(sen)</span>
                      )}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              Leadler bu kullanıcıya atanacak. İstediğin zaman lead detayından değiştirebilirsin.
            </p>
          </div>
        </div>

        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">İptal</Button>
          </DialogClose>
          <Button
            onClick={() => importMutation.mutate()}
            disabled={importMutation.isPending || !ownerId || selectedResults.length === 0}
          >
            {importMutation.isPending ? (
              <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
            ) : (
              <Download className="w-4 h-4 mr-1.5" />
            )}
            İçe Aktar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ----------------------------------------------------------------------------
// Lead detail dialog (view action)
// ----------------------------------------------------------------------------

function LeadDetailDialog({
  lead, open, onOpenChange,
}: {
  lead: Lead | null
  open: boolean
  onOpenChange: (o: boolean) => void
}) {
  const qc = useQueryClient()
  const [noteText, setNoteText] = useState('')
  const [noteSaving, setNoteSaving] = useState(false)
  const [statusChanging, setStatusChanging] = useState(false)

  // Dialog her açıldığında not input'unu sıfırla
  useEffect(() => {
    if (open) setNoteText('')
  }, [open, lead?.id])

  if (!lead) return null

  // Durum değiştir — 'donustu' dönüşümü tablodaki Dönüştür butonuyla yapılır
  const changeStatus = async (status: string) => {
    if (status === lead.status) return
    setStatusChanging(true)
    try {
      await apiPatch<Lead>(`/api/leads/${lead.id}`, { status })
      toast.success(`Durum güncellendi: ${getLabel(LEAD_STATUSES, status)}`)
      qc.invalidateQueries({ queryKey: ['leads'] })
      onOpenChange(false)
    } catch (e) {
      toast.error('Durum güncellenemedi', { description: e instanceof Error ? e.message : '' })
    } finally {
      setStatusChanging(false)
    }
  }

  const addNote = async () => {
    const text = noteText.trim()
    if (!text) return
    setNoteSaving(true)
    try {
      const newNotes = [...(Array.isArray(lead.notes) ? lead.notes : []), text]
      await apiPatch<Lead>(`/api/leads/${lead.id}`, { notes: newNotes })
      toast.success('Not eklendi')
      setNoteText('')
      qc.invalidateQueries({ queryKey: ['leads'] })
      onOpenChange(false)
    } catch (e) {
      toast.error('Not eklenemedi', { description: e instanceof Error ? e.message : '' })
    } finally {
      setNoteSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Building2 className="w-4 h-4 text-muted-foreground" />
            {lead.name}
          </DialogTitle>
          <DialogDescription>
            {lead.category || 'Kategori belirtilmedi'} · {lead.city || 'Şehir belirtilmedi'}
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-3 text-sm">
          <div className="space-y-1">
            <div className="text-xs text-muted-foreground">Sahip</div>
            <div>{lead.owner?.name ?? '—'}</div>
          </div>
          <div className="space-y-1">
            <div className="text-xs text-muted-foreground">Puan</div>
            <StarRating rating={lead.rating} reviewCount={lead.reviewCount} />
          </div>
          <div className="space-y-1">
            <div className="text-xs text-muted-foreground">Telefon</div>
            {lead.phone ? (
              <a href={telLink(lead.phone)} className="text-emerald-600 hover:underline flex items-center gap-1">
                <Phone className="w-3 h-3" /> {formatPhone(lead.phone)}
              </a>
            ) : <span>—</span>}
          </div>
          <div className="space-y-1">
            <div className="text-xs text-muted-foreground">Web</div>
            {lead.web ? (
              <a href={webHref(lead.web) || '#'} target="_blank" rel="noreferrer" className="text-sky-600 hover:underline flex items-center gap-1 truncate">
                <Globe className="w-3 h-3 shrink-0" /> <span className="truncate">{lead.web}</span>
              </a>
            ) : <span>—</span>}
          </div>
          <div className="col-span-2 space-y-1">
            <div className="text-xs text-muted-foreground">Adres</div>
            <div className="text-sm">{lead.address || '—'}</div>
          </div>
        </div>

        {/* Hızlı iletişim */}
        {lead.phone && (
          <div className="flex gap-2">
            <Button asChild size="sm" variant="outline" className="flex-1 h-8 text-xs text-emerald-600 border-emerald-200 hover:bg-emerald-50">
              <a href={telLink(lead.phone)}><Phone className="w-3.5 h-3.5 mr-1" /> Ara</a>
            </Button>
            <Button asChild size="sm" variant="outline" className="flex-1 h-8 text-xs text-[#25D366] border-[#25D366]/40 hover:bg-[#25D366]/10">
              <a href={whatsappLink(lead.phone, `Merhaba, ${lead.name} işletmenizle iletişime geçmek istiyoruz.`)} target="_blank" rel="noopener noreferrer">
                <MessageCircle className="w-3.5 h-3.5 mr-1" /> WhatsApp
              </a>
            </Button>
          </div>
        )}

        {/* Durum değiştirme — gerçek çalışan workflow */}
        {lead.status !== 'donustu' && (
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-muted-foreground">Durumu Değiştir</div>
            <div className="flex flex-wrap gap-1.5">
              {LEAD_STATUSES.filter((s) => s.value !== 'donustu').map((s) => (
                <button
                  key={s.value}
                  disabled={statusChanging}
                  onClick={() => changeStatus(s.value)}
                  className={cn(
                    'px-2.5 py-1 rounded-md text-xs font-medium border transition-all disabled:opacity-50',
                    s.value === lead.status
                      ? cn(s.color, 'ring-2 ring-offset-1 ring-current/30')
                      : 'text-muted-foreground border-border hover:border-foreground/30 hover:text-foreground',
                  )}
                >
                  {statusChanging && <Loader2 className="w-3 h-3 mr-1 inline animate-spin" />}
                  {s.label}
                </button>
              ))}
              <button
                disabled
                title="Dönüştürmek için tablodaki kişiler ekle butonunu kullanın"
                className="px-2.5 py-1 rounded-md text-xs font-medium border border-emerald-200 bg-emerald-50 text-emerald-700/50 dark:bg-emerald-950/30 dark:text-emerald-400/50 dark:border-emerald-900/50 cursor-not-allowed"
              >
                Dönüştü ←
              </button>
            </div>
          </div>
        )}

        {/* Notlar — ekle + listele */}
        <div className="space-y-2">
          <div className="text-xs font-medium text-muted-foreground">Notlar ({Array.isArray(lead.notes) ? lead.notes.length : 0})</div>
          {Array.isArray(lead.notes) && lead.notes.length > 0 && (
            <div className="max-h-24 overflow-y-auto custom-scroll space-y-1.5">
              {lead.notes.map((n, i) => (
                <div key={i} className="text-xs p-2 rounded-md bg-muted/60 border border-border/50">
                  {n}
                </div>
              ))}
            </div>
          )}
          <div className="flex gap-2">
            <Input
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              placeholder="Not ekle — örn. 'Aradım, fiyat bilgisi istedi'..."
              className="h-8 text-xs"
              onKeyDown={(e) => { if (e.key === 'Enter') addNote() }}
            />
            <Button size="sm" variant="outline" className="h-8 shrink-0" onClick={addNote} disabled={noteSaving || !noteText.trim()}>
              {noteSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
            </Button>
          </div>
        </div>

        {lead.convertedCustomer && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 dark:bg-emerald-950/30 p-3 text-sm">
            <div className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-medium">
              <CheckCircle2 className="w-4 h-4" />
              Müşteriye dönüştürüldü
            </div>
            <div className="text-xs text-muted-foreground mt-0.5">{lead.convertedCustomer.name}</div>
          </div>
        )}

        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Kapat</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ----------------------------------------------------------------------------
// Main component
// ----------------------------------------------------------------------------

export function LeadMiningView() {
  const { user, openCustomer } = useAppStore()
  const qc = useQueryClient()

  // ---- tarama işi formu (google-maps-scraper benzeri) ----
  const [keywordsText, setKeywordsText] = useState('')
  const [city, setCity] = useState<string>('İstanbul')
  const [radius, setRadius] = useState<number>(DEFAULT_RADIUS_M) // metre
  const [lang, setLang] = useState<string>('tr')
  const [zoom, setZoom] = useState<number>(13)
  const [depth, setDepth] = useState<number>(2)
  const [withEmail, setWithEmail] = useState<boolean>(false)

  // sonuçlar
  const [results, setResults] = useState<MapsResult[]>([])
  const [searchId, setSearchId] = useState<string | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [hasSearched, setHasSearched] = useState(false)
  const [provider, setProvider] = useState<'osm' | 'fallback' | 'google' | null>(null)
  const [geocoded, setGeocoded] = useState<{ lat: number; lng: number; displayName: string } | null>(null)

  // canlı tarama ilerlemesi
  const [isScraping, setIsScraping] = useState(false)
  const [progress, setProgress] = useState<ScrapeProgressState>(INITIAL_PROGRESS)
  const [jobId, setJobId] = useState<string | null>(null)

  // harita senkron durumu
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [showCustomers, setShowCustomers] = useState(false)

  // sonuç hızlı filtresi (çipler)
  const [resultFilter, setResultFilter] = useState<'all' | 'phone' | 'web' | 'email' | 'new'>('all')

  // anahtar kelime dosyası yükleme (repo: input-file — queries.txt)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // toplu lead yönetimi (seçim + toplu sahip/durum atama)
  const [selectedLeadIds, setSelectedLeadIds] = useState<Set<string>>(new Set())
  const [bulkOwner, setBulkOwner] = useState('')
  const [bulkStatus, setBulkStatus] = useState('')

  // dialog state
  const [importOpen, setImportOpen] = useState(false)
  const [detailLead, setDetailLead] = useState<Lead | null>(null)
  const [detailOpen, setDetailOpen] = useState(false)

  // silme onay diyaloğu state'leri
  const [pendingDeleteLead, setPendingDeleteLead] = useState<Lead | null>(null)
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false)

  // leads filter
  const [leadStatusFilter, setLeadStatusFilter] = useState<string>('')

  const canImport = hasPermission(user, 'leads.import')
  const canSearch = hasPermission(user, 'maps.search')

  // ---- recent searches (for history + daily limit) ----
  const { data: recentData, isLoading: recentLoading } = useQuery({
    queryKey: qk.mapsSearches,
    queryFn: () => apiGet<MapsSearchesResponse>('/api/maps/search?limit=20'),
  })
  const recentSearches = recentData?.items ?? []

  const todayCount = useMemo(() => {
    const today = new Date()
    return recentSearches.filter((s) => {
      const d = new Date(s.createdAt)
      return (
        d.getDate() === today.getDate() &&
        d.getMonth() === today.getMonth() &&
        d.getFullYear() === today.getFullYear()
      )
    }).length
  }, [recentSearches])

  const limitReached = todayCount >= DAILY_LIMIT

  // ---- müşteri katmanı (konumlu CRM müşterileri) ----
  const customersQuery = useQuery({
    queryKey: ['maps-customer-points'],
    queryFn: () => apiGet<CustomerPointsResponse>('/api/maps/customers-points'),
    enabled: showCustomers,
    staleTime: 60_000,
  })
  const customerPoints = useMemo(() => customersQuery.data?.items ?? [], [customersQuery.data])

  // ---- tarama işi (sunucu tarafı job + polling — sayfa yeniden yüklense bile tamamlanır) ----
  const parseKeywords = useCallback((): string[] => {
    return Array.from(
      new Set(
        keywordsText
          .split(/\n/)
          .map((k) => k.trim())
          .filter(Boolean),
      ),
    ).slice(0, 10)
  }, [keywordsText])

  // İş anlık görüntüsünü UI'ya uygula — 'done'/'error' ile akışı bitir
  const applyJob = useCallback((job: ScrapeJobSnapshot) => {
    setProgress(jobToProgress(job))
    if (job.geocoded) {
      setGeocoded(job.geocoded)
    }

    if (job.status === 'done') {
      const found = job.results?.length ?? 0
      setResults(job.results ?? [])
      setSearchId(job.searchId)
      setSelectedIds(new Set())
      setHasSearched(true)
      setProvider(providerForResults(job.results ?? []))
      setIsScraping(false)
      setJobId(null)
      qc.invalidateQueries({ queryKey: qk.mapsSearches })

      const emailCount = (job.results ?? []).filter((r) => r.email).length
      const dur = job.durationMs
        ? job.durationMs >= 1000
          ? `${Math.round(job.durationMs / 1000)} sn`
          : `${job.durationMs} ms`
        : ''
      toast.success(`${found} işletme bulundu`, {
        description:
          (job.geocoded?.displayName ? `${job.geocoded.displayName} · ` : '') +
          (withEmail ? `${emailCount} e-posta · ` : '') +
          (dur ? `${dur} sürdü` : ''),
      })
      if (found === 0) {
        toast.info('Sonuç boş', {
          description: 'Yarıçapı büyütmeyi veya farklı bir konum/anahtar kelime denemeyi dene.',
        })
      }
    } else if (job.status === 'error') {
      setIsScraping(false)
      setJobId(null)
      toast.error('Tarama başarısız', { description: job.errorMessage ?? '' })
    } else if (job.status === 'running' && (job.results?.length ?? 0) > 0) {
      // Canlı akış — kelime tamamlanınca kısmi sonuçlar tabloya/haritaya akar
      setResults(job.results!)
      setHasSearched(true)
      setProvider(providerForResults(job.results!))
    }
  }, [qc, withEmail])

  // Aktif işi yokla — tamamlanınca sonuçları göster
  useEffect(() => {
    if (!jobId || !isScraping) return
    let cancelled = false
    let consecutiveFailures = 0

    const poll = async () => {
      try {
        const data = await apiGet<{ job: ScrapeJobSnapshot | null }>(`/api/maps/scrape?id=${jobId}`)
        if (cancelled || !data.job) return
        consecutiveFailures = 0
        applyJob(data.job)
      } catch {
        // geçici ağ hatası — birkaç kez üst üste olursa bırak
        consecutiveFailures++
        if (consecutiveFailures > 8 && !cancelled) {
          setIsScraping(false)
          setJobId(null)
          toast.error('Tarama durumu izlenemedi', {
            description: 'İş arka planda devam ediyor — geçmişten kontrol edebilirsin.',
          })
        }
      }
    }

    poll()
    const t = setInterval(poll, 1500)
    return () => {
      cancelled = true
      clearInterval(t)
    }
  }, [jobId, isScraping, applyJob])

  // Sayfa yeniden yüklendiğinde: devam eden işe yeniden bağlan / son işin sonuçlarını göster
  useEffect(() => {
    let mounted = true
    apiGet<{ job: ScrapeJobSnapshot | null }>('/api/maps/scrape')
      .then((data) => {
        if (!mounted || !data.job) return
        const age = Date.now() - data.job.createdAt
        if (data.job.status === 'running' && age < 15 * 60 * 1000) {
          setJobId(data.job.id)
          setIsScraping(true)
          setProgress(jobToProgress(data.job))
          toast.info('Devam eden tarama bulundu', {
            description: 'İş arka planda sürüyor — ilerleme canlı takip edilecek.',
          })
        } else if (data.job.status === 'done' && age < 10 * 60 * 1000 && (data.job.results?.length ?? 0) > 0) {
          setResults(data.job.results!)
          setSearchId(data.job.searchId)
          setHasSearched(true)
          setProvider(providerForResults(data.job.results!))
          setGeocoded(data.job.geocoded)
        }
      })
      .catch(() => { /* sessiz geç */ })
    return () => { mounted = false }
  }, [])

  const runScrape = useCallback(
    async (kws: string[], cityVal: string) => {
      setIsScraping(true)
      setProgress({ ...INITIAL_PROGRESS, phase: 'scrape' })
      setHasSearched(false)

      try {
        const res = await apiPost<{ jobId: string }>('/api/maps/scrape', {
          keywords: kws,
          city: cityVal,
          lang,
          zoom,
          depth,
          radiusM: radius,
          withEmail,
        })
        // jobId poll useEffect'ini tetikler
        setJobId(res.jobId)
      } catch (e) {
        setIsScraping(false)
        toast.error('Tarama başlatılamadı', {
          description: e instanceof Error ? e.message : '',
        })
      }
    },
    [lang, zoom, depth, radius, withEmail],
  )

  const handleScrape = useCallback(() => {
    const kws = parseKeywords()
    if (kws.length === 0) {
      toast.error('En az bir anahtar kelime gerekli', {
        description: 'Her satıra bir anahtar kelime yazın (örn. kuaför, diş kliniği…)',
      })
      return
    }
    if (!city.trim()) {
      toast.error('Şehir / bölge girin')
      return
    }
    if (limitReached) {
      toast.error('Günlük arama limitine ulaşıldı', {
        description: `Limit: ${DAILY_LIMIT} arama/gün. Yarın tekrar deneyin.`,
      })
      return
    }
    runScrape(kws, city.trim())
  }, [parseKeywords, city, limitReached, runScrape])

  const cancelScrape = useCallback(() => {
    if (!jobId) return
    apiDelete(`/api/maps/scrape?id=${jobId}`)
      .then(() => {
        toast.info('Tarama iptal edildi')
      })
      .catch(() => {
        toast.warning('İptal isteği gönderildi — iş kısa süre içinde duracak')
      })
      .finally(() => {
        setIsScraping(false)
        setJobId(null)
        qc.invalidateQueries({ queryKey: qk.mapsSearches })
      })
  }, [jobId, qc])

  const addKeywordChip = useCallback((kw: string) => {
    setKeywordsText((prev) => {
      const lines = prev.split('\n').map((l) => l.trim()).filter(Boolean)
      if (lines.some((l) => l.toLowerCase() === kw.toLowerCase())) return prev
      lines.push(kw)
      return lines.slice(0, 10).join('\n')
    })
  }, [])

  // ---- anahtar kelime dosyası yükleme (repo: --input-file queries.txt) ----
  const handleKeywordFile = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      const text = String(reader.result ?? '')
      // CSV ise ilk kolonu al (sorgu dosyaları genelde tek kolonludur)
      const lines = text
        .split(/\r?\n/)
        .map((l) => l.split(/[,;]/)[0]?.trim() ?? '')
        .filter(Boolean)
      if (lines.length === 0) {
        toast.error('Dosyada anahtar kelime bulunamadı')
        return
      }
      setKeywordsText((prev) => {
        const cur = prev.split('\n').map((l) => l.trim()).filter(Boolean)
        const merged = Array.from(new Set([...cur, ...lines]))
        if (merged.length > 10) {
          toast.info('İlk 10 anahtar kelime alındı', {
            description: `${merged.length - 10} satır kesildi (limit 10).`,
          })
        }
        return merged.slice(0, 10).join('\n')
      })
      toast.success('Anahtar kelimeler yüklendi', { description: file.name })
    }
    reader.readAsText(file)
    e.target.value = ''
  }, [])

  // ---- arşivden yükle / geçmiş silme ----
  const loadArchivedResults = useCallback(async (s: MapsSearch) => {
    try {
      const data = await apiGet<{ search: MapsSearch; results: MapsResult[] }>(
        `/api/maps/search?id=${s.id}`,
      )
      if (!data.results || data.results.length === 0) {
        toast.info('Bu aramanın arşiv sonucu yok', {
          description: 'Bu kayıt arşiv öncesi oluşturulmuş — tekrar çalıştırabilirsiniz.',
        })
        return
      }
      setResults(data.results)
      setSearchId(s.id)
      setSelectedIds(new Set())
      setResultFilter('all')
      setHasSearched(true)
      setProvider(providerForResults(data.results))
      // harita odağı: sonuçların ortası
      const first = data.results[0]
      if (first?.lat && first?.lng) {
        setGeocoded({ lat: first.lat, lng: first.lng, displayName: s.city || s.query })
      }
      setIsScraping(false)
      if (providerForResults(data.results) === 'fallback') {
        toast.warning('Örnek veri arşivi yüklendi', {
          description: 'Bu sonuçlar çevrimdışı örnek verilerdir — içe aktarılamaz.',
        })
      } else {
        toast.success(`${data.results.length} arşiv sonucu yüklendi`, {
          description: `${s.query} · ${formatDate(s.createdAt)}`,
        })
      }
    } catch (e) {
      toast.error('Arşiv sonuçları yüklenemedi', {
        description: e instanceof Error ? e.message : '',
      })
    }
  }, [])

  const deleteSearch = useCallback((s: MapsSearch) => {
    apiDelete(`/api/maps/search?id=${s.id}`)
      .then(() => {
        toast.success('Arama geçmişi silindi')
        qc.invalidateQueries({ queryKey: qk.mapsSearches })
      })
      .catch((e: Error) => {
        toast.error('Silme başarısız', { description: e.message })
      })
  }, [qc])

  // geçmişten tekrar çalıştır — eski parametreleri forma yükle
  const rerunSearch = useCallback(
    (s: MapsSearch) => {
      if (limitReached) {
        toast.error('Günlük arama limitine ulaşıldı')
        return
      }
      const kws = s.keywords
        ? s.keywords.split('\n').filter(Boolean)
        : s.query.split(' | ').filter(Boolean)
      setKeywordsText(kws.join('\n'))
      setCity(s.city || 'İstanbul')
      setLang(s.lang || 'tr')
      setZoom(s.zoom ?? 13)
      setDepth(s.depth ?? 2)
      setWithEmail(Boolean(s.withEmail))
      const r = Math.min(10000, Math.max(500, s.radius ?? DEFAULT_RADIUS_M))
      setRadius(r)
      runScrape(kws, s.city || 'İstanbul')
    },
    [limitReached, runScrape],
  )

  // ---- selection ----
  const toggleSelect = useCallback((placeId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(placeId)) next.delete(placeId)
      else next.add(placeId)
      return next
    })
  }, [])

  // Sonuç hızlı filtresi — Telefonda/Webde/E-postada olan veya CRM'de olmayan kayıtlar
  const filteredResults = useMemo(() => {
    switch (resultFilter) {
      case 'phone': return results.filter((r) => r.phone)
      case 'web': return results.filter((r) => r.web)
      case 'email': return results.filter((r) => r.email)
      case 'new': return results.filter((r) => !r.existsInCrm)
      default: return results
    }
  }, [results, resultFilter])

  const filterCounts = useMemo(() => ({
    all: results.length,
    phone: results.filter((r) => r.phone).length,
    web: results.filter((r) => r.web).length,
    email: results.filter((r) => r.email).length,
    new: results.filter((r) => !r.existsInCrm).length,
  }), [results])

  const selectAllNew = useCallback(() => {
    // Filtre görünümündeki tüm yeni kayıtları seç
    setSelectedIds(new Set(filteredResults.filter((r) => !r.existsInCrm).map((r) => r.placeId)))
  }, [filteredResults])

  const clearSelection = useCallback(() => setSelectedIds(new Set()), [])

  const selectedResults = useMemo(
    () => results.filter((r) => selectedIds.has(r.placeId)),
    [results, selectedIds],
  )

  // Sonuçlar çevrimdışı örnek (mock) veri mi? — içe aktarma, müşteriye
  // dönüştürme ve CSV/JSONL dışa aktarma bu bayrak açıkken kilitlenir
  const isMockData = useMemo(
    () => results.length > 0 && results.every(isMockResult),
    [results],
  )

  // ---- CSV / JSONL dışa aktar (repo çıktıları: results.csv / results.jsonl) ----
  const handleExportCsv = useCallback(() => {
    if (results.length === 0) {
      toast.error('Dışa aktarılacak sonuç yok')
      return
    }
    if (isMockData) {
      toast.error('Örnek veri dışa aktarılamaz')
      return
    }
    const rows = results.map((r) => ({
      Ad: r.name,
      Kategori: r.category,
      Adres: r.address,
      Sehir: r.city,
      Telefon: r.phone || '',
      Web: r.web || '',
      Eposta: r.email || '',
      Puan: r.rating ?? '',
      YorumSayisi: r.reviewCount ?? '',
      Kelime: r.keyword || '',
      CRMdeVar: r.existsInCrm ? 'evet' : 'hayir',
      Enlem: r.lat,
      Boylam: r.lng,
    }))
    const csv = toCSV(rows)
    const dateStr = todayLocalISO()
    downloadFile(csv, `maps-arama-${dateStr}.csv`)
    toast.success('CSV indirildi', { description: `${results.length} kayıt` })
  }, [results, isMockData])

  const handleExportJsonl = useCallback(() => {
    if (results.length === 0) {
      toast.error('Dışa aktarılacak sonuç yok')
      return
    }
    if (isMockData) {
      toast.error('Örnek veri dışa aktarılamaz')
      return
    }
    const jsonl = results
      .map((r) =>
        JSON.stringify({
          title: r.name,
          category: r.category,
          address: r.address,
          city: r.city,
          phone: r.phone,
          website: r.web,
          email: r.email,
          rating: r.rating,
          review_count: r.reviewCount,
          cid: r.cid,
          latitude: r.lat,
          longitude: r.lng,
          exists_in_crm: r.existsInCrm,
        }),
      )
      .join('\n')
    const dateStr = todayLocalISO()
    downloadFile(jsonl, `maps-sonuclar-${dateStr}.jsonl`)
    toast.success('JSONL indirildi', { description: `${results.length} kayıt` })
  }, [results, isMockData])

  // ---- leads from maps ----
  const leadsQuery = useQuery({
    queryKey: qk.leads({ source: 'google_maps', status: leadStatusFilter }),
    queryFn: () => {
      const params = new URLSearchParams({ source: 'google_maps', limit: '100' })
      if (leadStatusFilter) params.set('status', leadStatusFilter)
      return apiGet<LeadsResponse>(`/api/leads?${params.toString()}`)
    },
  })
  const leads = leadsQuery.data?.items ?? []

  // Durum sayıları — filtre çiplerinde rozet olarak gösterilir
  const allLeadsQuery = useQuery({
    queryKey: qk.leads({ source: 'google_maps', status: 'all-count' }),
    queryFn: () => apiGet<LeadsResponse>('/api/leads?source=google_maps&limit=500'),
    staleTime: 30_000,
  })
  const leadStatusCounts = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const l of (allLeadsQuery.data?.items ?? [])) {
      counts[l.status] = (counts[l.status] ?? 0) + 1
    }
    return counts
  }, [allLeadsQuery.data])
  const leadTotal = allLeadsQuery.data?.total ?? (allLeadsQuery.data?.items?.length ?? 0)

  const convertMutation = useMutation({
    mutationFn: (id: string) =>
      apiPatch<Lead>(`/api/leads/${id}`, { status: 'donustu' }),
    onSuccess: (lead) => {
      toast.success('Müşteriye dönüştürüldü', {
        description: lead.convertedCustomer
          ? `"${lead.name}" → ${lead.convertedCustomer.name} olarak oluşturuldu`
          : `"${lead.name}" müşteri olarak işaretlendi`,
        action: lead.convertedCustomer ? {
          label: 'Görüntüle',
          onClick: () => openCustomer(lead.convertedCustomer!.id),
        } : undefined,
      })
      qc.invalidateQueries({ queryKey: qk.leads({ source: 'google_maps' }) })
    },
    onError: (e: Error) => toast.error('Dönüştürme başarısız', { description: e.message }),
  })

  // Tekil lead silme — 409 (dönüştürülmüş) hatası toast ile gösterilir
  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiDelete<{ success: boolean }>(`/api/leads/${id}`),
    onSuccess: () => {
      toast.success('Lead silindi')
      setPendingDeleteLead(null)
      qc.invalidateQueries({ queryKey: qk.leads({ source: 'google_maps' }) })
    },
    onError: (e: Error) => toast.error('Lead silinemedi', { description: e.message }),
  })

  const openDetail = (lead: Lead) => {
    setDetailLead(lead)
    setDetailOpen(true)
  }

  // ---- toplu lead yönetimi (seçim + toplu sahip/durum atama) ----
  const canEditLeads = hasPermission(user, 'leads.edit')

  const toggleLeadSelect = useCallback((id: string) => {
    setSelectedLeadIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const selectAllLeads = useCallback(() => {
    setSelectedLeadIds(new Set(leads.map((l) => l.id)))
  }, [leads])

  const clearLeadSelection = useCallback(() => {
    setSelectedLeadIds(new Set())
    setBulkOwner('')
    setBulkStatus('')
  }, [])

  // toplu sahip atama için kullanıcı listesi (yalnızca seçim varken çek)
  const bulkUsersQuery = useQuery({
    queryKey: qk.users,
    queryFn: () => apiGet<UsersResponse>('/api/users'),
    enabled: selectedLeadIds.size > 0 && canEditLeads,
    staleTime: 60_000,
  })
  const bulkUsers = bulkUsersQuery.data?.items ?? []

  const bulkUpdateMutation = useMutation({
    mutationFn: ({ ownerId, status }: { ownerId?: string; status?: string }) =>
      apiPatch<{ updated: number; requested: number }>('/api/leads', {
        ids: Array.from(selectedLeadIds),
        ...(ownerId ? { ownerId } : {}),
        ...(status ? { status } : {}),
      }),
    onSuccess: (data) => {
      toast.success(`${data.updated} lead güncellendi`, {
        description: data.updated < data.requested
          ? `${data.requested - data.updated} kayıt güncellenemedi (yetki dışı olabilir).`
          : undefined,
      })
      clearLeadSelection()
      qc.invalidateQueries({ queryKey: qk.leads({ source: 'google_maps' }) })
    },
    onError: (e: Error) => toast.error('Toplu güncelleme başarısız', { description: e.message }),
  })

  const applyBulkUpdate = useCallback(() => {
    if (selectedLeadIds.size === 0) return
    if (!bulkOwner && !bulkStatus) {
      toast.error('Sahip veya durum seçin')
      return
    }
    bulkUpdateMutation.mutate({
      ...(bulkOwner ? { ownerId: bulkOwner } : {}),
      ...(bulkStatus ? { status: bulkStatus } : {}),
    })
  }, [selectedLeadIds, bulkOwner, bulkStatus, bulkUpdateMutation])

  // Toplu lead silme — seçili her lead için paralel DELETE; dönüştürülmüşler
  // sunucuda 409 ile reddedilir (başarısız sayacıyla raporlanır)
  const bulkDeleteMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      const settled = await Promise.allSettled(
        ids.map((id) => apiDelete<{ success: boolean }>(`/api/leads/${id}`)),
      )
      const deleted = settled.filter((r) => r.status === 'fulfilled').length
      return { deleted, failed: ids.length - deleted, requested: ids.length }
    },
    onSuccess: ({ deleted, failed }) => {
      if (deleted > 0) {
        toast.success(`${deleted} lead silindi`, {
          description: failed > 0
            ? `${failed} kayıt silinemedi (dönüştürülmüş veya yetki dışı olabilir).`
            : undefined,
        })
      } else {
        toast.error('Leadler silinemedi', {
          description: 'Dönüştürülmüş veya yetki dışı kayıtlar silinemez.',
        })
      }
      setBulkDeleteOpen(false)
      clearLeadSelection()
      qc.invalidateQueries({ queryKey: qk.leads({ source: 'google_maps' }) })
    },
    onError: (e: Error) => toast.error('Toplu silme başarısız', { description: e.message }),
  })

  // ---- daily limit display ----
  const limitPct = Math.min(100, (todayCount / DAILY_LIMIT) * 100)

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex items-start justify-between flex-wrap gap-3">
        <div>
          <h2 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <MapPin className="w-6 h-6 text-emerald-600" />
            Potansiyel Müşteri Madenciliği
          </h2>
          <p className="text-sm text-muted-foreground mt-1">
            Google Maps hızlı tarama (fast-mode, API anahtarsız): anahtar kelime listesi gir, dil / konum / derinlik seç,
            sonuçları CSV/JSONL indir veya CRM'ne lead olarak aktar —
            <span className="inline-flex items-center gap-1 ml-1 text-emerald-600 font-medium">
              <ShieldCheck className="w-3.5 h-3.5" /> açık kaynak google-maps-scraper tarzı
            </span>
          </p>
        </div>
      </div>

      {/* Two-panel layout */}
      <div className="grid lg:grid-cols-5 gap-4">
        {/* ---------- LEFT PANEL ---------- */}
        <div className="lg:col-span-3 space-y-4">
          {/* Tarama işi formu — google-maps-scraper benzeri */}
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-base flex items-center gap-1.5">
                  <Zap className="w-4 h-4 text-muted-foreground" />
                  Tarama İşleri
                </CardTitle>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <div className={cn(
                      'flex items-center gap-1.5 text-xs px-2 py-1 rounded-md border',
                      limitReached
                        ? 'border-red-200 bg-red-50 text-red-700 dark:bg-red-950/30 dark:border-red-900/50'
                        : limitPct > 70
                          ? 'border-amber-200 bg-amber-50 text-amber-700 dark:bg-amber-950/30 dark:border-amber-900/50'
                          : 'border-border bg-muted/40 text-muted-foreground',
                    )}>
                      <AlertCircle className="w-3 h-3" />
                      <span className="font-medium">Günlük arama limiti: {todayCount}/{DAILY_LIMIT}</span>
                    </div>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    Servis kullanım politikası koruması için günlük {DAILY_LIMIT} arama ile sınırlıdır.
                  </TooltipContent>
                </Tooltip>
              </div>
              <CardDescription className="text-xs">
                Her satıra bir anahtar kelime (queries.txt gibi). Dil, konum, derinlik ve yarıçap seç —
                sonuçlar canlı olarak akar.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {/* kategori hızlı ekleme çipleri */}
              <div className="flex flex-wrap gap-1.5">
                {MAPS_CATEGORIES.map((c) => {
                  const Icon = CATEGORY_ICONS[c.query]
                  const active = keywordsText.split('\n').some((l) => l.trim().toLowerCase() === c.query.toLowerCase())
                  return (
                    <button
                      key={c.query}
                      type="button"
                      onClick={() => addKeywordChip(c.query)}
                      className={cn(
                        'text-xs px-2.5 py-1 rounded-full border transition-colors inline-flex items-center gap-1',
                        'hover:bg-emerald-50 hover:border-emerald-300 hover:text-emerald-700',
                        'dark:hover:bg-emerald-950/30 dark:hover:border-emerald-800',
                        active
                          ? 'bg-emerald-100 border-emerald-300 text-emerald-700 dark:bg-emerald-950/40 dark:border-emerald-800'
                          : 'bg-muted/40 border-border text-muted-foreground',
                      )}
                    >
                      {Icon && <Icon className="w-3 h-3" />}
                      {c.category}
                    </button>
                  )
                })}
              </div>

              <Textarea
                placeholder={'kuaför\ndiş kliniği\ncafe'}
                value={keywordsText}
                onChange={(e) => setKeywordsText(e.target.value)}
                rows={4}
                disabled={!canSearch || isScraping}
                aria-label="Anahtar kelimeler (her satıra bir tane)"
                className="text-sm font-mono"
              />
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>
                  {parseKeywords().length}/10 anahtar kelime
                  {parseKeywords().length > 0 && (
                    <span className="ml-1 text-emerald-600 font-medium">
                      · tahmini ~{parseKeywords().length * depth * 20} kayıt
                    </span>
                  )}
                </span>
                <span>{withEmail ? 'E-posta çıkarma açık (yavaş)' : 'E-posta çıkarma kapalı'}</span>
              </div>

              <div className="grid sm:grid-cols-2 gap-2">
                <div>
                  <Input
                    list="gnc-city-options"
                    placeholder="Şehir / bölge (örn: İzmir, Berlin)"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    disabled={!canSearch || isScraping}
                    aria-label="Şehir veya bölge"
                    className="h-9"
                  />
                  {/* Hızlı seçim: TR şehirleri — serbest metin olduğundan dünya genelinde yazılabilir */}
                  <datalist id="gnc-city-options">
                    {CITIES.map((c) => (
                      <option key={c} value={c} />
                    ))}
                  </datalist>
                </div>
                <Select value={lang} onValueChange={setLang} disabled={!canSearch || isScraping}>
                  <SelectTrigger className="w-full h-9" aria-label="Arama dili">
                    <SelectValue placeholder="Dil" />
                  </SelectTrigger>
                  <SelectContent>
                    {LANGUAGES.map((l) => (
                      <SelectItem key={l.value} value={l.value}>
                        {l.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* gelişmiş parametreler: zoom / derinlik / yarıçap */}
              <div className="grid sm:grid-cols-3 gap-2">
                <div className="flex items-center gap-2 px-3 rounded-md border border-input bg-transparent h-9">
                  <span className="text-xs text-muted-foreground shrink-0">Zoom</span>
                  <Slider
                    value={[zoom]}
                    min={ZOOM_MIN}
                    max={ZOOM_MAX}
                    step={1}
                    onValueChange={(v) => setZoom(v[0])}
                    disabled={!canSearch || isScraping}
                    aria-label="Harita zoom seviyesi"
                    className="flex-1"
                  />
                  <span className="text-xs font-semibold tabular-nums shrink-0 w-6 text-right">
                    {zoom}z
                  </span>
                </div>
                <div className="flex items-center gap-2 px-3 rounded-md border border-input bg-transparent h-9">
                  <span className="text-xs text-muted-foreground shrink-0">Derinlik</span>
                  <Slider
                    value={[depth]}
                    min={1}
                    max={DEPTH_MAX}
                    step={1}
                    onValueChange={(v) => setDepth(v[0])}
                    disabled={!canSearch || isScraping}
                    aria-label="Sayfa derinliği"
                    className="flex-1"
                  />
                  <span className="text-xs font-semibold tabular-nums shrink-0 w-10 text-right">
                    {depth * 20}/kw
                  </span>
                </div>
                <div className="flex items-center gap-2 px-3 rounded-md border border-input bg-transparent h-9">
                  <span className="text-xs text-muted-foreground shrink-0">Yarıçap</span>
                  <Slider
                    value={[RADII_M.indexOf(radius as (typeof RADII_M)[number]) >= 0 ? RADII_M.indexOf(radius as (typeof RADII_M)[number]) : 2]}
                    min={0}
                    max={RADII_M.length - 1}
                    step={1}
                    onValueChange={(v) => setRadius(RADII_M[v[0]])}
                    disabled={!canSearch || isScraping}
                    aria-label="Arama yarıçapı"
                    className="flex-1"
                  />
                  <span className="text-xs font-semibold tabular-nums shrink-0 w-12 text-right">
                    {radius >= 1000 ? `${(radius / 1000).toLocaleString('tr-TR')} km` : `${radius} m`}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {/* Anahtar kelime dosyası yükle (repo: --input-file queries.txt) */}
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".txt,.csv,text/plain"
                  className="hidden"
                  onChange={handleKeywordFile}
                  aria-label="Anahtar kelime dosyası yükle"
                />
                <Button
                  variant="outline"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={!canSearch || isScraping}
                >
                  <Upload className="w-4 h-4 mr-1.5" />
                  TXT Yükle
                </Button>
                <div className="flex items-center gap-2 rounded-md border border-border bg-muted/40 px-3 h-9">
                  <Mail className={cn('w-3.5 h-3.5 shrink-0', withEmail ? 'text-emerald-600' : 'text-muted-foreground')} />
                  <span className="text-xs font-medium">E-posta çıkarma</span>
                  <Switch
                    checked={withEmail}
                    onCheckedChange={setWithEmail}
                    disabled={!canSearch || isScraping}
                    aria-label="Web sitelerinden e-posta çıkarma"
                  />
                </div>
                <Button
                  onClick={handleScrape}
                  disabled={!canSearch || limitReached || isScraping}
                >
                  {isScraping ? (
                    <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
                  ) : (
                    <Zap className="w-4 h-4 mr-1.5" />
                  )}
                  {isScraping ? 'Taranıyor…' : 'Taramayı Başlat'}
                </Button>
                {isScraping && (
                  <Button variant="outline" onClick={cancelScrape}>
                    <X className="w-4 h-4 mr-1.5" />
                    İptal
                  </Button>
                )}
                {hasSearched && results.length > 0 && (
                  <>
                    <Button
                      variant="outline"
                      onClick={handleExportCsv}
                      disabled={isMockData}
                      title={isMockData ? 'Örnek veri dışa aktarılamaz' : undefined}
                    >
                      <FileSpreadsheet className="w-4 h-4 mr-1.5" />
                      CSV
                    </Button>
                    <Button
                      variant="outline"
                      onClick={handleExportJsonl}
                      disabled={isMockData}
                      title={isMockData ? 'Örnek veri dışa aktarılamaz' : undefined}
                    >
                      <Download className="w-4 h-4 mr-1.5" />
                      JSONL
                    </Button>
                  </>
                )}
                {!canSearch && (
                  <span className="text-xs text-muted-foreground">
                    Harita araması yapma yetkiniz yok.
                  </span>
                )}
              </div>

              {/* canlı ilerleme — repo konsol çıktısı benzeri */}
              {isScraping && (
                <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-2">
                  <div className="flex items-center gap-2 text-xs font-medium">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600" />
                    {progress.phase === 'geocode' && 'Konum çözülüyor…'}
                    {progress.phase === 'scrape' && (
                      <span>
                        {progress.activeKeyword ? `"${progress.activeKeyword}"` : 'Google Maps'} taranıyor
                        · parti {progress.batch}
                        {Object.keys(progress.totals).length > 0 && (
                          <span className="text-muted-foreground">
                            {' '}· toplam {Object.values(progress.totals).reduce((a, b) => a + b, 0)}
                          </span>
                        )}
                      </span>
                    )}
                    {progress.phase === 'email' && (
                      <span className="truncate">
                        E-posta aranıyor ({progress.emailCurrent}/{progress.emailTotal}):
                        {' '}{progress.emailName || '…'}
                      </span>
                    )}
                  </div>
                  {Object.keys(progress.totals).length > 0 && (
                    <>
                      <Progress
                        value={
                          progress.phase === 'email'
                            ? Math.round((progress.emailCurrent / Math.max(1, progress.emailTotal)) * 100)
                            : Math.min(
                                100,
                                (Object.values(progress.totals).reduce((a, b) => a + b, 0) /
                                  (parseKeywords().length * depth * 20)) *
                                  100,
                              )
                        }
                        className="h-1.5"
                      />
                      <div className="flex flex-wrap gap-1.5">
                        {Object.entries(progress.totals).map(([kw, n]) => (
                          <span
                            key={kw}
                            className={cn(
                              'text-[10px] px-2 py-0.5 rounded-full border inline-flex items-center gap-1',
                              progress.phase === 'email' || (progress.activeKeyword !== kw && n > 0)
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-700 dark:bg-emerald-950/30 dark:border-emerald-900 dark:text-emerald-400'
                                : 'bg-muted/60 border-border text-muted-foreground',
                            )}
                          >
                            {kw}
                            <span className="font-semibold tabular-nums">{n}</span>
                          </span>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Results card */}
          {isScraping && !hasSearched ? (
            <Card>
              <CardContent className="p-4 space-y-2">
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-16 w-full" />
              </CardContent>
            </Card>
          ) : hasSearched ? (
            <Card>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <CardTitle className="text-base flex items-center gap-1.5">
                    <Users className="w-4 h-4 text-muted-foreground" />
                    Sonuçlar
                    <Badge variant="secondary" className="ml-1">{results.length}</Badge>
                    {isScraping && results.length > 0 && (
                      <Badge className="ml-1 gap-1 bg-red-50 text-red-600 border-red-200 dark:bg-red-950/40 dark:border-red-900 dark:text-red-400">
                        <Radio className="w-2.5 h-2.5 animate-pulse" />
                        canlı
                      </Badge>
                    )}
                    {selectedIds.size > 0 && (
                      <Badge className="ml-1 bg-sky-100 text-sky-700 border-sky-200">
                        {selectedIds.size} seçili
                      </Badge>
                    )}
                  </CardTitle>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm" variant="ghost" className="h-7 text-xs"
                      onClick={selectAllNew}
                      disabled={results.length === 0}
                    >
                      <Check className="w-3.5 h-3.5 mr-1" />
                      Tümünü Seç
                    </Button>
                    <Button
                      size="sm" variant="ghost" className="h-7 text-xs"
                      onClick={clearSelection}
                      disabled={selectedIds.size === 0}
                    >
                      <X className="w-3.5 h-3.5 mr-1" />
                      Seçimi Temizle
                    </Button>
                  </div>
                </div>
                {/* Hızlı filtre çipleri — telefonu/web'i/e-postası olan veya CRM'de olmayan */}
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {([
                    { key: 'all', label: 'Tümü', icon: null },
                    { key: 'phone', label: 'Telefonlu', icon: Phone },
                    { key: 'web', label: 'Web\'li', icon: Globe },
                    { key: 'email', label: 'E-postalı', icon: Mail },
                    { key: 'new', label: 'Yeni (CRM\'de yok)', icon: Sparkles },
                  ] as const).map((f) => {
                    const active = resultFilter === f.key
                    return (
                      <button
                        key={f.key}
                        type="button"
                        onClick={() => setResultFilter(f.key)}
                        disabled={hasSearched && results.length === 0}
                        className={cn(
                          'text-xs px-2.5 py-1 rounded-full border transition-colors inline-flex items-center gap-1 disabled:opacity-40',
                          active
                            ? 'bg-foreground text-background border-foreground font-medium'
                            : 'bg-muted/40 border-border text-muted-foreground hover:bg-muted',
                        )}
                      >
                        {f.icon && <f.icon className="w-3 h-3" />}
                        {f.label}
                        <span className="tabular-nums opacity-60">{filterCounts[f.key]}</span>
                      </button>
                    )
                  })}
                </div>
              </CardHeader>
              <CardContent className="p-0">
                {/* Çevrimdışı örnek veri uyarısı — mock sonuçlarda içe aktarma kilitli */}
                {isMockData && (
                  <div
                    className="mx-3 mt-3 rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-900/50 px-3 py-2 flex items-start gap-2"
                    role="alert"
                  >
                    <CloudOff className="w-4 h-4 mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-amber-800 dark:text-amber-300">
                        Bu sonuçlar çevrimdışı örnek verilerdir — gerçek işletme değildir, içe aktarılamaz.
                      </p>
                      <p className="text-[11px] text-amber-700/80 dark:text-amber-400/70 mt-0.5">
                        İçe aktarma, müşteriye dönüştürme ve CSV/JSONL dışa aktarma bu veriler için kapalıdır.
                      </p>
                    </div>
                  </div>
                )}
                {filteredResults.length === 0 ? (
                  <div className="p-8 text-center">
                    <Search className="w-8 h-8 mx-auto mb-2 text-muted-foreground/40" />
                    <p className="text-sm text-muted-foreground">
                      {results.length === 0 ? 'Sonuç bulunamadı.' : 'Bu filtreye uyan sonuç yok.'}
                    </p>
                    <p className="text-xs text-muted-foreground/70 mt-1">
                      {results.length === 0
                        ? 'Farklı bir sorgu veya şehir deneyin.'
                        : 'Başka bir filtre seçin.'}
                    </p>
                  </div>
                ) : (
                  <div className="max-h-[420px] overflow-y-auto custom-scroll border-t">
                    <Table>
                      <TableHeader className="sticky top-0 bg-card z-10">
                        <TableRow>
                          <TableHead className="w-10 pl-4">
                            <Checkbox
                              checked={
                                filteredResults.length > 0 &&
                                filteredResults.every((r) => r.existsInCrm || selectedIds.has(r.placeId))
                              }
                              onCheckedChange={(v) => {
                                if (v) selectAllNew()
                                else clearSelection()
                              }}
                              aria-label="Tümünü seç"
                            />
                          </TableHead>
                          <TableHead>İşletme</TableHead>
                          <TableHead className="hidden md:table-cell">Adres</TableHead>
                          <TableHead className="hidden lg:table-cell">İletişim</TableHead>
                          <TableHead className="text-right">Puan</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filteredResults.map((r) => {
                          const selected = selectedIds.has(r.placeId)
                          return (
                            <TableRow
                              key={r.placeId}
                              data-state={selected ? 'selected' : undefined}
                              className={cn('cursor-pointer', hoveredId === r.placeId && 'bg-muted/60')}
                              onClick={() => toggleSelect(r.placeId)}
                              onMouseEnter={() => setHoveredId(r.placeId)}
                              onMouseLeave={() => setHoveredId((cur) => (cur === r.placeId ? null : cur))}
                            >
                              <TableCell className="pl-4" onClick={(e) => e.stopPropagation()}>
                                <Checkbox
                                  checked={selected}
                                  onCheckedChange={() => toggleSelect(r.placeId)}
                                  disabled={r.existsInCrm}
                                  aria-label={r.name}
                                />
                              </TableCell>
                              <TableCell>
                                <div className="flex items-center gap-2 min-w-0">
                                  <div className="min-w-0">
                                    <div className="font-medium text-sm truncate flex items-center gap-1.5">
                                      {r.name}
                                      {r.existsInCrm && (
                                        <Badge className="text-[10px] h-4 px-1 bg-emerald-100 text-emerald-700 border-emerald-200">
                                          <CheckCircle2 className="w-2.5 h-2.5 mr-0.5" /> CRM'de
                                        </Badge>
                                      )}
                                    </div>
                                    <div className="text-xs text-muted-foreground truncate">{r.category}</div>
                                  </div>
                                </div>
                              </TableCell>
                              <TableCell className="hidden md:table-cell max-w-[220px]">
                                <span className="text-xs text-muted-foreground truncate block">
                                  {r.address}
                                </span>
                              </TableCell>
                              <TableCell className="hidden lg:table-cell">
                                <div className="flex items-center gap-1.5">
                                  {r.phone && (
                                    <Tooltip>
                                      <TooltipTrigger asChild>
                                        <a
                                          href={telLink(r.phone)}
                                          onClick={(e) => e.stopPropagation()}
                                          target="_blank" rel="noreferrer"
                                          className="w-7 h-7 rounded-md border border-border flex items-center justify-center hover:bg-emerald-50 hover:border-emerald-200 hover:text-emerald-600"
                                        >
                                          <Phone className="w-3.5 h-3.5" />
                                        </a>
                                      </TooltipTrigger>
                                      <TooltipContent>{formatPhone(r.phone)}</TooltipContent>
                                    </Tooltip>
                                  )}
                                  {r.web && (
                                    <Tooltip>
                                      <TooltipTrigger asChild>
                                        <a
                                          href={webHref(r.web) || '#'}
                                          onClick={(e) => e.stopPropagation()}
                                          target="_blank" rel="noreferrer"
                                          className="w-7 h-7 rounded-md border border-border flex items-center justify-center hover:bg-sky-50 hover:border-sky-200 hover:text-sky-600"
                                        >
                                          <Globe className="w-3.5 h-3.5" />
                                        </a>
                                      </TooltipTrigger>
                                      <TooltipContent>{r.web}</TooltipContent>
                                    </Tooltip>
                                  )}
                                  {r.email && (
                                    <Tooltip>
                                      <TooltipTrigger asChild>
                                        <a
                                          href={`mailto:${r.email}`}
                                          onClick={(e) => e.stopPropagation()}
                                          className="w-7 h-7 rounded-md border border-border flex items-center justify-center hover:bg-violet-50 hover:border-violet-200 hover:text-violet-600 dark:hover:bg-violet-950/40"
                                        >
                                          <Mail className="w-3.5 h-3.5" />
                                        </a>
                                      </TooltipTrigger>
                                      <TooltipContent>{r.email}</TooltipContent>
                                    </Tooltip>
                                  )}
                                  {!r.phone && !r.web && !r.email && (
                                    <span className="text-xs text-muted-foreground">—</span>
                                  )}
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <a
                                        href={googleMapsHref(r.lat, r.lng)}
                                        onClick={(e) => e.stopPropagation()}
                                        target="_blank" rel="noreferrer"
                                        className="w-7 h-7 rounded-md border border-border flex items-center justify-center hover:bg-red-50 hover:border-red-200 hover:text-red-600 dark:hover:bg-red-950/40"
                                      >
                                        <MapPin className="w-3.5 h-3.5" />
                                      </a>
                                    </TooltipTrigger>
                                    <TooltipContent>Google Maps'te aç</TooltipContent>
                                  </Tooltip>
                                </div>
                              </TableCell>
                              <TableCell className="text-right">
                                <StarRating rating={r.rating} reviewCount={r.reviewCount} className="justify-end" />
                              </TableCell>
                            </TableRow>
                          )
                        })}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </CardContent>
              {results.length > 0 && selectedIds.size > 0 && (
                <div className="border-t bg-muted/30 p-3 flex items-center justify-between gap-2 flex-wrap">
                  <span className={cn(
                    'text-xs',
                    isMockData ? 'text-amber-700 dark:text-amber-400 font-medium' : 'text-muted-foreground',
                  )}>
                    {isMockData
                      ? 'Örnek veri içe aktarılamaz'
                      : `${selectedIds.size} kayıt lead olarak aktarılacak`}
                  </span>
                  <Button
                    size="sm"
                    onClick={() => setImportOpen(true)}
                    disabled={!canImport || isMockData}
                    title={isMockData ? 'Örnek veri içe aktarılamaz' : undefined}
                  >
                    <UserPlus className="w-4 h-4 mr-1.5" />
                    Seçilenleri Lead Olarak Aktar
                  </Button>
                </div>
              )}
            </Card>
          ) : null}

          {/* Recent searches */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-1.5">
                <History className="w-4 h-4 text-muted-foreground" />
                Son Aramalar
              </CardTitle>
              <CardDescription className="text-xs">
                Kayda tıklayınca arşivlenen sonuçlar yüklenir; tekrar taramak veya silmek için sağdaki düğmeleri kullanın.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              {recentLoading ? (
                <div className="p-4 space-y-2">
                  {[...Array(3)].map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
                </div>
              ) : recentSearches.length === 0 ? (
                <div className="p-6 text-center">
                  <Clock className="w-7 h-7 mx-auto mb-2 text-muted-foreground/40" />
                  <p className="text-sm text-muted-foreground">Henüz arama geçmişi yok.</p>
                </div>
              ) : (
                <ScrollArea className="max-h-72">
                  <div className="divide-y">
                    {recentSearches.slice(0, 10).map((s) => (
                      <div
                        key={s.id}
                        className="w-full text-left p-3 hover:bg-muted/50 transition-colors flex items-center gap-3 group"
                      >
                        <button
                          type="button"
                          onClick={() => loadArchivedResults(s)}
                          className="flex items-center gap-3 flex-1 min-w-0 text-left"
                          title="Arşivlenen sonuçları yükle"
                        >
                          <div className="w-8 h-8 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 flex items-center justify-center shrink-0">
                            <Database className="w-3.5 h-3.5 text-emerald-600" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-medium truncate">{s.query}</span>
                              <Badge variant="outline" className="text-[10px] h-4 px-1">
                                {s.city || '—'}
                              </Badge>
                              {s.provider === 'fallback' && (
                                <Badge className="text-[10px] h-4 px-1 gap-0.5 bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:border-amber-900 dark:text-amber-400">
                                  <CloudOff className="w-2.5 h-2.5" />
                                  Örnek veri
                                </Badge>
                              )}
                            </div>
                            <div className="flex items-center gap-2 text-xs text-muted-foreground mt-0.5">
                              <span>{s.resultCount} sonuç</span>
                              {s.importedCount > 0 && (
                                <>
                                  <span>·</span>
                                  <span className="text-emerald-600">{s.importedCount} aktarıldı</span>
                                </>
                              )}
                              <span>·</span>
                              <span>{formatRelative(s.createdAt)}</span>
                              {s.user && s.user.id !== user?.id && (
                                <>
                                  <span>·</span>
                                  <span>{s.user.name}</span>
                                </>
                              )}
                            </div>
                          </div>
                        </button>
                        <div className="flex items-center gap-0.5 shrink-0">
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                size="icon" variant="ghost" className="h-7 w-7 opacity-60 group-hover:opacity-100"
                                onClick={() => rerunSearch(s)}
                                disabled={!canSearch || isScraping || limitReached}
                                aria-label="Tekrar çalıştır"
                              >
                                <PlayCircle className="w-3.5 h-3.5" />
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>Tekrar Çalıştır</TooltipContent>
                          </Tooltip>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                size="icon" variant="ghost"
                                className="h-7 w-7 opacity-60 group-hover:opacity-100 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40"
                                onClick={() => deleteSearch(s)}
                                disabled={isScraping}
                                aria-label="Arama geçmişini sil"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>Sil</TooltipContent>
                          </Tooltip>
                        </div>
                      </div>
                    ))}
                  </div>
                </ScrollArea>
              )}
            </CardContent>
          </Card>
        </div>

        {/* ---------- RIGHT PANEL: MAP ---------- */}
        <div className="lg:col-span-2">
          <div className="lg:sticky lg:top-4 space-y-3">
            <Card className="overflow-hidden">
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <CardTitle className="text-base flex items-center gap-1.5">
                    <MapPin className="w-4 h-4 text-emerald-600" />
                    Harita Görünümü
                  </CardTitle>
                  {/* Veri kaynağı rozeti — Gerçek OSM / Çevrimdışı örnek */}
                  {provider === 'osm' && (
                    <Badge className="text-[10px] h-5 bg-emerald-100 text-emerald-700 border-emerald-200 gap-1">
                      <ShieldCheck className="w-3 h-3" /> Gerçek OSM
                    </Badge>
                  )}
                  {provider === 'fallback' && (
                    <Badge className="text-[10px] h-5 bg-amber-100 text-amber-700 border-amber-200 gap-1">
                      <CloudOff className="w-3 h-3" /> Çevrimdışı örnek
                    </Badge>
                  )}
                </div>
                <CardDescription className="text-xs">
                  {hasSearched
                    ? `${results.length} işletme haritada gösteriliyor`
                    : 'Arama sonuçları gerçek OSM haritasında görünecek'}
                </CardDescription>
                {/* Müşteri Katmanı aç/kapa */}
                <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 mt-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <Layers className="w-3.5 h-3.5 text-violet-600 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-medium leading-tight">Müşteri Katmanı</div>
                      <div className="text-[10px] text-muted-foreground leading-tight truncate">
                        {showCustomers
                          ? customerPoints.length > 0
                            ? `${customerPoints.length} CRM müşterisi haritada`
                            : customersQuery.isLoading
                              ? 'Yükleniyor…'
                              : 'Konumlu müşteri yok'
                          : 'CRM müşterilerini haritada göster'}
                      </div>
                    </div>
                  </div>
                  <Switch
                    checked={showCustomers}
                    onCheckedChange={setShowCustomers}
                    aria-label="Müşteri katmanını aç/kapat"
                  />
                </div>
              </CardHeader>
              <CardContent className="p-4 pt-0">
                <OsmMap
                  results={results}
                  selectedIds={selectedIds}
                  hoveredId={hoveredId}
                  onToggleSelect={toggleSelect}
                  focus={geocoded}
                  customers={customerPoints}
                  showCustomers={showCustomers}
                  city={city}
                  resultCount={results.length}
                  hasSearched={hasSearched}
                  searching={isScraping}
                />
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      {/* ---------- LEADS FROM MAPS ---------- */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <CardTitle className="text-base flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-violet-600" />
                Maps Leadleri
              </CardTitle>
              <CardDescription className="text-xs mt-0.5">
                Google Maps taramalarından içe aktarılan potansiyel müşteriler
              </CardDescription>
            </div>
            <div className="flex items-center gap-1.5">
              <Filter className="w-3.5 h-3.5 text-muted-foreground" />
              <div className="flex flex-wrap gap-1">
                <button
                  type="button"
                  onClick={() => setLeadStatusFilter('')}
                  className={cn(
                    'text-xs px-2.5 py-1 rounded-full border transition-colors',
                    leadStatusFilter === ''
                      ? 'bg-foreground text-background border-foreground'
                      : 'bg-muted/40 border-border text-muted-foreground hover:bg-muted',
                  )}
                >
                  Tümü <span className="ml-1 tabular-nums opacity-60">{leadTotal}</span>
                </button>
                {LEAD_STATUSES.map((s) => (
                  <button
                    key={s.value}
                    type="button"
                    onClick={() => setLeadStatusFilter(s.value)}
                    className={cn(
                      'text-xs px-2.5 py-1 rounded-full border transition-colors',
                      leadStatusFilter === s.value
                        ? cn(s.color, 'font-medium')
                        : 'bg-muted/40 border-border text-muted-foreground hover:bg-muted',
                    )}
                  >
                    {s.label} <span className="ml-1 tabular-nums opacity-60">{leadStatusCounts[s.value] ?? 0}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </CardHeader>
        {/* Toplu işlem çubuğu — lead seçiliyken görünür */}
        {selectedLeadIds.size > 0 && canEditLeads && (
          <div className="border-t bg-muted/40 px-4 py-2.5 flex items-center gap-2 flex-wrap">
            <Badge className="gap-1 bg-sky-100 text-sky-700 border-sky-200">
              <Users className="w-3 h-3" />
              {selectedLeadIds.size} lead seçili
            </Badge>
            <Select value={bulkOwner} onValueChange={setBulkOwner} disabled={bulkUsersQuery.isLoading}>
              <SelectTrigger className="w-44 h-8 text-xs" aria-label="Toplu sahip ata">
                <SelectValue placeholder="Sahip ata…" />
              </SelectTrigger>
              <SelectContent>
                {bulkUsers.map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    <span className="flex items-center gap-1.5">
                      <UserCircle className="w-3.5 h-3.5 text-muted-foreground" />
                      {u.name}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={bulkStatus} onValueChange={setBulkStatus}>
              <SelectTrigger className="w-40 h-8 text-xs" aria-label="Toplu durum ata">
                <SelectValue placeholder="Durum ata…" />
              </SelectTrigger>
              <SelectContent>
                {LEAD_STATUSES.filter((s) => s.value !== 'donustu').map((s) => (
                  <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              size="sm" className="h-8"
              onClick={applyBulkUpdate}
              disabled={bulkUpdateMutation.isPending || (!bulkOwner && !bulkStatus)}
            >
              {bulkUpdateMutation.isPending ? (
                <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />
              ) : (
                <Check className="w-3.5 h-3.5 mr-1" />
              )}
              Uygula
            </Button>
            <Button
              size="sm" variant="outline"
              className="h-8 text-red-600 border-red-200 hover:bg-red-50 hover:text-red-700 dark:border-red-900/50 dark:hover:bg-red-950/40 dark:text-red-400"
              onClick={() => setBulkDeleteOpen(true)}
              disabled={bulkDeleteMutation.isPending}
            >
              {bulkDeleteMutation.isPending ? (
                <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />
              ) : (
                <Trash2 className="w-3.5 h-3.5 mr-1" />
              )}
              Seçilenleri Sil
            </Button>
            <Button size="sm" variant="ghost" className="h-8" onClick={clearLeadSelection}>
              <X className="w-3.5 h-3.5 mr-1" />
              Seçimi Temizle
            </Button>
          </div>
        )}
        <CardContent className="p-0">
          {leadsQuery.isLoading ? (
            <div className="p-4 space-y-2">
              {[...Array(4)].map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
            </div>
          ) : leads.length === 0 ? (
            <div className="p-10 text-center">
              <UserPlus className="w-8 h-8 mx-auto mb-2 text-muted-foreground/40" />
              <p className="text-sm text-muted-foreground">
                {leadStatusFilter
                  ? 'Bu durumda Maps leadi yok.'
                  : 'Henüz Maps leadi yok.'}
              </p>
              <p className="text-xs text-muted-foreground/70 mt-1">
                Yukarıdan arama yapıp seçili işletmeleri lead olarak aktarın.
              </p>
            </div>
          ) : (
            <div className="max-h-[480px] overflow-y-auto custom-scroll border-t">
              <Table>
                <TableHeader className="sticky top-0 bg-card z-10">
                  <TableRow>
                    <TableHead className="w-10 pl-4">
                      <Checkbox
                        checked={leads.length > 0 && leads.every((l) => selectedLeadIds.has(l.id))}
                        onCheckedChange={(v) => {
                          if (v) selectAllLeads()
                          else clearLeadSelection()
                        }}
                        disabled={!canEditLeads}
                        aria-label="Tüm leadleri seç"
                      />
                    </TableHead>
                    <TableHead className="pl-0">İşletme</TableHead>
                    <TableHead className="hidden md:table-cell">Şehir</TableHead>
                    <TableHead className="hidden lg:table-cell">İletişim</TableHead>
                    <TableHead className="hidden sm:table-cell text-right">Puan</TableHead>
                    <TableHead>Durum</TableHead>
                    <TableHead className="hidden md:table-cell">Sahip</TableHead>
                    <TableHead className="hidden lg:table-cell">Tarih</TableHead>
                    <TableHead className="text-right pr-4">İşlem</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {leads.map((lead) => {
                    const statusColor = getColor(LEAD_STATUSES, lead.status)
                    const leadSelected = selectedLeadIds.has(lead.id)
                    const isMockLead = Boolean(lead.placeId && lead.placeId.startsWith('mock_'))
                    return (
                      <TableRow key={lead.id} data-state={leadSelected ? 'selected' : undefined}>
                        <TableCell className="pl-4">
                          <Checkbox
                            checked={leadSelected}
                            onCheckedChange={() => toggleLeadSelect(lead.id)}
                            disabled={!canEditLeads}
                            aria-label={lead.name}
                          />
                        </TableCell>
                        <TableCell className="pl-0">
                          <div className="min-w-0">
                            <div className="font-medium text-sm truncate">{lead.name}</div>
                            <div className="text-xs text-muted-foreground truncate">
                              {lead.category || '—'}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className="hidden md:table-cell text-sm text-muted-foreground">
                          {lead.city || '—'}
                        </TableCell>
                        <TableCell className="hidden lg:table-cell">
                          {lead.phone ? (
                            <a
                              href={telLink(lead.phone)}
                              className="text-xs text-emerald-600 hover:underline flex items-center gap-1"
                            >
                              <Phone className="w-3 h-3" />
                              {formatPhone(lead.phone)}
                            </a>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </TableCell>
                        <TableCell className="hidden sm:table-cell text-right">
                          <StarRating rating={lead.rating} reviewCount={lead.reviewCount} className="justify-end" />
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className={cn('text-[10px]', statusColor)}>
                            {getLabel(LEAD_STATUSES, lead.status)}
                          </Badge>
                        </TableCell>
                        <TableCell className="hidden md:table-cell">
                          <span className="text-xs text-muted-foreground">
                            {lead.owner?.name ?? '—'}
                          </span>
                        </TableCell>
                        <TableCell className="hidden lg:table-cell">
                          <span className="text-xs text-muted-foreground">
                            {formatDate(lead.createdAt)}
                          </span>
                        </TableCell>
                        <TableCell className="text-right pr-4">
                          <div className="flex items-center justify-end gap-1">
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  size="icon" variant="ghost" className="h-7 w-7"
                                  onClick={() => openDetail(lead)}
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>Görüntüle</TooltipContent>
                            </Tooltip>
                            {lead.status !== 'donustu' ? (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button
                                    size="icon" variant="ghost" className="h-7 w-7 hover:bg-emerald-50 hover:text-emerald-600"
                                    onClick={() => convertMutation.mutate(lead.id)}
                                    disabled={convertMutation.isPending || isMockLead}
                                    title={isMockLead ? 'Örnek veri içe aktarılamaz' : undefined}
                                  >
                                    <UserPlus className="w-3.5 h-3.5" />
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent>
                                  {isMockLead ? 'Örnek veri içe aktarılamaz' : 'Müşteriye Dönüştür'}
                                </TooltipContent>
                              </Tooltip>
                            ) : (
                              <Badge variant="outline" className="text-[10px] h-5 bg-emerald-50 text-emerald-700 border-emerald-200">
                                <CheckCircle2 className="w-3 h-3 mr-0.5" /> Dönüştü
                              </Badge>
                            )}
                            {canEditLeads && lead.status !== 'donustu' && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button
                                    size="icon" variant="ghost"
                                    className="h-7 w-7 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40"
                                    onClick={() => setPendingDeleteLead(lead)}
                                    disabled={deleteMutation.isPending}
                                    aria-label={`${lead.name} adlı leadi sil`}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent>Sil</TooltipContent>
                              </Tooltip>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Dialogs */}
      <ImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        selectedResults={selectedResults}
        searchId={searchId}
        onImported={() => {
          // drop CRM-existing from selection after import
          setSelectedIds(new Set())
        }}
      />
      <LeadDetailDialog lead={detailLead} open={detailOpen} onOpenChange={setDetailOpen} />

      {/* Tekil lead silme onayı */}
      <AlertDialog
        open={pendingDeleteLead !== null}
        onOpenChange={(o) => { if (!o) setPendingDeleteLead(null) }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Leadi sil</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDeleteLead
                ? `"${pendingDeleteLead.name}" kalıcı olarak silinecek. Bu işlem geri alınamaz.`
                : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>İptal</AlertDialogCancel>
            <AlertDialogAction
              className={cn(buttonVariants({ variant: 'destructive' }))}
              disabled={deleteMutation.isPending}
              onClick={(e) => {
                e.preventDefault() // mutasyon bitene kadar diyaloğu açık tut
                if (pendingDeleteLead) deleteMutation.mutate(pendingDeleteLead.id)
              }}
            >
              {deleteMutation.isPending ? (
                <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
              ) : (
                <Trash2 className="w-4 h-4 mr-1.5" />
              )}
              Sil
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Toplu lead silme onayı */}
      <AlertDialog open={bulkDeleteOpen} onOpenChange={setBulkDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Seçilen leadler silinsin mi?</AlertDialogTitle>
            <AlertDialogDescription>
              {selectedLeadIds.size} lead kalıcı olarak silinecek. Bu işlem geri alınamaz.
              Müşteriye dönüştürülmüş leadler silinemez ve atlanır.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>İptal</AlertDialogCancel>
            <AlertDialogAction
              className={cn(buttonVariants({ variant: 'destructive' }))}
              disabled={bulkDeleteMutation.isPending}
              onClick={(e) => {
                e.preventDefault() // mutasyon bitene kadar diyaloğu açık tut
                bulkDeleteMutation.mutate(Array.from(selectedLeadIds))
              }}
            >
              {bulkDeleteMutation.isPending ? (
                <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
              ) : (
                <Trash2 className="w-4 h-4 mr-1.5" />
              )}
              Sil
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
