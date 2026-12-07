'use client'

// ============================================================
// SAKİN YÖNETİMİ SEKMESİ (Denetim EKSİK-1 düzeltmesi)
//
// SORUN: /api/site/[id]/residents uçları (GET/POST/PATCH/DELETE) tamamen
// hazır olmasına rağmen UI'da HİÇ kullanılmıyordu — sakin listesi,
// düzenleme, daire atama, portal şifresi tanımlama ekranı yoktu.
// apartment-form-dialog "sakinler sekmesini kullanın" diyordu ama
// böyle bir sekme yoktu.
//
// Bu bileşen: sakin listesi + arama + ekleme/düzenleme diyaloğu
// (daire atama, portal şifresi, mal sahibi/kiracı), aktif/pasif
// toggle, silme onayı.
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { formatDate } from '@/lib/format'
import { User, Users, Plus, Pencil, Trash2, KeyRound, Search, Home, Phone, Mail, Power } from 'lucide-react'

export interface ResidentRow {
  id: string
  name: string
  email: string | null
  phone: string | null
  type: string // mal_sahibi | kiraci
  isActive: boolean
  hasPassword: boolean
  moveInDate?: string | null
  leaseEndDate?: string | null
  apartment?: { id: string; number: string; block?: { id: string; name: string } | null } | null
  _count?: { dues: number; complaints: number }
}

interface ApartmentOption {
  id: string
  number: string
  block?: { name: string } | null
  resident?: { id: string; name: string } | null
}

const RESIDENT_TYPE_LABELS: Record<string, string> = {
  mal_sahibi: 'Mal Sahibi',
  kiraci: 'Kiracı',
}

