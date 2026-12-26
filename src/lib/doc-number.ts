import type { Prisma } from '@prisma/client'
import { db } from '@/lib/db'

// Belge numaraları: FAT-2026-001, SIP-2026-014 ...
// Sıra SAYISAL en büyük numaradan devam eder. Metin sıralaması 999'dan sonra
// takılır ("999" > "1000"), kayıt sayısı ise silinen belgede numarayı tekrarlatır.

type Client = Prisma.TransactionClient

export function nextNumber(existing: (string | null)[], prefix: string, pad = 3): string {
  let max = 0
  for (const n of existing) {
    if (!n?.startsWith(prefix)) continue
    const seq = Number(n.slice(prefix.length))
    if (Number.isInteger(seq) && seq > max) max = seq
  }
  return `${prefix}${String(max + 1).padStart(pad, '0')}`
}

const yearly = (prefix: string) => `${prefix}-${new Date().getFullYear()}-`

export async function nextInvoiceNumber(tenantId: string, client: Client = db) {
  const prefix = yearly('FAT')
  const rows = await client.invoice.findMany({ where: { tenantId, number: { startsWith: prefix } }, select: { number: true } })
  return nextNumber(rows.map((r) => r.number), prefix)
}

export async function nextPackingListNumber(tenantId: string, client: Client = db) {
  const prefix = yearly('CL')
  const rows = await client.invoice.findMany({
    where: { tenantId, packingListNo: { startsWith: prefix } },
    select: { packingListNo: true },
  })
  return nextNumber(rows.map((r) => r.packingListNo), prefix)
}

export async function nextQuoteNumber(tenantId: string, kind: 'TKL' | 'PRO', client: Client = db) {
  const prefix = yearly(kind)
  const rows = await client.quote.findMany({ where: { tenantId, number: { startsWith: prefix } }, select: { number: true } })
  return nextNumber(rows.map((r) => r.number), prefix)
}

export async function nextOrderNumber(tenantId: string, client: Client = db) {
  const prefix = yearly('SIP')
  const rows = await client.order.findMany({ where: { tenantId, number: { startsWith: prefix } }, select: { number: true } })
  return nextNumber(rows.map((r) => r.number), prefix)
}

export async function nextIrsaliyeNumber(tenantId: string, client: Client = db) {
  const prefix = yearly('IRS')
  const rows = await client.irsaliye.findMany({ where: { tenantId, number: { startsWith: prefix } }, select: { number: true } })
  return nextNumber(rows.map((r) => r.number), prefix)
}

export async function nextExportDocNumber(tenantId: string, kind: string, client: Client = db) {
  const prefix = yearly(kind)
  const rows = await client.exportDoc.findMany({ where: { tenantId, number: { startsWith: prefix } }, select: { number: true } })
  return nextNumber(rows.map((r) => r.number), prefix)
}

// Personel kodu: P-0001
export async function nextEmployeeCode(tenantId: string) {
  const rows = await db.user.findMany({ where: { tenantId, employeeCode: { startsWith: 'P-' } }, select: { employeeCode: true } })
  return nextNumber(rows.map((r) => r.employeeCode), 'P-', 4)
}
