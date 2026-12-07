'use client'

import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { apiGet, apiPost, apiPatch, apiDelete } from '@/lib/api-client'
import { useAppStore } from '@/store/app-store'
import { hasPermission } from '@/lib/rbac'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '@/components/ui/dialog'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { formatDateTime } from '@/lib/format'
import {
  Plus, LifeBuoy, AlarmClock, CheckCheck, Search, Send, Ticket as TicketIcon, Lock,
  Trash2, MoreVertical, Database, Loader2, X,
} from 'lucide-react'

interface TicketItem {
  id: string
  code: string
  subject: string
  description: string | null
  category: string | null
  priority: string
  status: string
  customer: { id: string; name: string } | null
  assignee: { id: string; name: string } | null
  updatedAt: string
  _count?: { comments: number }
}

interface TicketDetail extends TicketItem {
  comments: { id: string; authorName: string; body: string; internal: boolean; createdAt: string }[]
}

// Müşteri seçici için hafif kayıt (GET /api/customers items'ından)
interface CustomerLite {
  id: string
  name: string
  phone: string | null
}

const PRIORITY_META: Record<string, { label: string; cls: string }> = {
  low: { label: 'Düşük', cls: 'bg-slate-200 text-slate-600' },
  normal: { label: 'Normal', cls: 'bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-400' },
  high: { label: 'Yüksek', cls: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400' },
  urgent: { label: 'Acil', cls: 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-400' },
}

const STATUS_META: Record<string, { label: string; cls: string }> = {
  open: { label: 'Açık', cls: 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-400' },
  in_progress: { label: 'İşleniyor', cls: 'bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-400' },
  waiting: { label: 'Beklemede', cls: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400' },
  resolved: { label: 'Çözüldü', cls: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400' },
  closed: { label: 'Kapandı', cls: 'bg-slate-200 text-slate-600' },
}

const CATEGORIES = ['teknik', 'fatura', 'satis', 'diger']

// ============================================================
// Müşteri arama + seçim — küçük arama+seçim bileşeni. Randevu
// modülündeki CustomerAutocomplete provider-bağımlıdır (kendi
// uç noktasını sorgular); burada CRM kayıt defterini
// GET /api/customers?search= üzerinden sorgulayan hafif bir
// versiyon kullanılır.
// ============================================================
function TicketCustomerSelect({
  value,
  onSelect,
  options,
  fetching,
  search,
  onSearchChange,
}: {
  value: CustomerLite | null
  onSelect: (c: CustomerLite | null) => void
  options: CustomerLite[]
  fetching: boolean
  search: string
  onSearchChange: (v: string) => void
}) {
  const [open, setOpen] = useState(false)

  return (
    <div className="space-y-1.5 relative">
      <Label className="text-xs">İlgili Müşteri</Label>
      {value ? (
        <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/30 px-2.5 py-2">
          <span className="text-sm truncate">{value.name}</span>
          <button
            type="button"
            onClick={() => onSelect(null)}
            className="p-1 rounded hover:bg-accent shrink-0"
            title="Seçimi temizle"
          >
            <X className="w-3.5 h-3.5 text-muted-foreground" />
          </button>
        </div>
      ) : (
        <div className="relative">
          <Input
            value={search}
            onChange={(e) => { onSearchChange(e.target.value); setOpen(true) }}
            onFocus={() => setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 180)}
            placeholder="Müşteri ara (isim / telefon)…"
            className="h-9"
            autoComplete="off"
          />
          {fetching && <Loader2 className="w-3.5 h-3.5 animate-spin absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />}
          {open && options.length > 0 && (
            <div className="absolute z-50 top-full left-0 right-0 mt-1 rounded-lg border bg-popover shadow-lg overflow-hidden max-h-56 overflow-y-auto">
              {options.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => { onSelect(c); onSearchChange(''); setOpen(false) }}
                  className="w-full px-2.5 py-2 hover:bg-accent text-left transition-colors"
                >
                  <div className="text-sm truncate">{c.name}</div>
                  {c.phone && <div className="text-[10px] text-muted-foreground tabular-nums">{c.phone}</div>}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export function SupportTicketsView() {
  const qc = useQueryClient()
  const user = useAppStore((s) => s.user)
  // tickets.manage → öncelik/atama/silme/örnek veri; yalnız tickets.view → durum + yorum
  const canManage = hasPermission(user, 'tickets.manage')
  // Müşteri seçici yalnızca CRM müşteri listesini okuyabilen rollerde gösterilir
  // (GET /api/customers: superadmin | depo_sorumlusu | customers.view.own | customers.view.all)
  const canPickCustomer =
    !!user &&
    (user.role === 'superadmin' ||
      user.role === 'depo_sorumlusu' ||
      hasPermission(user, 'customers.view.own') ||
      hasPermission(user, 'customers.view.all'))

  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [mineOnly, setMineOnly] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [detailFor, setDetailFor] = useState<string | null>(null)
  const [deleteFor, setDeleteFor] = useState<TicketItem | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const [form, setForm] = useState({ subject: '', description: '', category: 'teknik', priority: 'normal', customerId: '', assigneeId: '' })
  const [pickedCustomer, setPickedCustomer] = useState<CustomerLite | null>(null)
  const [comment, setComment] = useState('')
  const [internal, setInternal] = useState(false)

  // Müşteri arama (debounce) — create + detail diyaloğunda ortak sorgu
  const [customerSearch, setCustomerSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(customerSearch.trim()), 250)
    return () => clearTimeout(t)
  }, [customerSearch])

  const { data, isLoading } = useQuery({
    queryKey: ['tickets', search, statusFilter, mineOnly],
    queryFn: () =>
      apiGet<{
        items: TicketItem[]
        summary: { openCount: number; urgentCount: number; resolvedThisWeek: number }
      }>(`/api/tickets?q=${encodeURIComponent(search)}&status=${statusFilter}&mine=${mineOnly ? '1' : ''}`),
  })

  const { data: detail } = useQuery({
    queryKey: ['ticket-detail', detailFor],
    queryFn: () => apiGet<TicketDetail>(`/api/tickets/${detailFor}`),
    enabled: !!detailFor,
  })

  // Atanan (assignee) seçenekleri — GET /api/users tüm oturum sahiplerine açıktır;
  // users.manage yoksa sunucu yalnızca kendisi + astlarını döner.
  const { data: usersData } = useQuery({
    queryKey: ['users', 'active'],
    queryFn: () => apiGet<{ items: { id: string; name: string }[] }>('/api/users?status=active'),
    staleTime: 60_000,
  })
  const activeUsers = usersData?.items ?? []

  const { data: customersData, isFetching: customersFetching } = useQuery({
    queryKey: ['customers', 'picker', debouncedSearch],
    queryFn: () =>
      apiGet<{ items: CustomerLite[] }>(`/api/customers?limit=50&search=${encodeURIComponent(debouncedSearch)}`),
    enabled: canPickCustomer && (createOpen || !!detailFor),
    staleTime: 30_000,
  })
  const customerOptions = (customersData?.items ?? []).slice(0, 50)

  const tickets = data?.items ?? []
  const summary = data?.summary

  async function createTicket() {
    if (!form.subject.trim()) return toast.error('Konu zorunludur')
    setBusy('create')
    try {
      await apiPost('/api/tickets', {
        ...form,
        customerId: form.customerId || null,
        assigneeId: form.assigneeId || null,
      })
      toast.success('Talep oluşturuldu')
      setCreateOpen(false)
      setForm({ subject: '', description: '', category: 'teknik', priority: 'normal', customerId: '', assigneeId: '' })
      setPickedCustomer(null)
      qc.invalidateQueries({ queryKey: ['tickets'] })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Oluşturulamadı')
    } finally {
      setBusy(null)
    }
  }

  async function setStatus(t: TicketItem, status: string) {
    setBusy(t.id)
    try {
      await apiPatch(`/api/tickets/${t.id}`, { status })
      toast.success('Durum güncellendi')
      qc.invalidateQueries({ queryKey: ['tickets'] })
      qc.invalidateQueries({ queryKey: ['ticket-detail'] })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Güncellenemedi')
    } finally {
      setBusy(null)
    }
  }

  async function setPriority(t: TicketItem, priority: string) {
    setBusy(t.id)
    try {
      await apiPatch(`/api/tickets/${t.id}`, { priority })
      qc.invalidateQueries({ queryKey: ['tickets'] })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Güncellenemedi')
    } finally {
      setBusy(null)
    }
  }

  // Detay diyaloğundaki yönetim alanları (müşteri/atanan) — tickets.manage ile
  async function patchDetail(patch: Record<string, unknown>) {
    if (!detailFor) return
    setBusy('detail')
    try {
      await apiPatch(`/api/tickets/${detailFor}`, patch)
      toast.success('Talep güncellendi')
      qc.invalidateQueries({ queryKey: ['ticket-detail'] })
      qc.invalidateQueries({ queryKey: ['tickets'] })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Güncellenemedi')
    } finally {
      setBusy(null)
    }
  }

  async function deleteTicket() {
    if (!deleteFor) return
    setBusy('delete')
    try {
      await apiDelete(`/api/tickets/${deleteFor.id}`)
      toast.success('Talep silindi')
      if (detailFor === deleteFor.id) setDetailFor(null)
      setDeleteFor(null)
      qc.invalidateQueries({ queryKey: ['tickets'] })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Silinemedi')
    } finally {
      setBusy(null)
    }
  }

  // POST /api/tickets/demo — tenant'ta talep yoksa örnek veri yükler
  async function loadDemoTickets() {
    setBusy('demo')
    try {
      const res = await apiPost<{ success?: boolean; message?: string }>('/api/tickets/demo')
      toast.success(res.message || 'Örnek talepler yüklendi')
      qc.invalidateQueries({ queryKey: ['tickets'] })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Örnek veri yüklenemedi')
    } finally {
      setBusy(null)
    }
  }

  async function addComment() {
    if (!detailFor || !comment.trim()) return
    setBusy('comment')
    try {
      await apiPost(`/api/tickets/${detailFor}/comments`, { body: comment, internal })
      setComment('')
      setInternal(false)
      qc.invalidateQueries({ queryKey: ['ticket-detail'] })
      qc.invalidateQueries({ queryKey: ['tickets'] })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Yorum eklenemedi')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-4">
      {/* Özet */}
      <div className="grid grid-cols-3 gap-3">
        <Card className="shadow-soft">
          <CardContent className="p-4">
            <div className="flex items-center gap-2 text-xs text-muted-foreground mb-1">
              <LifeBuoy className="w-3.5 h-3.5" /> Açık Talep
            </div>
            <div className="text-2xl font-bold">{summary?.openCount ?? '…'}</div>
          </CardContent>
        </Card>
        <Card className="shadow-soft">
          <CardContent className="p-4">
            <div className="flex items-center gap-2 text-xs text-muted-foreground mb-1">
              <AlarmClock className="w-3.5 h-3.5" /> Acil
            </div>
            <div className={`text-2xl font-bold ${(summary?.urgentCount ?? 0) > 0 ? 'text-rose-600' : ''}`}>
              {summary?.urgentCount ?? '…'}
            </div>
          </CardContent>
        </Card>
        <Card className="shadow-soft">
          <CardContent className="p-4">
            <div className="flex items-center gap-2 text-xs text-muted-foreground mb-1">
              <CheckCheck className="w-3.5 h-3.5" /> Bu Hafta Çözülen
            </div>
            <div className="text-2xl font-bold text-emerald-600">{summary?.resolvedThisWeek ?? '…'}</div>
          </CardContent>
        </Card>
      </div>

      {/* Filtre + yeni */}
      <div className="flex flex-col sm:flex-row gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-2.5 w-4 h-4 text-muted-foreground" />
          <Input placeholder="Talep ara (konu / TRK kodu)…" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-8" />
        </div>
        <Select value={statusFilter || 'all'} onValueChange={(v) => setStatusFilter(v === 'all' ? '' : v)}>
          <SelectTrigger className="sm:w-40">
            <SelectValue placeholder="Durum" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Tüm durumlar</SelectItem>
            {Object.entries(STATUS_META).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button size="sm" variant={mineOnly ? 'default' : 'outline'} className="text-xs" onClick={() => setMineOnly((v) => !v)}>
          Bana atananlar
        </Button>
        <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700" onClick={() => setCreateOpen(true)}>
          <Plus className="w-4 h-4 mr-1" /> Talep Aç
        </Button>
      </div>

      {/* Liste */}
      {isLoading ? (
        <div className="space-y-2">{[...Array(4)].map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
      ) : tickets.length === 0 ? (
        <Card className="shadow-soft">
          <CardContent className="p-10 text-center text-sm text-muted-foreground">
            <TicketIcon className="w-10 h-10 mx-auto mb-3 opacity-30" />
            Henüz destek talebi yok. &quot;Talep Aç&quot; ile ilk kaydı oluşturun.
            {canManage && (
              <div className="mt-4">
                <Button variant="outline" size="sm" onClick={loadDemoTickets} disabled={busy === 'demo'}>
                  <Database className="w-3.5 h-3.5 mr-1.5" />
                  {busy === 'demo' ? 'Yükleniyor…' : 'Örnek talepler yükle'}
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2 max-h-[520px] overflow-y-auto custom-scroll pr-1">
          {tickets.map((t) => {
            const p = PRIORITY_META[t.priority] ?? PRIORITY_META.normal
            const s = STATUS_META[t.status] ?? STATUS_META.open
            return (
              <Card key={t.id} className="shadow-soft hover:shadow-md transition-shadow">
                <CardContent className="p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 cursor-pointer" onClick={() => setDetailFor(t.id)}>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[10px] font-mono text-muted-foreground">{t.code}</span>
                        <Badge className={`text-[9px] border-0 ${s.cls}`}>{s.label}</Badge>
                        <Badge className={`text-[9px] border-0 ${p.cls}`}>{p.label}</Badge>
                        {t.customer && (
                          <Badge variant="outline" className="text-[9px]">{t.customer.name}</Badge>
                        )}
                      </div>
                      <div className="font-medium text-sm mt-1 truncate">{t.subject}</div>
                      <div className="text-[11px] text-muted-foreground mt-0.5">
                        {t.assignee ? `Atanan: ${t.assignee.name} · ` : ''}
                        {t._count?.comments ?? 0} yorum · güncelleme {formatDateTime(t.updatedAt)}
                      </div>
                    </div>
                    <div className="flex items-start gap-1 shrink-0">
                      <div className="flex flex-col gap-1">
                        <Select value={t.status} onValueChange={(v) => setStatus(t, v)}>
                          <SelectTrigger className="h-7 w-28 text-[11px]" aria-label="Durum"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {Object.entries(STATUS_META).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
                          </SelectContent>
                        </Select>
                        {/* Öncelik güncelleme tickets.manage gerektirir (PATCH) — yönetici olmayana gizle */}
                        {canManage && (
                          <Select value={t.priority} onValueChange={(v) => setPriority(t, v)}>
                            <SelectTrigger className="h-7 w-28 text-[11px]" aria-label="Öncelik"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              {Object.entries(PRIORITY_META).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
                            </SelectContent>
                          </Select>
                        )}
                      </div>
                      {canManage && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="Talep işlemleri">
                              <MoreVertical className="w-3.5 h-3.5" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem variant="destructive" onClick={() => setDeleteFor(t)}>
                              <Trash2 className="w-3.5 h-3.5" /> Talebi Sil
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}

      {/* YENİ TALEP */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Yeni Destek Talebi</DialogTitle>
            <DialogDescription>Müşteri veya iç destek talebi kaydedin.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label className="text-xs">Konu *</Label>
              <Input value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} placeholder="Kısa özet…" />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Açıklama</Label>
              <Textarea rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Detaylar…" />
            </div>
            {canPickCustomer && (
              <TicketCustomerSelect
                value={pickedCustomer}
                onSelect={(c) => { setPickedCustomer(c); setForm({ ...form, customerId: c?.id ?? '' }) }}
                options={customerOptions}
                fetching={customersFetching}
                search={customerSearch}
                onSearchChange={setCustomerSearch}
              />
            )}
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1.5">
                <Label className="text-xs">Kategori</Label>
                <Select value={form.category} onValueChange={(v) => setForm({ ...form, category: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {CATEGORIES.map((c) => <SelectItem key={c} value={c}>{c.charAt(0).toLocaleUpperCase('tr') + c.slice(1)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Öncelik</Label>
                <Select value={form.priority} onValueChange={(v) => setForm({ ...form, priority: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {Object.entries(PRIORITY_META).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Atanan</Label>
              <Select value={form.assigneeId || 'none'} onValueChange={(v) => setForm({ ...form, assigneeId: v === 'none' ? '' : v })}>
                <SelectTrigger><SelectValue placeholder="Atanmadı" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Atanmadı</SelectItem>
                  {activeUsers.map((u) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>Vazgeç</Button>
            <Button className="bg-emerald-600 hover:bg-emerald-700" onClick={createTicket} disabled={busy === 'create'}>
              {busy === 'create' ? 'Oluşturuluyor…' : 'Talep Aç'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* TALEP DETAYI */}
      <Dialog open={!!detailFor} onOpenChange={(v) => { if (!v) setDetailFor(null) }}>
        <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <span className="font-mono text-sm text-muted-foreground">{detail?.code}</span>
              {detail?.subject}
            </DialogTitle>
            <DialogDescription>
              {detail?.description || 'Açıklama yok'}
            </DialogDescription>
          </DialogHeader>

          {/* Yönetim alanları — tickets.manage: müşteri + atanan düzenlenebilir */}
          {canManage && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 rounded-lg border p-3">
              {canPickCustomer && (
                <TicketCustomerSelect
                  value={detail?.customer ? { id: detail.customer.id, name: detail.customer.name, phone: null } : null}
                  onSelect={(c) => patchDetail({ customerId: c?.id ?? null })}
                  options={customerOptions}
                  fetching={customersFetching}
                  search={customerSearch}
                  onSearchChange={setCustomerSearch}
                />
              )}
              <div className={cn(canPickCustomer ? '' : 'sm:col-span-2')}>
                <div className="space-y-1.5">
                  <Label className="text-xs">Atanan</Label>
                  <Select
                    value={detail?.assignee?.id || 'none'}
                    onValueChange={(v) => patchDetail({ assigneeId: v === 'none' ? null : v })}
                    disabled={busy === 'detail'}
                  >
                    <SelectTrigger><SelectValue placeholder="Atanmadı" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Atanmadı</SelectItem>
                      {activeUsers.map((u) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>
          )}

          {/* Yorumlar */}
          <div className="space-y-2 max-h-64 overflow-y-auto custom-scroll">
            {(detail?.comments ?? []).length === 0 ? (
              <p className="text-xs text-muted-foreground text-center py-4">Henüz yorum yok.</p>
            ) : (
              detail?.comments.map((c) => (
                <div key={c.id} className={cn('p-2.5 rounded-lg border text-sm', c.internal ? 'border-amber-200 bg-amber-50/50 dark:border-amber-900/50 dark:bg-amber-950/20' : 'border-border bg-muted/30')}>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-xs font-medium">{c.authorName}</span>
                    <span className="text-[10px] text-muted-foreground flex items-center gap-1">
                      {c.internal && <Lock className="w-2.5 h-2.5 text-amber-600" />}
                      {formatDateTime(c.createdAt)}
                    </span>
                  </div>
                  <p className="text-[13px] whitespace-pre-wrap">{c.body}</p>
                </div>
              ))
            )}
          </div>

          {/* Yorum yaz */}
          <div className="space-y-2">
            <Textarea rows={2} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Yorum yaz…" />
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground cursor-pointer">
                <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} className="accent-amber-600" />
                Dahili not (müşteriye gitmez)
              </label>
              <Button size="sm" className="h-8 text-xs" onClick={addComment} disabled={busy === 'comment' || !comment.trim()}>
                <Send className="w-3.5 h-3.5 mr-1" /> Gönder
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* SİLME ONAYI */}
      <AlertDialog open={!!deleteFor} onOpenChange={(v) => { if (!v) setDeleteFor(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Talebi sil</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteFor
                ? `${deleteFor.code} numaralı "${deleteFor.subject}" talebi kalıcı olarak silinecek. Bu işlem geri alınamaz.`
                : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy === 'delete'}>Vazgeç</AlertDialogCancel>
            <AlertDialogAction
              className="bg-rose-600 hover:bg-rose-700 text-white"
              disabled={busy === 'delete'}
              onClick={(e) => { e.preventDefault(); deleteTicket() }}
            >
              {busy === 'delete' ? 'Siliniyor…' : 'Sil'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
