'use client'

// ═══════════════════════════════════════════════════════════════════
// ADMIN VERİTABANI GEZGİNİ (Data Explorer)
// phpMyAdmin esintili, "Müşteriler & Roller" verisini gerçek bir
// veritabanı tablosu gibi gösteren/gerektiği gibi düzenleyen arayüz.
//
//   · Tablolar: customers · users  (satır sayılarıyla)
//   · SQL sorgu önizleme çubuğu (aktif filtreyi yansıtır)
//   · Sütun seçici (göster/gizle) + tip etiketleri (pk/str/bool/json/dt)
//   · Sunucu/istemci taraflı sıralama, sayfalama, arama
//   · Satır detayı (tüm alanlar — tek tıkla açılır)
//   · INSERT / UPDATE / DELETE diyalogları (yetki kontrollü)
//   · Kullanıcı tablosu: rol atama + yetki matrisi + şifre sıfırlama
// ═══════════════════════════════════════════════════════════════════

import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { apiGet, apiPost, apiPatch, apiDelete, ApiError } from '@/lib/api-client'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store/app-store'
import { ROLE_LABELS, ROLE_PERMISSIONS, ALL_PERMISSIONS, hasPermission } from '@/lib/rbac'
import type { Customer, UserListItem, Role, PermissionKey } from '@/types'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { Separator } from '@/components/ui/separator'
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table'
import {
  Tooltip, TooltipContent, TooltipTrigger,
} from '@/components/ui/tooltip'
import {
  Popover, PopoverContent, PopoverTrigger,
} from '@/components/ui/popover'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select'
import {
  Database, Search, RefreshCw, ChevronUp, ChevronDown, ChevronsUpDown,
  Columns3, Plus, Pencil, Trash2, Copy, Check, X, KeyRound,
  Table2, ListTree, ShieldCheck, Lock, AlertTriangle,
} from 'lucide-react'

// ─── Tipler ──────────────────────────────────────────────────────

type TableId = 'customers' | 'users'
type ColumnType = 'pk' | 'str' | 'text' | 'int' | 'f64' | 'bool' | 'json' | 'dt' | 'enum' | 'ref'

interface ColumnDef {
  key: string               // API sort param adı / alan yolu
  label: string             // sütun başlığı
  type: ColumnType
  sortable?: boolean        // başlığa tıklayınca sırala
  defaultOn: boolean        // varsayılan görünür
  get?: (row: any) => unknown  // değer çıkarıcı (ref/il ilişkili alanlar)
  render?: (row: any) => ReactNode
}

interface CustomerListResponse {
  items: Customer[]
  total: number
  limit: number
  offset: number
}
interface AdminUsersResponse {
  items: UserListItem[]
  total: number
}

const TYPE_TAG: Record<ColumnType, string> = {
  pk: 'pk', str: 'str', text: 'txt', int: 'int', f64: 'f64',
  bool: 'bool', json: 'json', dt: 'dt', enum: 'enum', ref: 'ref',
}

const TYPE_TAG_COLOR: Record<ColumnType, string> = {
  pk: 'text-amber-600 bg-amber-50 dark:text-amber-300 dark:bg-amber-950/40',
  str: 'text-emerald-600 bg-emerald-50 dark:text-emerald-300 dark:bg-emerald-950/40',
  text: 'text-emerald-600 bg-emerald-50 dark:text-emerald-300 dark:bg-emerald-950/40',
  int: 'text-violet-600 bg-violet-50 dark:text-violet-300 dark:bg-violet-950/40',
  f64: 'text-violet-600 bg-violet-50 dark:text-violet-300 dark:bg-violet-950/40',
  bool: 'text-rose-600 bg-rose-50 dark:text-rose-300 dark:bg-rose-950/40',
  json: 'text-slate-600 bg-slate-100 dark:text-slate-300 dark:bg-slate-800/60',
  dt: 'text-slate-600 bg-slate-100 dark:text-slate-300 dark:bg-slate-800/60',
  enum: 'text-emerald-700 bg-emerald-50 dark:text-emerald-300 dark:bg-emerald-950/40',
  ref: 'text-amber-700 bg-amber-50 dark:text-amber-300 dark:bg-amber-950/40',
}

// ─── Durum renk eşlemeleri ───────────────────────────────────────

const CUSTOMER_STATUS_COLOR: Record<string, string> = {
  aktif: 'text-emerald-700 bg-emerald-50 border-emerald-200 dark:text-emerald-300 dark:bg-emerald-950/40 dark:border-emerald-900/60',
  pasif: 'text-slate-600 bg-slate-50 border-slate-200 dark:text-slate-300 dark:bg-slate-800/60',
  potansiyel: 'text-amber-700 bg-amber-50 border-amber-200 dark:text-amber-300 dark:bg-amber-950/40',
  kaybedildi: 'text-rose-700 bg-rose-50 border-rose-200 dark:text-rose-300 dark:bg-rose-950/40',
}
const USER_STATUS_COLOR: Record<string, string> = {
  active: 'text-emerald-700 bg-emerald-50 border-emerald-200 dark:text-emerald-300 dark:bg-emerald-950/40',
  passive: 'text-slate-600 bg-slate-50 border-slate-200 dark:text-slate-300 dark:bg-slate-800/60',
  invited: 'text-amber-700 bg-amber-50 border-amber-200 dark:text-amber-300 dark:bg-amber-950/40',
}
const SEGMENT_COLOR: Record<string, string> = {
  vip: 'text-amber-700 bg-amber-50 border-amber-200 dark:text-amber-300 dark:bg-amber-950/40',
  kurumsal: 'text-violet-700 bg-violet-50 border-violet-200 dark:text-violet-300 dark:bg-violet-950/40',
  standart: 'text-slate-600 bg-slate-50 border-slate-200 dark:text-slate-300 dark:bg-slate-800/60',
  potansiyel: 'text-emerald-700 bg-emerald-50 border-emerald-200 dark:text-emerald-300 dark:bg-emerald-950/40',
}
const CUSTOMER_TYPE_LABEL: Record<string, string> = {
  kafe: 'Kafe', dis_ticaret: 'Dış Ticaret', musteri_hizmetleri: 'Müşteri Hizmetleri', musteri: 'Müşteri',
}
const ROLE_COLOR: Record<string, string> = {
  superadmin: 'text-amber-700 bg-amber-50 border-amber-200 dark:text-amber-300 dark:bg-amber-950/40',
  admin: 'text-amber-700 bg-amber-50 border-amber-200 dark:text-amber-300 dark:bg-amber-950/40',
  manager: 'text-amber-700 bg-amber-50 border-amber-200 dark:text-amber-300 dark:bg-amber-950/40',
  rep: 'text-emerald-700 bg-emerald-50 border-emerald-200 dark:text-emerald-300 dark:bg-emerald-950/40',
  readonly: 'text-emerald-700 bg-emerald-50 border-emerald-200 dark:text-emerald-300 dark:bg-emerald-950/40',
  stock: 'text-violet-700 bg-violet-50 border-violet-200 dark:text-violet-300 dark:bg-violet-950/40',
  kasa: 'text-orange-700 bg-orange-50 border-orange-200 dark:text-orange-300 dark:bg-orange-950/40',
  barmen: 'text-orange-700 bg-orange-50 border-orange-200 dark:text-orange-300 dark:bg-orange-950/40',
  komi: 'text-orange-700 bg-orange-50 border-orange-200 dark:text-orange-300 dark:bg-orange-950/40',
  kasiyer: 'text-teal-700 bg-teal-50 border-teal-200 dark:text-teal-300 dark:bg-teal-950/40',
  depo_sorumlusu: 'text-teal-700 bg-teal-50 border-teal-200 dark:text-teal-300 dark:bg-teal-950/40',
  usta: 'text-rose-700 bg-rose-50 border-rose-200 dark:text-rose-300 dark:bg-rose-950/40',
  cirak: 'text-rose-700 bg-rose-50 border-rose-200 dark:text-rose-300 dark:bg-rose-950/40',
}
const ALL_ROLES: Role[] = ['superadmin', 'admin', 'manager', 'rep', 'readonly', 'stock', 'kasa', 'barmen', 'komi', 'kasiyer', 'depo_sorumlusu', 'usta', 'cirak']

// ─── Sütun tanımları ─────────────────────────────────────────────

