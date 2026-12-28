import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { writeIfSlotFree } from '@/lib/appointment-booking'
import { getSession, requireAuth, ok, err } from '@/lib/api-utils'
import { timeOffCoversRange, timeOffLabel, findClosureConflict } from '@/lib/appointment-timeoff'
import { getAppointmentContext, hasNoScope } from '@/lib/appointment-perms'

// PATCH — randevu güncelle (durum + tüm düzenleme alanları)
// Usta/çırak: YALNIZ kendi randevusunu güncelleyebilir; personel
// atamasını değiştiremez (başkasına devredemez / üzerinden alamaz).
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string; appointmentId: string }> }) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr

  const { id, appointmentId } = await params

  // Tenant sahipliği kontrolü
  const provider = await db.serviceProvider.findUnique({ where: { id }, select: { tenantId: true } })
  if (!provider) return err('İşletme bulunamadı', 404)
  if (provider.tenantId !== user!.tenantId && user!.role !== 'superadmin') return err('Erişim reddedildi', 403)

  const ctx = await getAppointmentContext(user!, id)
  if (!ctx) return err('İşletme bulunamadı', 404)
  if (hasNoScope(ctx)) return err('Bu işletmede personel kaydınız yok', 403)

  const existing = await db.appointment.findUnique({ where: { id: appointmentId } })
  if (!existing || existing.providerId !== id) return err('Randevu bulunamadı', 404)

  // Usta/çırak: yalnız kendi randevusu
  if (ctx.myStaffId && existing.staffId !== ctx.myStaffId) {
    return err('Bu randevu size ait değil — yalnızca kendi randevularınızı yönetebilirsiniz', 403)
  }

  const body = await req.json()
  const {
    status, notes, reminderSent,
    staffId, serviceId, customerName, customerPhone, customerEmail, customerNote, date, force,
  } = body as {
    status?: string
    notes?: string
    reminderSent?: boolean
    staffId?: string | null
    serviceId?: string | null
    customerName?: string
    customerPhone?: string
    customerEmail?: string | null
    customerNote?: string | null
    date?: string
    force?: boolean
  }

  // Usta/çırak: personel ataması değiştirilemez
  if (ctx.myStaffId && staffId !== undefined && staffId !== ctx.myStaffId) {
    return err('Randevuyu başka personele devredemezsiniz — işletme sahibine bildirin', 403)
  }

  const validStatuses = ['beklemede', 'onaylandi', 'reddedildi', 'tamamlandi', 'iptal', 'gelmedi']
  if (status && !validStatuses.includes(status)) return err('Geçersiz durum', 400)

  const updateData: Record<string, unknown> = {}
  if (status) updateData.status = status
  if (notes !== undefined) updateData.notes = notes
  if (typeof reminderSent === 'boolean') updateData.reminderSent = reminderSent
  if (customerName !== undefined) updateData.customerName = customerName
  if (customerPhone !== undefined) updateData.customerPhone = customerPhone
  if (customerEmail !== undefined) updateData.customerEmail = customerEmail || null
  if (customerNote !== undefined) updateData.customerNote = customerNote || null

  // Personel — 'any' → null (herhangi biri)
  if (staffId !== undefined) {
    if (!staffId || staffId === 'any') {
      updateData.staffId = null
    } else {
      const staff = await db.staff.findUnique({ where: { id: staffId } })
      if (!staff || staff.providerId !== id) return err('Personel bulunamadı', 400)
      updateData.staffId = staffId
    }
  }

  // Hizmet + tarih — bitiş zamanı ve fiyat yeniden hesaplanır
  // Tip: `let service = null` yerine Prisma dönen gerçek tip (never tuzağını önler)
  let service: Awaited<ReturnType<typeof db.service.findUnique>> = null
  if (serviceId !== undefined) {
    if (!serviceId) {
      updateData.serviceId = null
    } else {
      service = await db.service.findUnique({ where: { id: serviceId } })
      if (!service || service.providerId !== id) return err('Hizmet bulunamadı', 400)
      updateData.serviceId = serviceId
    }
  } else if (existing.serviceId) {
    service = await db.service.findUnique({ where: { id: existing.serviceId } })
  }

  if (date !== undefined) {
    const startTime = new Date(date)
    if (isNaN(startTime.getTime())) return err('Geçersiz tarih', 400)
    updateData.date = startTime
    // Saat değiştiyse yeni saat için hatırlatma yeniden gönderilir
    if (startTime.getTime() !== existing.date.getTime()) updateData.reminderSentAt = null
  }

  // PROGRAM DEĞİŞİKLİĞİ (R3) — tarih, hizmet VEYA personel değişince:
  //   · endTime her zaman yeni hizmetin süresine göre yeniden hesaplanır
  //     (yalnız hizmet değişse bile — 30dk randevu 120dk hizmete çevrilirse
  //     eski bitiş saati kalırsa sonraki çakışma kontrolleri yanlış çalışırdı)
  //   · personel DEĞİŞİMİNDE de çakışma + izin kontrolü yapılır
  //     (daha önce yalnız tarih değişiminde kontrol ediliyordu)
  const startChanged = date !== undefined
  const serviceChanged = serviceId !== undefined
  const staffChanged = staffId !== undefined
  // İptalden dönen randevunun saati bu arada dolmuş olabilir: aynı kontroller geçerli
  const isActive = (s: string) => s === 'beklemede' || s === 'onaylandi'
  const reactivated = !!status && isActive(status) && !isActive(existing.status) && existing.status !== 'tamamlandi'
  let slot: Parameters<typeof writeIfSlotFree>[0] | null = null
  if (startChanged || serviceChanged || staffChanged || reactivated) {
    const effStart = (updateData.date instanceof Date ? updateData.date : existing.date)
    const duration = service?.duration || 30
    const newEnd = new Date(effStart.getTime() + duration * 60 * 1000)
    updateData.endTime = newEnd

    const effStaffId = (updateData.staffId !== undefined ? updateData.staffId : existing.staffId) as string | null

    // Çakışma kontrolü — aynı personelde örtüşen randevu var mı?
    // (force=true ile atlanır; sürükle-bırak güvenli taşıma için önce reddeder)
    // NULL endTime kayıtları da yakalanır (R2): bitişi kendi hizmet süresinden
    // türetilir, sorguda elenmez.
    if (effStaffId && !force) {
      slot = { providerId: id, staffId: effStaffId, start: effStart, end: newEnd, excludeId: appointmentId }
      const candidates = await db.appointment.findMany({
        where: {
          providerId: id,
          staffId: effStaffId,
          id: { not: appointmentId },
          status: { in: ['beklemede', 'onaylandi'] },
          date: { lt: newEnd },
          OR: [{ endTime: { gt: effStart } }, { endTime: null }],
        },
        select: { customerName: true, date: true, endTime: true, service: { select: { duration: true } } },
      })
      const conflicts = candidates.filter((c) => {
        const cEnd = c.endTime ? new Date(c.endTime) : new Date(c.date.getTime() + (c.service?.duration || 30) * 60_000)
        return c.date < newEnd && effStart < cEnd
      })
      if (conflicts.length > 0) {
        const c = conflicts[0]
        const cTime = new Date(c.date).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })
        return err(`Çakışma: ${c.customerName} (${cTime}) randevusu ile örtüşüyor`, 409)
      }
    }

    // PERSONEL İZİN KONTROLÜ — taşınan/atanan personel bu aralıkta izinliyse engelle
    if (effStaffId) {
      const timeOffs = await db.staffTimeOff.findMany({
        where: {
          providerId: id,
          staffId: effStaffId,
          date: {
            gte: new Date(effStart.getTime() - 24 * 60 * 60_000),
            lte: new Date(newEnd.getTime() + 24 * 60 * 60_000),
          },
        },
      })
      const hit = timeOffs.find((t) => timeOffCoversRange(t, effStart.getTime(), newEnd.getTime()))
      if (hit) {
        return err(`Personel bu saatte izinli (${timeOffLabel(hit)}) — randevu izinli personele taşınamaz`, 409)
      }
    }

    // İŞLETME TATİLİ KONTROLÜ (POST'taki kuralın PATCH karşılığı):
    // POST "force bile aşamaz" derken PATCH'te kontrol yoktu — sürükle-bırak ve
    // doğrudan API çağrısıyla randevu tatil gününe sessizce taşınabiliyordu.
    const closures = await db.providerClosure.findMany({
      where: {
        providerId: id,
        date: {
          gte: new Date(effStart.getTime() - 24 * 60 * 60_000),
          lte: new Date(newEnd.getTime() + 24 * 60 * 60_000),
        },
      },
    })
    const closureHit = findClosureConflict(closures, effStart.getTime(), newEnd.getTime())
    if (closureHit) {
      return err(`İşletme bu saatte kapalı (${timeOffLabel(closureHit)}) — randevu tatil gününe taşınamaz`, 409)
    }
  }
  // Fiyat kuralı: hizmet değiştiyse yeni fiyat, KALDIRILDIYSA 0 (eski fiyat kalırdı)
  if (serviceId !== undefined) {
    updateData.price = service ? service.price : 0
  }

  const write = () => db.appointment.update({
    where: { id: appointmentId },
    data: updateData,
    include: {
      staff: { select: { id: true, name: true } },
      service: { select: { id: true, name: true, duration: true, price: true } },
    },
  })
  const updated = slot ? await writeIfSlotFree(slot, write) : await write()
  if (!updated) return err('Seçilen zaman dolu, lütfen başka saat deneyin', 409)

  // Üyelik entegrasyonu: randevu tamamlandığında müşterinin aktif paketinden 1 seans düş
  let packageUsed: { id: string; remaining: number; packageName: string } | null = null
  if (status === 'tamamlandi' && existing.status !== 'tamamlandi') {
    try {
      // ÇİFT DÜŞÜM KORUMASI (R4): bu randevu için daha önce seans düşülmüşse
      // (tamamlandı → iptal → tamamlandı döngüsünde) tekrar düşülmez.
      const alreadyUsed = await db.memberPackageUsage.findFirst({
        where: { appointmentId: existing.id },
      })
      if (!alreadyUsed) {
        const candidate = await db.memberPackage.findFirst({
          where: {
            tenantId: user!.tenantId,
            status: 'aktif',
            expiryDate: { gte: new Date() },
            // PAKET KAPSAMI (R4): paket bu işletmeye VEYA tenant geneline ait olmalı —
            // A işletmesinde satılan paket B işletmesindeki randevudan düşülmez.
            package: { OR: [{ providerId: id }, { providerId: null }] },
            ...(existing.customerId ? { customerId: existing.customerId } : {}),
            ...(existing.customerId
              ? {}
              : { customerName: { equals: existing.customerName } }),
          },
          orderBy: { expiryDate: 'asc' }, // en erken biten paketi harca
          include: { package: { select: { name: true } } },
        })
        if (
          candidate &&
          (candidate.sessionsTotal === 0 || candidate.sessionsUsed < candidate.sessionsTotal)
        ) {
          const [upd] = await db.$transaction([
            db.memberPackage.update({
              where: { id: candidate.id },
              data: {
                sessionsUsed: { increment: 1 },
                ...(candidate.sessionsTotal > 0 &&
                candidate.sessionsUsed + 1 >= candidate.sessionsTotal
                  ? { status: 'bitti' }
                  : {}),
              },
            }),
            db.memberPackageUsage.create({
              data: {
                packageId: candidate.id,
                appointmentId: existing.id,
                note: `Randevu tamamlandı: ${existing.customerName}`,
              },
            }),
          ])
          packageUsed = {
            id: upd.id,
            remaining: upd.sessionsTotal === 0 ? -1 : upd.sessionsTotal - upd.sessionsUsed,
            packageName: candidate.package.name,
          }
        }
      }
    } catch {
      // Üyelik entegrasyonu randevu akışını bloklamaz
    }
  }

  // DAMGA KARTI entegrasyonu: randevu İLK KEZ 'tamamlandi' olduğunda ve
  // randevu bir üyeye bağlıysa (memberId FK), işletmenin AKTİF damga
  // programı varsa üyenin kartına +1 damga basılır (kart yoksa oluşturulur).
  // Damga yalnız İLK geçişte basılır — zaten 'tamamlandi' olan randevu
  // tekrar güncellenirse çift damga basılmaz (yukarıdaki koşul garantiler).
  // Kart requiredStamps'e ulaşırsa otomatik sıfırlanır + ödül sayacı artar.
  let stampCardResult: {
    stamps: number; requiredStamps: number; rewardDescription: string; rewardWon: boolean
  } | null = null
  if (status === 'tamamlandi' && existing.status !== 'tamamlandi' && existing.memberId) {
    try {
      const setting = await db.stampCardSetting.findUnique({
        where: { providerId: id },
        select: { requiredStamps: true, rewardDescription: true, isActive: true },
      })
      if (setting && setting.isActive && setting.requiredStamps > 0) {
        const card = await db.stampCard.upsert({
          where: { providerId_memberId: { providerId: id, memberId: existing.memberId } },
          create: {
            providerId: id,
            memberId: existing.memberId,
            stamps: 1,
            lastStampAt: new Date(),
          },
          update: {
            stamps: { increment: 1 },
            lastStampAt: new Date(),
          },
          select: { id: true, stamps: true },
        })
        // requiredStamps'e ulaştıysa kartı sıfırla + ödülü kazanıldı say
        if (card.stamps >= setting.requiredStamps) {
          const redeemed = await db.stampCard.update({
            where: { id: card.id },
            data: { stamps: 0, redeemedCount: { increment: 1 } },
            select: { stamps: true },
          })
          stampCardResult = {
            stamps: redeemed.stamps,
            requiredStamps: setting.requiredStamps,
            rewardDescription: setting.rewardDescription,
            rewardWon: true,
          }
        } else {
          stampCardResult = {
            stamps: card.stamps,
            requiredStamps: setting.requiredStamps,
            rewardDescription: setting.rewardDescription,
            rewardWon: false,
          }
        }
      }
    } catch {
      // Damga kartı entegrasyonu randevu akışını bloklamaz
    }
  }

  return ok({ ...updated, packageUsed, stampCard: stampCardResult })
}

