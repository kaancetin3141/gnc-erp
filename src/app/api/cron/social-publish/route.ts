import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { ok, err } from '@/lib/api-utils'
import { writeAuditLog } from '@/lib/auth'
import { publishToPlatform } from '@/lib/social/publish'
import type { PlatformKey } from '@/lib/social/platforms'

// ============================================================
// ZAMANLANMIŞ SOSYAL MEDYA YAYINI — CRON
// POST /api/cron/social-publish   (x-cron-secret header zorunlu)
// GET  /api/cron/social-publish   (sağlık kontrolü — aynı secret)
//
// · Durumu 'zamanlandi' ve scheduledAt'ı geçmiş olan SocialPost
//   kayıtlarını bulur ve her birini hedef platformlarına yayınlar.
// · Yayın mantığı, manuel publish rotasının
//   (/api/social/posts/[id]/publish) kullandığı publishToPlatform
//   dispatcher'ının AYNI yoludur (gerçek token → gerçek API, yoksa mock).
// · Post başına try/catch: tek post hatası tüm akışı bozmaz.
// · Yanıt: { published, failed, skipped } + kısa detaylar.
// · Bu endpoint ÇAĞRILDIĞINDA çalışır; kendi kendini planlamaz.
//   (cron servisi / harici zamanlayıcı x-cron-secret ile çağırır.)
// ============================================================

interface TargetOutcome {
  targetId: string
  platform: string
  handle: string
  success: boolean
  skipped: boolean
  error: string | null
}

// Her çalıştırmada işlenecek maksimum post sayısı (aşırı yük koruması)
const MAX_POSTS_PER_RUN = 50

export async function POST(req: NextRequest) {
  // Secret doğrulaması — cron/reminders ile aynı desen
  const secret = process.env.CRON_SECRET
  const provided = req.headers.get('x-cron-secret')
  if (!secret || provided !== secret) {
    return err('Yetkisiz erişim', 403)
  }

  const now = new Date()

  // Zamanı geçmiş 'zamanlandi' postlar (iptal edilenler/yayınlananlar alınmaz)
  const posts = await db.socialPost.findMany({
    where: { status: 'zamanlandi', scheduledAt: { lte: now } },
    include: { targets: { include: { account: true } } },
    orderBy: { scheduledAt: 'asc' },
    take: MAX_POSTS_PER_RUN,
  })

  let published = 0
  let failed = 0
  let skipped = 0
  const details: Array<Record<string, unknown>> = []

  for (const post of posts) {
    try {
      // Hedefi olmayan post yayınlanamaz — 'basarisiz' işaretlenir ki
      // her çalıştırmada tekrar işlenmesin (publish rotasıyla aynı sonuç).
      if (post.targets.length === 0) {
        await db.socialPost.update({
          where: { id: post.id },
          data: { status: 'basarisiz' },
        })
        failed++
        details.push({ postId: post.id, status: 'basarisiz', reason: 'Hedef platform yok' })
        continue
      }

      const perPlatformContent = JSON.parse(post.perPlatformContent || '{}') as Record<string, string>
      const mediaUrls = JSON.parse(post.mediaUrls || '[]') as string[]

      // Hedef platformlar — publish rotasıyla aynı yayın mantığı
      const results: TargetOutcome[] = await Promise.all(post.targets.map(async (target) => {
        // Bu hedef zaten yayınlanmışsa dokunma
        if (target.status === 'yayinlandi') {
          skipped++
          return {
            targetId: target.id,
            platform: target.platform,
            handle: target.account.handle,
            success: true,
            skipped: true,
            error: null,
          }
        }

        const result = await publishToPlatform({
          platform: target.platform as PlatformKey,
          handle: target.account.handle,
          content: perPlatformContent[target.platform] ?? post.content,
          mediaUrls,
          linkUrl: post.linkUrl ?? null,
          // Gerçek hesap bilgileri (varsa) — yoksa publishToPlatform mock'a düşer
          authMethod: target.account.authMethod as 'mock' | 'oauth' | 'manual_token',
          accessToken: target.account.accessToken,
          refreshToken: target.account.refreshToken,
          apiKey: target.account.apiKey,
          apiSecret: target.account.apiSecret,
          username: target.account.username,
        })

        const updateData: Record<string, unknown> = {
          status: result.success ? 'yayinlandi' : 'basarisiz',
          externalId: result.externalId,
          externalUrl: result.externalUrl,
          errorMessage: result.errorMessage,
          publishedAt: result.success ? now : null,
          likes: result.initialLikes,
          reach: result.initialReach,
          impressions: result.initialImpressions,
          lastSyncedAt: now,
        }
        // Token yenilendiyse (refresh) hesaba geri yaz
        if (result.newAccessToken) updateData.accessToken = result.newAccessToken
        if (result.newRefreshToken) updateData.refreshToken = result.newRefreshToken
        if (result.newExpiresAt) updateData.tokenExpiresAt = result.newExpiresAt

        await db.socialPostTarget.update({
          where: { id: target.id },
          data: updateData,
        })

        return {
          targetId: target.id,
          platform: target.platform,
          handle: target.account.handle,
          success: result.success,
          skipped: false,
          error: result.errorMessage,
        }
      }))

      const successCount = results.filter((r) => r.success && !r.skipped).length
      const finalStatus = successCount > 0 ? 'yayinlandi' : 'basarisiz'

      await db.socialPost.update({
        where: { id: post.id },
        data: { status: finalStatus, publishedAt: successCount > 0 ? now : null },
      })

      if (successCount > 0) {
        published++
      } else {
        failed++
      }

      await writeAuditLog({
        tenantId: post.tenantId,
        actorId: null,
        action: 'social.post.publish.cron',
        entity: 'social_post',
        entityId: post.id,
        after: {
          source: 'cron_social_publish',
          scheduledAt: post.scheduledAt ? post.scheduledAt.toISOString() : null,
          finalStatus,
          successCount,
          totalTargets: post.targets.length,
        },
      })

      details.push({
        postId: post.id,
        status: finalStatus,
        successCount,
        totalTargets: post.targets.length,
        targets: results.map((r) => ({
          platform: r.platform,
          handle: r.handle,
          success: r.success,
          skipped: r.skipped,
          error: r.error,
        })),
      })
    } catch (e) {
      // Tek postun hatası tüm akışı bozmasın — post'u 'basarisiz' işaretle
      // (bir sonraki koşuda tekrar denenmesin) ve devam et.
      failed++
      const message = e instanceof Error ? e.message : String(e)
      try {
        await db.socialPost.update({
          where: { id: post.id },
          data: { status: 'basarisiz' },
        })
      } catch { /* durum güncellenemese bile akışa devam */ }
      details.push({ postId: post.id, status: 'hata', error: message })
    }
  }

  return ok({
    ranAt: now.toISOString(),
    processed: posts.length,
    published,
    failed,
    skipped,
    details,
  })
}

// GET — sağlık kontrolü (cron servisi bağlantı testi)
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  const provided = req.headers.get('x-cron-secret')
  if (!secret || provided !== secret) {
    return err('Yetkisiz erişim', 403)
  }
  const [dueNow, scheduledTotal] = await Promise.all([
    db.socialPost.count({
      where: { status: 'zamanlandi', scheduledAt: { lte: new Date() } },
    }),
    db.socialPost.count({ where: { status: 'zamanlandi' } }),
  ])
  return ok({ service: 'social-publish', status: 'ready', dueNow, scheduledTotal })
}
