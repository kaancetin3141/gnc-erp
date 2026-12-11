// ============================================================
// Randevu Onayı → Otomatik WhatsApp Bilgilendirmesi
//
// İşletme sahibi randevuyu ONAYLADIĞINDA (liste veya takvimden
// "Onayla") müşteriye WhatsApp onay mesajı OTOMATİK hazırlanır:
//  1) Mesaj Mesaj Merkezi'ne kaydedilir (contextType: randevu_onay)
//  2) wa.me gönderim penceresi açılır (popup engellenirse mesaj
//     kuyrukta kalır — merkezden tek tıkla tekrar açılır)
// Ayrıca manuel "WhatsApp ile Bilgi Gönder" düğmesi de aynı
// yardımcıyı kullanır (tek kaynak).
// ============================================================

import { sendWhatsAppTracked } from './whatsapp-hub'
import { apiPost } from './api-client'
import { formatCurrency, formatDateTime } from './format'

export interface ApprovalWhatsAppAppt {
  id: string
  customerName: string
  customerPhone: string
  date: string
  price?: number | null
  staff?: { name: string } | null
  service?: { name: string; duration?: number } | null
}

export function buildAppointmentApprovalMessage(a: ApprovalWhatsAppAppt): string {
  const service = a.service?.name ?? 'randevu'
  const staff = a.staff?.name ? ` (${a.staff.name})` : ''
  return (
    `Merhaba ${a.customerName}, 🎉\n\n` +
    `${formatDateTime(a.date)} tarihli ${service}${staff} randevunuz ONAYLANDI. ✅\n\n` +
    `⏰ Saat: ${new Date(a.date).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })}\n` +
    (a.service?.duration ? `⏳ Süre: ${a.service.duration} dakika\n` : '') +
    (a.price ? `💰 Ücret: ${formatCurrency(a.price)}\n` : '') +
    `\nGörüşmek üzere! 🙌`
  )
}

// Onay mesajını gönder: Mesaj Merkezi kaydı + wa.me penceresi.
// Dönen değer: pencere açıldı mı? (false → popup engellendi, kuyrukta)
export async function sendAppointmentApprovalWhatsApp(a: ApprovalWhatsAppAppt): Promise<boolean> {
  try {
    const result = await sendWhatsAppTracked({
      phone: a.customerPhone,
      body: buildAppointmentApprovalMessage(a),
      title: `Randevu Onayı — ${formatDateTime(a.date)}`,
      contextType: 'randevu_onay',
      contextId: a.id,
      customerName: a.customerName,
      amount: a.price || null,
    })
    return result.popupOpened
  } catch {
    return false
  }
}

// Sadece KUYRUĞA kaydet (pencere açmaz) — toplu onaylarda kullanılır:
// tarayıcılar tek kullanıcı hareketinde tek popup'a izin verir; N mesaj
// için N pencere açılamaz. Mesajlar Mesaj Merkezi'nden tek tıkla açılır.
export async function queueAppointmentApprovalWhatsApp(a: ApprovalWhatsAppAppt): Promise<boolean> {
  try {
    await apiPost<{ id: string }>('/api/whatsapp/messages', {
      phone: a.customerPhone,
      body: buildAppointmentApprovalMessage(a),
      title: `Randevu Onayı — ${formatDateTime(a.date)}`,
      contextType: 'randevu_onay',
      contextId: a.id,
      customerName: a.customerName,
      amount: a.price || null,
    })
    return true
  } catch {
    return false
  }
}
