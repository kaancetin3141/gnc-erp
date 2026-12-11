// ============================================================
// BİLDİRİM SESİ — Web Audio API ile sentezlenmiş kısa "ding"
// (harici ses dosyası gerekmez, offline çalışır, asset yükleme yok)
//
// Kullanım: import { playNewAppointmentSound } from '@/lib/notification-sound'
// Not: tarayıcı politikaları gereği ses yalnızca kullanıcı sayfayla
// en az bir kez etkileşimde bulunduysa çalar (giriş yapan admin için
// sorun değil); engellenirse sessizce atlanır.
// ============================================================

let ctx: AudioContext | null = null

function getCtx(): AudioContext | null {
  try {
    if (typeof window === 'undefined') return null
    if (!ctx) {
      const AC =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!AC) return null
      ctx = new AC()
    }
    if (ctx.state === 'suspended') void ctx.resume()
    return ctx
  } catch {
    return null
  }
}

/** Tek bir nota: yumuşak atak + üstel sönüm zarfı */
function tone(audio: AudioContext, freq: number, start: number, dur: number, vol: number) {
  const osc = audio.createOscillator()
  const gain = audio.createGain()
  osc.type = 'sine'
  osc.frequency.value = freq

  const t = audio.currentTime + start
  gain.gain.setValueAtTime(0, t)
  gain.gain.linearRampToValueAtTime(vol, t + 0.02) // hızlı ama yumuşak atak
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur) // doğal sönüm

  osc.connect(gain)
  gain.connect(audio.destination)
  osc.start(t)
  osc.stop(t + dur + 0.05)
}

/** Yeni randevu bildirim sesi — iki notalık yükselen "ding-dong" (E5 → A5) */
export function playNewAppointmentSound() {
  try {
    const audio = getCtx()
    if (!audio) return
    tone(audio, 659.25, 0, 0.18, 0.14) // E5
    tone(audio, 880.0, 0.13, 0.34, 0.12) // A5
  } catch {
    // Ses engellendiyse (autoplay policy vb.) sessizce geç
  }
}
