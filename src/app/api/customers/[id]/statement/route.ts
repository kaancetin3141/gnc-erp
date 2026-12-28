import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { canAccessResource, getSession, requirePermission, ok, err } from '@/lib/api-utils'
import { writeAuditLog } from '@/lib/auth'
import { customerStatement, type StatementSection } from '@/lib/customer-statement'
import {
  createPdf, pdfResponse, stampPageNumbers, nextPage, drawText, drawRight, drawLine, drawBox,
  fmtMoney, fmtDate, A4, MUTED, ZEBRA, rgb, tr,
} from '@/lib/pdf-server'

const DAY = /^\d{4}-\d{2}-\d{2}$/

// GET /api/customers/[id]/statement?from=&to=&format=pdf — müşteri cari ekstresi
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession(req)
  const permErr = requirePermission(user, 'erp.manage')
  if (permErr) return permErr
  if (user!.role === 'stock') return err('Erişim reddedildi', 403)

  const { id } = await params
  const customer = await db.customer.findUnique({
    where: { id },
    select: { id: true, tenantId: true, ownerId: true, name: true, phone: true, email: true, taxNumber: true, address: true, tenant: { select: { name: true } } },
  })
  if (!customer || (customer.tenantId !== user!.tenantId && user!.role !== 'superadmin')) return err('Müşteri bulunamadı', 404)
  if (!(await canAccessResource(user!, customer.ownerId))) return err('Erişim reddedildi', 403)

  const q = req.nextUrl.searchParams
  const from = q.get('from') || null
  const to = q.get('to') || null
  if ((from && !DAY.test(from)) || (to && !DAY.test(to))) return err('Geçersiz tarih', 400)
  if (from && to && from > to) return err('Başlangıç tarihi bitişten sonra olamaz', 400)

  const sections = await customerStatement(id, from, to)
  if (q.get('format') !== 'pdf') return ok({ sections })

  const tpl = await db.invoiceTemplate.findUnique({ where: { tenantId: customer.tenantId } })
  const bytes = await statementPdf(customer, sections, { from, to }, {
    company: tpl?.companyName || customer.tenant.name,
    contact: [tpl?.companyAddress, tpl?.companyPhone, tpl?.companyEmail].filter(Boolean).join('  ·  '),
    primary: tpl?.primaryColor || '#10b981',
    accent: tpl?.accentColor || '#0d9488',
  })
  await writeAuditLog({
    tenantId: customer.tenantId,
    actorId: user!.id,
    action: 'pdf_download',
    entity: 'customer_statement',
    entityId: id,
    after: { from, to },
  })
  return pdfResponse(bytes, `Cari-Ekstre-${tr(customer.name).replace(/[^\p{L}\d.-]+/gu, '-')}.pdf`)
}

