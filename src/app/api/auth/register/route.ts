import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getRolePermissions } from '@/lib/rbac'
import { getSectorAdminPermissions, isTenantSector, resolveTenantSector } from '@/lib/tenant-sector'
import { createSession, writeAuditLog } from '@/lib/auth'
import { ok, err } from '@/lib/api-utils'
import { generateInviteCode, normalizeInviteCodeInput, CODE_PREFIX } from '@/lib/invite-code'
import bcrypt from 'bcryptjs'

// POST /api/auth/register — kayıt ol
// İki mod:
//   1) mode: 'new'  — yeni şirket kur: { companyName, sector, name, email, password }
//                     → tenant (davet koduyla) + admin kullanıcı oluşturur.
//                     sector: kurucunun seçtiği işletme türü (crm | cafe | market |
//                     site | appointments) — modüller bu seçime göre açılır.
//   2) mode: 'join' — davet koduyla personel katılımı: { inviteCode, name, email, password, title? }
//                     → kodun sahibi şirketin altında 'rep' rolünde kullanıcı oluşturur
// Kayıt sonrası otomatik oturum açılır (login ile aynı yanıt şekli + inviteCode).

const SESSION_COOKIE = 'gnc_session'

// Basit brute-force/abuse koruması (IP bazlı rate limit — login ile aynı desen)
const attempts = new Map<string, { count: number; resetAt: number }>()
const MAX_ATTEMPTS = 15
const WINDOW_MS = 15 * 60 * 1000

function clientIp(req: NextRequest): string {
  return req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    || req.headers.get('x-real-ip')
    || 'unknown'
}

