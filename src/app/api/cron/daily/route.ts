import { NextRequest } from 'next/server'
import { ok, err } from '@/lib/api-utils'
import { isCronRequest } from '@/lib/cron-auth'
import { runDailyAutomation } from '@/lib/automation'

// POST /api/cron/daily — her sabah (deploy/bildirim/gnc-erp-gorev.sh)
export async function POST(req: NextRequest) {
  if (!isCronRequest(req)) return err('Yetkisiz erişim', 403)
  return ok(await runDailyAutomation())
}
