import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { getSession, requirePermission, ok, err } from '@/lib/api-utils'
import { writeAuditLog } from '@/lib/auth'
import { withLock } from '@/lib/with-lock'
import { STATUS_LABELS, isSettled, nextStatuses, paysInvoice } from '@/lib/cheques'

type Ctx = { params: Promise<{ id: string }> }

// PATCH { status, accountId?, endorsedTo? } — durum değiştir. Tahsil ve ödeme kasaya
// yazılır; geri alınınca aynı hareket silinir.
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const user = await getSession(req)
  const permErr = requirePermission(user, 'expenses.manage')
  if (permErr) return permErr
  const { id } = await params
  const tenantId = user!.tenantId
  const body = await req.json().catch(() => null)
  const status = String(body?.status ?? '')

  const cheque = await db.cheque.findFirst({ where: { id, tenantId } })
  if (!cheque) return err('Kayıt bulunamadı', 404)
  if (!nextStatuses(cheque.direction, cheque.status).includes(status)) {
    return err(`"${STATUS_LABELS[cheque.status]}" durumundan bu duruma geçilemez`, 409)
  }
  const endorsedTo = typeof body.endorsedTo === 'string' ? body.endorsedTo.trim().slice(0, 200) : ''
  if (status === 'ciro' && !endorsedTo) return err('Kime ciro edildiğini yazın')

  let accountId: string | null = null
  if (isSettled(status)) {
    const account = await db.cashAccount.findFirst({
      where: { id: String(body.accountId ?? ''), tenantId, archived: false },
    })
    if (!account) return err('Paranın girdiği ya da çıktığı hesabı seçin')
    if (account.currency !== cheque.currency) return err(`Hesabın para birimi ${cheque.currency} olmalı`)
    accountId = account.id
  }

  const updated = await withLock(`invoice:${tenantId}`, () => db.$transaction(async (tx) => {
    // Aynı anda iki tıklama kasaya iki kez yazmasın: yalnız durumu hâlâ aynı olan değişir
    const changed = await tx.cheque.updateMany({
      where: { id, tenantId, status: cheque.status },
      data: {
        status,
        settledAt: isSettled(status) ? new Date() : null,
        endorsedTo: status === 'ciro' ? endorsedTo : status === 'karsiliksiz' ? cheque.endorsedTo : null,
      },
    })
    if (changed.count === 0) return null
    if (cheque.invoiceId && paysInvoice(status) !== paysInvoice(cheque.status)) {
      await tx.invoice.updateMany({
        where: { id: cheque.invoiceId, tenantId, status: { not: 'iptal' } },
        data: paysInvoice(status) ? { status: 'odendi', paidDate: new Date() } : { status: 'odeme_bekliyor', paidDate: null },
      })
    }
    await tx.cashTransaction.deleteMany({ where: { tenantId, refType: 'cheque', refId: id } })
    if (accountId) {
      const incoming = cheque.direction === 'alinan'
      await tx.cashTransaction.create({
        data: {
          tenantId, accountId, amount: cheque.amount,
          type: incoming ? 'gelir' : 'gider',
          category: incoming ? 'tahsilat' : 'diğer',
          description: `${cheque.kind === 'senet' ? 'Senet' : 'Çek'} ${cheque.number}, ${cheque.party}`,
          refType: 'cheque', refId: id, userId: user!.id,
        },
      })
    }
    return tx.cheque.findUniqueOrThrow({ where: { id } })
  }))
  if (!updated) return err('Kayıt bu arada değişti, sayfayı yenileyin', 409)

  await writeAuditLog({
    tenantId, actorId: user!.id, action: 'update', entity: 'cheque', entityId: id,
    before: { status: cheque.status }, after: { status, accountId },
  })
  return ok(updated)
}

// DELETE — yanlış girilen kayıt; kasaya işlenmiş olan önce geri alınmalı
export async function DELETE(req: NextRequest, { params }: Ctx) {
  const user = await getSession(req)
  const permErr = requirePermission(user, 'expenses.manage')
  if (permErr) return permErr
  const { id } = await params
  const cheque = await db.cheque.findFirst({ where: { id, tenantId: user!.tenantId } })
  if (!cheque) return err('Kayıt bulunamadı', 404)
  if (isSettled(cheque.status) || (cheque.invoiceId && paysInvoice(cheque.status))) return err('Kasaya ya da faturaya işlenmiş kayıt silinemez, önce durumunu geri alın', 409)
  await db.cheque.delete({ where: { id } })
  await writeAuditLog({
    tenantId: user!.tenantId, actorId: user!.id, action: 'delete', entity: 'cheque', entityId: id, before: cheque,
  })
  return ok({ deleted: true })
}