const CUSTOMER_COLUMNS: ColumnDef[] = [
  { key: 'id', label: 'id', type: 'pk', defaultOn: true },
  { key: 'name', label: 'name', type: 'str', sortable: true, defaultOn: true },
  { key: 'customerType', label: 'customerType', type: 'enum', sortable: true, defaultOn: true },
  { key: 'status', label: 'status', type: 'enum', sortable: true, defaultOn: true },
  { key: 'segment', label: 'segment', type: 'enum', sortable: true, defaultOn: true },
  { key: 'sector', label: 'sector', type: 'str', sortable: true, defaultOn: true },
  {
    key: 'ownerId', label: 'ownerId → users.name', type: 'ref', defaultOn: true,
    get: (r) => r.owner?.name ?? null,
  },
  { key: 'phone', label: 'phone', type: 'str', defaultOn: true },
  { key: 'email', label: 'email', type: 'str', defaultOn: false },
  { key: 'city', label: 'city', type: 'str', sortable: true, defaultOn: true },
  { key: 'district', label: 'district', type: 'str', defaultOn: false },
  { key: 'country', label: 'country', type: 'str', defaultOn: false },
  { key: 'address', label: 'address', type: 'text', defaultOn: false },
  { key: 'taxNumber', label: 'taxNumber', type: 'str', defaultOn: false },
  { key: 'web', label: 'web', type: 'str', defaultOn: false },
  { key: 'lat', label: 'lat', type: 'f64', defaultOn: false },
  { key: 'lng', label: 'lng', type: 'f64', defaultOn: false },
  { key: 'kvkkConsent', label: 'kvkkConsent', type: 'bool', defaultOn: false },
  { key: 'kvkkConsentAt', label: 'kvkkConsentAt', type: 'dt', defaultOn: false },
  { key: 'annualRevenue', label: 'annualRevenue', type: 'f64', defaultOn: false },
  { key: 'employeeCount', label: 'employeeCount', type: 'int', defaultOn: false },
  { key: 'tags', label: 'tags', type: 'json', defaultOn: true },
  { key: 'lastActivity', label: 'lastActivityAt', type: 'dt', sortable: true, defaultOn: true, get: (r) => r.lastActivityAt },
  { key: 'createdAt', label: 'createdAt', type: 'dt', sortable: true, defaultOn: false },
  { key: 'updatedAt', label: 'updatedAt', type: 'dt', sortable: true, defaultOn: true },
  {
    key: '_deals', label: '_count.deals', type: 'int', defaultOn: true,
    get: (r) => r._count?.deals ?? 0,
  },
  {
    key: '_activities', label: '_count.activities', type: 'int', defaultOn: false,
    get: (r) => r._count?.activities ?? 0,
  },
]

const USER_COLUMNS: ColumnDef[] = [
  { key: 'id', label: 'id', type: 'pk', defaultOn: true },
  { key: 'employeeCode', label: 'employeeCode', type: 'str', defaultOn: true },
  { key: 'name', label: 'name', type: 'str', sortable: true, defaultOn: true },
  { key: 'email', label: 'email', type: 'str', sortable: true, defaultOn: true },
  { key: 'role', label: 'role', type: 'enum', sortable: true, defaultOn: true },
  { key: 'status', label: 'status', type: 'enum', sortable: true, defaultOn: true },
  { key: 'title', label: 'title', type: 'str', defaultOn: true },
  { key: 'phone', label: 'phone', type: 'str', defaultOn: false },
  {
    key: 'managerId', label: 'managerId → users.name', type: 'ref', defaultOn: true,
    get: (r) => r.manager?.name ?? null,
  },
  { key: 'permissions', label: 'permissions', type: 'json', defaultOn: true },
  { key: 'hasPassword', label: 'hasPassword', type: 'bool', defaultOn: true },
  { key: 'createdAt', label: 'createdAt', type: 'dt', sortable: true, defaultOn: true },
  { key: 'updatedAt', label: 'updatedAt', type: 'dt', defaultOn: false },
  {
    key: '_customers', label: '_count.ownedCustomers', type: 'int', defaultOn: true,
    get: (r) => r._count?.ownedCustomers ?? 0,
  },
  {
    key: '_subordinates', label: '_count.subordinates', type: 'int', defaultOn: true,
    get: (r) => r._count?.subordinates ?? 0,
  },
]

function defaultVisible(cols: ColumnDef[]): Record<string, boolean> {
  const m: Record<string, boolean> = {}
  for (const c of cols) m[c.key] = c.defaultOn
  return m
}

// ─── Yardımcılar ─────────────────────────────────────────────────

