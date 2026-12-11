'use client'

import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { apiGet } from '@/lib/api-client'
import { useAppStore } from '@/store/app-store'
import { hasPermission } from '@/lib/rbac'
import { formatTime } from '@/lib/format'
import { playNewAppointmentSound } from '@/lib/notification-sound'

// ============================================================
// YENİ RANDEVU İZLEYİCİ (bildirim zili)
//
// Görünmez bir arka plan bileşeni: 10 saniyede bir /api/appointments/feed
// uç noktasını yoklar. Müşteri (veya başka bir personel) yeni randevu
// oluşturduğunda:
//   1. Kısa bir bildirim sesi çalar (Web Audio — dosyasız)
//   2. Toast bildirimi gösterir ("Görüntüle" → Randevular)
//   3. Açık randevu listelerini cache invalidation ile tazeler →
//      Randevular sayfası KENDİLİĞİNDEN güncellenir
//
// Kullanıcının kendi manuel giriştiği randevularda zil çalmaz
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

const POLL_INTERVAL = 10_000 // 10 saniye
const SINCE_STORAGE_KEY = 'gnc-appt-feed-since'
const SINCE_MAX_AGE = 10 * 60_000 // sekme kapalıyken en fazla 10 dk'lık randevular bildirim gelir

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

    // Sekme yenilendiğinde: son poll saatini geri yükle (kısa süre içindeyse)
    // → sayfa kapalıyken gelen randevular için de bildirim çalışsın,
    // ama 10 dk'dan eskiler sessizce geçsin (spam koruması).
    try {
      const saved = localStorage.getItem(SINCE_STORAGE_KEY)
      if (saved && Date.now() - new Date(saved).getTime() < SINCE_MAX_AGE) {
        sinceRef.current = saved
      }
    } catch {
      // localStorage kapalıysa sorun değil
    }

    async function poll() {
      if (busyRef.current) return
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

        // 1) Açık sayfaları tazele — Randevular sayfası otomatik güncellenir
        qc.invalidateQueries({ queryKey: ['appointments'] })
        qc.invalidateQueries({ queryKey: ['appointment-appointments'] })
        qc.invalidateQueries({ queryKey: ['appointment-list'] })
        qc.invalidateQueries({ queryKey: ['notifications'] })

        // 2) Bildirim sesi (batch başına bir kez)
        playNewAppointmentSound()

        // 3) Toast bildirimleri (en fazla 3 — flood'da kirlenmesin)
        for (const it of fresh.slice(0, 3)) {
          const parts = [it.customerName]
          if (it.service) parts.push(it.service.name)
          parts.push(formatTime(it.date))
          if (it.staff) parts.push(it.staff.name)
          toast.success('Yeni randevu geldi', {
            description: parts.join(' · '),
            action: {
              label: 'Görüntüle',
              onClick: () => setView('appointments'),
            },
            duration: 9000,
          })
        }
      } catch {
        // 401 → oturum düştü (apiClient logout yapar); ağ hatası → sessiz geç
      } finally {
        busyRef.current = false
      }
    }

    // İlk tur: baseline (eski randevular bildirim üretmez)
    void poll()
    timerRef.current = setInterval(() => void poll(), POLL_INTERVAL)

    return () => {
      if (timerRef.current) clearInterval(timerRef.current)
      timerRef.current = null
    }
  }, [user, qc, setView])

  // Görünmez bileşen — yalnızca arka plan izleyici
  return null
}
