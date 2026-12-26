import { runRealisticSeed } from '@/lib/seed-realistic'
import { getSession, ok, err } from '@/lib/api-utils'

// Canlı veriye demo kaydı ekler: yalnız Program Admini veya sunucunun kendisi
// (x-cron-secret başlığıyla) çalıştırabilir.
export async function POST(req: Request) {
  const secret = process.env.CRON_SECRET
  const fromServer = !!secret && req.headers.get('x-cron-secret') === secret
  if (!fromServer && (await getSession(req))?.role !== 'superadmin') {
    return err('Bu işlem için yetkiniz yok', 403)
  }
  try {
    const result = await runRealisticSeed()
    return ok(result)
  } catch (e) {
    console.error('seed-realistic error:', e)
    return err(e instanceof Error ? e.message : 'Gerçekçi veri yüklemesi başarısız', 500)
  }
}

export async function GET() {
  return ok({
    info: 'POST ile gerçekçi demo verisi yükleyin (idempotent — ikinci çağrı atlanır).',
  })
}
