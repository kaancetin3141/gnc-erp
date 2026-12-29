'use client'

import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { apiGet, apiPost, apiPatch, apiDelete } from '@/lib/api-client'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { AppIcon } from '@/components/app-icon'
import { ArrowDownCircle, ArrowUpCircle, CalendarClock, MoreHorizontal, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { formatCurrency, formatDate } from '@/lib/format'
import { OPEN_STATUSES, STATUS_LABELS, isSettled, nextStatuses, paysInvoice } from '@/lib/cheques'
import { hasPermission } from '@/lib/rbac'
import { useAppStore } from '@/store/app-store'

interface Cheque {
  id: string
  direction: string
  kind: string
  number: string
  bank: string | null
  party: string
  amount: number
  currency: string
  dueDate: string
  status: string
  endorsedTo: string | null
  note: string | null
  invoice: { id: string; number: string } | null
}
interface Summary { incoming: number; outgoing: number; incomingSoon: number; outgoingSoon: number; overdue: number }
interface Account { id: string; name: string; currency: string }
interface OpenInvoice { id: string; number: string; total: number; currency: string; status: string; customer: { name: string } }

const STATUS_COLORS: Record<string, string> = {
  tahsil: 'text-emerald-700 border-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 dark:text-emerald-300',
  odendi: 'text-emerald-700 border-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 dark:text-emerald-300',
  karsiliksiz: 'text-red-700 border-red-300 bg-red-50 dark:bg-red-950/30 dark:text-red-300',
  bankada: 'text-sky-700 border-sky-300 bg-sky-50 dark:bg-sky-950/30 dark:text-sky-300',
}
const ACTIONS: Record<string, string> = {
  bankada: 'Bankaya tahsile ver', tahsil: 'Tahsil edildi', ciro: 'Ciro et', karsiliksiz: 'Karşılıksız çıktı',
  iade: 'İade edildi', odendi: 'Ödendi', portfoyde: 'Portföye geri al', bekliyor: 'Ödenecek yap',
}
const daysLeft = (iso: string) => {
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())
  return Math.round((day(new Date(iso)) - day(new Date())) / 86_400_000)
}
const today = () => new Date().toLocaleDateString('en-CA')