function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…${id.slice(-3)}` : id
}

function fmtDate(v: string | null | undefined): string {
  if (!v) return ''
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) return String(v)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function copyText(text: string) {
  navigator.clipboard?.writeText(text).then(
    () => toast.success('Panoya kopyalandı', { description: shortId(text) }),
    () => toast.error('Kopyalanamadı'),
  )
}

/** Hücre değerini DB görünümünde render et */
function DbValue({ value, type }: { value: unknown; type: ColumnType }) {
  if (value === null || value === undefined || value === '') {
    return <span className="text-[11px] italic text-muted-foreground/50">NULL</span>
  }
  switch (type) {
    case 'pk':
      return (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); copyText(String(value)) }}
          className="font-mono text-[11px] text-amber-700 dark:text-amber-300 hover:underline"
          title={`${String(value)} — kopyalamak için tıklayın`}
        >
          {shortId(String(value))}
        </button>
      )
    case 'bool':
      return (
        <span className={cn('font-mono text-[11px] font-semibold', value ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500 dark:text-rose-400')}>
          {value ? 'true' : 'false'}
        </span>
      )
    case 'dt': {
      const s = String(value)
      return (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="font-mono text-[11px] text-muted-foreground whitespace-nowrap">{fmtDate(s)}</span>
          </TooltipTrigger>
          <TooltipContent side="top" className="font-mono text-[11px]">{s}</TooltipContent>
        </Tooltip>
      )
    }
    case 'json': {
      const arr = Array.isArray(value) ? value : []
      if (type === 'json' && Array.isArray(value)) {
        if (arr.length === 0) return <span className="text-[11px] italic text-muted-foreground/50">[]</span>
        return (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex items-center gap-0.5 flex-wrap">
                {arr.slice(0, 2).map((t, i) => (
                  <Badge key={i} variant="outline" className="text-[9px] px-1 h-4 font-normal bg-slate-50 text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
                    {String(t)}
                  </Badge>
                ))}
                {arr.length > 2 && (
                  <span className="text-[10px] text-muted-foreground font-mono">+{arr.length - 2}</span>
                )}
              </span>
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-80">
              <div className="text-[10px] font-mono whitespace-pre-wrap">{JSON.stringify(value, null, 1)}</div>
            </TooltipContent>
          </Tooltip>
        )
      }
      return <span className="font-mono text-[11px] truncate">{JSON.stringify(value)}</span>
    }
    case 'int':
    case 'f64':
      return <span className="font-mono text-[11px] tabular-nums text-violet-700 dark:text-violet-300">{String(value)}</span>
    case 'ref':
      return <span className="font-mono text-[11px] text-amber-700 dark:text-amber-300">{String(value)}</span>
    case 'text':
      return (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="text-xs text-muted-foreground truncate inline-block max-w-[180px]">{String(value)}</span>
          </TooltipTrigger>
          <TooltipContent side="top" className="max-w-80 whitespace-pre-wrap">{String(value)}</TooltipContent>
        </Tooltip>
      )
    default:
      return <span className="text-xs">{String(value)}</span>
  }
}

// ─── Ana bileşen ─────────────────────────────────────────────────

export function DataExplorer() {
  const { user } = useAppStore()
  const qc = useQueryClient()

  // — tablo & görünüm state —
  const [table, setTable] = useState<TableId>('customers')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [sortKey, setSortKey] = useState(table === 'customers' ? 'updatedAt' : 'createdAt')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')
  const [custStatus, setCustStatus] = useState('all')
  const [custType, setCustType] = useState('all')
  const [custSegment, setCustSegment] = useState('all')
  const [userRole, setUserRole] = useState('all')
  const [userStatus, setUserStatus] = useState('all')
  const [colVis, setColVis] = useState<Record<TableId, Record<string, boolean>>>(() => ({
    customers: defaultVisible(CUSTOMER_COLUMNS),
    users: defaultVisible(USER_COLUMNS),
  }))
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [colPickerOpen, setColPickerOpen] = useState(false)

  // — diyalog state —
  const [editTarget, setEditTarget] = useState<{ table: TableId; row: any } | null>(null)
  const [insertOpen, setInsertOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<{ table: TableId; row: any } | null>(null)

  // debounce arama
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search)
      setPage(1)
    }, 350)
    return () => clearTimeout(t)
  }, [search])

  // tablo değişince sıfırla
  useEffect(() => {
    setPage(1)
    setExpandedId(null)
    setSortKey(table === 'customers' ? 'updatedAt' : 'createdAt')
    setSortDir('desc')
  }, [table])

  // — yetkiler —
  const canEditCustomers = !!user && hasPermission(user, 'customers.edit')
  const canDeleteCustomers = !!user && hasPermission(user, 'customers.delete')
  const canManageUsers = !!user && hasPermission(user, 'users.manage')
  const canInsert = table === 'customers' ? canEditCustomers : canManageUsers
  const canEdit = table === 'customers' ? canEditCustomers : canManageUsers
  const canDelete = table === 'customers' ? canDeleteCustomers : canManageUsers

  // — müşteri sorgusu (sunucu taraflı sayfalama) —
  const customerParams = useMemo(() => {
    const p: Record<string, string> = {
      limit: String(pageSize),
      offset: String((page - 1) * pageSize),
      sort: sortKey,
      sortDir,
    }
    if (debouncedSearch) p.search = debouncedSearch
    if (custStatus !== 'all') p.status = custStatus
    if (custType !== 'all') p.customerType = custType
    if (custSegment !== 'all') p.segment = custSegment
    return p
  }, [page, pageSize, sortKey, sortDir, debouncedSearch, custStatus, custType, custSegment])

  const customerQuery = useQuery({
    queryKey: ['admin', 'db', 'customers', customerParams],
    queryFn: () => {
      const qs = new URLSearchParams(customerParams).toString()
      return apiGet<CustomerListResponse>(`/api/customers?${qs}`)
    },
    enabled: table === 'customers',
  })

  // — kullanıcı sorgusu (tam liste; istemci taraflı sayfalama) —
  // users listesi müşteri formundaki owner seçimi için de her zaman çekilir
  const userParams = useMemo(() => {
    const p: Record<string, string> = {}
    if (userRole !== 'all') p.role = userRole
    if (userStatus !== 'all') p.status = userStatus
    return p
  }, [userRole, userStatus])

  const usersQuery = useQuery({
    queryKey: ['admin', 'db', 'users', userParams],
    queryFn: () => {
      const qs = new URLSearchParams(userParams).toString()
      return apiGet<AdminUsersResponse>(`/api/admin/users${qs ? `?${qs}` : ''}`)
    },
  })
  // arama users'ta istemci tarafında uygulanır
  const allUsers = usersQuery.data?.items ?? []

  // — istemci tarafı sıralama + filtre (users) —
  const usersSorted = useMemo(() => {
    let list = [...allUsers]
    if (debouncedSearch) {
      const q = debouncedSearch.toLowerCase()
      list = list.filter((u) =>
        u.name?.toLowerCase().includes(q) ||
        u.email?.toLowerCase().includes(q) ||
        u.title?.toLowerCase().includes(q) ||
        u.employeeCode?.toLowerCase().includes(q) ||
        u.phone?.toLowerCase().includes(q),
      )
    }
    const col = USER_COLUMNS.find((c) => c.key === sortKey)
    const getVal = (u: UserListItem): string | number => {
      const v = col?.get ? col.get(u) : (u as any)[sortKey]
      if (v === null || v === undefined) return ''
      if (typeof v === 'number') return v
      if (typeof v === 'boolean') return v ? 1 : 0
      if (Array.isArray(v)) return v.length
      return String(v).toLowerCase()
    }
    list.sort((a, b) => {
      const va = getVal(a)
      const vb = getVal(b)
      if (va === vb) return 0
      const cmp = va > vb ? 1 : -1
      return sortDir === 'asc' ? cmp : -cmp
    })
    return list
  }, [allUsers, debouncedSearch, sortKey, sortDir])

  const userTotal = usersSorted.length
  const userPages = Math.max(1, Math.ceil(userTotal / pageSize))
  const userPage = Math.min(page, userPages)
  const usersPaged = useMemo(
    () => usersSorted.slice((userPage - 1) * pageSize, userPage * pageSize),
    [usersSorted, userPage, pageSize],
  )

  // — müşteri satırları —
  const customers = customerQuery.data?.items ?? []
  const customerTotal = customerQuery.data?.total ?? 0
  const customerPages = Math.max(1, Math.ceil(customerTotal / pageSize))

  const rows: any[] = table === 'customers' ? customers : usersPaged
  const total = table === 'customers' ? customerTotal : userTotal
  const pages = table === 'customers' ? customerPages : userPages
  const isLoading = table === 'customers' ? customerQuery.isLoading : usersQuery.isLoading
  const isFetching = table === 'customers' ? customerQuery.isFetching : usersQuery.isFetching

  const columns = (table === 'customers' ? CUSTOMER_COLUMNS : USER_COLUMNS).filter(
    (c) => colVis[table][c.key],
  )
  const allColumns = table === 'customers' ? CUSTOMER_COLUMNS : USER_COLUMNS

  // — invalidate helper —
  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ['admin'] })
    qc.invalidateQueries({ queryKey: ['customers'] })
    qc.invalidateQueries({ queryKey: ['users'] })
    qc.invalidateQueries({ queryKey: ['admin-overview'] })
    qc.invalidateQueries({ queryKey: ['dashboard'] })
  }

  // — mutasyonlar —
  const deleteMut = useMutation({
    mutationFn: async (t: { table: TableId; row: any }) => {
      if (t.table === 'customers') {
        return apiDelete(`/api/customers/${t.row.id}`)
      }
      return apiDelete(`/api/users/${t.row.id}`)
    },
    onSuccess: (_, t) => {
      toast.success(t.table === 'customers' ? 'Kayıt silindi' : 'Kullanıcı pasife alındı', {
        description: t.row.name,
      })
      setDeleteTarget(null)
      invalidateAll()
    },
    onError: (e: ApiError) => toast.error('Silinemedi', { description: e.message }),
  })

  // — sıralama başlığı tıklama —
  const handleSort = (col: ColumnDef) => {
    if (!col.sortable) return
    if (sortKey === col.key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortKey(col.key)
      setSortDir('asc')
    }
    setPage(1)
  }

  // — SQL önizleme —
  const currentPage = table === 'customers' ? page : userPage
  const sqlPreview = useMemo(() => {
    const lines: string[] = []
    const conds: string[] = []
    if (table === 'customers') {
      if (debouncedSearch) conds.push(`(name OR phone OR email OR taxNumber) LIKE '%${debouncedSearch}%'`)
      if (custStatus !== 'all') conds.push(`status = '${custStatus}'`)
      if (custType !== 'all') conds.push(`customerType = '${custType}'`)
      if (custSegment !== 'all') conds.push(`segment = '${custSegment}'`)
    } else {
      if (debouncedSearch) conds.push(`(name OR email OR title) LIKE '%${debouncedSearch}%'`)
      if (userRole !== 'all') conds.push(`role = '${userRole}'`)
      if (userStatus !== 'all') conds.push(`status = '${userStatus}'`)
    }
    lines.push(`SELECT * FROM ${table}`)
    if (conds.length > 0) lines.push(`  WHERE ${conds.join('\n    AND ')}`)
    lines.push(`  ORDER BY ${sortKey} ${sortDir.toUpperCase()}`)
    lines.push(`  LIMIT ${pageSize} OFFSET ${(currentPage - 1) * pageSize};`)
    return lines.join('\n')
  }, [table, debouncedSearch, custStatus, custType, custSegment, userRole, userStatus, sortKey, sortDir, pageSize, currentPage])

  const rangeStart = total === 0 ? 0 : (currentPage - 1) * pageSize + 1
  const rangeEnd = Math.min(currentPage * pageSize, total)

  const colCounts = {
    customers: customerTotal,
    users: allUsers.length,
  }

  const reload = () => {
    if (table === 'customers') customerQuery.refetch()
    else usersQuery.refetch()
  }

  // ═══ RENDER ═══

  return (
    <div className="space-y-3">
      {/* — Veritabanı başlığı + tablolar — */}
      <div className="rounded-lg border bg-card overflow-hidden">
        <div className="flex items-center justify-between gap-2 flex-wrap px-3 py-2 border-b bg-slate-50 dark:bg-slate-900/40">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-md bg-emerald-600 text-white flex items-center justify-center shrink-0">
              <Database className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="font-mono text-xs font-semibold tracking-tight">
                gnc_crm <span className="text-muted-foreground">@ sqlite:custom.db</span>
              </div>
              <div className="text-[10px] text-muted-foreground">
                Prisma ORM · {table === 'customers' ? 'Customer' : 'User'} modeli · salt-okunur olmayan görünüm
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {canInsert && (
              <Button size="sm" className="h-7 text-xs bg-emerald-600 hover:bg-emerald-700 text-white" onClick={() => setInsertOpen(true)}>
                <Plus className="w-3.5 h-3.5 mr-1" />
                Kayıt Ekle (INSERT)
              </Button>
            )}
            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={reload} disabled={isFetching}>
              <RefreshCw className={cn('w-3.5 h-3.5 mr-1', isFetching && 'animate-spin')} />
              Yenile
            </Button>
          </div>
        </div>

        {/* tablo sekmeleri */}
        <div className="flex items-stretch border-b overflow-x-auto">
          {([
            { id: 'customers' as TableId, icon: Table2, count: colCounts.customers },
            { id: 'users' as TableId, icon: ListTree, count: colCounts.users },
          ]).map((t) => {
            const active = table === t.id
            const Icon = t.icon
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTable(t.id)}
                className={cn(
                  'flex items-center gap-1.5 px-4 py-2 font-mono text-xs border-r transition-colors whitespace-nowrap',
                  active
                    ? 'bg-background font-semibold text-emerald-700 dark:text-emerald-400 border-b-2 border-b-emerald-600'
                    : 'text-muted-foreground hover:text-foreground hover:bg-muted/40 border-b-transparent',
                )}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.id}
                <Badge
                  variant="outline"
                  className={cn(
                    'ml-1 h-4 px-1 text-[9px] font-mono',
                    active
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300'
                      : 'bg-muted text-muted-foreground',
                  )}
                >
                  {t.count}
                </Badge>
              </button>
            )
          })}
          <div className="flex-1 flex items-center justify-end px-3">
            <span className="font-mono text-[10px] text-muted-foreground">
              {columns.length}/{allColumns.length} sütun görünür
            </span>
          </div>
        </div>

        {/* SQL önizleme */}
        <div className="px-3 py-2 bg-slate-900 dark:bg-slate-950 border-b overflow-x-auto">
          <pre className="font-mono text-[11px] leading-relaxed whitespace-pre">
            {sqlPreview.split('\n').map((line, i) => (
              <div key={i}>
                {line.split(/(\s(?:SELECT|FROM|WHERE|AND|ORDER BY|LIMIT|OFFSET)\s|\bSELECT\b|\bFROM\b|\bWHERE\b|\bAND\b|\bORDER BY\b|\bLIMIT\b|\bOFFSET\b)/).map((part, j) => {
                  const kw = part?.trim()
                  if (/^(SELECT|FROM|WHERE|AND|ORDER BY|LIMIT|OFFSET)$/.test(kw ?? '')) {
                    return <span key={j} className="text-amber-400 font-semibold">{part}</span>
                  }
                  return <span key={j} className="text-emerald-300/90">{part}</span>
                })}
              </div>
            ))}
          </pre>
        </div>

        {/* araç çubuğu */}
        <div className="flex items-center gap-2 flex-wrap px-3 py-2 border-b bg-muted/20">
          <div className="relative flex-1 min-w-[180px] max-w-sm">
            <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={table === 'customers' ? 'Müşteri ara (ad, telefon, e-posta...)' : 'Kullanıcı ara (ad, e-posta, pozisyon...)'}
              className="h-8 text-xs pl-7 font-mono"
            />
          </div>

          {table === 'customers' ? (
            <>
              <Select value={custStatus} onValueChange={(v) => { setCustStatus(v); setPage(1) }}>
                <SelectTrigger className="h-8 w-[130px] text-xs font-mono"><SelectValue placeholder="status" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all" className="text-xs font-mono">status: ALL</SelectItem>
                  <SelectItem value="aktif" className="text-xs font-mono">aktif</SelectItem>
                  <SelectItem value="pasif" className="text-xs font-mono">pasif</SelectItem>
                  <SelectItem value="potansiyel" className="text-xs font-mono">potansiyel</SelectItem>
                  <SelectItem value="kaybedildi" className="text-xs font-mono">kaybedildi</SelectItem>
                </SelectContent>
              </Select>
              <Select value={custType} onValueChange={(v) => { setCustType(v); setPage(1) }}>
                <SelectTrigger className="h-8 w-[170px] text-xs font-mono"><SelectValue placeholder="customerType" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all" className="text-xs font-mono">customerType: ALL</SelectItem>
                  <SelectItem value="musteri" className="text-xs font-mono">musteri</SelectItem>
                  <SelectItem value="kafe" className="text-xs font-mono">kafe</SelectItem>
                  <SelectItem value="dis_ticaret" className="text-xs font-mono">dis_ticaret</SelectItem>
                  <SelectItem value="musteri_hizmetleri" className="text-xs font-mono">musteri_hizmetleri</SelectItem>
                </SelectContent>
              </Select>
              <Select value={custSegment} onValueChange={(v) => { setCustSegment(v); setPage(1) }}>
                <SelectTrigger className="h-8 w-[150px] text-xs font-mono"><SelectValue placeholder="segment" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all" className="text-xs font-mono">segment: ALL</SelectItem>
                  <SelectItem value="standart" className="text-xs font-mono">standart</SelectItem>
                  <SelectItem value="kurumsal" className="text-xs font-mono">kurumsal</SelectItem>
                  <SelectItem value="vip" className="text-xs font-mono">vip</SelectItem>
                  <SelectItem value="potansiyel" className="text-xs font-mono">potansiyel</SelectItem>
                </SelectContent>
              </Select>
            </>
          ) : (
            <>
              <Select value={userRole} onValueChange={(v) => { setUserRole(v); setPage(1) }}>
                <SelectTrigger className="h-8 w-[150px] text-xs font-mono"><SelectValue placeholder="role" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all" className="text-xs font-mono">role: ALL</SelectItem>
                  {ALL_ROLES.map((r) => (
                    <SelectItem key={r} value={r} className="text-xs font-mono">{r}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={userStatus} onValueChange={(v) => { setUserStatus(v); setPage(1) }}>
                <SelectTrigger className="h-8 w-[140px] text-xs font-mono"><SelectValue placeholder="status" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all" className="text-xs font-mono">status: ALL</SelectItem>
                  <SelectItem value="active" className="text-xs font-mono">active</SelectItem>
                  <SelectItem value="passive" className="text-xs font-mono">passive</SelectItem>
                  <SelectItem value="invited" className="text-xs font-mono">invited</SelectItem>
                </SelectContent>
              </Select>
            </>
          )}

          {/* sütun seçici */}
          <Popover open={colPickerOpen} onOpenChange={setColPickerOpen}>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" className="h-8 text-xs">
                <Columns3 className="w-3.5 h-3.5 mr-1" />
                Sütunlar
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 p-0">
              <div className="flex items-center justify-between px-3 py-2 border-b">
                <span className="text-xs font-semibold font-mono">{table} sütunları</span>
                <div className="flex gap-1">
                  <Button
                    variant="ghost" size="sm" className="h-6 text-[10px] px-2"
                    onClick={() => setColVis((v) => ({ ...v, [table]: Object.fromEntries(allColumns.map((c) => [c.key, true])) }))}
                  >Tümü</Button>
                  <Button
                    variant="ghost" size="sm" className="h-6 text-[10px] px-2"
                    onClick={() => setColVis((v) => ({ ...v, [table]: defaultVisible(allColumns) }))}
                  >Sıfırla</Button>
                </div>
              </div>
              <div className="max-h-72 overflow-y-auto overscroll-contain">
                <div className="p-2 space-y-0.5">
                  {allColumns.map((c) => (
                    <label
                      key={c.key}
                      className="flex items-center gap-2 px-2 py-1 rounded hover:bg-muted/50 cursor-pointer"
                    >
                      <Checkbox
                        checked={colVis[table][c.key]}
                        onCheckedChange={(v) =>
                          setColVis((s) => ({ ...s, [table]: { ...s[table], [c.key]: !!v } }))
                        }
                        className="h-3.5 w-3.5"
                      />
                      <span className="font-mono text-[11px] flex-1 truncate">{c.label}</span>
                      <span className={cn('font-mono text-[9px] px-1 rounded', TYPE_TAG_COLOR[c.type])}>{TYPE_TAG[c.type]}</span>
                    </label>
                  ))}
                </div>
              </div>
            </PopoverContent>
          </Popover>
        </div>

        {/* — tablo — */}
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="bg-slate-100/80 dark:bg-slate-900/60 hover:bg-slate-100/80 dark:hover:bg-slate-900/60">
                <TableHead className="w-10 text-center font-mono text-[10px] text-muted-foreground px-2">#</TableHead>
                {columns.map((col) => (
                  <TableHead
                    key={col.key}
                    className={cn(
                      'font-mono text-[10px] whitespace-nowrap px-2 h-9',
                      col.sortable && 'cursor-pointer select-none hover:text-foreground',
                    )}
                    onClick={() => handleSort(col)}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <span className={cn('font-mono text-[9px] px-1 rounded', TYPE_TAG_COLOR[col.type])}>
                        {TYPE_TAG[col.type]}
                      </span>
                      <span className="font-semibold">{col.label}</span>
                      {col.sortable && (
                        <span className="text-muted-foreground/70">
                          {sortKey === col.key ? (
                            sortDir === 'asc' ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />
                          ) : (
                            <ChevronsUpDown className="w-3 h-3 opacity-40" />
                          )}
                        </span>
                      )}
                    </span>
                  </TableHead>
                ))}
                <TableHead className="text-right font-mono text-[10px] px-2">işlemler</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                [...Array(8)].map((_, i) => (
                  <TableRow key={i}>
                    <TableCell className="px-2 py-1.5"><Skeleton className="h-4 w-6" /></TableCell>
                    {columns.map((c) => (
                      <TableCell key={c.key} className="px-2 py-1.5"><Skeleton className="h-4 w-full max-w-24" /></TableCell>
                    ))}
                    <TableCell className="px-2 py-1.5"><Skeleton className="h-4 w-16 ml-auto" /></TableCell>
                  </TableRow>
                ))
              ) : rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={columns.length + 2} className="py-10 text-center">
                    <Database className="w-8 h-8 mx-auto mb-2 text-muted-foreground/40" />
                    <p className="text-sm text-muted-foreground font-mono">0 satır döndü</p>
                    <p className="text-[11px] text-muted-foreground/70 mt-1">
                      Filtreleri temizleyin veya yeni bir kayıt ekleyin.
                    </p>
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((row, idx) => {
                  const rowNo = (currentPage - 1) * pageSize + idx + 1
                  const isExpanded = expandedId === row.id
                  const isSelf = user?.id === row.id
                  return (
                    <Fragment key={row.id}>
                      <TableRow
                        onClick={() => setExpandedId(isExpanded ? null : row.id)}
                        className={cn(
                          'cursor-pointer font-mono',
                          idx % 2 === 1 && 'bg-slate-50/50 dark:bg-slate-900/20',
                          isExpanded && 'bg-emerald-50/60 dark:bg-emerald-950/20',
                        )}
                      >
                        <TableCell className="px-2 py-1.5 text-[10px] text-muted-foreground/60 text-center tabular-nums select-none">
                          {rowNo}
                        </TableCell>
                        {columns.map((col) => (
                          <TableCell key={col.key} className="px-2 py-1.5 max-w-[220px]">
                            {renderCell(col, row, isSelf, table)}
                          </TableCell>
                        ))}
                        <TableCell className="px-2 py-1.5">
                          <div className="flex items-center justify-end gap-0.5" onClick={(e) => e.stopPropagation()}>
                            {canEdit && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => setEditTarget({ table, row })}>
                                    <Pencil className="w-3.5 h-3.5" />
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent>Düzenle (UPDATE)</TooltipContent>
                              </Tooltip>
                            )}
                            {canDelete && !(table === 'users' && isSelf) && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button
                                    variant="ghost" size="sm"
                                    className="h-7 w-7 p-0 text-rose-600 hover:text-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                                    onClick={() => setDeleteTarget({ table, row })}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent>{table === 'customers' ? 'Sil (DELETE)' : 'Pasife al'}</TooltipContent>
                              </Tooltip>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                      {isExpanded && (
                        <TableRow className="bg-emerald-50/40 dark:bg-emerald-950/10 hover:bg-emerald-50/40 dark:hover:bg-emerald-950/10">
                          <TableCell colSpan={columns.length + 2} className="p-0">
                            <RowDetail table={table} row={row} />
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  )
                })
              )}
            </TableBody>
          </Table>
        </div>

        {/* — sayfalama — */}
        <div className="flex items-center justify-between gap-2 flex-wrap px-3 py-2 border-t bg-slate-50/80 dark:bg-slate-900/40">
          <div className="font-mono text-[11px] text-muted-foreground">
            <span className="font-semibold text-foreground">{rangeStart}–{rangeEnd}</span>
            <span className="mx-1">/</span>
            <span>{total}</span> kayıt · <span className="font-semibold text-foreground">{table === 'customers' ? page : userPage}</span>/{pages} sayfa
          </div>
          <div className="flex items-center gap-1.5">
            <Select
              value={String(pageSize)}
              onValueChange={(v) => { setPageSize(Number(v)); setPage(1) }}
            >
              <SelectTrigger className="h-7 w-[90px] text-[11px] font-mono">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[10, 25, 50, 100].map((n) => (
                  <SelectItem key={n} value={String(n)} className="text-[11px] font-mono">{n} / sayfa</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="outline" size="sm" className="h-7 text-xs"
              disabled={(table === 'customers' ? page : userPage) <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Önceki
            </Button>
            <Button
              variant="outline" size="sm" className="h-7 text-xs"
              disabled={(table === 'customers' ? page : userPage) >= pages}
              onClick={() => setPage((p) => Math.min(pages, p + 1))}
            >
              Sonraki
            </Button>
          </div>
        </div>
      </div>

      {/* — Diyaloglar — */}
      {table === 'customers' ? (
        <CustomerFormDialog
          open={!!editTarget || insertOpen}
          mode={editTarget ? 'edit' : 'insert'}
          customer={editTarget?.row ?? null}
          users={allUsers}
          onClose={() => { setEditTarget(null); setInsertOpen(false) }}
          onSaved={invalidateAll}
        />
      ) : (
        <UserFormDialog
          open={!!editTarget || insertOpen}
          mode={editTarget ? 'edit' : 'insert'}
          user={editTarget?.row ?? null}
          users={allUsers}
          actor={user}
          onClose={() => { setEditTarget(null); setInsertOpen(false) }}
          onSaved={invalidateAll}
        />
      )}

      <ConfirmDeleteDialog
        target={deleteTarget}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => deleteTarget && deleteMut.mutate(deleteTarget)}
        pending={deleteMut.isPending}
      />
    </div>
  )
}

// ─── Hücre render (tabloya özel değerler) ────────────────────────

function renderCell(col: ColumnDef, row: any, isSelf: boolean, table: TableId): ReactNode {
  const value = col.get ? col.get(row) : row[col.key]

  // özel render'lar
  if (col.key === 'customerType' && value) {
    return <Badge variant="outline" className="text-[9px] px-1.5 h-4 font-mono bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-950/40 dark:text-violet-300 dark:border-violet-900/60">{CUSTOMER_TYPE_LABEL[String(value)] ?? String(value)}</Badge>
  }
  if (col.key === 'status' && value) {
    const cls = table === 'users'
      ? USER_STATUS_COLOR[String(value)] ?? ''
      : CUSTOMER_STATUS_COLOR[String(value)] ?? ''
    return <Badge variant="outline" className={cn('text-[9px] px-1.5 h-4 font-mono', cls)}>{String(value)}</Badge>
  }
  if (col.key === 'segment' && value) {
    return <Badge variant="outline" className={cn('text-[9px] px-1.5 h-4 font-mono', SEGMENT_COLOR[String(value)] ?? '')}>{String(value)}</Badge>
  }
  if (col.key === 'role' && value) {
    return (
      <Badge variant="outline" className={cn('text-[9px] px-1.5 h-4 font-mono', ROLE_COLOR[String(value)] ?? '')}>
        {ROLE_LABELS[value as Role] ?? String(value)}
      </Badge>
    )
  }
  if (col.key === 'permissions' && Array.isArray(value)) {
    return <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300">{value.length} yetki</span>
  }
  if (col.key === 'name') {
    return (
      <span className="font-semibold text-[12px] text-emerald-800 dark:text-emerald-300 inline-flex items-center gap-1">
        {String(value)}
        {isSelf && <span className="text-[9px] font-normal text-emerald-600">(siz)</span>}
      </span>
    )
  }
  return <DbValue value={value} type={col.type} />
}

// ─── Satır detayı (genişletilmiş görünüm) ────────────────────────

function RowDetail({ table, row }: { table: TableId; row: any }) {
  const allCols = table === 'customers' ? CUSTOMER_COLUMNS : USER_COLUMNS
  return (
    <div className="p-4">
      <div className="flex items-center gap-1.5 mb-3">
        <ChevronsUpDown className="w-3.5 h-3.5 text-emerald-600 rotate-90" />
        <span className="text-[11px] font-mono font-semibold text-emerald-700 dark:text-emerald-400">
          Kayıt detayı — {table}.{row.id}
        </span>
        <Button
          variant="ghost" size="sm" className="h-6 px-1.5 text-[10px] ml-1"
          onClick={() => copyText(row.id)}
        >
          <Copy className="w-3 h-3 mr-1" /> id kopyala
        </Button>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-1.5">
        {allCols.map((col) => {
          const value = col.get ? col.get(row) : row[col.key]
          return (
            <div key={col.key} className="flex items-baseline gap-2 text-[11px] border-b border-dashed border-border/60 pb-1">
              <span className="font-mono text-amber-700 dark:text-amber-400/80 shrink-0">{col.label}</span>
              <span className="flex-1 min-w-0">{renderCell(col, row, false, table)}</span>
            </div>
          )
        })}
      </div>

      {/* kullanıcı tablosu: yetki listesi */}
      {table === 'users' && Array.isArray(row.permissions) && row.permissions.length > 0 && (
        <div className="mt-4 rounded-lg border bg-card p-3">
          <div className="flex items-center gap-1.5 mb-2">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
            <span className="text-[11px] font-semibold font-mono">permissions[] — {row.permissions.length} yetki</span>
          </div>
          <div className="flex flex-wrap gap-1">
            {row.permissions.map((p: string) => {
              const meta = ALL_PERMISSIONS.find((x) => x.key === p)
              return (
                <Badge key={p} variant="outline" className="text-[9px] px-1.5 h-4 font-mono font-normal bg-background">
                  {meta?.label ?? p}
                </Badge>
              )
            })}
          </div>
          {row.subordinates && row.subordinates.length > 0 && (
            <>
              <Separator className="my-3" />
              <div className="text-[11px] font-mono font-semibold mb-1.5">subordinates[] — {row.subordinates.length} ast</div>
              <div className="flex flex-wrap gap-1">
                {row.subordinates.map((s: { id: string; name: string; role: string }) => (
                  <Badge key={s.id} variant="outline" className={cn('text-[9px] px-1.5 h-4 font-mono', ROLE_COLOR[s.role] ?? '')}>
                    {s.name} · {ROLE_LABELS[s.role as Role] ?? s.role}
                  </Badge>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* müşteri tablosu: ilişkisel sayaçlar */}
      {table === 'customers' && row._count && (
        <div className="mt-4 flex flex-wrap gap-2">
          {[
            ['contacts', row._count.contacts],
            ['activities', row._count.activities],
            ['deals', row._count.deals],
            ['tasks', row._count.tasks],
            ['notes', row._count.notes],
          ].map(([k, v]) => (
            <div key={String(k)} className="rounded border bg-muted/30 px-2.5 py-1.5">
              <div className="font-mono text-[9px] text-muted-foreground">{String(k)}</div>
              <div className="font-mono text-sm font-bold tabular-nums">{String(v ?? 0)}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ─── Müşteri formu (INSERT / UPDATE) ─────────────────────────────

function CustomerFormDialog({
  open, mode, customer, users, onClose, onSaved,
}: {
  open: boolean
  mode: 'insert' | 'edit'
  customer: Customer | null
  users: UserListItem[]
  onClose: () => void
  onSaved: () => void
}) {
  const [form, setForm] = useState(() => emptyCustomerForm())

  useEffect(() => {
    if (open) {
      setForm(customer ? {
        name: customer.name ?? '',
        sector: customer.sector ?? '',
        segment: customer.segment ?? 'standart',
        customerType: customer.customerType ?? 'musteri',
        status: customer.status ?? 'aktif',
        source: customer.source ?? 'manuel',
        ownerId: customer.ownerId ?? 'none',
        phone: customer.phone ?? '',
        email: customer.email ?? '',
        web: customer.web ?? '',
        taxNumber: customer.taxNumber ?? '',
        country: customer.country ?? 'TR',
        city: customer.city ?? '',
        district: customer.district ?? '',
        address: customer.address ?? '',
        annualRevenue: customer.annualRevenue != null ? String(customer.annualRevenue) : '',
        employeeCount: customer.employeeCount != null ? String(customer.employeeCount) : '',
        kvkkConsent: !!customer.kvkkConsent,
        tags: (customer.tags ?? []).join(', '),
      } : emptyCustomerForm())
    }
  }, [open, customer])

  const mut = useMutation({
    mutationFn: async (f: ReturnType<typeof emptyCustomerForm>) => {
      const payload: Record<string, unknown> = {
        name: f.name.trim(),
        sector: f.sector.trim() || null,
        segment: f.segment,
        customerType: f.customerType,
        status: f.status,
        source: f.source,
        ownerId: f.ownerId === 'none' ? null : f.ownerId,
        phone: f.phone.trim() || null,
        email: f.email.trim() || null,
        web: f.web.trim() || null,
        taxNumber: f.taxNumber.trim() || null,
        country: f.country.trim() || 'TR',
        city: f.city.trim() || null,
        district: f.district.trim() || null,
        address: f.address.trim() || null,
        annualRevenue: f.annualRevenue ? Number(f.annualRevenue) : null,
        employeeCount: f.employeeCount ? Number(f.employeeCount) : null,
        kvkkConsent: f.kvkkConsent,
        tags: f.tags.split(',').map((t) => t.trim()).filter(Boolean),
      }
      if (mode === 'edit' && customer) {
        return apiPatch<Customer>(`/api/customers/${customer.id}`, payload)
      }
      return apiPost<Customer>('/api/customers', payload)
    },
    onSuccess: (saved) => {
      toast.success(mode === 'edit' ? 'Kayıt güncellendi' : 'Yeni müşteri eklendi', {
        description: saved.name,
      })
      onSaved()
      onClose()
    },
    onError: (e: ApiError) => toast.error('Kaydedilemedi', { description: e.message }),
  })

  const set = (k: string, v: unknown) => setForm((f) => ({ ...f, [k]: v }))

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Database className="w-4 h-4 text-emerald-600" />
            {mode === 'edit' ? `UPDATE customers — ${customer?.name ?? ''}` : 'INSERT INTO customers'}
          </DialogTitle>
          <DialogDescription className="font-mono text-[11px]">
            {mode === 'edit' ? `SET ... WHERE id = '${customer?.id ?? ''}'` : 'VALUES (...)'}
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="name *" className="sm:col-span-2">
            <Input value={form.name} onChange={(e) => set('name', e.target.value)} className="h-8 text-sm font-mono" placeholder="Firma / kişi adı" />
          </Field>
          <Field label="customerType">
            <Select value={form.customerType} onValueChange={(v) => set('customerType', v)}>
              <SelectTrigger className="h-8 text-sm font-mono"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="musteri" className="font-mono text-xs">musteri</SelectItem>
                <SelectItem value="kafe" className="font-mono text-xs">kafe</SelectItem>
                <SelectItem value="dis_ticaret" className="font-mono text-xs">dis_ticaret</SelectItem>
                <SelectItem value="musteri_hizmetleri" className="font-mono text-xs">musteri_hizmetleri</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field label="status">
            <Select value={form.status} onValueChange={(v) => set('status', v)}>
              <SelectTrigger className="h-8 text-sm font-mono"><SelectValue /></SelectTrigger>
              <SelectContent>
                {['aktif', 'pasif', 'potansiyel', 'kaybedildi'].map((s) => (
                  <SelectItem key={s} value={s} className="font-mono text-xs">{s}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="segment">
            <Select value={form.segment} onValueChange={(v) => set('segment', v)}>
              <SelectTrigger className="h-8 text-sm font-mono"><SelectValue /></SelectTrigger>
              <SelectContent>
                {['standart', 'kurumsal', 'vip', 'potansiyel'].map((s) => (
                  <SelectItem key={s} value={s} className="font-mono text-xs">{s}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="sector">
            <Input value={form.sector} onChange={(e) => set('sector', e.target.value)} className="h-8 text-sm font-mono" placeholder="Gıda, Tekstil..." />
          </Field>
          <Field label="ownerId → users.name">
            <Select value={form.ownerId} onValueChange={(v) => set('ownerId', v)}>
              <SelectTrigger className="h-8 text-sm font-mono"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none" className="text-xs">— NULL (sahipsiz) —</SelectItem>
                {users.map((u) => (
                  <SelectItem key={u.id} value={u.id} className="text-xs">{u.name} ({ROLE_LABELS[u.role]})</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="source">
            <Select value={form.source} onValueChange={(v) => set('source', v)}>
              <SelectTrigger className="h-8 text-sm font-mono"><SelectValue /></SelectTrigger>
              <SelectContent>
                {['manuel', 'google_maps', 'referral', 'website', 'event'].map((s) => (
                  <SelectItem key={s} value={s} className="font-mono text-xs">{s}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="phone">
            <Input value={form.phone} onChange={(e) => set('phone', e.target.value)} className="h-8 text-sm font-mono" placeholder="0532..." />
          </Field>
          <Field label="email">
            <Input value={form.email} onChange={(e) => set('email', e.target.value)} className="h-8 text-sm font-mono" placeholder="info@firma.com" />
          </Field>
          <Field label="web">
            <Input value={form.web} onChange={(e) => set('web', e.target.value)} className="h-8 text-sm font-mono" placeholder="https://..." />
          </Field>
          <Field label="taxNumber">
            <Input value={form.taxNumber} onChange={(e) => set('taxNumber', e.target.value)} className="h-8 text-sm font-mono" />
          </Field>
          <Field label="country">
            <Input value={form.country} onChange={(e) => set('country', e.target.value)} className="h-8 text-sm font-mono" />
          </Field>
          <Field label="city">
            <Input value={form.city} onChange={(e) => set('city', e.target.value)} className="h-8 text-sm font-mono" />
          </Field>
          <Field label="district">
            <Input value={form.district} onChange={(e) => set('district', e.target.value)} className="h-8 text-sm font-mono" />
          </Field>
          <Field label="annualRevenue">
            <Input value={form.annualRevenue} onChange={(e) => set('annualRevenue', e.target.value.replace(/[^\d.]/g, ''))} className="h-8 text-sm font-mono" placeholder="0" />
          </Field>
          <Field label="employeeCount">
            <Input value={form.employeeCount} onChange={(e) => set('employeeCount', e.target.value.replace(/\D/g, ''))} className="h-8 text-sm font-mono" placeholder="0" />
          </Field>
          <Field label="tags (virgülle ayır)" className="sm:col-span-2">
            <Input value={form.tags} onChange={(e) => set('tags', e.target.value)} className="h-8 text-sm font-mono" placeholder="VIP, Sabit müşteri" />
          </Field>
          <Field label="address" className="sm:col-span-2">
            <Input value={form.address} onChange={(e) => set('address', e.target.value)} className="h-8 text-sm font-mono" placeholder="Cadde, no, ilçe" />
          </Field>
          <label className="flex items-center gap-2 sm:col-span-2 text-sm cursor-pointer">
            <Checkbox checked={form.kvkkConsent} onCheckedChange={(v) => set('kvkkConsent', !!v)} />
            kvkkConsent — KVKK aydınlatma metni onayı
          </label>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={mut.isPending}>İptal</Button>
          <Button
            className="bg-emerald-600 hover:bg-emerald-700 text-white"
            disabled={mut.isPending || !form.name.trim()}
            onClick={() => mut.mutate(form)}
          >
            {mut.isPending ? <RefreshCw className="w-4 h-4 mr-1.5 animate-spin" /> : <Check className="w-4 h-4 mr-1.5" />}
            {mode === 'edit' ? 'Güncelle' : 'Kaydet'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function emptyCustomerForm() {
  return {
    name: '', sector: '', segment: 'standart', customerType: 'musteri', status: 'aktif',
    source: 'manuel', ownerId: 'none', phone: '', email: '', web: '', taxNumber: '',
    country: 'TR', city: '', district: '', address: '', annualRevenue: '', employeeCount: '',
    kvkkConsent: false, tags: '',
  }
}

// ─── Kullanıcı formu (INSERT / UPDATE + rol + yetki + şifre) ────

function UserFormDialog({
  open, mode, user: target, users, actor, onClose, onSaved,
}: {
  open: boolean
  mode: 'insert' | 'edit'
  user: UserListItem | null
  users: UserListItem[]
  actor: ReturnType<typeof useAppStore.getState>['user']
  onClose: () => void
  onSaved: () => void
}) {
  const [form, setForm] = useState(() => emptyUserForm())
  const [roleChanged, setRoleChanged] = useState(false)
  const [newPassword, setNewPassword] = useState('')
  const isSelf = actor?.id === target?.id

  useEffect(() => {
    if (open) {
      setRoleChanged(false)
      setNewPassword('')
      setForm(target ? {
        name: target.name ?? '',
        email: target.email ?? '',
        title: target.title ?? '',
        phone: target.phone ?? '',
        role: target.role ?? 'rep',
        status: (target.status as string) ?? 'active',
        managerId: target.managerId ?? 'none',
        // Eski/kaldırılmış anahtarlar kaydetmeyi 400'e düşürmesin; tekilleştir
        permissions: Array.from(new Set((target.permissions ?? []) as PermissionKey[])).filter((p) =>
          ALL_PERMISSIONS.some((x) => x.key === p),
        ),
      } : emptyUserForm())
    }
  }, [open, target])

  // actor'ın verebileceği yetkiler (API kısıtıyla birebir aynı)
  const actorPerms = useMemo<Set<PermissionKey>>(() => {
    if (!actor) return new Set()
    if (actor.role === 'superadmin') {
      return new Set(ALL_PERMISSIONS.map((p) => p.key))
    }
    return new Set(actor.permissions ?? [])
  }, [actor])

  const set = (k: string, v: unknown) => setForm((f) => ({ ...f, [k]: v }))

  const handleRoleChange = (role: string) => {
    setForm((f) => ({ ...f, role }))
    // Rol değişince yetkiler rol varsayılanına döner (assign-role davranışı),
    // actor'ın sahip olduğuyla sınırlı (API kısıtı)
    const base = (ROLE_PERMISSIONS[role as Role] ?? []).filter((p) => actorPerms.has(p as PermissionKey))
    setForm((f) => ({ ...f, role, permissions: base as PermissionKey[] }))
    if (target && role !== target.role) setRoleChanged(true)
    if (!target) setRoleChanged(false)
  }

  const togglePerm = (key: PermissionKey) => {
    setForm((f) => ({
      ...f,
      permissions: f.permissions.includes(key)
        ? f.permissions.filter((p) => p !== key)
        : [...f.permissions, key],
    }))
  }

  // Program admini (veya yetkili aktör) için toplu seçim
  const selectablePerms = useMemo<PermissionKey[]>(
    () => ALL_PERMISSIONS.filter((p) => actorPerms.has(p.key)).map((p) => p.key),
    [actorPerms],
  )

  const permGroups = useMemo(() => {
    const map = new Map<string, { key: PermissionKey; label: string }[]>()
    for (const p of ALL_PERMISSIONS) {
      if (!map.has(p.group)) map.set(p.group, [])
      map.get(p.group)!.push({ key: p.key, label: p.label })
    }
    return [...map.entries()]
  }, [])

  const saveMut = useMutation({
    mutationFn: async (f: ReturnType<typeof emptyUserForm>) => {
      const payload: Record<string, unknown> = {
        name: f.name.trim(),
        email: f.email.trim(),
        title: f.title.trim() || null,
        phone: f.phone.trim() || null,
        role: f.role,
        status: f.status,
        managerId: f.managerId === 'none' ? null : f.managerId,
        permissions: f.permissions,
      }
      let saved: UserListItem
      if (mode === 'edit' && target) {
        saved = await apiPatch<UserListItem>(`/api/users/${target.id}`, payload)
      } else {
        saved = await apiPost<UserListItem>('/api/users', payload)
      }
      // başlangıç şifresi / şifre sıfırlama (opsiyonel)
      if (newPassword.trim().length >= 4) {
        await apiPost('/api/users/password-reset', {
          userId: saved.id ?? target?.id,
          newPassword: newPassword.trim(),
        })
      }
      return saved
    },
    onSuccess: (saved) => {
      toast.success(mode === 'edit' ? 'Kullanıcı güncellendi' : 'Kullanıcı eklendi', {
        description: saved.name,
      })
      onSaved()
      onClose()
    },
    onError: (e: ApiError) => toast.error('Kaydedilemedi', { description: e.message }),
  })

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Database className="w-4 h-4 text-emerald-600" />
            {mode === 'edit' ? `UPDATE users — ${target?.name ?? ''}` : 'INSERT INTO users'}
          </DialogTitle>
          <DialogDescription className="font-mono text-[11px]">
            {mode === 'edit' ? `SET ... WHERE id = '${target?.id ?? ''}'` : 'VALUES (...)'}
          </DialogDescription>
        </DialogHeader>

        {isSelf && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-900/60 p-2.5 text-xs text-amber-700 dark:text-amber-300 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            Bu sizin hesabınız. Rolünüzü veya durumunuzu buradan değiştirmeniz önerilmez.
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="name *">
            <Input value={form.name} onChange={(e) => set('name', e.target.value)} className="h-8 text-sm font-mono" />
          </Field>
          <Field label="email *">
            <Input value={form.email} onChange={(e) => set('email', e.target.value)} className="h-8 text-sm font-mono" placeholder="ad@firma.com" />
          </Field>
          <Field label="role">
            <Select value={form.role} onValueChange={handleRoleChange} disabled={isSelf}>
              <SelectTrigger className="h-8 text-sm font-mono"><SelectValue /></SelectTrigger>
              <SelectContent>
                {ALL_ROLES.map((r) => (
                  <SelectItem key={r} value={r} className="font-mono text-xs">
                    {r} — {ROLE_LABELS[r]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="status">
            <Select value={form.status} onValueChange={(v) => set('status', v)} disabled={isSelf}>
              <SelectTrigger className="h-8 text-sm font-mono"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="active" className="font-mono text-xs">active — aktif</SelectItem>
                <SelectItem value="passive" className="font-mono text-xs">passive — pasif</SelectItem>
                <SelectItem value="invited" className="font-mono text-xs">invited — davetli</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field label="title">
            <Input value={form.title} onChange={(e) => set('title', e.target.value)} className="h-8 text-sm font-mono" placeholder="Satış Temsilcisi" />
          </Field>
          <Field label="phone">
            <Input value={form.phone} onChange={(e) => set('phone', e.target.value)} className="h-8 text-sm font-mono" />
          </Field>
          <Field label="managerId → users.name" className="sm:col-span-2">
            <Select value={form.managerId} onValueChange={(v) => set('managerId', v)}>
              <SelectTrigger className="h-8 text-sm font-mono"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none" className="text-xs">— NULL (yöneticisi yok) —</SelectItem>
                {users.filter((u) => u.id !== target?.id).map((u) => (
                  <SelectItem key={u.id} value={u.id} className="text-xs">{u.name} ({ROLE_LABELS[u.role]})</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>

        {/* yetki matrisi */}
        <div className="rounded-lg border">
          <div className="flex items-center justify-between gap-2 px-3 py-2 border-b bg-muted/30 flex-wrap">
            <div className="flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
              <span className="text-xs font-mono font-semibold">permissions[] — {form.permissions.length} seçili</span>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {roleChanged && (
                <span className="text-[10px] text-amber-600 font-mono">rol değişti → yetkiler sıfırlandı</span>
              )}
              <button
                type="button"
                onClick={() => setForm((f) => ({ ...f, permissions: [...selectablePerms] }))}
                className="rounded-md border border-emerald-200 px-2 py-0.5 text-[10px] font-medium text-emerald-700 hover:bg-emerald-50 dark:border-emerald-900/60 dark:text-emerald-300 dark:hover:bg-emerald-950/30"
              >
                Tümünü seç
              </button>
              <button
                type="button"
                onClick={() => setForm((f) => ({ ...f, permissions: [] }))}
                className="rounded-md border px-2 py-0.5 text-[10px] font-medium text-muted-foreground hover:bg-muted"
              >
                Temizle
              </button>
            </div>
          </div>
          <div className="max-h-64 overflow-y-auto overscroll-contain">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 p-3">
              {permGroups.map(([group, perms]) => (
                <div key={group} className="mb-1">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-400 mb-1">{group}</div>
                  <div className="space-y-0.5">
                    {perms.map((p) => {
                      const can = actorPerms.has(p.key)
                      return (
                        <label
                          key={p.key}
                          className={cn(
                            'flex items-center gap-2 text-[11px] rounded px-1.5 py-0.5',
                            can ? 'cursor-pointer hover:bg-muted/50' : 'opacity-50 cursor-not-allowed',
                          )}
                        >
                          <Checkbox
                            checked={form.permissions.includes(p.key)}
                            disabled={!can}
                            onCheckedChange={() => togglePerm(p.key)}
                            className="h-3.5 w-3.5 shrink-0"
                          />
                          <span className="truncate">{p.label}</span>
                          {!can && <Lock className="w-2.5 h-2.5 shrink-0 text-muted-foreground" />}
                        </label>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="px-3 py-2 border-t text-[10px] text-muted-foreground font-mono">
            Program Admini tüm yetkileri verebilir. Kilitli görünenler yalnızca sizin yetki setinizde olmadığı için kapalıdır.
          </div>
        </div>

        {/* şifre */}
        <div className="rounded-lg border border-dashed p-3">
          <div className="flex items-center gap-1.5 mb-1.5">
            <KeyRound className="w-3.5 h-3.5 text-amber-600" />
            <span className="text-xs font-semibold">
              {mode === 'edit' ? 'Şifre sıfırla (opsiyonel)' : 'Başlangıç şifresi (opsiyonel)'}
            </span>
          </div>
          <Input
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className="h-8 text-sm font-mono"
            placeholder="En az 4 karakter — boş bırakılırsa değişmez"
          />
          {mode === 'edit' && newPassword.trim().length > 0 && (
            <p className="text-[10px] text-muted-foreground mt-1.5">
              Şifre değişirse kullanıcının tüm açık oturumları kapatılır.
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saveMut.isPending}>İptal</Button>
          <Button
            className="bg-emerald-600 hover:bg-emerald-700 text-white"
            disabled={saveMut.isPending || !form.name.trim() || !form.email.trim() || (newPassword.length > 0 && newPassword.length < 4)}
            onClick={() => saveMut.mutate(form)}
          >
            {saveMut.isPending ? <RefreshCw className="w-4 h-4 mr-1.5 animate-spin" /> : <Check className="w-4 h-4 mr-1.5" />}
            {mode === 'edit' ? 'Güncelle' : 'Kaydet'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function emptyUserForm() {
  return {
    name: '', email: '', title: '', phone: '', role: 'rep',
    status: 'active', managerId: 'none', permissions: [] as PermissionKey[],
  }
}

// ─── Silme onayı ─────────────────────────────────────────────────

function ConfirmDeleteDialog({
  target, onCancel, onConfirm, pending,
}: {
  target: { table: TableId; row: any } | null
  onCancel: () => void
  onConfirm: () => void
  pending: boolean
}) {
  const isCustomer = target?.table === 'customers'
  return (
    <Dialog open={!!target} onOpenChange={(v) => !v && onCancel()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Trash2 className="w-4 h-4 text-rose-600" />
            {isCustomer ? 'DELETE FROM customers' : "UPDATE users SET status='passive'"}
          </DialogTitle>
          <DialogDescription>
            {isCustomer
              ? 'Bu işlem geri alınamaz. Müşteriye bağlı kişiler, aktiviteler, fırsatlar ve dosyalar da silinir.'
              : 'Kullanıcı kalıcı olarak silinmez; pasif duruma alınır ve giriş yapamaz.'}
          </DialogDescription>
        </DialogHeader>
        {target && (
          <div className="rounded-lg border bg-muted/30 p-3 font-mono text-xs">
            <div><span className="text-muted-foreground">id:</span> {target.row.id}</div>
            <div><span className="text-muted-foreground">name:</span> {target.row.name}</div>
            {!isCustomer && <div><span className="text-muted-foreground">email:</span> {target.row.email}</div>}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onCancel} disabled={pending}>Vazgeç</Button>
          <Button variant="destructive" onClick={onConfirm} disabled={pending}>
            {pending ? <RefreshCw className="w-4 h-4 mr-1.5 animate-spin" /> : <X className="w-4 h-4 mr-1.5" />}
            {isCustomer ? 'Kalıcı olarak sil' : 'Pasife al'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ─── Form alanı ──────────────────────────────────────────────────

function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('space-y-1', className)}>
      <Label className="font-mono text-[11px] text-muted-foreground">{label}</Label>
      {children}
    </div>
  )
}
