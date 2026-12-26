import { db } from '@/lib/db'

export const LATE_FEE_PCT = 0.05
const round2 = (n: number) => Math.round(n * 100) / 100

// Vadesi geçen aidatları 'gecikti' yapar ve bir kez %5 zam uygular.
// Zam, ödenmemiş kalan tutar üzerinden hesaplanır; yöneticinin notu korunur.
export async function applyLateFees(siteId: string) {
  const now = new Date()
  const { count: markedLate } = await db.dues.updateMany({
    where: { siteId, status: 'odenmedi', dueDate: { lt: now } },
    data: { status: 'gecikti' },
  })
  const late = await db.dues.findMany({
    where: { siteId, status: 'gecikti', lateFee: 0 },
    select: { id: true, amount: true, paidAmount: true, notes: true },
  })

  let lateFeeApplied = 0
  let totalLateFee = 0
  for (const d of late) {
    const fee = round2((d.amount - (d.paidAmount ?? 0)) * LATE_FEE_PCT)
    if (fee <= 0) continue
    const note = `Gecikme zammı: %${LATE_FEE_PCT * 100} uygulandı`
    await db.dues.update({
      where: { id: d.id },
      data: { lateFee: fee, lateFeeAppliedAt: now, notes: d.notes ? `${d.notes}\n${note}` : note },
    })
    lateFeeApplied += 1
    totalLateFee = round2(totalLateFee + fee)
  }
  return { markedLate, lateFeeApplied, totalLateFee }
}
