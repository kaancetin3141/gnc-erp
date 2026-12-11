import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import {
  getSession, requireAuth, ok,
  getVisibilityFilter,
} from '@/lib/api-utils'
import { resolveTenantSector } from '@/lib/tenant-sector'
import {
  getCafeDashboardData,
  getMarketDashboardData,
  getSiteDashboardData,
  getAppointmentDashboardData,
} from '@/lib/dashboard-sectors'
import { getFxToTry } from '@/lib/fx-server'

// GET — ana dashboard metrikleri (hafif, ana ekran için)
// SEKTÖR BAZLI: tenant adından sektör tespit edilir ve o sektöre
// özel KPI'lar döner. CRM sektörü mevcut dashboard'u kullanır.
export async function GET(req: NextRequest) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr

  // Tenant sektörünü belirle
  const sector = resolveTenantSector(user!.tenant)

  // Tarih aralığı parametresi: today | 7d | 30d | month | quarter | all (default month)
  const url = new URL(req.url)
  const range = url.searchParams.get('range') || 'month'

  const now = new Date()
  let rangeStart = new Date(now.getFullYear(), now.getMonth(), 1) // default: bu ay
  let rangeLabel = 'Bu Ay'

  switch (range) {
    case 'today':
      rangeStart = new Date(now.getFullYear(), now.getMonth(), now.getDate())
      rangeLabel = 'Bugün'
      break
    case '7d':
      rangeStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
      rangeLabel = 'Son 7 Gün'
      break
    case '30d':
      rangeStart = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)
      rangeLabel = 'Son 30 Gün'
      break
    case 'month':
      rangeStart = new Date(now.getFullYear(), now.getMonth(), 1)
      rangeLabel = 'Bu Ay'
      break
    case 'quarter':
      rangeStart = new Date(now.getFullYear(), Math.floor(now.getMonth() / 3) * 3, 1)
      rangeLabel = 'Bu Çeyrek'
      break
    case 'all':
      rangeStart = new Date(2000, 0, 1)
      rangeLabel = 'Tüm Zamanlar'
      break
  }

  // PRIVACY-TEMPLATES (#3): depo rolü için dashboard kısıtlı
  if (user!.role === 'stock') {
    // Depo rolü: siparişler görünür (orders.view) — bekleyen sevkiyatları göster
    // GİZLİLİK: fiyat/tutar alanları depo rolüne dönmez
    const pendingShipmentsStock = await db.order.findMany({
      where: {
        tenantId: user!.tenantId,
        status: { in: ['hazirlaniyor', 'onaylandi', 'uretimde'] },
      },
      select: {
        id: true, number: true, status: true,
        orderDate: true, expectedDelivery: true,
        customer: { select: { id: true, name: true } },
      },
      orderBy: { expectedDelivery: 'asc' },
      take: 8,
    })
    return ok({
      restricted: true,
      message: 'Depo rolü için dashboard kısıtlı',
      sector,
      range: '—',
      customers: { total: 0, newThisMonth: 0, staleCount: 0 },
      deals: { activeCount: 0, totalPipelineValue: 0, wonThisMonth: 0, revenueThisMonth: 0 },
      tasks: { openCount: 0, overdueCount: 0, upcomingCount: 0 },
      pipelineByStage: [],
      activitiesOverTime: [],
      recentActivities: [],
      upcomingTasks: [],
      shipments: { pendingCount: pendingShipmentsStock.length, orders: pendingShipmentsStock },
    })
  }

  // ============================================================
  // SEKTÖR BAZLI DASHBOARD
  // ============================================================
  // Kafe / Market / Site / Randevu sektörleri için özel veriler
  // döndürülür. CRM sektörü mevcut dashboard'u kullanır.
  // ============================================================
  const sectorDataPromise = (async () => {
    if (sector === 'cafe') return await getCafeDashboardData(user!.tenantId, rangeStart, now)
    if (sector === 'market') return await getMarketDashboardData(user!.tenantId, rangeStart, now)
    if (sector === 'site') return await getSiteDashboardData(user!.tenantId, rangeStart, now)
    // Usta/çırak: dashboard yalnız kendi randevu özeti (staffUserId ile kapsam)
    if (sector === 'appointments') {
      const staffUserId = user!.role === 'usta' || user!.role === 'cirak' ? user!.id : null
      return await getAppointmentDashboardData(user!.tenantId, rangeStart, now, staffUserId)
    }
    return null
  })()

  // CRM sektörü ise paralel olarak mevcut dashboard verileri toplanır
  const isCrm = sector === 'crm'
  const visFilter = isCrm ? await getVisibilityFilter(user!) : null

  // Kur tablosu — istek başına TEK SEFERDE alınır ve CRM sorgularıyla
  // paralel başlatılır (fx-server 1 saatlik in-process cache kullanır;
  // canlı kur erişilemezse kendi fallback kurlarıyla döner). Döngü içinde
  // fetch yapılmaz — tüm para dönüşümleri bu tek tablo üzerinden yapılır.
  const fxPromise = isCrm ? getFxToTry() : null

  // Fatura tutarlarını görebilir mi? (müdür/admin evet, depocu hayır)
  const canSeeAmounts =
    user!.permissions.includes('invoices.view') || user!.permissions.includes('erp.manage')

  const visibleUserIds: string[] | undefined = visFilter?.ownerId?.in

  // SUPERADMIN (Program Admini): platform geneli — tenant kısıtlaması yok.
  // visFilter boş obje döner; kendi tenantının boş KPI'ları yerine tüm şirketlerin toplamını görür.
  const isPlatformWide = visFilter !== null && visFilter.tenantId === undefined
  const scopeTenant = isPlatformWide ? undefined : user!.tenantId

  const dealFilter = {
    ...(scopeTenant ? { tenantId: scopeTenant } : {}),
    ...(visibleUserIds ? { ownerId: { in: visibleUserIds } } : {}),
  }
  const customerFilter = {
    ...(scopeTenant ? { tenantId: scopeTenant } : {}),
    ...(visibleUserIds ? { ownerId: { in: visibleUserIds } } : {}),
  }
  const taskFilter = {
    ...(scopeTenant ? { tenantId: scopeTenant } : {}),
    ...(visibleUserIds ? { assigneeId: { in: visibleUserIds } } : {}),
  }
  const activityFilter = {
    ...(scopeTenant ? { tenantId: scopeTenant } : {}),
    ...(visibleUserIds ? { userId: { in: visibleUserIds } } : {}),
  }

  const monthStart = rangeStart
  const next7Days = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000)
  const staleDate = new Date()
  staleDate.setDate(staleDate.getDate() - 30)

  // Son 12 ayın başlangıcı — trend grafiği için (widget 3/6/12 ay dilimler)
  const trendStart = new Date(now.getFullYear(), now.getMonth() - 11, 1)

  // CRM sektörü için paralel sorgular; değilse null döner
  const crmQueries = isCrm ? Promise.all([
    db.customer.count({ where: customerFilter }),
    db.customer.count({
      where: { ...customerFilter, createdAt: { gte: monthStart } },
    }),
    db.deal.findMany({
      where: {
        ...dealFilter,
        stage: { notIn: ['kazanıldı', 'kaybedildi'] },
      },
      select: { value: true, currency: true },
    }),
    db.deal.findMany({
      where: {
        ...dealFilter,
        stage: 'kazanıldı',
        updatedAt: { gte: monthStart },
      },
      select: { value: true, currency: true },
    }),
    db.task.count({
      where: { ...taskFilter, status: 'acik' },
    }),
    db.task.count({
      where: {
        ...taskFilter,
        status: 'acik',
        dueDate: { lt: now },
      },
    }),
    db.customer.count({
      where: {
        ...customerFilter,
        OR: [
          { lastActivityAt: { lt: staleDate } },
          { lastActivityAt: null },
        ],
      },
    }),
    db.activity.findMany({
      where: activityFilter,
      include: {
        user: { select: { id: true, name: true } },
        customer: { select: { id: true, name: true } },
      },
      orderBy: { date: 'desc' },
      take: 10,
    }),
    db.task.findMany({
      where: {
        ...taskFilter,
        status: 'acik',
        dueDate: { gte: now, lte: next7Days },
      },
      include: {
        assignee: { select: { id: true, name: true } },
        customer: { select: { id: true, name: true } },
      },
      orderBy: { dueDate: 'asc' },
      take: 10,
    }),
    db.deal.findMany({
      where: {
        ...dealFilter,
        stage: { notIn: ['kazanıldı', 'kaybedildi'] },
      },
      select: { stage: true, value: true, currency: true },
    }),
    db.activity.findMany({
      where: {
        ...activityFilter,
        date: { gte: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000) },
      },
      select: { date: true, type: true },
    }),
    // Bekleyen sevkiyatlar — henüz sevk edilmemiş siparişler (B2B ERP akışı)
    // GİZLİLİK: fatura göremeyen roller (depocu vb.) için tutar alanları dönmez
    db.order.findMany({
      where: {
        ...(scopeTenant ? { tenantId: scopeTenant } : {}),
        status: { in: ['hazirlaniyor', 'onaylandi', 'uretimde'] },
      },
      select: {
        id: true,
        number: true,
        status: true,
        orderDate: true,
        expectedDelivery: true,
        customer: { select: { id: true, name: true } },
        ...(canSeeAmounts ? { totalAmount: true, currency: true } : {}),
      },
      orderBy: { expectedDelivery: 'asc' },
      take: 8,
    }),
    // 6 aylık trend — siparişler (aylık adet)
    db.order.findMany({
      where: {
        ...(scopeTenant ? { tenantId: scopeTenant } : {}),
        orderDate: { gte: trendStart },
      },
      select: { orderDate: true },
    }),
    // 6 aylık trend — sevk edilen irsaliyeler (sevk_edildi + teslim_edildi)
    db.irsaliye.findMany({
      where: {
        ...(scopeTenant ? { tenantId: scopeTenant } : {}),
        status: { in: ['sevk_edildi', 'teslim_edildi'] },
        date: { gte: trendStart },
      },
      select: { date: true },
    }),
    // 6 aylık trend — fatura cirosu (yalnızca tutar görebilen roller)
    ...(canSeeAmounts ? [db.invoice.findMany({
      where: {
        ...(scopeTenant ? { tenantId: scopeTenant } : {}),
        status: { not: 'iptal' },
        issueDate: { gte: trendStart },
      },
      select: { issueDate: true, total: true, currency: true },
    })] : [[] as { issueDate: Date; total: number; currency: string }[]]),
  ]) : null

  const [sectorData, crmResults] = await Promise.all([sectorDataPromise, crmQueries])

  // Eğer CRM dışı sektör ise — sektör verisini döndür, CRM alanları sıfır
  // NOT: sectorData zaten `sector` alanını içerir (cafe/market/site/appointments)
  if (sectorData && sector !== 'crm') {
    return ok({
      range: rangeLabel,
      customers: { total: 0, newThisMonth: 0, staleCount: 0 },
      deals: { activeCount: 0, totalPipelineValue: 0, wonThisMonth: 0, revenueThisMonth: 0 },
      tasks: { openCount: 0, overdueCount: 0, upcomingCount: 0 },
      pipelineByStage: [],
      activitiesOverTime: [],
      recentActivities: [],
      upcomingTasks: [],
      ...sectorData,
    })
  }

  const fx = await fxPromise!
  // Kur dönüşümü — tüm para toplamları TRY bazında (tenant defaultCurrency).
  // Bilinmeyen para birimi TRY varsayılır (eski davranışla aynı).
  const toTry = (amount: number, currency: string | null | undefined): number =>
    amount * (fx.rates[currency || 'TRY'] ?? 1)

  // CRM sektörü için paralel sorgular; değilse null döner
  const [
    totalCustomers,
    newCustomersThisMonth,
    activeDeals,
    wonDealsThisMonth,
    openTasks,
    overdueTasks,
    staleCustomersCount,
    recentActivities,
    upcomingTasks,
    pipelineDeals,
    activities30d,
    pendingShipmentOrders,
    trendOrders,
    trendIrsaliye,
    trendInvoices,
  ] = crmResults!

  // 12 aylık sevk & sipariş trendi — aylık gruplanmış (widget dönem seçer)
  const TR_MONTHS = ['Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz', 'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara']
  const trendBuckets: {
    key: string; label: string; orders: number; shipped: number; revenue: number
  }[] = []
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    trendBuckets.push({
      key: `${d.getFullYear()}-${d.getMonth()}`,
      label: TR_MONTHS[d.getMonth()],
      orders: 0, shipped: 0, revenue: 0,
    })
  }
  const bucketOf = (date: Date | string) => {
    const d = new Date(date)
    return trendBuckets.find((b) => b.key === `${d.getFullYear()}-${d.getMonth()}`)
  }
  for (const o of trendOrders) {
    const b = bucketOf(o.orderDate)
    if (b) b.orders += 1
  }
  for (const irs of trendIrsaliye) {
    const b = bucketOf(irs.date)
    if (b) b.shipped += 1
  }
  // Ciro: fatura tutarları istek başı kur tablosuyla TRY bazına çevrilir
  // (canlı kur; widget'lar ve trend ile aynı kaynak)
  for (const inv of trendInvoices) {
    const b = bucketOf(inv.issueDate)
    if (b) b.revenue += toTry(inv.total, inv.currency)
  }
  const shipmentsTrend = trendBuckets.map((b) => ({
    label: b.label,
    orders: b.orders,
    shipped: b.shipped,
    revenue: canSeeAmounts ? Math.round(b.revenue) : undefined,
  }))

  // Pipeline by stage
  const stageMap = new Map<string, { count: number; totalValue: number }>()
  for (const d of pipelineDeals) {
    const cur = stageMap.get(d.stage) ?? { count: 0, totalValue: 0 }
    cur.count += 1
    cur.totalValue += toTry(d.value, d.currency)
    stageMap.set(d.stage, cur)
  }
  const pipelineByStage = Array.from(stageMap.entries()).map(([stage, v]) => ({
    stage, count: v.count, totalValue: v.totalValue,
  }))

  const totalPipelineValue = activeDeals.reduce((s, d) => s + toTry(d.value, d.currency), 0)

  // DASH-1: "Bu Ay Ciro" artık KAZANILAN DEAL'den değil FATURALARDAN hesaplanır.
  // Deal value'su teklif tutarıdır — faturalanmamış/silinmiş/iptal olabilir;
  // ciro = kesilmiş (iptal hariç) fatura toplamıdır. Dövizli faturalar trend
  // grafiğiyle AYNI kur tablosuyla TRY'ye çevrilir (iki metrik aynı ekranda
  // tutarlı olur).
  const monthInvoices = canSeeAmounts
    ? await db.invoice.findMany({
        where: {
          ...(scopeTenant ? { tenantId: scopeTenant } : {}),
          status: { not: 'iptal' },
          issueDate: { gte: monthStart },
        },
        select: { total: true, currency: true },
      })
    : []
  const totalRevenueThisMonth = monthInvoices.reduce(
    (s, inv) => s + toTry(inv.total, inv.currency),
    0,
  )

  // Activities over time (last 30 days, grouped by day)
  const activityDayMap = new Map<string, number>()
  for (let i = 29; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 24 * 60 * 60 * 1000)
    activityDayMap.set(d.toISOString().slice(0, 10), 0)
  }
  for (const a of activities30d) {
    const day = new Date(a.date).toISOString().slice(0, 10)
    activityDayMap.set(day, (activityDayMap.get(day) ?? 0) + 1)
  }
  const activitiesOverTime = Array.from(activityDayMap.entries()).map(([date, count]) => ({
    date, count,
  }))

  return ok({
    sector,
    range: rangeLabel,
    customers: {
      total: totalCustomers,
      newThisMonth: newCustomersThisMonth,
      staleCount: staleCustomersCount,
    },
    deals: {
      activeCount: activeDeals.length,
      totalPipelineValue,
      wonThisMonth: wonDealsThisMonth.length,
      revenueThisMonth: totalRevenueThisMonth,
    },
    tasks: {
      openCount: openTasks,
      overdueCount: overdueTasks,
      upcomingCount: upcomingTasks.length,
    },
    pipelineByStage,
    activitiesOverTime,
    recentActivities,
    upcomingTasks,
    shipments: {
      pendingCount: pendingShipmentOrders.length,
      orders: pendingShipmentOrders,
    },
    shipmentsTrend,
  })
}
