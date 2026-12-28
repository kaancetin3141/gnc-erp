'use client'

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { FileDown, FileSpreadsheet, Loader2, ScrollText } from 'lucide-react'
import { toast } from 'sonner'
import { apiGet } from '@/lib/api-client'
import { useAppStore } from '@/store/app-store'
import { exportRowsToExcel } from '@/lib/excel-export'
import { formatCurrency, formatDate } from '@/lib/format'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog'
import type { StatementSection } from '@/lib/customer-statement'

type Section = Omit<StatementSection, 'rows'> & {
  rows: (Omit<StatementSection['rows'][number], 'date' | 'dueDate'> & { date: string; dueDate: string | null })[]
}

const KIND = { fatura: 'Fatura', tahsilat: 'Tahsilat' }

// Müşteri cari ekstresi: tarih aralığı seç, ekranda gör, PDF ya da Excel indir
export function StatementDialog({ customerId, customerName }: { customerId: string; customerName: string }) {
  const [open, setOpen] = useState(false)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState(false)
  const query = new URLSearchParams({ ...(from && { from }), ...(to && { to }) }).toString()
  const url = `/api/customers/${customerId}/statement?${query}`

  const { data, isLoading, error } = useQuery({
    queryKey: ['customer-statement', customerId, from, to],
    queryFn: () => apiGet<{ sections: Section[] }>(url),
    enabled: open,
    retry: false,
  })
  const sections = data?.sections ?? []

  const downloadPdf = async () => {
    setBusy(true)
    try {
      const res = await fetch(`${url}&format=pdf`, { headers: { 'x-gnc-session': useAppStore.getState().sessionId ?? '' } })
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'PDF oluşturulamadı')
      const href = URL.createObjectURL(await res.blob())
      const a = document.createElement('a')
      a.href = href
      a.download = `Cari-Ekstre-${customerName}.pdf`
      a.click()
      setTimeout(() => URL.revokeObjectURL(href), 1000)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'PDF oluşturulamadı')
    } finally {
      setBusy(false)
    }
  }

  const downloadExcel = () =>
    exportRowsToExcel(
      sections.flatMap((s) => [
        ...(s.opening ? [{ Tarih: '', İşlem: 'Devir', Belge: '', Vade: '', Borç: 0, Alacak: 0, Bakiye: s.opening, 'Para Birimi': s.currency }] : []),
        ...s.rows.map((r) => ({
          Tarih: formatDate(r.date), İşlem: KIND[r.kind], Belge: r.number, Vade: r.dueDate ? formatDate(r.dueDate) : '',
          Borç: r.debit, Alacak: r.credit, Bakiye: r.balance, 'Para Birimi': s.currency,
        })),
      ]),
      { filename: `cari-ekstre-${customerName}`, sheetName: 'Cari Ekstre', emptyMessage: 'Bu dönemde hareket yok' },
    )

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="h-8 text-xs">
          <ScrollText className="w-3.5 h-3.5 mr-1" /> Cari Ekstre
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Cari Hesap Ekstresi</DialogTitle>
          <DialogDescription>{customerName}: faturalar borç, tahsilatlar alacak olarak yazılır.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <Label htmlFor="ekstre-from" className="text-xs">Başlangıç</Label>
            <Input id="ekstre-from" type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className="h-9 w-40" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="ekstre-to" className="text-xs">Bitiş</Label>
            <Input id="ekstre-to" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className="h-9 w-40" />
          </div>
          <div className="flex gap-1 sm:ml-auto">
            <Button variant="outline" size="sm" onClick={() => void downloadPdf()} disabled={busy || isLoading || !!error}>
              {busy ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <FileDown className="w-4 h-4 mr-1" />} PDF
            </Button>
            <Button variant="outline" size="sm" onClick={downloadExcel} disabled={isLoading || !!error}>
              <FileSpreadsheet className="w-4 h-4 mr-1" /> Excel
            </Button>
          </div>
        </div>
        {isLoading ? <Skeleton className="h-40" /> : error ? (
          <p className="py-8 text-center text-sm text-red-600">{error.message}</p>
        ) : sections.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">Bu dönemde hareket yok.</p>
        ) : sections.map((s) => (
          <div key={s.currency} className="rounded-lg border overflow-x-auto">
            <table className="w-full text-xs sm:text-sm">
              <thead className="bg-muted/50 text-left text-muted-foreground">
                <tr>
                  <th className="p-2 font-medium">Tarih</th>
                  <th className="p-2 font-medium">İşlem</th>
                  <th className="p-2 font-medium text-right">Borç</th>
                  <th className="p-2 font-medium text-right">Alacak</th>
                  <th className="p-2 font-medium text-right">Bakiye</th>
                </tr>
              </thead>
              <tbody className="divide-y tabular-nums">
                {s.opening !== 0 && (
                  <tr className="text-muted-foreground">
                    <td className="p-2" />
                    <td className="p-2" colSpan={3}>Önceki dönemden devir</td>
                    <td className="p-2 text-right font-medium">{formatCurrency(s.opening, s.currency)}</td>
                  </tr>
                )}
                {s.rows.map((r) => (
                  <tr key={`${r.kind}-${r.number}`}>
                    <td className="p-2 whitespace-nowrap">{formatDate(r.date)}</td>
                    <td className="p-2">
                      {KIND[r.kind]} <span className="font-mono">{r.number}</span>
                      {r.dueDate && <span className="block text-[11px] text-muted-foreground">Vade {formatDate(r.dueDate)}</span>}
                    </td>
                    <td className="p-2 text-right whitespace-nowrap">{r.debit ? formatCurrency(r.debit, s.currency) : ''}</td>
                    <td className="p-2 text-right whitespace-nowrap text-emerald-600">{r.credit ? formatCurrency(r.credit, s.currency) : ''}</td>
                    <td className="p-2 text-right whitespace-nowrap font-medium">{formatCurrency(r.balance, s.currency)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t bg-muted/30 font-semibold tabular-nums">
                <tr>
                  <td className="p-2" colSpan={2}>{s.closing > 0 ? 'Kalan borç' : 'Bakiye'}</td>
                  <td className="p-2 text-right whitespace-nowrap">{formatCurrency(s.debit, s.currency)}</td>
                  <td className="p-2 text-right whitespace-nowrap">{formatCurrency(s.credit, s.currency)}</td>
                  <td className={cn('p-2 text-right whitespace-nowrap', s.closing > 0 && 'text-red-600')}>{formatCurrency(s.closing, s.currency)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        ))}
      </DialogContent>
    </Dialog>
  )
}
