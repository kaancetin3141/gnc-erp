import type { Invoice, Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { nextInvoiceNumber } from '@/lib/doc-number'
import { deductInvoiceStock, shippedViaIrsaliye, StockError } from '@/lib/stock-utils'
import { withLock } from '@/lib/with-lock'
import { dayKey } from '@/lib/cashflow'
import type { RepeatEvery } from '@/lib/recurring'

type Tx = Prisma.TransactionClient

export interface InvoiceLineDraft {
  productId: string | null
  description: string
  qty: number
  unitPrice: number
  taxRate: number
  lineTotal: number
  weightPerUnit: number | null
  weightUnit: string | null
  totalWeight: number | null
  color: string | null
}

// Fatura + numara + teklif bağı + stok çıkışı: ya hepsi yazılır ya hiçbiri.
// Yetersiz stokta StockError fırlatır.
export function createInvoice(
  data: Omit<Prisma.InvoiceUncheckedCreateInput, 'number' | 'lines'>,
  lines: InvoiceLineDraft[],
  // deductStock: false → stok, sipariş sevk edilince düşer (proforma onayı)
  // repeat: aynı fatura bu aralıkla tekrar kesilecek · plan: fatura bu planın sıradaki dönemi
  opts: { quoteId?: string; deductStock?: boolean; repeat?: RepeatEvery; plan?: { id: string; count: number } } = {},
) {
  return withLock(`invoice:${data.tenantId}`, () =>
    db.$transaction(async (tx) => {
      let orderId = data.orderId ?? null
      if (opts.quoteId) {
        const quote = await tx.quote.findUnique({
          where: { id: opts.quoteId },
          select: { invoiceId: true, order: { select: { id: true, invoice: { select: { id: true } } } } },
        })
        if (quote?.invoiceId) throw new StockError('Bu teklif zaten faturalandırılmış')
        // Siparişi de bağla: yoksa sipariş ekranı ikinci bir fatura keser
        if (!orderId && quote?.order && !quote.order.invoice) orderId = quote.order.id
      }

      if (opts.plan) {
        // İki sekmeden aynı dönem iki kez kesilmesin
        const claimed = await tx.recurringInvoice.updateMany({ where: { ...opts.plan, active: true }, data: { count: { increment: 1 } } })
        if (!claimed.count) throw new StockError('Bu dönem zaten kesilmiş ya da plan durdurulmuş')
      }
      if (opts.repeat) {
        const startDay = dayKey(new Date(data.issueDate ?? Date.now()))
        await tx.recurringInvoice.create({
          data: {
            tenantId: data.tenantId, customerId: data.customerId, currency: data.currency, every: opts.repeat, startDay,
            dueDays: data.dueDate ? Math.max(0, Math.round((Date.parse(dayKey(new Date(data.dueDate))) - Date.parse(startDay)) / 86_400_000)) : null,
            lines: JSON.stringify(lines),
          },
        })
      }

      const invoice = await tx.invoice.create({
        data: {
          ...data,
          orderId,
          number: await nextInvoiceNumber(data.tenantId, tx),
          lines: {
            create: lines.map((l) => ({
              productId: l.productId,
              description: l.description,
              qty: l.qty,
              unitPrice: l.unitPrice,
              taxRate: l.taxRate,
              lineTotal: l.lineTotal,
              weightPerUnit: l.weightPerUnit,
              weightUnit: l.weightUnit,
              totalWeight: l.totalWeight,
              color: l.color,
            })),
          },
        },
        include: { customer: { select: { id: true, name: true } }, lines: true },
      })
      if (opts.quoteId) {
        await tx.quote.update({ where: { id: opts.quoteId }, data: { status: 'faturalandi', invoiceId: invoice.id } })
      }
      if (opts.deductStock !== false && !(await shippedViaIrsaliye(opts.quoteId, orderId, tx))) {
        await deductInvoiceStock(tx, invoice, lines)
      }
      return invoice
    }),
  )
}

// Kasadaki tahsilat kaydını faturanın ödenme durumuna eşitler.
// Kayıt yazılamayan dövizli tahsilatta kullanıcıya gösterilecek uyarıyı döner.
export async function syncInvoiceCash(tx: Tx, invoice: Invoice, paid: boolean, userId: string): Promise<string | null> {
  const rows = await tx.cashTransaction.findMany({ where: { refType: 'invoice', refId: invoice.id } })
  const perAccount = new Map<string, number>()
  for (const r of rows) {
    perAccount.set(r.accountId, (perAccount.get(r.accountId) ?? 0) + (r.type === 'gelir' ? r.amount : -r.amount))
  }
  const collected = [...perAccount].filter(([, amount]) => amount > 0.005)
  const base = { tenantId: invoice.tenantId, refType: 'invoice', refId: invoice.id, userId }

  if (!paid) {
    for (const [accountId, amount] of collected) {
      await tx.cashTransaction.create({
        data: {
          ...base, accountId, type: 'gider', category: 'Fatura Tahsilat İadesi',
          amount: Math.round(amount * 100) / 100,
          description: `${invoice.number} nolu fatura — ödeme geri alındı`,
        },
      })
    }
    return null
  }

  if (collected.length > 0 || invoice.total <= 0) return null
  let account = await tx.cashAccount.findFirst({
    where: { tenantId: invoice.tenantId, type: 'kasa', archived: false, currency: invoice.currency },
    orderBy: { createdAt: 'asc' },
  })
  if (!account && invoice.currency !== 'TRY') {
    return `Fatura ödendi işaretlendi ama kasaya yazılmadı: ${invoice.currency} kasanız yok. Kasa ekranından ${invoice.currency} kasası açıp tahsilatı ekleyin.`
  }
  account ??= await tx.cashAccount.create({ data: { tenantId: invoice.tenantId, name: 'Ana Kasa', type: 'kasa' } })
  await tx.cashTransaction.create({
    data: {
      ...base, accountId: account.id, type: 'gelir', category: 'Fatura Tahsilatı',
      amount: invoice.total,
      description: `${invoice.number} nolu fatura tahsil edildi`,
    },
  })
  return null
}
