'use client'

// ============================================================
// DUYURU YÖNETİMİ SEKMESİ (Denetim EKSİK-3 düzeltmesi)
//
// SORUN: Duyuru oluşturma UI'da hiç yoktu (POST uç noktası kullanılmıyordu),
// düzeltilemez/silinemezdi, sabitlenme ve süre dolması (expiryDate)
// özellikleri set edilemiyordu. Ayrıca admin liste `GET /site/[id]`
// içindeki take:10'a muhtaçtı — 11. duyurudan sonrası görünmezdi.
//
// Bu bileşen: /announcements uç noktasından tam liste + oluştur/düzenle/
// sil + isPinned toggle + tip badge'leri + süre dolma desteği.
// PATCH/DELETE API'si [announcementId]/route.ts içinde bu turda eklendi.
// ============================================================

import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { apiGet, apiPost, apiPatch, apiDelete } from '@/lib/api-client'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { formatDate } from '@/lib/format'
import { Megaphone, Plus, Pencil, Trash2, Pin, PinOff, Search } from 'lucide-react'

interface AnnouncementRow {
  id: string
  title: string
  content: string
  type: string
  isPinned: boolean
  publishDate: string
  expiryDate: string | null
}

const ANN_TYPES: { value: string; label: string; className: string }[] = [
  { value: 'genel', label: 'Genel', className: 'text-slate-600 bg-slate-50 border-slate-200' },
  { value: 'acil', label: 'Acil', className: 'text-red-600 bg-red-50 border-red-200' },
  { value: 'aidat', label: 'Aidat', className: 'text-amber-600 bg-amber-50 border-amber-200' },
  { value: 'bakim', label: 'Bakım', className: 'text-sky-600 bg-sky-50 border-sky-200' },
  { value: 'etkinlik', label: 'Etkinlik', className: 'text-violet-600 bg-violet-50 border-violet-200' },
]

function typeLabel(t: string) {
  return ANN_TYPES.find(x => x.value === t) ?? { value: t, label: t, className: 'text-slate-600 bg-slate-50 border-slate-200' }
}

