import { NextRequest } from 'next/server'
import { createHash, randomBytes } from 'crypto'
import { db } from '@/lib/db'
import { ok } from '@/lib/api-utils'
import { sendMail } from '@/lib/mailer'

// ============================================================
// POST /api/auth/forgot-password  { email }
//
// Şifremi unuttum: e-posta adresine tek kullanımlık sıfırlama linki
// gönderir. Güvenlik gereği yanıt HER ZAMAN aynıdır (kullanıcı var/yok
// bilgisi sızdırılmaz). Jetonun yalnız SHA-256 özeti DB'de tutulur.
// ============================================================

const TOKEN_TTL_MS = 30 * 60_000 // 30 dakika
const RL_WINDOW = 15 * 60_000
const RL_MAX = 5

const rlHits = new Map<string, number[]>()

function rlOk(key: string): boolean {
  const now = Date.now()
  let arr = rlHits.get(key)
  if (!arr) {
    arr = []
    rlHits.set(key, arr)
  }
  while (arr.length && now - arr[0] >= RL_WINDOW) arr.shift()
  if (arr.length >= RL_MAX) return false
  arr.push(now)
  if (rlHits.size > 3000) {
    for (const [k, v] of rlHits) {
      if (!v.length || now - v[v.length - 1] >= RL_WINDOW) rlHits.delete(k)
    }
  }
  return true
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function clientIp(req: NextRequest): string {
  const xff = req.headers.get('x-forwarded-for') || ''
  return xff.split(',')[0].trim() || req.headers.get('x-real-ip') || 'unknown'
}

export async function POST(req: NextRequest) {
  const generic = {
    sent: true,
    message: 'Kayıtlı bir e-posta adresiyse, şifre sıfırlama bağlantısı birkaç dakika içinde gelecek.',
  }

  const body = (await req.json().catch(() => null)) as { email?: unknown } | null
  const raw = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!raw) return ok(generic)

  // IP bazlı hız sınırı (e-posta bombardımanını engeller)
  if (!rlOk(clientIp(req))) return ok(generic)

  // Giriş ekranındaki gibi: kullanıcı adı (@ içermiyorsa) platform alan adına tamamlanır
  const email = raw.includes('@') ? raw : `${raw}@gnccrm.app`

  try {
    const user = await db.user.findUnique({
      where: { email },
      select: { id: true, email: true, name: true, tenantId: true, status: true, role: true },
    })

    // Kullanıcı yok/pasifse sessizce generic dön (varlık sızdırma yok)
    if (!user || user.status !== 'active') return ok(generic)

    // Aynı kullanıcı için eski kullanılmamış jetonları geçersiz kıl
    await db.passwordResetToken.deleteMany({ where: { userId: user.id, usedAt: null } })

    const token = randomBytes(32).toString('hex')
    await db.passwordResetToken.create({
      data: {
        userId: user.id,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + TOKEN_TTL_MS),
      },
    })

    const proto = (req.headers.get('x-forwarded-proto') || 'https').split(',')[0].trim()
    const host = req.headers.get('host') || 'crm.gncinc.online'
    const link = `${proto}://${host}/?reset=${encodeURIComponent(token)}`
    const html = `<!DOCTYPE html>
<html lang="tr"><body style="margin:0;padding:24px;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:540px;background:#fff;border-radius:12px;border:1px solid #e5e7eb;">
      <tr><td style="background:#111827;padding:18px 24px;color:#fff;font-size:16px;font-weight:bold;">GNC CRM</td></tr>
      <tr><td style="padding:24px;">
        <div style="font-size:18px;font-weight:bold;color:#111827;">Şifre sıfırlama</div>
        <div style="font-size:13px;color:#374151;line-height:1.7;margin-top:10px;">
          Sayın ${escapeHtml(user.name)},<br/>
          Hesabınız için şifre sıfırlama talebi alındı. Aşağıdaki butondan yeni şifrenizi belirleyebilirsiniz.
        </div>
        <div style="margin:22px 0;text-align:center;">
          <a href="${link}" style="display:inline-block;background:#059669;color:#fff;text-decoration:none;padding:12px 24px;border-radius:8px;font-weight:bold;font-size:14px;">Şifremi sıfırla</a>
        </div>
        <div style="font-size:12px;color:#6b7280;line-height:1.6;">
          Bağlantı <b>30 dakika</b> geçerlidir ve yalnız bir kez kullanılabilir.
          Bu talebi siz yapmadıysanız e-postayı yok sayın; şifreniz değişmez.
        </div>
        <div style="font-size:11px;color:#9ca3af;margin-top:14px;word-break:break-all;">${link}</div>
      </td></tr>
    </table>
  </td></tr></table>
</body></html>`

    try {
      await sendMail({
        tenantId: user.tenantId,
        to: user.email,
        subject: 'GNC CRM — Şifre sıfırlama bağlantınız',
        html,
        text: `Şifre sıfırlama bağlantısı (30 dk geçerli): ${link}`,
      })
    } catch (e) {
      // SMTP yapılandırılmamış olabilir — kullanıcıya yine generic dön.
      console.error('[forgot-password] e-posta gönderilemedi:', e instanceof Error ? e.message : e)
    }
  } catch (e) {
    console.error('[forgot-password]', e)
  }

  return ok(generic)
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