function checkRateLimit(key: string): boolean {
  const now = Date.now()
  const rec = attempts.get(key)
  if (!rec || rec.resetAt < now) {
    attempts.set(key, { count: 1, resetAt: now + WINDOW_MS })
    return true
  }
  rec.count += 1
  return rec.count <= MAX_ATTEMPTS
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

async function normalizeEmail(raw: string): string {
  let email = (raw || '').trim().toLowerCase()
  // IDN punycode geri çözümü (login ile aynı davranış)
  const atIdx = email.lastIndexOf('@')
  if (atIdx > 0 && email.slice(atIdx + 1).includes('xn--')) {
    try {
      const { domainToUnicode } = await import('url')
      email = `${email.slice(0, atIdx)}@${domainToUnicode(email.slice(atIdx + 1))}`
    } catch {
      // çözülemezse olduğu gibi devam
    }
  }
  return email.normalize('NFC')
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}))
  const mode = body.mode === 'join' ? 'join' : body.mode === 'new' ? 'new' : null

  if (!mode) return err('Geçersiz kayıt modu', 400)

  // Rate limit — kayıt spam'ini engelle
  if (!checkRateLimit(`register|${clientIp(req)}`)) {
    return err('Çok fazla deneme. 15 dakika sonra tekrar deneyin.', 429)
  }

  const name = typeof body.name === 'string' ? body.name.trim() : ''
  const email = await normalizeEmail(typeof body.email === 'string' ? body.email : '')
  const password = typeof body.password === 'string' ? body.password : ''

  if (name.length < 3) return err('Ad soyad en az 3 karakter olmalı', 400)
  if (!EMAIL_RE.test(email)) return err('Geçerli bir e-posta adresi girin', 400)
  if (password.length < 6) return err('Şifre en az 6 karakter olmalı', 400)

  // E-posta adresi sistemde kullanımda mı?
  const existing = await db.user.findUnique({ where: { email }, select: { id: true } })
  if (existing) return err('Bu e-posta adresi zaten kayıtlı. Giriş yapmayı deneyin.', 409)

  let tenantId: string
  let inviteCode: string | null = null
  let role: string
  let title: string | null = null
  let employeeCode: string | null = null
  // Kurucunun seçtiği sektör — 'new' modunda Tenant.sector olarak saklanır;
  // 'join' modunda şirketin mevcut sektörü kullanılır
  let tenantSectorValue: string | null = null

  if (mode === 'new') {
    const companyName = typeof body.companyName === 'string' ? body.companyName.trim() : ''
    if (companyName.length < 2) return err('Şirket adı en az 2 karakter olmalı', 400)

    // İşletme sektörü — berber mi kafe mi? Kurucu kayıt formunda seçer;
    // geçersiz değer gönderilirse reddet, seçilmemişse CRM varsayılan
    const sectorInput = body.sector
    if (sectorInput !== undefined && sectorInput !== null && !isTenantSector(sectorInput)) {
      return err('Geçersiz işletme türü', 400)
    }
    const sector = isTenantSector(sectorInput) ? sectorInput : 'crm'

    // Yeni şirket + davet kodu + seçilen sektör
    let created: { id: string; inviteCode: string } | null = null
    for (let attempt = 0; attempt < 5 && !created; attempt++) {
      try {
        created = await db.tenant.create({
          data: { name: companyName, inviteCode: generateInviteCode(), sector },
          select: { id: true, inviteCode: true },
        })
      } catch {
        // kod çakışması (unique) — yeniden dene
      }
    }
    if (!created) return err('Şirket oluşturulamadı, tekrar deneyin', 500)

    tenantId = created.id
    inviteCode = created.inviteCode
    tenantSectorValue = sector
    role = 'admin'
    title = 'Kurucu'
  } else {
    const codeInput = normalizeInviteCodeInput(
      typeof body.inviteCode === 'string' ? body.inviteCode : '',
    )
    if (codeInput.length < 4) return err('Davet kodu geçersiz', 400)

    // Hem "GNC-XXXXX" hem de öneksiz "XXXXX" kabul edilir
    const tenant = await db.tenant.findFirst({
      where: { OR: [{ inviteCode: codeInput }, { inviteCode: `${CODE_PREFIX}${codeInput}` }] },
      select: { id: true, inviteCode: true, name: true, sector: true },
    })
    if (!tenant || !tenant.inviteCode) {
      return err('Davet kodu bulunamadı. Şirket yöneticinizden kodu alın.', 404)
    }

    tenantId = tenant.id
    inviteCode = tenant.inviteCode
    tenantSectorValue = tenant.sector
    role = 'rep'
    title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : 'Personel'

    // Personel kodu üret: şirketteki kullanıcı sırasına göre P-0001...
    const userCount = await db.user.count({ where: { tenantId } })
    employeeCode = `P-${String(userCount + 1).padStart(4, '0')}`
  }

  const passwordHash = await bcrypt.hash(password, 10)
  const rolePerms = getRolePermissions(role as 'admin' | 'rep')

  const user = await db.user.create({
    data: {
      tenantId,
      email,
      name,
      passwordHash,
      role,
      permissions: JSON.stringify(rolePerms),
      status: 'active',
      title,
      employeeCode,
    },
    include: { tenant: true },
  })

  // Admin rolü için sektör yetkileri (buildSessionUser ile aynı tek kaynak).
  // 'new' modunda kurucunun SEÇTİĞİ sektör kullanılır — isim tahmini değil;
  // 'join' modunda personel zaten sektör yetkilerini rolünden alır.
  let allPerms = [...rolePerms]
  if (role === 'admin' && user.tenant) {
    const sector = resolveTenantSector({ ...user.tenant, sector: tenantSectorValue })
    const sectorPerms = getSectorAdminPermissions(sector)
    allPerms = Array.from(new Set([...allPerms, ...sectorPerms]))
  }

  await writeAuditLog({
    tenantId,
    actorId: user.id,
    action: 'register',
    entity: 'user',
    entityId: user.id,
    after: { email, role, mode },
  })

  const token = await createSession(user.id, req.headers.get('user-agent') ?? undefined)

  const res = NextResponse.json({
    sessionId: token,
    mustChangePassword: false,
    inviteCode,
    user: {
      id: user.id,
      tenantId: user.tenantId,
      email: user.email,
      name: user.name,
      role: user.role,
      permissions: allPerms,
      managerId: user.managerId,
      title: user.title,
      phone: user.phone,
      avatarUrl: user.avatarUrl,
      tenant: {
        id: user.tenant.id,
        name: user.tenant.name,
        plan: user.tenant.plan,
        defaultCurrency: user.tenant.defaultCurrency,
        country: user.tenant.country,
        sector: tenantSectorValue,
      },
    },
  }, { status: 201 })

  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 30 * 24 * 60 * 60,
  })
  return res
}
