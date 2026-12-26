import type { Prisma } from '@prisma/client'
import { db } from '@/lib/db'

// ============================================================
// SATIŞ STOĞU: her satış stoktan TAM BİR KEZ düşer.
//
// Fatura kesilince stok fatura adına düşer. Aynı siparişin irsaliyesi sevk
// edilince düşüşün sahibi irsaliye olur (mal fiilen çıkmıştır): faturanın
// düşüşü geri alınır, irsaliyeninki yazılır. Böylece
//   · fatura + irsaliye birlikte iki kez düşmez,
//   · sevk edilmiş malın faturası iptal edilince stok yanlışlıkla geri gelmez.
// Geri alma her zaman o belgenin hareketlerindeki NET miktar kadardır.
// ============================================================

type Tx = Prisma.TransactionClient
type StockLine = { productId?: string | null; qty: number }

// Kullanıcıya olduğu gibi gösterilebilen iş kuralı hatası (rota 400 döner)
export class StockError extends Error {}

const round = (n: number) => Math.round(n * 1e6) / 1e6

export async function shippedViaIrsaliye(
  quoteId?: string | null,
  orderId?: string | null,
  client: Tx = db,
): Promise<boolean> {
  const where: Record<string, unknown> = {
    status: { in: ['sevk_edildi', 'teslim_edildi'] },
  }
  if (orderId) {
    where.orderId = orderId
  } else if (quoteId) {
    where.order = { quoteId }
  } else {
    return false
  }
  const count = await client.irsaliye.count({ where })
  return count > 0
}

// Aynı ürün birden çok satırda olabilir: miktarlar ürün başına toplanır
function perProduct(lines: StockLine[]) {
  const need = new Map<string, number>()
  for (const l of lines) {
    if (l.productId) need.set(l.productId, round((need.get(l.productId) ?? 0) + l.qty))
  }
  return need
}

async function move(
  tx: Tx,
  type: 'cikis' | 'giris',
  productId: string,
  quantity: number,
  ref: { refType: string; refId: string; reason: string },
) {
  await tx.stockMovement.create({ data: { productId, quantity, type, ...ref } })
  const { stock } = await tx.product.findUniqueOrThrow({ where: { id: productId }, select: { stock: true } })
  await tx.product.update({
    where: { id: productId },
    data: { stock: round(stock + (type === 'giris' ? quantity : -quantity)) },
  })
}

// Belgenin şu an stoktan düşülü tuttuğu net miktar (ürün başına)
async function netOut(tx: Tx, refTypes: string[], refId: string) {
  const net = new Map<string, number>()
  const rows = await tx.stockMovement.findMany({ where: { refType: { in: refTypes }, refId } })
  for (const m of rows) {
    net.set(m.productId, round((net.get(m.productId) ?? 0) + (m.type === 'cikis' ? m.quantity : -m.quantity)))
  }
  return { net, touched: rows.length > 0 }
}

const INVOICE_REFS = ['invoice', 'invoice_cancel']

export async function deductInvoiceStock(
  tx: Tx,
  invoice: { id: string; tenantId: string; number: string },
  lines: StockLine[],
) {
  for (const [productId, qty] of perProduct(lines)) {
    if (qty === 0) continue
    const product = await tx.product.findFirst({
      where: { id: productId, tenantId: invoice.tenantId },
      select: { stock: true, name: true, unit: true },
    })
    if (!product) throw new StockError('Fatura kalemindeki ürün bulunamadı')
    if (product.stock < qty) {
      throw new StockError(`Yetersiz stok: ${product.name} (mevcut ${product.stock} ${product.unit}, istenen ${qty})`)
    }
    await move(tx, 'cikis', productId, qty, {
      refType: 'invoice', refId: invoice.id, reason: `Fatura: ${invoice.number}`,
    })
  }
}

export async function restoreInvoiceStock(tx: Tx, invoice: { id: string; number: string }, why: string) {
  const { net } = await netOut(tx, INVOICE_REFS, invoice.id)
  for (const [productId, qty] of net) {
    if (qty > 0) {
      await move(tx, 'giris', productId, qty, {
        refType: 'invoice_cancel', refId: invoice.id, reason: `${why} (${invoice.number})`,
      })
    }
  }
}

// İptalden dönen fatura: stoğu daha önce bu fatura düşmüşse ve mal o arada
// irsaliyeyle çıkmamışsa yeniden düşülür
export async function reopenInvoiceStock(
  tx: Tx,
  invoice: { id: string; tenantId: string; number: string; orderId: string | null },
) {
  const { touched } = await netOut(tx, INVOICE_REFS, invoice.id)
  if (!touched) return
  const quote = await tx.quote.findFirst({ where: { invoiceId: invoice.id }, select: { id: true } })
  if (await shippedViaIrsaliye(quote?.id, invoice.orderId, tx)) return
  await deductInvoiceStock(tx, invoice, await tx.invoiceLine.findMany({ where: { invoiceId: invoice.id } }))
}

// Sevkiyat: eldeki kadar düşer (negatife inmez). Dönen değer: hareket sayısı
export async function shipIrsaliyeStock(
  tx: Tx,
  irsaliye: { id: string; tenantId: string; number: string; orderId: string | null },
) {
  if (irsaliye.orderId) {
    const invoices = await tx.invoice.findMany({
      where: { OR: [{ orderId: irsaliye.orderId }, { fromQuotes: { some: { order: { id: irsaliye.orderId } } } }] },
      select: { id: true, number: true },
    })
    for (const inv of invoices) await restoreInvoiceStock(tx, inv, `Stok çıkışı ${irsaliye.number} irsaliyesine devredildi`)
  }
  let moved = 0
  const lines = await tx.irsaliyeLine.findMany({ where: { irsaliyeId: irsaliye.id } })
  for (const [productId, qty] of perProduct(lines)) {
    const product = await tx.product.findFirst({
      where: { id: productId, tenantId: irsaliye.tenantId },
      select: { stock: true },
    })
    const out = product ? Math.min(qty, product.stock) : 0
    if (out <= 0) continue
    await move(tx, 'cikis', productId, out, {
      refType: 'irsaliye', refId: irsaliye.id, reason: `İrsaliye sevkiyatı: ${irsaliye.number}`,
    })
    moved++
  }
  return moved
}

export async function unshipIrsaliyeStock(tx: Tx, irsaliye: { id: string; number: string }) {
  let moved = 0
  const { net } = await netOut(tx, ['irsaliye'], irsaliye.id)
  for (const [productId, qty] of net) {
    if (qty <= 0) continue
    await move(tx, 'giris', productId, qty, {
      refType: 'irsaliye', refId: irsaliye.id, reason: `İrsaliye geri alındı: ${irsaliye.number}`,
    })
    moved++
  }
  return moved
}

// createInvoice(...).catch(asStockError): iş kuralı hatasını değere çevirir,
// beklenmeyen hatayı olduğu gibi yukarı bırakır
export function asStockError(e: unknown): StockError {
  if (e instanceof StockError) return e
  throw e
}
