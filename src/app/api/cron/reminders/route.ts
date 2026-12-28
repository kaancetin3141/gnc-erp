import { NextRequest } from 'next/server'
import { ok, err } from '@/lib/api-utils'
import { isCronRequest } from '@/lib/cron-auth'
import { expireAppointments } from '@/lib/automation'
import { findDueReminders, sendAppointmentReminders } from '@/lib/appointment-reminders'

// POST /api/cron/reminders — 15 dakikada bir (deploy/bildirim/gnc-erp-gorev.sh)
// Saati geçmiş bekleyen talepleri kapatır, yaklaşan randevuları hatırlatır.
export async function POST(req: NextRequest) {
  if (!isCronRequest(req)) return err('Yetkisiz erişim', 403)
  const expired = await expireAppointments(null)
  return ok({ expired: expired.length, ...(await sendAppointmentReminders()) })
}

// GET — hiçbir şey göndermeden şu an kaç hatırlatma gideceğini söyler
export async function GET(req: NextRequest) {
  if (!isCronRequest(req)) return err('Yetkisiz erişim', 403)
  return ok({ due: (await findDueReminders()).length })
}
