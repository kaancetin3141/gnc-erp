'use client'

// ============================================================
// PROGRAM ADMİNİ — GENEL VERİTABANI GEZGİNİ
// ------------------------------------------------------------
// Prisma modellerinin tamamını tablo olarak gösterir; satır arama,
// sayfalama, düzenleme ve silme. Yalnız superadmin (API'de de zorunlu).
// Şifre/token alanları hiç gösterilmez ve düzenlenemez.
// ============================================================

import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { apiGet, apiPatch, apiDelete } from '@/lib/api-client'
import { cn } from '@/lib/utils'

import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Separator } from '@/components/ui/separator'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select'
import {
  Database, Search, RefreshCw, Pencil, Trash2, ChevronLeft, ChevronRight,
  AlertTriangle, KeyRound, Save, X, ShieldAlert,
} from 'lucide-react'

type DbField = {
  key: string
  type: string
  kind: string
  required: boolean
  isId: boolean
  editable: boolean
  enumValues?: string[]
}

type DbTable = {
  name: string
  dbName: string
  count: number
  pk: string | null
  fields: DbField[]
}

type TablesResponse = { items: DbTable[]; total: number }

type RowsResponse = {
  table: string
  items: Record<string, unknown>[]
  total: number
  limit: number
  offset: number
  pk: string
}

const PAGE_SIZE = 50
const LONG_TEXT = 60

function fmtCell(v: unknown, f: DbField): string {
  if (v === null || v === undefined || v === '') return '—'
  if (typeof v === 'boolean') return v ? 'Evet' : 'Hayır'
  if (f.type === 'DateTime') {
    const d = new Date(String(v))
    return isNaN(d.getTime())
      ? String(v)
      : d.toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' })
  }
  if (typeof v === 'object') {
    try {
      return JSON.stringify(v)
    } catch {
      return '—'
    }
  }
  const s = String(v)
  return s.length > LONG_TEXT ? s.slice(0, LONG_TEXT) + '…' : s
}

function toLocalInput(v: unknown): string {
  const d = new Date(String(v))
  if (isNaN(d.getTime())) return ''
  const off = d.getTimezoneOffset() * 60_000
  return new Date(d.getTime() - off).toISOString().slice(0, 16)
}

function rowTitle(row: Record<string, unknown>, fields: DbField[]): string {
  const pick = fields.filter((f) => f.type === 'String' && !f.isId).slice(0, 2)
  const parts = pick.map((f) => fmtCell(row[f.key], f)).filter((s) => s && s !== '—')
  return parts.length ? parts.join(' · ') : String(row[fields[0]?.key] ?? '')
}

