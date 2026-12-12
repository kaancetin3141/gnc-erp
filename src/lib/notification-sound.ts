// ============================================================
// BİLDİRİM SESİ — Web Audio API ile sentezlenmiş kısa "ding"
// (harici ses dosyası gerekmez, offline çalışır, asset yükleme yok)
//
// Kullanım: import { playNewAppointmentSound } from '@/lib/notification-sound'
// Tercih:  localStorage 'gnc-notify-sound' = 'off' ise sessiz.
// Not: tarayıcı politikaları gereği ses yalnızca kullanıcı sayfayla
// en az bir kez etkileşimde bulunduysa çalar; engellenirse sessizce atlanır.
// ============================================================

const SOUND_PREF_KEY = 'gnc-notify-sound'

let ctx: AudioContext | null = null

export function isSoundEnabled(): boolean {
  try {
    return (localStorage.getItem(SOUND_PREF_KEY) || 'on') !== 'off'
  } catch {
    return true
  }
}

export function setSoundEnabled(on: boolean): void {
  try {
    localStorage.setItem(SOUND_PREF_KEY, on ? 'on' : 'off')
    window.dispatchEvent(new CustomEvent('gnc-sound-pref', { detail: on }))
  } catch {
    // localStorage kapalıysa yoksay
  }
}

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

/**
 * İlk kullanıcı etkileşiminde çağrılır: AudioContext'i "unlock" eder.
 * Chrome/Safari, kullanıcı hareketi olmadan AudioContext'i askıya alır;
 * bu sayede sonraki bildirimler sessiz kalmaz.
 */
export function unlockNotificationAudio(): void {
  const audio = getCtx()
  if (!audio) return
  try {
    const b = audio.createBuffer(1, 1, 22050)
    const src = audio.createBufferSource()
    src.buffer = b
    src.connect(audio.destination)
    src.start(0)
  } catch {
    // yoksay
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
  if (!isSoundEnabled()) return
  try {
    const audio = getCtx()
    if (!audio) return
    tone(audio, 659.25, 0, 0.18, 0.14) // E5
    tone(audio, 880.0, 0.13, 0.34, 0.12) // A5
    tone(audio, 1318.5, 0.13, 0.22, 0.05) // E6 — hafif parlaklık
  } catch {
    // Ses engellendiyse (autoplay policy vb.) sessizce geç
  }
}
