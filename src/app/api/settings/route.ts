import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { getSession, requireAuth, ok, err } from '@/lib/api-utils'
import { writeAuditLog } from '@/lib/auth'
import { CURRENCIES } from '@/lib/constants'
import { ensureTenantInviteCode } from '@/lib/invite-code'
import { isTenantSector, resolveTenantSector } from '@/lib/tenant-sector'

// GET /api/settings — tüm tenant ayarları (key-value)
export async function GET(req: NextRequest) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr

  const [settings, tenant] = await Promise.all([
    db.tenantSetting.findMany({
      where: { tenantId: user!.tenantId },
      select: { key: true, value: true, updatedAt: true },
    }),
    db.tenant.findUnique({
      where: { id: user!.tenantId },
      select: { name: true, country: true, defaultCurrency: true, inviteCode: true, sector: true },
    }),
  ])

  // Defaults
  const defaults: Record<string, string> = {
    'automation.enabled': 'true',
    'automation.thresholdDays': '30',
    'notification.email': 'true',
    'notification.inApp': 'true',
    'notification.staleCustomerAlert': 'true',
    'notification.taskReminder': 'true',
  }

  // Şirket / para birimi başlangıç değerleri: TenantSetting'de kayıt yoksa
  // Tenant'tan (iletişim alanları için oturum sahibi kullanıcıdan) doldurulur.
  // Kayıtlı ayar aşağıda her zaman defaults'ı ezer.
  if (tenant) {
    defaults['company_name'] = tenant.name
    defaults['company_country'] = tenant.country
    defaults['default_currency'] = tenant.defaultCurrency
    // Şirket davet kodu — personel kayıt olurken kullanılır. Eski kayıtta yoksa
    // anında üretilir (backfill sigortası).
    defaults['company_invite_code'] = tenant.inviteCode
      ?? (await ensureTenantInviteCode(user!.tenantId))
    // İşletme türü — kayıtta seçilen sektör (Tenant.sector); eski kayıtlarda
    // null olur ve etkin değer isimden tespitle bulunur
    defaults['company_sector'] = resolveTenantSector(tenant)
    defaults['company_sector_explicit'] = tenant.sector ?? ''
  }
  defaults['company_email'] = user!.email
  defaults['company_phone'] = user!.phone ?? ''

  const result: Record<string, string> = { ...defaults }
  for (const s of settings) {
    result[s.key] = s.value
  }

  return ok(result)
}

// PATCH /api/settings — ayar güncelle (body: { key, value })

// Izin verilen anahtarlar
const allowedKeys = [
  'automation.enabled',
  'automation.thresholdDays',
  'notification.email',
  'notification.inApp',
  'notification.staleCustomerAlert',
  'notification.taskReminder',
  'notification.taskReminderHours',
  // Şirket bilgileri (Ayarlar > Şirket sekmesi)
  'company_name',
  'company_country',
  'company_email',
  'company_phone',
  // İşletme türü — modüller bu seçime göre açılır/kapanır
  'company_sector',
  // Varsayılan para birimi (Ayarlar > Para Birimi sekmesi)
  'default_currency',
]

const VALID_CURRENCIES = CURRENCIES.map((c) => c.code) as readonly string[]
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export async function PATCH(req: NextRequest) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr

  const body = await req.json()
  const { key, value } = body as { key?: string; value?: string }

  if (!key || value === undefined) return err('key ve value gerekli', 400)
  if (!allowedKeys.includes(key)) return err('Geçersiz ayar anahtarı', 400)

  // Normalizasyon + doğrulama (şirket / para birimi anahtarları)
  let stored = String(value)
  if (key === 'company_name') {
    stored = stored.trim()
    if (stored.length < 2) return err('Şirket adı en az 2 karakter olmalıdır', 400)
  } else if (key === 'company_country' || key === 'company_phone') {
    stored = stored.trim()
  } else if (key === 'company_email') {
    stored = stored.trim()
    if (stored && !EMAIL_RE.test(stored)) return err('Geçerli bir e-posta adresi girin', 400)
  } else if (key === 'company_sector') {
    // İşletme türü doğrulaması — berber mi kafe mi? Modüller buna göre açılır
    stored = stored.trim()
    if (!isTenantSector(stored)) {
      return err('Geçersiz işletme türü (crm | cafe | market | site | appointments)', 400)
    }
  } else if (key === 'default_currency') {
    stored = stored.trim().toUpperCase()
    if (!VALID_CURRENCIES.includes(stored)) {
      return err(`Desteklenmeyen para birimi — geçerli değerler: ${VALID_CURRENCIES.join(', ')}`, 400)
    }
  }

  const existing = await db.tenantSetting.findUnique({
    where: { tenantId_key: { tenantId: user!.tenantId, key } },
  })

  const setting = await db.tenantSetting.upsert({
    where: { tenantId_key: { tenantId: user!.tenantId, key } },
    create: { tenantId: user!.tenantId, key, value: stored },
    update: { value: stored },
  })

  // default_currency çift yazım: Tenant.defaultCurrency alanı da güncellenir —
  // fatura/teklif/sipariş/proforma gibi tüketici kodu Tenant alanını okumaya
  // devam eder, TenantSetting kaydı ise ayar arayüzünü besler.
  // company_sector da aynı şekilde Tenant.sector'a yazılır — modüller ve admin
  // yetkileri oturum yenilendiğinde yeni sektöre göre şekillenir.
  if (key === 'default_currency') {
    await db.tenant.update({
      where: { id: user!.tenantId },
      data: { defaultCurrency: stored },
    })
  } else if (key === 'company_sector') {
    await db.tenant.update({
      where: { id: user!.tenantId },
      data: { sector: stored },
    })
  }

  await writeAuditLog({
    tenantId: user!.tenantId,
    actorId: user!.id,
    action: 'update',
    entity: 'setting',
    entityId: setting.id,
    before: existing ? { key, value: existing.value } : null,
    after: { key, value: setting.value },
  })

  return ok({ key: setting.key, value: setting.value })
}
