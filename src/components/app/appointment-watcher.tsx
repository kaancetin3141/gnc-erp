'use client'

import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { apiGet } from '@/lib/api-client'
import { useAppStore } from '@/store/app-store'
import { hasPermission } from '@/lib/rbac'
import { formatTime } from '@/lib/format'
import { playNewAppointmentSound, unlockNotificationAudio } from '@/lib/notification-sound'

// ============================================================
// YENİ RANDEVU İZLEYİCİ (gerçek zamanlı)
//
// 6 saniyede bir /api/appointments/feed yoklanır (sekme görünürken).
// Sekme gizliyken ağ/DB yorulmaz; sekmeye dönüldüğünde ANINDA bir tur
// çalışır. Yeni randevu geldiğinde:
//   1. Kısa bildirim sesi (Web Audio, mute edilebilir)
//   2. Toast + "Randevular" aksiyonu
//   3. Sekme gizliyse masaüstü bildirimi (izin verildiyse)
//   4. Açık randevu sorguları invalidate → takvim/liste kendiliğinden tazelenir
//   5. BroadcastChannel ile diğer sekmeler de tazelenir (ses tek kez çalar)
//
// Kullanıcının kendi manuel girdiği randevularda zil çalmaz
// (API createdByUserId ile ayıklar).
// ============================================================

interface FeedItem {
  id: string
  customerName: string
  customerPhone: string
  date: string
  status: string
  source: string
  createdAt: string
  providerId: string
  providerName: string
  service: { id: string; name: string } | null
  staff: { id: string; name: string } | null
}

interface FeedResponse {
  items: FeedItem[]
  now: string
}

const POLL_INTERVAL = 6_000 // 6 saniye (görünür sekme)
const SINCE_STORAGE_KEY = 'gnc-appt-feed-since'
const SINCE_MAX_AGE = 10 * 60_000 // sekme kapalıyken en fazla 10 dk'lık randevular bildirim gelir
const CHANNEL_NAME = 'gnc-appt-feed'

export function AppointmentWatcher() {
  const user = useAppStore((s) => s.user)
  const setView = useAppStore((s) => s.setView)
  const qc = useQueryClient()

  const sinceRef = useRef<string | null>(null)
  const seenRef = useRef<Set<string>>(new Set())
  const busyRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  useEffect(() => {
    if (!user || !hasPermission(user, 'appointments.view')) return

    // İlk etkileşimde: ses kilidini aç + (gerekiyorsa) masaüstü bildirim izni iste.
    const onFirstGesture = () => {
      unlockNotificationAudio()
      try {
        if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
          void Notification.requestPermission()
        }
      } catch {
        // Notification API yoksa yoksay
      }
    }
    window.addEventListener('pointerdown', onFirstGesture, { once: true })
    window.addEventListener('keydown', onFirstGesture, { once: true })

    // Sekme yenilendiğinde: son poll saatini geri yükle (kısa süre içindeyse)
    try {
      const saved = localStorage.getItem(SINCE_STORAGE_KEY)
      if (saved && Date.now() - new Date(saved).getTime() < SINCE_MAX_AGE) {
        sinceRef.current = saved
      }
    } catch {
      // localStorage kapalıysa sorun değil
    }

    let bc: BroadcastChannel | null = null
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel(CHANNEL_NAME)
        bc.onmessage = () => {
          // Başka sekme ses/toast gösterdi; burada yalnız veriyi tazele.
          qc.invalidateQueries({ queryKey: ['appointments'] })
          qc.invalidateQueries({ queryKey: ['appointment-appointments'] })
          qc.invalidateQueries({ queryKey: ['appointment-list'] })
        }
      }
    } catch {
      bc = null
    }

    const invalidateAll = () => {
      qc.invalidateQueries({ queryKey: ['appointments'] })
      qc.invalidateQueries({ queryKey: ['appointment-appointments'] })
      qc.invalidateQueries({ queryKey: ['appointment-list'] })
      qc.invalidateQueries({ queryKey: ['notifications'] })
    }

    async function poll(force = false) {
      if (busyRef.current) return
      // Gizli sekmede ağ/DB yormayalım; sekmeye dönülünce force=true ile çalışır.
      if (typeof document !== 'undefined' && document.hidden && !force) return
      busyRef.current = true
      try {
        const path = sinceRef.current
          ? `/api/appointments/feed?since=${encodeURIComponent(sinceRef.current)}`
          : '/api/appointments/feed'
        const res = await apiGet<FeedResponse>(path)
        sinceRef.current = res.now
        try {
          localStorage.setItem(SINCE_STORAGE_KEY, res.now)
        } catch {
          // yoksay
        }

        const fresh = res.items.filter((it) => !seenRef.current.has(it.id))
        if (fresh.length === 0) return
        for (const it of fresh) seenRef.current.add(it.id)
        // Set sonsuz büyümesin — son 500 kimlik yeter
        if (seenRef.current.size > 500) {
          seenRef.current = new Set(Array.from(seenRef.current).slice(-250))
        }

        invalidateAll()
        try {
          bc?.postMessage({ type: 'new', ids: fresh.map((f) => f.id) })
        } catch {
          // yoksay
        }

        // 1) Bildirim sesi (batch başına bir kez)
        playNewAppointmentSound()

        // 2) Toast (en fazla 3 — flood'da kirlenmesin)
        const label = (it: FeedItem) => {
          const parts = [it.customerName]
          if (it.service) parts.push(it.service.name)
          parts.push(formatTime(it.date))
          if (it.staff) parts.push(it.staff.name)
          return parts.join(' · ')
        }
        for (const it of fresh.slice(0, 3)) {
          toast.success(fresh.length > 1 ? `${fresh.length} yeni randevu geldi` : 'Yeni randevu geldi', {
            description: label(it),
            action: {
              label: 'Randevular',
              onClick: () => setView('appointments'),
            },
            duration: 9000,
          })
        }

        // 3) Sekme gizliyse masaüstü bildirimi (izin verildiyse)
        try {
          if (
            typeof Notification !== 'undefined' &&
            Notification.permission === 'granted' &&
            document.hidden &&
            fresh[0]
          ) {
            const it = fresh[0]
            const n = new Notification(
              fresh.length > 1 ? `${fresh.length} yeni randevu` : 'Yeni randevu',
              { body: label(it), tag: 'gnc-appt-' + it.id, icon: '/icon.svg' },
            )
            n.onclick = () => {
              window.focus()
              setView('appointments')
              n.close()
            }
          }
        } catch {
          // Bildirim API kısıtlıysa yoksay
        }
      } catch {
        // 401 → oturum düştü (apiClient logout yapar); ağ hatası → sessiz geç
      } finally {
        busyRef.current = false
      }
    }

    const onVisible = () => {
      if (!document.hidden) void poll(true)
    }

    // İlk tur: baseline (eski randevular bildirim üretmez)
    void poll(true)
    timerRef.current = setInterval(() => void poll(), POLL_INTERVAL)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)

    return () => {
      if (timerRef.current) clearInterval(timerRef.current)
      timerRef.current = null
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
      window.removeEventListener('pointerdown', onFirstGesture)
      window.removeEventListener('keydown', onFirstGesture)
      try {
        bc?.close()
      } catch {
        // yoksay
      }
    }
  }, [user, qc, setView])

  // Görünmez bileşen — yalnızca arka plan izleyici
  return null
}