export function ResidentsTab({ siteId }: { siteId: string }) {
  const qc = useQueryClient()
  const [search, setSearch] = useState('')

  // Form dialog state
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editResident, setEditResident] = useState<ResidentRow | null>(null)
  const [deleteResident, setDeleteResident] = useState<ResidentRow | null>(null)

  // Şifre sıfırlama diyaloğu
  const [pwResident, setPwResident] = useState<ResidentRow | null>(null)
  const [pwValue, setPwValue] = useState('')
  const [pwSaving, setPwSaving] = useState(false)

  const { data: residentsData, isLoading } = useQuery<{ items: ResidentRow[] }>({
    queryKey: ['site-residents', siteId],
    queryFn: () => apiGet(`/api/site/${siteId}/residents`),
    enabled: !!siteId,
  })
  const residents = residentsData?.items ?? []

  // Daire seçenekleri — form içindeki daire ataması için
  const { data: apartmentsData } = useQuery<{ items: ApartmentOption[] }>({
    queryKey: ['apartments', siteId],
    queryFn: () => apiGet(`/api/site/${siteId}/apartments`),
    enabled: !!siteId && dialogOpen,
  })

  const filtered = residents.filter(r => {
    if (!search.trim()) return true
    const q = search.toLocaleLowerCase('tr')
    return (
      r.name.toLocaleLowerCase('tr').includes(q) ||
      (r.phone ?? '').includes(q) ||
      (r.email ?? '').toLocaleLowerCase('tr').includes(q) ||
      ((r.apartment?.block?.name ?? '') + ' ' + (r.apartment?.number ?? '')).toLocaleLowerCase('tr').includes(q)
    )
  })

  const handleToggleActive = async (r: ResidentRow) => {
    try {
      await apiPatch(`/api/site/${siteId}/residents/${r.id}`, { isActive: !r.isActive })
      toast.success(r.isActive ? 'Sakin devre dışı bırakıldı (portal erişimi kapatıldı)' : 'Sakin aktifleştirildi')
      qc.invalidateQueries({ queryKey: ['site-residents', siteId] })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'İşlem başarısız')
    }
  }

  const handleSetPassword = async () => {
    if (!pwResident) return
    if (pwValue.trim().length < 4) {
      toast.error('Şifre en az 4 karakter olmalı')
      return
    }
    setPwSaving(true)
    try {
      await apiPatch(`/api/site/${siteId}/residents/${pwResident.id}`, { password: pwValue.trim() })
      toast.success(`${pwResident.name} için portal şifresi kaydedildi`)
      setPwResident(null)
      setPwValue('')
      qc.invalidateQueries({ queryKey: ['site-residents', siteId] })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Şifre kaydedilemedi')
    } finally {
      setPwSaving(false)
    }
  }

  const handleDelete = async () => {
    if (!deleteResident) return
    try {
      await apiDelete(`/api/site/${siteId}/residents/${deleteResident.id}`)
      toast.success('Sakin silindi')
      qc.invalidateQueries({ queryKey: ['site-residents', siteId] })
      qc.invalidateQueries({ queryKey: ['site', siteId] })
      qc.invalidateQueries({ queryKey: ['apartments', siteId] })
      setDeleteResident(null)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Silinemedi')
    }
  }

  const activeCount = residents.filter(r => r.isActive).length
  const withPortalCount = residents.filter(r => r.hasPassword).length

  return (
    <div className="space-y-4">
      {/* Özet kartları */}
      <div className="grid grid-cols-3 gap-2">
        <Card><CardContent className="p-3">
          <div className="text-xs text-muted-foreground">Toplam Sakin</div>
          <div className="text-lg font-bold tabular-nums flex items-center gap-1.5">
            <Users className="w-4 h-4 text-emerald-500" />{residents.length}
          </div>
        </CardContent></Card>
        <Card><CardContent className="p-3">
          <div className="text-xs text-muted-foreground">Aktif</div>
          <div className="text-lg font-bold tabular-nums text-emerald-600">{activeCount}</div>
        </CardContent></Card>
        <Card><CardContent className="p-3">
          <div className="text-xs text-muted-foreground">Portal Erişimli</div>
          <div className="text-lg font-bold tabular-nums text-sky-600">{withPortalCount}</div>
        </CardContent></Card>
      </div>

      {/* Araç çubuğu */}
      <div className="flex items-center gap-2 flex-wrap">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground/50" />
          <Input
            className="pl-8 text-sm"
            placeholder="Sakin ara (ad, telefon, e-posta, daire)..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700" onClick={() => { setEditResident(null); setDialogOpen(true) }}>
          <Plus className="w-4 h-4 mr-1.5" /> Sakin Ekle
        </Button>
      </div>

      {/* Liste */}
      {isLoading ? <Skeleton className="h-48" /> : filtered.length === 0 ? (
        <Card><CardContent className="py-10 text-center">
          <Users className="w-10 h-10 mx-auto mb-2 text-muted-foreground/30" />
          <p className="text-sm text-muted-foreground">
            {search.trim() ? 'Aramaya uyan sakin bulunamadı' : 'Henüz sakin kaydı yok'}
          </p>
        </CardContent></Card>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/60">
                <TableHead className="text-xs uppercase">Sakin</TableHead>
                <TableHead className="text-xs uppercase">Tip</TableHead>
                <TableHead className="text-xs uppercase">Daire</TableHead>
                <TableHead className="text-xs uppercase">İletişim</TableHead>
                <TableHead className="text-xs uppercase text-right">Portal</TableHead>
                <TableHead className="text-xs uppercase text-center">Durum</TableHead>
                <TableHead className="text-xs uppercase text-right">İşlem</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map(r => (
                <TableRow key={r.id} className={cn('text-sm even:bg-muted/20', !r.isActive && 'opacity-60')}>
                  <TableCell>
                    <div className="font-medium">{r.name}</div>
                    {(r._count?.dues ?? 0) > 0 && (
                      <div className="text-[10px] text-muted-foreground">{r._count!.dues} aidat kaydı</div>
                    )}
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline" className={cn('text-[10px]', r.type === 'mal_sahibi' ? 'text-emerald-600 bg-emerald-50 border-emerald-200' : 'text-sky-600 bg-sky-50 border-sky-200')}>
                      {RESIDENT_TYPE_LABELS[r.type] ?? r.type}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    {r.apartment ? (
                      <span className="flex items-center gap-1">
                        <Home className="w-3 h-3 text-muted-foreground" />
                        {r.apartment.block?.name} {r.apartment.number}
                      </span>
                    ) : (
                      <span className="text-muted-foreground/60 italic">Atanmamış</span>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {r.phone && <div className="text-xs flex items-center gap-1"><Phone className="w-3 h-3" />{r.phone}</div>}
                    {r.email && <div className="text-xs flex items-center gap-1"><Mail className="w-3 h-3" />{r.email}</div>}
                    {!r.phone && !r.email && <span className="text-muted-foreground/40">—</span>}
                  </TableCell>
                  <TableCell className="text-right">
                    <Badge variant="outline" className={cn('text-[10px]', r.hasPassword ? 'text-violet-600 bg-violet-50 border-violet-200' : 'text-muted-foreground')}>
                      {r.hasPassword ? 'Şifreli' : 'Yok'}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-center">
                    <div className="flex items-center justify-center gap-2">
                      <Switch
                        checked={r.isActive}
                        onCheckedChange={() => void handleToggleActive(r)}
                        title={r.isActive ? 'Devre dışı bırak' : 'Aktifleştir'}
                      />
                      <span className="text-[10px] text-muted-foreground hidden sm:inline">{r.isActive ? 'Aktif' : 'Pasif'}</span>
                    </div>
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap">
                    <Button size="icon" variant="ghost" className="h-7 w-7 text-violet-600" title="Portal şifresi ata"
                      onClick={() => { setPwResident(r); setPwValue('') }}>
                      <KeyRound className="w-3.5 h-3.5" />
                    </Button>
                    <Button size="icon" variant="ghost" className="h-7 w-7" title="Düzenle"
                      onClick={() => { setEditResident(r); setDialogOpen(true) }}>
                      <Pencil className="w-3.5 h-3.5" />
                    </Button>
                    <Button size="icon" variant="ghost" className="h-7 w-7 text-red-600 hover:text-red-700" title="Sil"
                      onClick={() => setDeleteResident(r)}>
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {/* Sakin Ekle/Düzenle Dialog */}
      <ResidentFormDialog
        open={dialogOpen}
        onOpenChange={(v) => { setDialogOpen(v); if (!v) setEditResident(null) }}
        editResident={editResident}
        siteId={siteId}
        apartments={apartmentsData?.items ?? []}
      />

      {/* Portal Şifresi Dialog */}
      <Dialog open={pwResident != null} onOpenChange={(v) => { if (!v) { setPwResident(null); setPwValue('') } }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-violet-500" /> Portal Şifresi
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              <span className="font-medium text-foreground">{pwResident?.name}</span> için sakin portalı
              (telefon + şifre ile giriş) şifresi belirleyin. Sakin bu şifre ile aidatlarını ve duyurularını
              görüntüleyebilir.
            </p>
            <div>
              <Label className="text-xs">Şifre (en az 4 karakter)</Label>
              <Input
                type="text"
                value={pwValue}
                onChange={(e) => setPwValue(e.target.value)}
                placeholder="Örn: 1234"
                autoFocus
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setPwResident(null); setPwValue('') }}>İptal</Button>
            <Button className="bg-violet-600 hover:bg-violet-700" onClick={handleSetPassword} disabled={pwSaving || pwValue.trim().length < 4}>
              {pwSaving ? 'Kaydediliyor...' : 'Kaydet'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Silme Onayı */}
      <AlertDialog open={deleteResident != null} onOpenChange={(v) => { if (!v) setDeleteResident(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Sakini Sil</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteResident && (
                <>
                  <span className="font-medium">{deleteResident.name}</span> adlı sakini silmek üzerisiniz.
                  Daire ataması boşalacak; sakinin aidat ve şikayet kayıtları da silinecek. Bu işlem geri alınamaz.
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
// Sakin ekleme/düzenleme formu
// ============================================================
function ResidentFormDialog({
  open, onOpenChange, editResident, siteId, apartments,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  editResident: ResidentRow | null
  siteId: string
  apartments: ApartmentOption[]
}) {
  const qc = useQueryClient()
  const [form, setForm] = useState({ name: '', email: '', phone: '', type: 'mal_sahibi', apartmentId: '', password: '' })
  const [saving, setSaving] = useState(false)

  // Dialog her açıldığında formu düzenlenecek kayıtla doldur
  const [lastOpen, setLastOpen] = useState(false)
  if (open !== lastOpen) {
    setLastOpen(open)
    if (open) {
      setForm({
        name: editResident?.name ?? '',
        email: editResident?.email ?? '',
        phone: editResident?.phone ?? '',
        type: editResident?.type ?? 'mal_sahibi',
        apartmentId: editResident?.apartment?.id ?? '',
        password: '',
      })
    }
  }

  const handleSave = async () => {
    if (!form.name.trim()) {
      toast.error('Sakin adı gerekli')
      return
    }
    setSaving(true)
    try {
      if (editResident) {
        await apiPatch(`/api/site/${siteId}/residents/${editResident.id}`, {
          name: form.name.trim(),
          email: form.email.trim() || null,
          phone: form.phone.trim() || null,
          type: form.type,
          // Boş bırakılırsa mevcut atama korunur; 'bos' seçilirse atanmamış yapılır
          ...(form.apartmentId === 'bos' ? { apartmentId: null } : form.apartmentId ? { apartmentId: form.apartmentId } : {}),
          ...(form.password.trim() ? { password: form.password.trim() } : {}),
        })
        toast.success('Sakin güncellendi')
      } else {
        await apiPost(`/api/site/${siteId}/residents`, {
          name: form.name.trim(),
          email: form.email.trim() || undefined,
          phone: form.phone.trim() || undefined,
          type: form.type,
          apartmentId: form.apartmentId === 'bos' ? undefined : (form.apartmentId || undefined),
          password: form.password.trim() || undefined,
        })
        toast.success('Sakin eklendi')
      }
      qc.invalidateQueries({ queryKey: ['site-residents', siteId] })
      qc.invalidateQueries({ queryKey: ['apartments', siteId] })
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
          <DialogTitle>{editResident ? 'Sakini Düzenle' : 'Yeni Sakin'}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label className="text-xs">Ad Soyad *</Label>
            <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Örn: Ahmet Yılmaz" />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label className="text-xs">Telefon</Label>
              <Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="+90 5xx..." />
            </div>
            <div>
              <Label className="text-xs">E-posta</Label>
              <Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="ornek@eposta.com" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label className="text-xs">Tip</Label>
              <Select value={form.type} onValueChange={(v) => setForm({ ...form, type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="mal_sahibi">Mal Sahibi</SelectItem>
                  <SelectItem value="kiraci">Kiracı</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Daire</Label>
              <Select value={form.apartmentId || 'bos'} onValueChange={(v) => setForm({ ...form, apartmentId: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent className="max-h-64">
                  <SelectItem value="bos">Atanmamış</SelectItem>
                  {apartments.map(a => (
                    <SelectItem key={a.id} value={a.id} disabled={!!a.resident && a.resident.id !== editResident?.id}>
                      {a.block?.name} {a.number}{a.resident && a.resident.id !== editResident?.id ? ` (dolu: ${a.resident.name})` : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div>
            <Label className="text-xs">Portal Şifresi {editResident && <span className="text-muted-foreground">(değiştirmek istemiyorsanız boş bırakın)</span>}</Label>
            <Input type="text" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} placeholder="Sakin portalı için şifre" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>İptal</Button>
          <Button className="bg-emerald-600 hover:bg-emerald-700" onClick={handleSave} disabled={saving || !form.name.trim()}>
            {saving ? 'Kaydediliyor...' : (editResident ? 'Güncelle' : 'Ekle')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
