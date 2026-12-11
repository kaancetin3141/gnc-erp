import { NextRequest } from 'next/server'
import bcrypt from 'bcryptjs'
import { db } from '@/lib/db'
import { getSession, requireAuth, ok, err } from '@/lib/api-utils'
import { writeAuditLog } from '@/lib/auth'
import { getAppointmentContext } from '@/lib/appointment-perms'
import { getRolePermissions } from '@/lib/rbac'
import type { PermissionKey } from '@/types'

// ============================================================
// PERSONEL GİRİŞ HESABI YÖNETİMİ (Staff ↔ User bağlantısı)
//
// Randevu modülündeki personel (usta/çırak) kaydına bir GİRİŞ
// hesabı bağlar. Bağlı hesap; kendi randevularını, çalışma
// saatlerini (izin) ve verdiği hizmetleri yönetebilir.
//
// POST   → yeni giriş hesabı oluştur + bağla (email + şifre)
// PATCH  → mevcut kullanıcıyı bağla / şifre sıfırla / rol değiştir
// DELETE → bağlantıyı çöz (hesap silinmez, personel kalır)
//
// Tüm işlemler YALNIZ işletme sahibi (şirket admini / superadmin).
// ============================================================

type StaffRole = 'usta' | 'cirak'

function parseRole(v: unknown): StaffRole | null {
  return v === 'usta' || v === 'cirak' ? v : null
}

// Ortak doğrulama: provider + admin + staff
async function resolveContext(req: NextRequest, providerId: string, staffId: string) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return { error: authErr } as const

  const provider = await db.serviceProvider.findUnique({
    where: { id: providerId },
    select: { id: true, tenantId: true },
  })
  if (!provider) return { error: err('İşletme bulunamadı', 404) } as const
  if (provider.tenantId !== user!.tenantId && user!.role !== 'superadmin') {
    return { error: err('Erişim reddedildi', 403) } as const
  }

  const ctx = await getAppointmentContext(user!, providerId)
  if (!ctx) return { error: err('İşletme bulunamadı', 404) } as const
  if (!ctx.isProviderAdmin) {
    return { error: err('Giriş hesabı yönetimi yalnızca işletme sahibi (şirket admini) tarafından yapılır', 403) } as const
  }

  const staff = await db.staff.findUnique({ where: { id: staffId } })
  if (!staff || staff.providerId !== providerId) {
    return { error: err('Personel bulunamadı', 404) } as const
  }

  return { user: user!, provider, staff } as const
}

// POST — personel için yeni giriş hesabı oluştur ve bağla
// Body: { email, password, role?: 'usta' | 'cirak', name? }
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; staffId: string }> },
) {
  const { id, staffId } = await params
  const resolved = await resolveContext(req, id, staffId)
  if ('error' in resolved) return resolved.error
  const { user, provider, staff } = resolved

  const body = await req.json().catch(() => ({}))
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  const password = typeof body.password === 'string' ? body.password : ''
  const role = parseRole(body.role) ?? 'usta'
  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : staff.name

  if (!email || !email.includes('@')) return err('Geçerli bir e-posta gerekli', 400)
  if (password.length < 4) return err('Şifre en az 4 karakter olmalı', 400)
  if (staff.userId) return err('Bu personelin zaten bağlı bir giriş hesabı var. Önce bağlantıyı çözün.', 409)

  const dup = await db.user.findUnique({ where: { email }, select: { id: true } })
  if (dup) return err('Bu e-posta zaten kayıtlı', 409)

  const userCount = await db.user.count({ where: { tenantId: provider.tenantId } })

  const created = await db.user.create({
    data: {
      tenantId: provider.tenantId,
      email,
      name,
      role,
      passwordHash: await bcrypt.hash(password, 10),
      permissions: JSON.stringify(getRolePermissions(role)),
      title: staff.title,
      phone: staff.phone || null,
      status: 'active',
      employeeCode: `P-${String(userCount + 1).padStart(4, '0')}`,
    },
    select: { id: true, email: true, name: true, role: true },
  })

  await db.staff.update({ where: { id: staffId }, data: { userId: created.id } })

  await writeAuditLog({
    tenantId: user.tenantId,
    actorId: user.id,
    action: 'create',
    entity: 'staff_account',
    entityId: staffId,
    after: { staffName: staff.name, email, role },
  })

  return ok({ linked: true, user: created }, 201)
}

