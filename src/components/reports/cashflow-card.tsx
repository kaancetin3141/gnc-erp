'use client'

import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Download, Info, Waves } from 'lucide-react'
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { apiGet } from '@/lib/api-client'
import { exportRowsToExcel } from '@/lib/excel-export'
import { formatCurrency } from '@/lib/format'
import { hasPermission } from '@/lib/rbac'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store/app-store'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import type { SessionUser } from '@/types'
import type { CashflowMonth } from '@/lib/cashflow'

const monthLabel = (m: string) =>
  new Date(`${m}-15T12:00:00Z`).toLocaleDateString('tr-TR', { month: 'short', year: '2-digit', timeZone: 'UTC' })
const money = (n: number) => formatCurrency(n, 'TRY')

// Önümüzdeki 12 ayın nakit akışı: kasa + beklenen tahsilat − beklenen gider
export function CashflowCard() {
  const user = useAppStore((s) => s.user) as SessionUser | null
  const allowed = hasPermission(user, 'erp.manage') && hasPermission(user, 'expenses.view')
  const { data, isLoading, isError } = useQuery({
    queryKey: ['reports', 'cashflow'],
    queryFn: () => apiGet<{ opening: number; months: CashflowMonth[] }>('/api/reports/cashflow'),
    enabled: allowed,
    retry: false,
  })
  // Yetkisi yetmeyen role kart hiç gösterilmez
  if (!allowed || isError) return null

  const months = data?.months ?? []
  const firstNegative = months.find((m) => m.balance < 0)

  return (
    <Card className="shadow-soft overflow-hidden">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-sky-500 to-blue-600 flex items-center justify-center shrink-0">
              <Waves className="w-4 h-4 text-white" />
            </div>
            <div className="min-w-0">
              <CardTitle className="text-base">Nakit Akışı Öngörüsü</CardTitle>
              <CardDescription className="text-xs mt-0.5">Önümüzdeki 12 ay, ay sonu tahmini bakiye</CardDescription>
            </div>
          </div>
          <Button
            variant="outline" size="sm" className="h-8 text-xs" disabled={!data}
            onClick={() => exportRowsToExcel(months.map((m) => ({
              Ay: monthLabel(m.month), 'Vadesi Gelen Fatura': m.invoices, 'Geciken / Vadesiz Fatura': m.overdue, 'Tekrarlayan Fatura': m.planned,
              'Ödenmemiş Gider': m.expenses, 'Tekrarlayan Gider': m.recurring,
              'Alınan Çek ve Senet': m.chequesIn, 'Verilen Çek ve Senet': m.chequesOut, 'Ay Sonu Bakiye': m.balance,
            })), { filename: 'nakit-akisi', sheetName: 'Nakit Akışı' })}
          >
            <Download className="w-3.5 h-3.5 mr-1" /> XLSX
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {isLoading || !data ? <Skeleton className="h-64" /> : (
          <>
            <div className={cn(
              'flex items-start gap-2 rounded-lg border p-3 text-sm',
              firstNegative ? 'border-red-200 bg-red-50 text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300' : 'bg-muted/30',
            )}>
              {firstNegative ? <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" /> : <Info className="w-4 h-4 mt-0.5 shrink-0" />}
              <span>
                Kasa ve bankada şu an <b className="tabular-nums">{money(data.opening)}</b> var.{' '}
                {firstNegative
                  ? <>Bu gidişle {monthLabel(firstNegative.month)} sonunda <b className="tabular-nums">{money(-firstNegative.balance)}</b> açık görünüyor.</>
                  : 'Kayıtlı fatura ve giderlere göre 12 ay içinde açık görünmüyor.'}
              </span>
            </div>
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={months} margin={{ left: 4, right: 8, top: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-border" />
                  <XAxis dataKey="month" tickFormatter={monthLabel} fontSize={11} tickLine={false} />
                  <YAxis fontSize={11} width={52} tickLine={false} axisLine={false}
                    tickFormatter={(v: number) => new Intl.NumberFormat('tr-TR', { notation: 'compact' }).format(v)} />
                  <Tooltip formatter={(v: number) => [money(v), 'Ay sonu bakiye']} labelFormatter={monthLabel} />
                  <ReferenceLine y={0} stroke="#ef4444" />
                  <Area dataKey="balance" type="monotone" stroke="#0284c7" fill="#0284c7" fillOpacity={0.15} strokeWidth={2} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <div className="rounded-lg border overflow-x-auto max-h-80">
              <table className="w-full text-xs tabular-nums">
                <thead className="bg-muted/50 text-muted-foreground">
                  <tr>
                    <th className="p-2 text-left font-medium">Ay</th>
                    <th className="p-2 text-right font-medium">Beklenen tahsilat</th>
                    <th className="p-2 text-right font-medium">Beklenen gider</th>
                    <th className="p-2 text-right font-medium">Ay sonu</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {months.map((m) => (
                    <tr key={m.month}>
                      <td className="p-2 whitespace-nowrap">{monthLabel(m.month)}</td>
                      <td className="p-2 text-right whitespace-nowrap">
                        {money(m.invoices + m.overdue + m.planned + m.chequesIn)}
                        {m.overdue > 0 && <span className="block text-[10px] text-amber-600">{money(m.overdue)} gecikmiş ya da vadesiz</span>}
                        {m.planned > 0 && <span className="block text-[10px] text-muted-foreground">{money(m.planned)} tekrarlayan fatura</span>}
                        {m.chequesIn > 0 && <span className="block text-[10px] text-muted-foreground">{money(m.chequesIn)} çek ve senet</span>}
                      </td>
                      <td className="p-2 text-right whitespace-nowrap">
                        {money(m.expenses + m.recurring + m.chequesOut)}
                        {m.chequesOut > 0 && <span className="block text-[10px] text-muted-foreground">{money(m.chequesOut)} çek ve senet</span>}
                      </td>
                      <td className={cn('p-2 text-right whitespace-nowrap font-semibold', m.balance < 0 && 'text-red-600')}>{money(m.balance)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Ödenmemiş faturalar vadesine, giderler tarihine göre yazılır. Haftalık, aylık ve yıllık giderler ile tekrarlayan faturalar ileriye taşınır. Yeni satışlar tahmine katılmaz, döviz güncel kurla çevrilir.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  )
}