export function ChequesTab() {
  const qc = useQueryClient()
  const { user } = useAppStore()
  const canManage = hasPermission(user, 'expenses.manage')
  const [direction, setDirection] = useState('')
  const [showAll, setShowAll] = useState(false)
  const [adding, setAdding] = useState(false)
  const [move, setMove] = useState<{ cheque: Cheque; status: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const { data, isLoading } = useQuery({
    queryKey: ['cheques', direction, showAll],
    queryFn: () => apiGet<{ items: Cheque[]; summary: Summary }>(
      `/api/cheques?${new URLSearchParams({ ...(direction ? { direction } : {}), ...(showAll ? {} : { open: '1' }) })}`,
    ),
  })
  const refresh = () => {
    for (const key of ['cheques', 'cash-accounts', 'cash-transactions', 'invoices', 'cashflow']) qc.invalidateQueries({ queryKey: [key] })
  }

  async function apply(cheque: Cheque, status: string, extra: Record<string, string> = {}) {
    setBusy(true)
    try {
      await apiPatch(`/api/cheques/${cheque.id}`, { status, ...extra })
      toast.success(`${cheque.number}: ${STATUS_LABELS[status]}`)
      setMove(null)
      refresh()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Kaydedilemedi')
    } finally {
      setBusy(false)
    }
  }
  async function remove(cheque: Cheque) {
    if (!window.confirm(`${cheque.number} numaralı kayıt silinsin mi?`)) return
    try {
      await apiDelete(`/api/cheques/${cheque.id}`)
      toast.success('Kayıt silindi')
      refresh()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Silinemedi')
    }
  }

  const s = data?.summary
  const items = data?.items ?? []
  const cards = [
    { label: 'Alınacak', value: s?.incoming, soon: s?.incomingSoon, icon: ArrowDownCircle, color: 'text-emerald-600' },
    { label: 'Ödenecek', value: s?.outgoing, soon: s?.outgoingSoon, icon: ArrowUpCircle, color: 'text-red-600' },
  ]

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        {cards.map((c) => (
          <Card key={c.label} className="shadow-soft">
            <CardContent className="p-4">
              <div className="flex items-center gap-2 text-xs text-muted-foreground"><c.icon className={cn('w-4 h-4', c.color)} /> {c.label}</div>
              <div className="mt-1 text-xl font-bold tabular-nums">{formatCurrency(c.value ?? 0)}</div>
              <div className="text-xs text-muted-foreground">7 gün içinde {formatCurrency(c.soon ?? 0)}</div>
            </CardContent>
          </Card>
        ))}
        <Card className="shadow-soft">
          <CardContent className="p-4">
            <div className="flex items-center gap-2 text-xs text-muted-foreground"><CalendarClock className="w-4 h-4 text-amber-600" /> Vadesi geçen</div>
            <div className={cn('mt-1 text-xl font-bold tabular-nums', !!s?.overdue && 'text-amber-600')}>{s?.overdue ?? 0} kayıt</div>
            <div className="text-xs text-muted-foreground">sonucu işaretlenmemiş</div>
          </CardContent>
        </Card>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {[['', 'Tümü'], ['alinan', 'Alınan'], ['verilen', 'Verilen']].map(([key, label]) => (
          <Button key={key} size="sm" variant={direction === key ? 'default' : 'outline'} className="h-9 text-xs" onClick={() => setDirection(key)}>{label}</Button>
        ))}
        <Button size="sm" variant={showAll ? 'secondary' : 'ghost'} className="h-9 text-xs" aria-pressed={showAll} onClick={() => setShowAll(!showAll)}>
          Kapananları da göster
        </Button>
        {canManage && (
          <Button size="sm" className="ml-auto h-9 bg-emerald-600 hover:bg-emerald-700" onClick={() => setAdding(true)}>
            <Plus className="w-4 h-4 mr-1" /> Çek veya senet ekle
          </Button>
        )}
      </div>

      <Card className="shadow-soft">
        <CardContent className="p-0">
          {isLoading ? <div className="p-4 space-y-2">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-14" />)}</div>
            : items.length === 0 ? (
              <div className="flex flex-col items-center gap-2 py-10 text-center">
                <AppIcon name="fis" className="w-28 h-28" />
                <p className="text-sm font-medium">{showAll ? 'Kayıtlı çek veya senet yok' : 'Açık çek veya senet yok'}</p>
                <p className="max-w-sm text-xs text-muted-foreground">Aldığınız ve verdiğiniz çekleri girin; vadeleri nakit akışı öngörüsüne kendiliğinden eklenir.</p>
              </div>
            ) : (
              <ul className="divide-y">
                {items.map((c) => {
                  const open = OPEN_STATUSES.includes(c.status)
                  const left = daysLeft(c.dueDate)
                  const next = nextStatuses(c.direction, c.status)
                  return (
                    <li key={c.id} className="flex items-center gap-3 p-3 sm:p-4">
                      {c.direction === 'alinan' ? <ArrowDownCircle className="w-5 h-5 shrink-0 text-emerald-600" aria-label="Alınan" /> : <ArrowUpCircle className="w-5 h-5 shrink-0 text-red-600" aria-label="Verilen" />}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="truncate text-sm font-medium">{c.party}</span>
                          <Badge variant="outline" className={cn('text-[10px]', STATUS_COLORS[c.status])}>{STATUS_LABELS[c.status]}</Badge>
                        </div>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {c.kind === 'senet' ? 'Senet' : 'Çek'} {c.number}{c.bank ? `, ${c.bank}` : ''}{c.invoice ? `, fatura ${c.invoice.number}` : ''}{c.endorsedTo ? `, ciro: ${c.endorsedTo}` : ''}
                        </p>
                        {c.note && <p className="text-xs text-muted-foreground">{c.note}</p>}
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="text-sm font-semibold tabular-nums">{formatCurrency(c.amount, c.currency)}</div>
                        <div className="text-xs text-muted-foreground">{formatDate(c.dueDate)}</div>
                        {open && left <= 7 && (
                          <div className={cn('text-xs font-medium', left < 0 ? 'text-red-600' : 'text-amber-600')}>
                            {left < 0 ? `${-left} gün geçti` : left === 0 ? 'bugün' : `${left} gün kaldı`}
                          </div>
                        )}
                      </div>
                      {canManage && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon" className="h-10 w-10 shrink-0" aria-label={`${c.number} işlemleri`}><MoreHorizontal className="w-4 h-4" /></Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            {next.map((status) => (
                              <DropdownMenuItem key={status} disabled={busy} onClick={() => (isSettled(status) || status === 'ciro' ? setMove({ cheque: c, status }) : void apply(c, status))}>
                                {ACTIONS[status]}
                              </DropdownMenuItem>
                            ))}
                            {!isSettled(c.status) && !(c.invoice && paysInvoice(c.status)) && (
                              <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem className="text-red-600" onClick={() => void remove(c)}><Trash2 className="w-4 h-4 mr-2" /> Sil</DropdownMenuItem>
                              </>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
        </CardContent>
      </Card>

      {adding && <AddDialog onClose={() => setAdding(false)} onSaved={() => { setAdding(false); refresh() }} />}
      {move && <MoveDialog {...move} busy={busy} onClose={() => setMove(null)} onApply={(extra) => void apply(move.cheque, move.status, extra)} />}
    </div>
  )
}

function MoveDialog({ cheque, status, busy, onClose, onApply }: {
  cheque: Cheque; status: string; busy: boolean; onClose: () => void; onApply: (extra: Record<string, string>) => void
}) {
  const [value, setValue] = useState('')
  const endorse = status === 'ciro'
  const { data } = useQuery({ queryKey: ['cash-accounts'], queryFn: () => apiGet<{ items: Account[] }>('/api/cash/accounts'), enabled: !endorse })
  const accounts = (data?.items ?? []).filter((a) => a.currency === cheque.currency)
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{ACTIONS[status]}</DialogTitle>
          <DialogDescription>
            {cheque.number}, {formatCurrency(cheque.amount, cheque.currency)}.{' '}
            {endorse ? 'Kasaya para girmez.' : cheque.direction === 'alinan' ? 'Tutar seçtiğiniz hesaba gelir yazılır.' : 'Tutar seçtiğiniz hesaptan gider yazılır.'}
            {cheque.invoice && ` ${cheque.invoice.number} numaralı fatura da ödendi olur.`}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="cheque-move">{endorse ? 'Kime ciro ediyorsunuz?' : 'Hesap'}</Label>
          {endorse ? <Input id="cheque-move" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Firma ya da kişi" />
            : accounts.length === 0 ? <p className="text-sm text-muted-foreground">Önce Kasa & Banka sekmesinden {cheque.currency} hesabı açın.</p> : (
              <Select value={value} onValueChange={setValue}>
                <SelectTrigger id="cheque-move"><SelectValue placeholder="Hesap seçin" /></SelectTrigger>
                <SelectContent>{accounts.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}</SelectContent>
              </Select>
            )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Vazgeç</Button>
          <Button className="bg-emerald-600 hover:bg-emerald-700" disabled={busy || !value.trim()} onClick={() => onApply(endorse ? { endorsedTo: value } : { accountId: value })}>Kaydet</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function AddDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { user } = useAppStore()
  const canLink = hasPermission(user, 'erp.manage')
  const [form, setForm] = useState({
    direction: 'alinan', kind: 'cek', number: '', bank: '', party: '', amount: '', currency: 'TRY', issueDate: today(), dueDate: '', note: '', invoiceId: '',
  })
  const [saving, setSaving] = useState(false)
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }))
  const { data } = useQuery({
    queryKey: ['invoices', 'open-for-cheque'],
    queryFn: () => apiGet<{ items: OpenInvoice[] }>('/api/invoices?limit=500'),
    enabled: canLink,
  })
  const invoices = (data?.items ?? []).filter((i) => ['odeme_bekliyor', 'gecikti'].includes(i.status))

  async function save() {
    setSaving(true)
    try {
      await apiPost('/api/cheques', { ...form, amount: Number(form.amount), invoiceId: form.direction === 'alinan' ? form.invoiceId : '' })
      toast.success('Kaydedildi')
      onSaved()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Kaydedilemedi')
    } finally {
      setSaving(false)
    }
  }
  const field = (id: keyof typeof form, label: string, props: React.ComponentProps<typeof Input> = {}) => (
    <div className="space-y-1.5">
      <Label htmlFor={`cheque-${id}`} className="text-xs">{label}</Label>
      <Input id={`cheque-${id}`} value={form[id]} onChange={(e) => set({ [id]: e.target.value })} {...props} />
    </div>
  )
  const choice = (id: 'direction' | 'kind' | 'currency', label: string, options: [string, string][]) => (
    <div className="space-y-1.5">
      <Label htmlFor={`cheque-${id}`} className="text-xs">{label}</Label>
      <Select value={form[id]} onValueChange={(v) => set({ [id]: v })}>
        <SelectTrigger id={`cheque-${id}`} className="w-full"><SelectValue /></SelectTrigger>
        <SelectContent>{options.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  )

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Çek veya senet ekle</DialogTitle>
          <DialogDescription>Kaydetmek kasayı değiştirmez; para, tahsil veya ödeme işaretlenince işlenir.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          {choice('direction', 'Yön', [['alinan', 'Alınan'], ['verilen', 'Verilen']])}
          {choice('kind', 'Tür', [['cek', 'Çek'], ['senet', 'Senet']])}
          {canLink && form.direction === 'alinan' && (
            <div className="col-span-2 space-y-1.5">
              <Label htmlFor="cheque-invoice" className="text-xs">Karşılığı olan fatura (isteğe bağlı)</Label>
              <Select value={form.invoiceId || 'none'} onValueChange={(v) => {
                const inv = invoices.find((i) => i.id === v)
                set(inv ? { invoiceId: inv.id, party: inv.customer.name, amount: String(inv.total), currency: inv.currency } : { invoiceId: '' })
              }}>
                <SelectTrigger id="cheque-invoice" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Faturaya bağlama</SelectItem>
                  {invoices.map((i) => <SelectItem key={i.id} value={i.id}>{i.number}, {i.customer.name}, {formatCurrency(i.total, i.currency)}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="col-span-2">{field('party', form.direction === 'alinan' ? 'Kimden alındı' : 'Kime verildi')}</div>
          {field('number', 'Numara')}
          {field('bank', 'Banka (isteğe bağlı)')}
          {field('amount', 'Tutar', { type: 'number', min: 0, step: '0.01', inputMode: 'decimal' })}
          {choice('currency', 'Para birimi', [['TRY', '₺ TRY'], ['USD', '$ USD'], ['EUR', '€ EUR'], ['GBP', '£ GBP']])}
          {field('issueDate', 'Düzenleme tarihi', { type: 'date' })}
          {field('dueDate', 'Vade', { type: 'date' })}
          <div className="col-span-2">{field('note', 'Not (isteğe bağlı)')}</div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Vazgeç</Button>
          <Button className="bg-emerald-600 hover:bg-emerald-700" disabled={saving || !form.number.trim() || !form.party.trim() || !form.amount || !form.dueDate} onClick={() => void save()}>Kaydet</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