export function DbExplorer() {
  const qc = useQueryClient()
  const [tableSearch, setTableSearch] = useState('')
  const [table, setTable] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [qDebounced, setQDebounced] = useState('')
  const [page, setPage] = useState(0)
  const [editing, setEditing] = useState<Record<string, unknown> | null>(null)
  const [form, setForm] = useState<Record<string, string | boolean>>({})
  const [deleting, setDeleting] = useState<Record<string, unknown> | null>(null)

  useEffect(() => {
    const t = setTimeout(() => setQDebounced(q.trim()), 300)
    return () => clearTimeout(t)
  }, [q])

  const tablesQuery = useQuery({
    queryKey: ['admin-db-tables'],
    queryFn: () => apiGet<TablesResponse>('/api/admin/db'),
    refetchInterval: 60_000,
  })

  const tables = tablesQuery.data?.items ?? []
  const filteredTables = useMemo(() => {
    const s = tableSearch.trim().toLowerCase()
    return s ? tables.filter((t) => t.name.toLowerCase().includes(s) || t.dbName.toLowerCase().includes(s)) : tables
  }, [tables, tableSearch])

  const current = useMemo(() => tables.find((t) => t.name === table) ?? null, [tables, table])

  // İlk açılışta ilk tabloyu seç
  useEffect(() => {
    if (!table && filteredTables.length) setTable(filteredTables[0].name)
  }, [table, filteredTables])

  const rowsQuery = useQuery({
    queryKey: ['admin-db-rows', table, qDebounced, page],
    queryFn: () =>
      apiGet<RowsResponse>(
        `/api/admin/db/${encodeURIComponent(String(table))}?limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}` +
          (qDebounced ? `&q=${encodeURIComponent(qDebounced)}` : ''),
      ),
    enabled: !!table,
  })

  const rows = rowsQuery.data?.items ?? []
  const total = rowsQuery.data?.total ?? 0
  const pk = rowsQuery.data?.pk ?? current?.pk ?? 'id'
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))

  const displayFields = useMemo(() => {
    if (!current) return []
    // En fazla 10 sütun: id + metin/tarih/durum alanları öncelikli
    return current.fields.slice(0, 10)
  }, [current])

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['admin-db-rows'] })
    qc.invalidateQueries({ queryKey: ['admin-db-tables'] })
  }

  const openEdit = (row: Record<string, unknown>) => {
    if (!current) return
    const next: Record<string, string | boolean> = {}
    for (const f of current.fields) {
      if (!f.editable) continue
      const v = row[f.key]
      if (typeof v === 'boolean') next[f.key] = v
      else if (f.type === 'DateTime') next[f.key] = v == null ? '' : toLocalInput(v)
      else if (f.type === 'Json') next[f.key] = v == null ? '' : JSON.stringify(v)
      else next[f.key] = v == null ? '' : String(v)
    }
    setForm(next)
    setEditing(row)
  }

  const updateMut = useMutation({
    mutationFn: (payload: { id: unknown; values: Record<string, string | boolean> }) =>
      apiPatch(`/api/admin/db/${encodeURIComponent(String(table))}`, payload),
    onSuccess: () => {
      toast.success('Kayıt güncellendi')
      setEditing(null)
      refresh()
    },
    onError: (e: Error) => toast.error(e.message || 'Güncellenemedi'),
  })

  const deleteMut = useMutation({
    mutationFn: (id: unknown) =>
      apiDelete(`/api/admin/db/${encodeURIComponent(String(table))}?id=${encodeURIComponent(String(id))}`),
    onSuccess: () => {
      toast.success('Kayıt silindi')
      setDeleting(null)
      refresh()
    },
    onError: (e: Error) => toast.error(e.message || 'Silinemedi'),
  })

  const save = () => {
    if (!editing || !current) return
    // Yalnız DEĞİŞEN alanları gönder: değişmeyen tarih alanlarının saat dilimi
    // kaymasıyla yeniden yazılmasını önler.
    const values: Record<string, string | boolean> = {}
    const same = (f: DbField): boolean => {
      const orig = editing[f.key]
      const v = form[f.key]
      if (f.type === 'DateTime') return String(v ?? '') === (orig ? toLocalInput(orig) : '')
      if (f.type === 'Boolean') return Boolean(v) === Boolean(orig)
      if (f.type === 'Json') return String(v ?? '') === (orig == null ? '' : JSON.stringify(orig))
      return String(v ?? '') === (orig == null ? '' : String(orig))
    }
    for (const f of current.fields) {
      if (!f.editable) continue
      if (form[f.key] === undefined) continue
      if (same(f)) continue
      values[f.key] = form[f.key]
    }
    if (Object.keys(values).length === 0) {
      toast.info('Değişiklik yok')
      return
    }
    updateMut.mutate({ id: editing[pk], values })
  }

  return (
    <div className="space-y-3">
      {/* Uyarı bandı */}
      <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
        <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
        <div>
          <b>Doğrudan veritabanı erişimi.</b> Yaptığınız her düzenleme/silme anında uygulanır ve denetim kaydına
          (audit log) yazılır. Şifre/token alanları güvenlik gereği gösterilmez ve düzenlenemez. Silmeden önce
          ilişkili kayıtları kontrol edin.
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-[250px_minmax(0,1fr)]">
        {/* Tablo listesi */}
        <Card className="h-fit">
          <CardContent className="p-2.5 space-y-2">
            <div className="relative">
              <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
              <Input
                value={tableSearch}
                onChange={(e) => setTableSearch(e.target.value)}
                placeholder="Tablo ara…"
                className="h-8 pl-7 text-xs"
              />
            </div>
            <Separator />
            <ScrollArea className="h-[520px] pr-1">
              <div className="space-y-0.5">
                {tablesQuery.isLoading && (
                  <div className="space-y-1.5 p-1">
                    {Array.from({ length: 8 }).map((_, i) => (
                      <Skeleton key={i} className="h-8 w-full" />
                    ))}
                  </div>
                )}
                {filteredTables.map((t) => (
                  <button
                    key={t.name}
                    type="button"
                    onClick={() => {
                      setTable(t.name)
                      setPage(0)
                      setQ('')
                      setQDebounced('')
                    }}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                      table === t.name
                        ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 font-medium'
                        : 'hover:bg-muted text-foreground/80',
                    )}
                  >
                    <span className="flex items-center gap-1.5 min-w-0">
                      <Database className="w-3 h-3 shrink-0 opacity-60" />
                      <span className="truncate">{t.name}</span>
                    </span>
                    <span className="shrink-0 tabular-nums text-[10px] text-muted-foreground">
                      {t.count >= 0 ? t.count : '—'}
                    </span>
                  </button>
                ))}
                {!tablesQuery.isLoading && filteredTables.length === 0 && (
                  <p className="p-2 text-[11px] text-muted-foreground">Eşleşen tablo yok.</p>
                )}
              </div>
            </ScrollArea>
          </CardContent>
        </Card>

        {/* Satır tablosu */}
        <Card className="min-w-0">
          <CardContent className="p-2.5 space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 min-w-0">
                <Database className="w-4 h-4 text-emerald-600 shrink-0" />
                <span className="font-semibold text-sm truncate">{current?.name ?? '—'}</span>
                {current && (
                  <Badge variant="secondary" className="text-[10px] tabular-nums">
                    {current.count >= 0 ? current.count : '?'} satır
                  </Badge>
                )}
                {current && <span className="text-[10px] text-muted-foreground font-mono">pk: {current.pk ?? '—'}</span>}
              </div>
              <div className="flex-1" />
              <div className="relative">
                <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
                <Input
                  value={q}
                  onChange={(e) => {
                    setQ(e.target.value)
                    setPage(0)
                  }}
                  placeholder="Satırlarda ara…"
                  className="h-8 w-48 pl-7 text-xs"
                />
              </div>
              <Button size="sm" variant="outline" className="h-8" onClick={refresh} disabled={rowsQuery.isFetching}>
                <RefreshCw className={cn('w-3.5 h-3.5', rowsQuery.isFetching && 'animate-spin')} />
              </Button>
            </div>

            <div className="overflow-x-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    {displayFields.map((f) => (
                      <TableHead key={f.key} className="whitespace-nowrap">
                        <span className="flex items-center gap-1">
                          {f.isId && <KeyRound className="w-3 h-3 text-amber-600" />}
                          {f.key}
                        </span>
                      </TableHead>
                    ))}
                    <TableHead className="w-24 text-right">İşlem</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rowsQuery.isLoading && (
                    <TableRow>
                      <TableCell colSpan={displayFields.length + 1}>
                        <div className="space-y-1.5 py-2">
                          {Array.from({ length: 6 }).map((_, i) => (
                            <Skeleton key={i} className="h-7 w-full" />
                          ))}
                        </div>
                      </TableCell>
                    </TableRow>
                  )}
                  {!rowsQuery.isLoading && rows.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={displayFields.length + 1} className="text-center text-xs text-muted-foreground py-8">
                        Kayıt bulunamadı.
                      </TableCell>
                    </TableRow>
                  )}
                  {rows.map((row) => {
                    const id = row[pk]
                    return (
                      <TableRow key={String(id)} className="group">
                        {displayFields.map((f) => (
                          <TableCell key={f.key} className="text-xs max-w-[240px] truncate" title={fmtCell(row[f.key], f)}>
                            {row[f.key] === null || row[f.key] === undefined ? (
                              <span className="text-muted-foreground/70">—</span>
                            ) : typeof row[f.key] === 'boolean' ? (
                              <Badge variant={row[f.key] ? 'default' : 'secondary'} className="text-[10px]">
                                {row[f.key] ? 'Evet' : 'Hayır'}
                              </Badge>
                            ) : (
                              fmtCell(row[f.key], f)
                            )}
                          </TableCell>
                        ))}
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1">
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7"
                              title="Düzenle"
                              onClick={() => openEdit(row)}
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7 text-rose-600 hover:text-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                              title="Sil"
                              onClick={() => setDeleting(row)}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>

            <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
              <span className="tabular-nums">
                {total === 0 ? '0' : `${page * PAGE_SIZE + 1}–${Math.min(total, (page + 1) * PAGE_SIZE)}`} / {total}
              </span>
              <div className="flex items-center gap-1">
                <Button size="sm" variant="outline" className="h-7" disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>
                  <ChevronLeft className="w-3.5 h-3.5" />
                </Button>
                <span className="tabular-nums px-1">
                  {page + 1} / {pageCount}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7"
                  disabled={page + 1 >= pageCount}
                  onClick={() => setPage((p) => p + 1)}
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Düzenleme diyaloğu */}
      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Pencil className="w-4 h-4 text-emerald-600" />
              {current?.name} · kaydı düzenle
            </DialogTitle>
            <DialogDescription className="font-mono text-[11px]">
              {pk}: {editing ? String(editing[pk]) : ''}
            </DialogDescription>
          </DialogHeader>

          {current && editing && (
            <div className="grid gap-3 sm:grid-cols-2">
              {current.fields
                .filter((f) => f.editable)
                .map((f) => (
                  <div key={f.key} className={cn('space-y-1', (f.type === 'Json' || f.kind === 'enum') && 'sm:col-span-2')}>
                    <Label className="text-[11px] flex items-center gap-1">
                      <span className="font-mono">{f.key}</span>
                      <span className="text-muted-foreground">({f.type}{f.required ? ', zorunlu' : ''})</span>
                    </Label>
                    {f.kind === 'enum' && f.enumValues?.length ? (
                      <Select
                        value={String(form[f.key] ?? '')}
                        onValueChange={(v) => setForm((s) => ({ ...s, [f.key]: v }))}
                      >
                        <SelectTrigger className="h-9 text-xs">
                          <SelectValue placeholder="Seç…" />
                        </SelectTrigger>
                        <SelectContent>
                          {f.enumValues.map((v) => (
                            <SelectItem key={v} value={v}>{v}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : f.type === 'Boolean' ? (
                      <Select
                        value={form[f.key] === true ? 'true' : 'false'}
                        onValueChange={(v) => setForm((s) => ({ ...s, [f.key]: v === 'true' }))}
                      >
                        <SelectTrigger className="h-9 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="true">Evet</SelectItem>
                          <SelectItem value="false">Hayır</SelectItem>
                        </SelectContent>
                      </Select>
                    ) : f.type === 'Json' ? (
                      <textarea
                        value={String(form[f.key] ?? '')}
                        onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))}
                        rows={4}
                        className="w-full rounded-md border bg-background px-2 py-1.5 font-mono text-[11px]"
                        spellCheck={false}
                      />
                    ) : f.type === 'DateTime' ? (
                      <Input
                        type="datetime-local"
                        className="h-9 text-xs"
                        value={String(form[f.key] ?? '')}
                        onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))}
                      />
                    ) : (
                      <Input
                        type={['Int', 'Float', 'BigInt', 'Decimal'].includes(f.type) ? 'number' : 'text'}
                        className="h-9 text-xs"
                        value={String(form[f.key] ?? '')}
                        placeholder={f.required ? 'zorunlu' : 'boş = null'}
                        onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))}
                      />
                    )}
                  </div>
                ))}
            </div>
          )}

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setEditing(null)}>
              <X className="w-4 h-4 mr-1" /> Vazgeç
            </Button>
            <Button className="bg-emerald-600 hover:bg-emerald-700" onClick={save} disabled={updateMut.isPending}>
              <Save className="w-4 h-4 mr-1" /> {updateMut.isPending ? 'Kaydediliyor…' : 'Kaydet'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Silme onayı */}
      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-rose-600">
              <AlertTriangle className="w-4 h-4" /> Kaydı sil
            </AlertDialogTitle>
            <AlertDialogDescription>
              <b>{current?.name}</b> tablosundan bu kayıt kalıcı olarak silinecek. Bu işlem geri alınamaz.
              {deleting && displayFields.length > 0 && (
                <span className="mt-2 block rounded-md bg-muted px-2 py-1.5 text-[11px]">
                  {rowTitle(deleting, displayFields)} · <span className="font-mono">{pk}: {String(deleting[pk])}</span>
                </span>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Vazgeç</AlertDialogCancel>
            <AlertDialogAction
              className="bg-rose-600 hover:bg-rose-700"
              onClick={(e) => {
                e.preventDefault()
                if (deleting) deleteMut.mutate(deleting[pk])
              }}
            >
              {deleteMut.isPending ? 'Siliniyor…' : 'Evet, sil'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