// PATCH — mevcut kullanıcıyı bağla / şifre sıfırla / rol değiştir
// Body (birine göre):
//   { linkUserId }             → mevcut kullanıcıyı bu personele bağla
//   { newPassword }            → bağlı hesabın şifresini sıfırla
//   { role: 'usta' | 'cirak' } → bağlı hesabın rolünü değiştir
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; staffId: string }> },
) {
  const { id, staffId } = await params
  const resolved = await resolveContext(req, id, staffId)
  if ('error' in resolved) return resolved.error
  const { user, provider, staff } = resolved

  const body = await req.json().catch(() => ({}))

  // ── Mevcut kullanıcıyı bağla ──────────────────────────────
  if (typeof body.linkUserId === 'string') {
    if (staff.userId) {
      return err('Bu personelin zaten bağlı bir giriş hesabı var. Önce bağlantıyı çözün.', 409)
    }
    const target = await db.user.findUnique({
      where: { id: body.linkUserId },
      select: { id: true, tenantId: true, name: true, email: true, role: true, status: true, permissions: true },
    })
    if (!target || (target.tenantId !== provider.tenantId && user.role !== 'superadmin')) {
      return err('Kullanıcı bulunamadı', 404)
    }
    if (target.status !== 'active') return err('Pasif kullanıcı bağlanamaz — önce aktifleştirin', 400)

    // Başka personel kaydına bağlı mı? (Staff.userId unique)
    const taken = await db.staff.findFirst({
      where: { userId: target.id },
      select: { id: true, name: true },
    })
    if (taken) {
      return err(`Bu kullanıcı "${taken.name}" personeline bağlı. Önce o bağlantıyı çözün.`, 409)
    }

    // Rol sadece usta/çırak değilse usta/çırak'a çevir (randevu öz-yönetimi için)
    let role = target.role
    let perms = JSON.parse(target.permissions || '[]') as PermissionKey[]
    if (role !== 'usta' && role !== 'cirak') {
      role = parseRole(body.role) ?? 'usta'
      perms = getRolePermissions(role)
    }
    // Randevu öz-yönetim yetkilerini garanti et
    if (!perms.includes('appointments.view')) perms.push('appointments.view')
    if (!perms.includes('appointments.self')) perms.push('appointments.self')

    await db.user.update({
      where: { id: target.id },
      data: { role, permissions: JSON.stringify(perms) },
    })
    await db.staff.update({ where: { id: staffId }, data: { userId: target.id } })

    await writeAuditLog({
      tenantId: user.tenantId,
      actorId: user.id,
      action: 'link',
      entity: 'staff_account',
      entityId: staffId,
      after: { staffName: staff.name, linkedUserId: target.id, linkedEmail: target.email, role },
    })

    return ok({ linked: true, userId: target.id, email: target.email, role })
  }

  // ── Sonraki işlemler bağlı hesap gerektirir ──────────────
  if (!staff.userId) return err('Bu personelin bağlı bir giriş hesabı yok', 409)
  const linkedUser = await db.user.findUnique({ where: { id: staff.userId } })
  if (!linkedUser) return err('Bağlı kullanıcı bulunamadı', 404)

  // ── Şifre sıfırla ────────────────────────────────────────
  if (typeof body.newPassword === 'string') {
    if (body.newPassword.length < 4) return err('Şifre en az 4 karakter olmalı', 400)
    await db.user.update({
      where: { id: linkedUser.id },
      data: { passwordHash: await bcrypt.hash(body.newPassword, 10) },
    })
    await writeAuditLog({
      tenantId: user.tenantId,
      actorId: user.id,
      action: 'update',
      entity: 'staff_account_password',
      entityId: staffId,
      after: { staffName: staff.name, email: linkedUser.email },
    })
    return ok({ success: true, message: `${staff.name} için şifre sıfırlandı` })
  }

  // ── Rol değiştir ────────────────────────────────────────
  if (body.role !== undefined) {
    const role = parseRole(body.role)
    if (!role) return err('Rol yalnız usta veya çırak olabilir', 400)
    await db.user.update({
      where: { id: linkedUser.id },
      data: { role, permissions: JSON.stringify(getRolePermissions(role)) },
    })
    await writeAuditLog({
      tenantId: user.tenantId,
      actorId: user.id,
      action: 'update',
      entity: 'staff_account_role',
      entityId: staffId,
      before: { role: linkedUser.role },
      after: { role },
    })
    return ok({ success: true, role })
  }

  return err('Geçersiz istek — linkUserId, newPassword veya role gönderin', 400)
}

// DELETE — bağlantıyı çöz (kullanıcı hesabı silinmez)
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; staffId: string }> },
) {
  const { id, staffId } = await params
  const resolved = await resolveContext(req, id, staffId)
  if ('error' in resolved) return resolved.error
  const { user, staff } = resolved

  if (!staff.userId) return err('Bu personelin bağlı bir giriş hesabı yok', 409)
  const linkedUser = await db.user.findUnique({
    where: { id: staff.userId },
    select: { id: true, email: true },
  })

  await db.staff.update({ where: { id: staffId }, data: { userId: null } })

  await writeAuditLog({
    tenantId: user.tenantId,
    actorId: user.id,
    action: 'unlink',
    entity: 'staff_account',
    entityId: staffId,
    before: { staffName: staff.name, email: linkedUser?.email },
  })

  return ok({ success: true, unlinked: true })
}