async function statementPdf(
  customer: { name: string; phone: string | null; email: string | null; taxNumber: string | null; address: string | null },
  sections: StatementSection[],
  range: { from: string | null; to: string | null },
  brand: { company: string; contact: string; primary: string; accent: string },
): Promise<Uint8Array> {
  const M = 42
  const R = A4.w - M
  const cols = { due: M + 235, debit: M + 360, credit: M + 435 }
  const white = rgb(1, 1, 1)
  const ctx = await createPdf({ primary: brand.primary, accent: brand.accent })
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
  let y = A4.h - M - 14
  const room = (h: number) => {
    if (y - h < M + 14) {
      nextPage(ctx)
      y = A4.h - M - 14
      return true
    }
    return false
  }

  drawText(ctx.page, clip(brand.company, 40), M, y, { font: ctx.bold, size: 14, color: ctx.primary })
  drawRight(ctx.page, 'CARİ HESAP EKSTRESİ', R, y, { font: ctx.bold, size: 14, color: ctx.accent })
  y -= 14
  if (brand.contact) drawText(ctx.page, clip(brand.contact, 70), M, y, { font: ctx.regular, size: 8, color: MUTED })
  const period = range.from || range.to
    ? `${range.from ? fmtDate(range.from) : 'Başlangıç'} – ${range.to ? fmtDate(range.to) : fmtDate(new Date())}`
    : `Tüm hareketler · ${fmtDate(new Date())}`
  drawRight(ctx.page, period, R, y, { font: ctx.regular, size: 9, color: MUTED })
  y -= 12
  drawLine(ctx.page, M, y, R, ctx.primary, 1.2)
  y -= 20
  drawText(ctx.page, clip(customer.name, 70), M, y, { font: ctx.bold, size: 11.5 })
  for (const line of [
    [customer.taxNumber && `VKN: ${customer.taxNumber}`, customer.phone, customer.email].filter(Boolean).join('  ·  '),
    customer.address ?? '',
  ].filter(Boolean)) {
    y -= 12
    drawText(ctx.page, clip(line, 100), M, y, { font: ctx.regular, size: 8.5, color: MUTED })
  }
  y -= 26

  if (sections.length === 0) {
    drawText(ctx.page, 'Bu dönemde hareket yok.', M, y, { font: ctx.regular, size: 10, color: MUTED })
  }

  for (const s of sections) {
    const header = () => {
      drawBox(ctx.page, M, y - 5, R - M, 17, ctx.primary)
      const o = { font: ctx.bold, size: 8, color: white }
      drawText(ctx.page, 'TARİH', M + 5, y, o)
      drawText(ctx.page, `İŞLEM (${s.currency})`, M + 70, y, o)
      drawText(ctx.page, 'VADE', cols.due, y, o)
      drawRight(ctx.page, 'BORÇ', cols.debit, y, o)
      drawRight(ctx.page, 'ALACAK', cols.credit, y, o)
      drawRight(ctx.page, 'BAKİYE', R - 5, y, o)
      y -= 19
    }
    room(70)
    header()
    if (s.opening !== 0) {
      drawText(ctx.page, 'Önceki dönemden devir', M + 70, y, { font: ctx.regular, size: 8.5, color: MUTED })
      drawRight(ctx.page, fmtMoney(s.opening, s.currency), R - 5, y, { font: ctx.bold, size: 8.5 })
      y -= 16
    }
    s.rows.forEach((r, i) => {
      if (room(16)) header()
      if (i % 2) drawBox(ctx.page, M, y - 5, R - M, 16, ZEBRA)
      const o = { font: ctx.regular, size: 8.5 }
      drawText(ctx.page, fmtDate(r.date), M + 5, y, o)
      drawText(ctx.page, clip(`${r.kind === 'fatura' ? 'Fatura' : 'Tahsilat'} ${r.number}`, 32), M + 70, y, o)
      if (r.dueDate) drawText(ctx.page, fmtDate(r.dueDate), cols.due, y, o)
      if (r.debit) drawRight(ctx.page, fmtMoney(r.debit, s.currency), cols.debit, y, o)
      if (r.credit) drawRight(ctx.page, fmtMoney(r.credit, s.currency), cols.credit, y, o)
      drawRight(ctx.page, fmtMoney(r.balance, s.currency), R - 5, y, { font: ctx.bold, size: 8.5 })
      y -= 16
    })
    room(24)
    drawLine(ctx.page, M, y + 8, R, ctx.accent, 1)
    y -= 5
    const o = { font: ctx.bold, size: 9 }
    drawText(ctx.page, s.closing > 0 ? 'KALAN BORÇ' : 'BAKİYE', M + 5, y, o)
    drawRight(ctx.page, fmtMoney(s.debit, s.currency), cols.debit, y, o)
    drawRight(ctx.page, fmtMoney(s.credit, s.currency), cols.credit, y, o)
    drawRight(ctx.page, fmtMoney(s.closing, s.currency), R - 5, y, o)
    y -= 34
  }

  await stampPageNumbers(ctx, `${clip(customer.name, 50)} · cari ekstre`)
  return ctx.doc.save()
}
