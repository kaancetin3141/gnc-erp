import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { getSession, ok, err } from '@/lib/api-utils'
import { writeAuditLog } from '@/lib/auth'
import { applyLateFees, LATE_FEE_PCT } from '@/lib/late-fees'

// TENANT İZOLASYONU: site bu tenant'a ait mi? (dues/route.ts checkSite deseni)
function checkSite(site: { tenantId: string } | null, tenantId: string, isSuperadmin: boolean) {
  if (!site) return false
  return site.tenantId === tenantId || isSuperadmin
}

// POST — gecikme zammı hesapla
//
// Kural:
//   - status='odenmedi' AND dueDate < bugun → status='gecikti' yap
//   - status='gecikti' AND lateFee=0 (henüz uygulanmamış) → lateFee = kalan borç * 0.05
//     (kümülatif değil — bir kere uygulama yeterli)
//
// Yanıt: { markedLate: number, lateFeeApplied: number, totalLateFee: number }
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession(req)
  if (!user) return err('Oturum açmanız gerekli', 401)
  if (!user.permissions.includes('site.manage') && user.role !== 'superadmin') {
    return err('Bu işlem için yetkiniz yok', 403)
  }

  const { id } = await params

  const site = await db.site.findUnique({ where: { id } })
  if (!checkSite(site, user.tenantId, user.role === 'superadmin')) return err('Site bulunamadı', 404)

  const { markedLate, lateFeeApplied, totalLateFee } = await applyLateFees(id)

  await writeAuditLog({
    tenantId: user.tenantId,
    actorId: user.id,
    action: 'update',
    entity: 'dues',
    entityId: id,
    after: { markedLate, lateFeeApplied, totalLateFee, lateFeePct: LATE_FEE_PCT },
  })

  return ok({
    markedLate,
    lateFeeApplied,
    totalLateFee,
    message: `${markedLate} aidat gecikti olarak işaretlendi, ${lateFeeApplied} aidata %5 gecikme zammı uygulandı (${totalLateFee.toFixed(2)} ₺)`,
  })
}
