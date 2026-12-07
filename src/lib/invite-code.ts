// Şirket davet kodu üretimi + normalizasyon
// Format: "GNC-XXXXX" — karıştırılabilir karakterler (0/O, 1/I/L) hariç.
import { randomInt } from 'crypto'

// Sade ve okunabilir karakter seti (0/O, 1/I/L yok)
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const CODE_LEN = 5
export const CODE_PREFIX = 'GNC-'

/** Yeni eşsiz davet kodu üretir: "GNC-7K3QM" */
export function generateInviteCode(): string {
  let code = ''
  for (let i = 0; i < CODE_LEN; i++) {
    code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  }
  return `${CODE_PREFIX}${code}`
}

/**
 * Kullanıcı girişini normalleştirir:
 * - trim, TR locale güvenli büyük harf (i → İ sorunu olmaması için toLocaleUpperCase('tr'))
 * - boşlukları sil
 * - "GNC-" öneki yazılmamışsa eklenmez (kayıt API'si hem önekli hem öneksiz kabul eder)
 */
export function normalizeInviteCodeInput(input: string): string {
  return (input || '').trim().toLocaleUpperCase('tr-TR').replace(/\s+/g, '')
}

/**
 * Tenant kaydında davet kodu garanti eder — yoksa üretip yazar.
 * (Eski kayıtlar backfill edilmiş olsa da savunma katmanı.)
 */
export async function ensureTenantInviteCode(tenantId: string): Promise<string> {
  const { db } = await import('./db')
  const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { inviteCode: true } })
  if (tenant?.inviteCode) return tenant.inviteCode
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const updated = await db.tenant.update({
        where: { id: tenantId },
        data: { inviteCode: generateInviteCode() },
        select: { inviteCode: true },
      })
      return updated.inviteCode!
    } catch {
      // çakışma (unique) — yeniden dene
    }
  }
  throw new Error('Davet kodu üretilemedi')
}
