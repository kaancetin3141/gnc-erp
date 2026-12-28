import { timingSafeEqual } from 'crypto'

// Zamanlanmış görev uçlarının (/api/cron/*) kimlik doğrulaması.
// CRON_SECRET tanımlı değilse uçlar kapalıdır.
export function isCronRequest(req: Request): boolean {
  const secret = process.env.CRON_SECRET
  const provided = req.headers.get('x-cron-secret')
  if (!secret || !provided) return false
  const a = Buffer.from(secret)
  const b = Buffer.from(provided)
  return a.length === b.length && timingSafeEqual(a, b)
}