export function AnnouncementsTab({ siteId }: { siteId: string }) {
  const qc = useQueryClient()
  const [search, setSearch] = useState('')

  const [dialogOpen, setDialogOpen] = useState(false)
  const [editAnn, setEditAnn] = useState<AnnouncementRow | null>(null)
  const [deleteAnn, setDeleteAnn] = useState<AnnouncementRow | null>(null)

  // Tam liste — ayrı endpoint'ten (take:10 sınırı yok).
  // API doğrudan dizi döner (ok(announcements) deseni)
  const { data: annData, isLoading } = useQuery<AnnouncementRow[]>({
    queryKey: ['site-announcements', siteId],
    queryFn: () => apiGet<AnnouncementRow[]>(`/api/site/${siteId}/announcements`),
    enabled: !!siteId,
  })
  const announcements = annData ?? []

  const filtered = announcements.filter(a => {
    if (!search.trim()) return true
    const q = search.toLocaleLowerCase('tr')
    return a.title.toLocaleLowerCase('tr').includes(q) || a.content.toLocaleLowerCase('tr').includes(q)
  })

  // Sabitlenmiş duyurular üstte, sonra yayın tarihi
  const sorted = [...filtered].sort((a, b) => {
    if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1
    return new Date(b.publishDate).getTime() - new Date(a.publishDate).getTime()
  })

  const handleTogglePin = async (a: AnnouncementRow) => {
    try {
      await apiPatch(`/api/site/${siteId}/announcements/${a.id}`, { isPinned: !a.isPinned })
      toast.success(a.isPinned ? 'Duyuru sabitlemesi kaldırıldı' : 'Duyuru sabitlendi')
      qc.invalidateQueries({ queryKey: ['site-announcements', siteId] })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'İşlem başarısız')
    }
  }

  const handleDelete = async () => {
    if (!deleteAnn) return
    try {
      await apiDelete(`/api/site/${siteId}/announcements/${deleteAnn.id}`)
      toast.success('Duyuru silindi')
      qc.invalidateQueries({ queryKey: ['site-announcements', siteId] })
      qc.invalidateQueries({ queryKey: ['site', siteId] })
      setDeleteAnn(null)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Silinemedi')
    }
  }

  return (
    <div className="space-y-4">
      {/* Araç çubuğu */}
      <div className="flex items-center gap-2 flex-wrap">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground/50" />
          <Input
            className="pl-8 text-sm"
            placeholder="Duyuru ara..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700" onClick={() => { setEditAnn(null); setDialogOpen(true) }}>
          <Plus className="w-4 h-4 mr-1.5" /> Duyuru Ekle
        </Button>
      </div>

      {/* Liste */}
      {isLoading ? <Skeleton className="h-48" /> : sorted.length === 0 ? (
        <Card><CardContent className="py-10 text-center">
          <Megaphone className="w-10 h-10 mx-auto mb-2 text-muted-foreground/30" />
          <p className="text-sm text-muted-foreground mb-3">
            {search.trim() ? 'Aramaya uyan duyuru bulunamadı' : 'Henüz duyuru yok'}
          </p>
          {!search.trim() && (
            <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700" onClick={() => { setEditAnn(null); setDialogOpen(true) }}>
              <Plus className="w-4 h-4 mr-1.5" /> İlk Duyuruyu Ekleyin
            </Button>
          )}
        </CardContent></Card>
      ) : (
        <div className="space-y-2">
          {sorted.map(a => {
            const t = typeLabel(a.type)
            const expired = a.expiryDate ? new Date(a.expiryDate) < new Date() : false
            return (
              <Card key={a.id} className={cn(expired && 'opacity-60')}>
                <CardContent className="p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 mb-1 flex-wrap">
                        <Badge variant="outline" className={cn('text-[10px]', t.className)}>{t.label}</Badge>
                        {a.isPinned && (
                          <Badge variant="outline" className="text-[10px] text-amber-600 bg-amber-50 border-amber-200 gap-1">
                            <Pin className="w-3 h-3" /> Sabit
                          </Badge>
                        )}
                        {expired && (
                          <Badge variant="outline" className="text-[10px] text-muted-foreground">Süresi Doldu</Badge>
                        )}
                        <span className="font-medium text-sm">{a.title}</span>
                      </div>
                      <p className="text-sm text-muted-foreground whitespace-pre-wrap">{a.content}</p>
                      <div className="text-xs text-muted-foreground mt-1.5">
                        Yayın: {formatDate(a.publishDate)}
                        {a.expiryDate && ` · Geçerlilik: ${formatDate(a.expiryDate)}`}
                      </div>
                    </div>
                    <div className="flex gap-1 shrink-0">
                      <Button size="icon" variant="ghost" className="h-7 w-7 text-amber-600" title={a.isPinned ? 'Sabitlemeyi kaldır' : 'Sabitle'}
                        onClick={() => void handleTogglePin(a)}>
                        {a.isPinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
                      </Button>
                      <Button size="icon" variant="ghost" className="h-7 w-7" title="Düzenle"
                        onClick={() => { setEditAnn(a); setDialogOpen(true) }}>
                        <Pencil className="w-3.5 h-3.5" />
                      </Button>
                      <Button size="icon" variant="ghost" className="h-7 w-7 text-red-600 hover:text-red-700" title="Sil"
                        onClick={() => setDeleteAnn(a)}>
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}

      {/* Duyuru Ekle/Düzenle Dialog */}
      <AnnouncementFormDialog
        open={dialogOpen}
        onOpenChange={(v) => { setDialogOpen(v); if (!v) setEditAnn(null) }}
        editAnn={editAnn}
        siteId={siteId}
      />

      {/* Silme Onayı */}
      <AlertDialog open={deleteAnn != null} onOpenChange={(v) => { if (!v) setDeleteAnn(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Duyuruyu Sil</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteAnn && (
                <>
                  <span className="font-medium">{deleteAnn.title}</span> başlıklı duyuruyu silmek üzerisiniz.
                  Bu işlem geri alınamaz.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>İptal</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); void handleDelete() }}
              className="bg-red-600 hover:bg-red-700 text-white">
              <Trash2 className="w-4 h-4 mr-1.5" /> Sil
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

// ============================================================
// Duyuru ekleme/düzenleme formu
// ============================================================
function AnnouncementFormDialog({
  open, onOpenChange, editAnn, siteId,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  editAnn: AnnouncementRow | null
  siteId: string
}) {
  const qc = useQueryClient()
  const [form, setForm] = useState({ title: '', content: '', type: 'genel', isPinned: false, expiryDate: '' })
  const [saving, setSaving] = useState(false)

  // Dialog her açıldığında formu düzenlenecek kayıtla doldur
  const [lastOpen, setLastOpen] = useState(false)
  if (open !== lastOpen) {
    setLastOpen(open)
    if (open) {
      setForm({
        title: editAnn?.title ?? '',
        content: editAnn?.content ?? '',
        type: editAnn?.type ?? 'genel',
        isPinned: editAnn?.isPinned ?? false,
        expiryDate: editAnn?.expiryDate ? editAnn.expiryDate.slice(0, 10) : '',
      })
    }
  }

  const handleSave = async () => {
    if (!form.title.trim() || !form.content.trim()) {
      toast.error('Başlık ve içerik gerekli')
      return
    }
    setSaving(true)
    try {
      const payload = {
        title: form.title.trim(),
        content: form.content.trim(),
        type: form.type,
        isPinned: form.isPinned,
        expiryDate: form.expiryDate ? new Date(form.expiryDate + 'T23:59:59').toISOString() : null,
      }
      if (editAnn) {
        await apiPatch(`/api/site/${siteId}/announcements/${editAnn.id}`, payload)
        toast.success('Duyuru güncellendi')
      } else {
        await apiPost(`/api/site/${siteId}/announcements`, payload)
        toast.success('Duyuru yayınlandı')
      }
      qc.invalidateQueries({ queryKey: ['site-announcements', siteId] })
      qc.invalidateQueries({ queryKey: ['site', siteId] })
      onOpenChange(false)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Kaydedilemedi')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Megaphone className="w-4 h-4 text-emerald-500" />
            {editAnn ? 'Duyuruyu Düzenle' : 'Yeni Duyuru'}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label className="text-xs">Başlık *</Label>
            <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Örn: Su Kesintisi Hakkında" />
          </div>
          <div>
            <Label className="text-xs">İçerik *</Label>
            <Textarea
              className="min-h-[100px]"
              value={form.content}
              onChange={(e) => setForm({ ...form, content: e.target.value })}
              placeholder="Duyuru metnini yazın..."
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label className="text-xs">Tip</Label>
              <Select value={form.type} onValueChange={(v) => setForm({ ...form, type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {ANN_TYPES.map(t => (
                    <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Geçerlilik Bitişi (opsiyonel)</Label>
              <Input type="date" value={form.expiryDate} onChange={(e) => setForm({ ...form, expiryDate: e.target.value })} />
            </div>
          </div>
          <div className="flex items-center justify-between rounded-lg border border-border p-3">
            <div>
              <div className="text-sm font-medium">Sabitlenmiş Duyuru</div>
              <div className="text-xs text-muted-foreground">Sakin portalında her zaman en üstte görünür</div>
            </div>
            <Switch checked={form.isPinned} onCheckedChange={(v) => setForm({ ...form, isPinned: v })} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>İptal</Button>
          <Button className="bg-emerald-600 hover:bg-emerald-700" onClick={handleSave} disabled={saving || !form.title.trim() || !form.content.trim()}>
            {saving ? 'Kaydediliyor...' : (editAnn ? 'Güncelle' : 'Yayınla')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
