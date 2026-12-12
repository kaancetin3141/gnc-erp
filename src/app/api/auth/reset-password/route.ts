import { NextRequest } from 'next/server'
import { createHash } from 'crypto'
import bcrypt from 'bcryptjs'
import { db } from '@/lib/db'
import { ok, err } from '@/lib/api-utils'
import { revokeUserSessions, writeAuditLog } from '@/lib/auth'

// ============================================================
// POST /api/auth/reset-password  { token, password }
//
// E-postadaki tek kullanımlık jetonla yeni şifre belirler.
// Jeton 30 dk geçerlidir, tek kullanımlıktır; kullanıcının tüm
// oturumları kapatılır.
// ============================================================

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { token?: unknown; password?: unknown } | null
  const token = typeof body?.token === 'string' ? body.token.trim() : ''
  const password = typeof body?.password === 'string' ? body.password : ''

  if (!token) return err('Sıfırlama bağlantısı eksik veya geçersiz', 400)
  if (password.length < 6) return err('Yeni şifre en az 6 karakter olmalı', 400)

  const row = await db.passwordResetToken.findUnique({
    where: { tokenHash: hashToken(token) },
    include: {
      user: { select: { id: true, name: true, email: true, tenantId: true, status: true } },
    },
  })

  if (!row || row.usedAt || row.expiresAt.getTime() < Date.now()) {
    return err('Bağlantının süresi dolmuş ya da daha önce kullanılmış. Lütfen yeni bir sıfırlama isteği oluşturun.', 400)
  }
  if (row.user.status !== 'active') {
    return err('Bu hesap aktif değil — yöneticinizle iletişime geçin', 403)
  }

  const hash = await bcrypt.hash(password, 10)

  await db.$transaction([
    db.user.update({ where: { id: row.user.id }, data: { passwordHash: hash } }),
    db.passwordResetToken.update({ where: { id: row.id }, data: { usedAt: new Date() } }),
    db.passwordResetToken.deleteMany({ where: { userId: row.user.id, usedAt: null } }),
  ])

  // Eski oturumları kapat — şifre değişti, herkes yeniden giriş yapsın
  await revokeUserSessions(row.user.id)

  await writeAuditLog({
    tenantId: row.user.tenantId,
    actorId: row.user.id,
    action: 'update',
    entity: 'user_password_reset_self',
    entityId: row.user.id,
    after: { email: row.user.email, via: 'forgot_password_link' },
  })

  return ok({ success: true, message: 'Şifreniz güncellendi. Yeni şifrenizle giriş yapabilirsiniz.' })
}
