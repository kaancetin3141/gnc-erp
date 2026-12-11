import { db } from '@/lib/db'
import { getRolePermissions } from '@/lib/rbac'

// ============================================================
// PROGRAM ADMİNİ (superadmin) — garanti hesap
//
// Giriş kimliği: "admin" (→ admin@gnccrm.app) — şifre: 314159
// Sandbox/DB sıfırlamalarında hesap kaybolmasın diye auth POST
// ve sunucu başlangıcında ensurePlatformAdmin() çağrılır:
// hesap yoksa platform tenant'ı ile birlikte yeniden oluşturulur.
// Hesap VARSA dokunulmaz (şifre değiştirilmişse korunur).
// ============================================================

export const PLATFORM_ADMIN_EMAIL = 'admin@gnccrm.app'
export const PLATFORM_ADMIN_PASSWORD = '314159'
const PLATFORM_TENANT_NAME = 'GNC Süperapp Platform'

let ensuredAt = 0
const ENSURE_THROTTLE_MS = 30_000 // en fazla 30 sn'de bir kontrol

export async function ensurePlatformAdmin(): Promise<void> {
  const existing = await db.user.findUnique({ where: { email: PLATFORM_ADMIN_EMAIL } })
  if (existing) return

  // Platform tenant'ı — Program Admini bu sanal şirkete bağlıdır
  let tenant = await db.tenant.findFirst({ where: { name: PLATFORM_TENANT_NAME } })
  if (!tenant) {
    tenant = await db.tenant.create({
      data: {
        name: PLATFORM_TENANT_NAME,
        plan: 'enterprise',
        defaultCurrency: 'TRY',
        country: 'TR',
        sector: 'crm',
      },
    })
  }

  const { default: bcrypt } = await import('bcryptjs')
  const passwordHash = await bcrypt.hash(PLATFORM_ADMIN_PASSWORD, 10)

  await db.user.create({
    data: {
      tenantId: tenant.id,
      email: PLATFORM_ADMIN_EMAIL,
      name: 'Program Admini',
      role: 'superadmin',
      permissions: JSON.stringify(getRolePermissions('superadmin')),
      status: 'active',
      title: 'Program Yöneticisi',
      employeeCode: 'GNC-001',
      phone: '+90 530 000 00 01',
      passwordHash,
    },
  })
}

/** Giriş denemesinde çağrılır — admin@gnccrm.app için hesabı garanti eder. */
export async function ensurePlatformAdminOnLogin(email: string): Promise<void> {
  if (email !== PLATFORM_ADMIN_EMAIL) return
  const now = Date.now()
  if (now - ensuredAt < ENSURE_THROTTLE_MS) return
  ensuredAt = now
  await ensurePlatformAdmin().catch((e) => {
    // Oluşturma başarısızsa girişin kendi hata yolu devam etsin
    console.error('[platform-admin] ensure hatası:', e)
    ensuredAt = 0
  })
}
