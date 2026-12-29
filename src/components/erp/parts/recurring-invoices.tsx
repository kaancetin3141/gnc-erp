'use client'

import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, Loader2, MoreHorizontal, Repeat, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { apiDelete, apiGet, apiPatch } from '@/lib/api-client'
import { formatCurrency, formatDate } from '@/lib/format'
import { REPEAT_LABELS, type RepeatEvery } from '@/lib/recurring'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

interface Plan {
  id: string
  every: RepeatEvery
  active: boolean
  currency: string
  total: number
  summary: string
  day: string
  due: boolean
  customer: { id: string; name: string }
}

// Tekrarlayan fatura planları: plan yoksa hiç görünmez
export function RecurringInvoices() {
  const qc = useQueryClient()
  const { data } = useQuery({
    queryKey: ['recurring-invoices'],
    queryFn: () => apiGet<{ items: Plan[] }>('/api/recurring-invoices'),
  })
  const [expanded, setExpanded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [raising, setRaising] = useState<Plan | null>(null)

  const plans = data?.items ?? []
  if (plans.length === 0) return null
  const due = plans.filter((p) => p.active && p.due)
  const shown = expanded ? plans : due

  async function run(work: () => Promise<unknown>, message: string) {
    setBusy(true)
    try {
      await work()
      toast.success(message)
      setRaising(null)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'İşlem başarısız')
    } finally {
      for (const key of ['recurring-invoices', 'invoices', 'reports']) void qc.invalidateQueries({ queryKey: [key] })
      setBusy(false)
    }
  }
  const act = (p: Plan, action: string, message: string, extra = {}) =>
    run(() => apiPatch(`/api/recurring-invoices/${p.id}`, { action, ...extra }), message)
  const issueAll = () => run(async () => {
    // Sırayla: biri stok yüzünden durursa öncekiler kesilmiş kalır, hata müşteri adıyla görünür
    for (const p of due) {
      await apiPatch(`/api/recurring-invoices/${p.id}`, { action: 'issue' })
        .catch((e) => { throw new Error(`${p.customer.name}: ${e instanceof Error ? e.message : 'kesilemedi'}`) })
    }
  }, `${due.length} fatura kesildi`)

  return (
    <Card className={cn('py-0 shadow-soft', due.length > 0 && 'border-amber-300 dark:border-amber-900')}>
      <CardContent className="p-0">
        <div className="flex flex-wrap items-center gap-3 p-4">
          <Repeat className="h-5 w-5 shrink-0 text-amber-600" aria-hidden />
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold">Tekrarlayan faturalar</h3>
            <p className="text-xs text-muted-foreground">
              {due.length > 0 ? `${due.length} faturanın günü geldi` : `Sıradaki: ${plans[0].active ? formatDate(plans[0].day) : 'yok, planlar durduruldu'}`}
            </p>
          </div>
          {due.length > 1 && (
            <Button size="sm" className="h-10 bg-amber-600 hover:bg-amber-700" disabled={busy} onClick={() => void issueAll()}>
              {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />} Hepsini kes
            </Button>
          )}
          <Button size="sm" variant="ghost" className="h-10" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? 'Daralt' : `Tüm planlar (${plans.length})`}
            <ChevronDown className={cn('ml-1 h-4 w-4 transition-transform', expanded && 'rotate-180')} />
          </Button>
        </div>
        {shown.length > 0 && (
          <ul className="divide-y border-t">
            {shown.map((p) => (
              <li key={p.id} className={cn('flex items-center gap-3 px-4 py-3', !p.active && 'opacity-60')}>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="truncate text-sm font-medium">{p.customer.name}</span>
                    <Badge variant="outline" className="text-[10px]">{p.active ? REPEAT_LABELS[p.every] : 'Durduruldu'}</Badge>
                  </div>
                  <p className="truncate text-xs text-muted-foreground">{p.summary}</p>
                </div>
                <div className="shrink-0 text-right">
                  <div className="text-sm font-semibold tabular-nums">{formatCurrency(p.total, p.currency)}</div>
                  {p.active && <div className={cn('text-xs', p.due ? 'font-medium text-amber-700 dark:text-amber-400' : 'text-muted-foreground')}>{formatDate(p.day)}</div>}
                </div>
                {p.active && p.due && (
                  <Button size="sm" variant="outline" className="h-10" disabled={busy} onClick={() => void act(p, 'issue', `${p.customer.name} faturası kesildi`)}>Kes</Button>
                )}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" className="h-10 w-10 shrink-0" aria-label={`${p.customer.name} planı işlemleri`}><MoreHorizontal className="h-4 w-4" /></Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {p.active && <DropdownMenuItem disabled={busy} onClick={() => void act(p, 'skip', 'Bu dönem atlandı')}>Bu dönemi atla</DropdownMenuItem>}
                    <DropdownMenuItem onClick={() => setRaising(p)}>Fiyatı güncelle</DropdownMenuItem>
                    <DropdownMenuItem disabled={busy} onClick={() => void act(p, p.active ? 'pause' : 'resume', p.active ? 'Plan durduruldu' : 'Plan sürüyor')}>
                      {p.active ? 'Durdur' : 'Sürdür'}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem className="text-red-600" onClick={() => {
                      if (window.confirm(`${p.customer.name} için tekrarlayan fatura planı silinsin mi? Kesilmiş faturalar kalır.`)) {
                        void run(() => apiDelete(`/api/recurring-invoices/${p.id}`), 'Plan silindi')
                      }
                    }}><Trash2 className="mr-2 h-4 w-4" /> Planı sil</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      {raising && <RaiseDialog plan={raising} busy={busy} onClose={() => setRaising(null)} onApply={(percent) => void act(raising, 'raise', 'Fiyat güncellendi', { percent })} />}
    </Card>
  )
}

function RaiseDialog({ plan, busy, onClose, onApply }: { plan: Plan; busy: boolean; onClose: () => void; onApply: (percent: number) => void }) {
  const [value, setValue] = useState('')
  const percent = Number(value.replace(',', '.'))
  const valid = value.trim() !== '' && Number.isFinite(percent) && percent !== 0 && percent > -100 && percent <= 1000
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Fiyatı güncelle</DialogTitle>
          <DialogDescription>{plan.customer.name}. Yalnız bundan sonra kesilecek faturalar değişir.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="raise">Değişim yüzdesi (indirim için eksi)</Label>
          <Input id="raise" inputMode="text" value={value} onChange={(e) => setValue(e.target.value)} placeholder="25" />
          {valid && <p className="text-sm text-muted-foreground">Yeni tutar yaklaşık <b className="tabular-nums text-foreground">{formatCurrency(plan.total * (1 + percent / 100), plan.currency)}</b></p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Vazgeç</Button>
          <Button className="bg-amber-600 hover:bg-amber-700" disabled={!valid || busy} onClick={() => onApply(percent)}>Güncelle</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