// DELETE — randevu iptal et
// Usta/çırak: yalnız kendi randevusunu iptal edebilir
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string; appointmentId: string }> }) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr

  const { id, appointmentId } = await params

  // Tenant sahipliği kontrolü
  const provider = await db.serviceProvider.findUnique({ where: { id }, select: { tenantId: true } })
  if (!provider) return err('İşletme bulunamadı', 404)
  if (provider.tenantId !== user!.tenantId && user!.role !== 'superadmin') return err('Erişim reddedildi', 403)

  const ctx = await getAppointmentContext(user!, id)
  if (!ctx) return err('İşletme bulunamadı', 404)
  if (hasNoScope(ctx)) return err('Bu işletmede personel kaydınız yok', 403)

  const existing = await db.appointment.findUnique({ where: { id: appointmentId } })
  if (!existing || existing.providerId !== id) return err('Randevu bulunamadı', 404)

  // Usta/çırak: yalnız kendi randevusu
  if (ctx.myStaffId && existing.staffId !== ctx.myStaffId) {
    return err('Bu randevu size ait değil — yalnızca kendi randevularınızı iptal edebilirsiniz', 403)
  }

  await db.appointment.update({
    where: { id: appointmentId },
    data: { status: 'iptal' },
  })

  return ok({ success: true })
}
