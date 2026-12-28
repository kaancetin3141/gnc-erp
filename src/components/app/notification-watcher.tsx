'use client'

import { useEffect, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { apiGet } from '@/lib/api-client'
import { useAppStore } from '@/store/app-store'
import { hasPermission } from '@/lib/rbac'
import { playNewAppointmentSound } from '@/lib/notification-sound'
import { showDesktopNotification } from '@/lib/desktop-notification'
import { disconnectChatSocket, getSharedSocket } from '@/lib/use-chat-socket'

// Yeni sohbet mesajı ve saati gelen görev hatırlatması için ses + ekran uyarısı.
// (Yeni randevular AppointmentWatcher'da.) Sekme arka plandayken de çalışır.

interface UnreadMessages {
  items: { id: string; content: string; sender?: { name?: string } | null }[]
}
interface NotificationFeed {
  notifications: { id: string; type: string; title: string; description: string }[]
}

const ANNOUNCED_KEY = 'gnc-task-reminders-announced'

function readAnnounced(): string[] {
  try {
    return JSON.parse(localStorage.getItem(ANNOUNCED_KEY) || '[]') as string[]
  } catch {
    return []
  }
}

export function NotificationWatcher() {
  const user = useAppStore((s) => s.user)
  const sessionId = useAppStore((s) => s.sessionId)
  const setView = useAppStore((s) => s.setView)
  const qc = useQueryClient()
  const canChat = !!user && hasPermission(user, 'messages.view')

  const { data: unread } = useQuery({
    queryKey: ['unread-messages'],
    queryFn: () => apiGet<UnreadMessages>('/api/messages?unread=1&limit=100'),
    enabled: canChat,
    refetchInterval: 60_000,
    refetchIntervalInBackground: true,
  })
  const { data: feed } = useQuery({
    queryKey: ['notifications'],
    queryFn: () => apiGet<NotificationFeed>('/api/notifications'),
    enabled: !!user,
    refetchInterval: 60_000,
    refetchIntervalInBackground: true,
  })

  // Canlı bağlantı: mesaj gelir gelmez okunmamışları tazele (bağlantı yoksa 15-60 sn'lik yoklama yeter)
  useEffect(() => {
    if (!canChat || !sessionId) return
    const socket = getSharedSocket(sessionId)
    if (!socket.connected) socket.connect()
    const refresh = () => void qc.invalidateQueries({ queryKey: ['unread-messages'] })
    socket.on('chat:message', refresh)
    return () => {
      socket.off('chat:message', refresh)
      if (!useAppStore.getState().sessionId) disconnectChatSocket() // çıkış yapıldı
    }
  }, [canChat, sessionId, qc])

  // Sayfa açılışındaki eski okunmamışlar duyurulmaz; yalnız sonradan gelenler
  const seenRef = useRef<Set<string> | null>(null)
  useEffect(() => {
    if (!unread) return
    const seen = seenRef.current
    seenRef.current = new Set([...(seen ?? []), ...unread.items.map((m) => m.id)])
    if (!seen) return
    const fresh = unread.items.filter((m) => !seen.has(m.id))
    if (fresh.length === 0) return
    if (!document.hidden && useAppStore.getState().view === 'chat') return

    const last = fresh[fresh.length - 1]
    const title = fresh.length > 1 ? `${fresh.length} yeni mesaj` : `Yeni mesaj — ${last.sender?.name ?? 'Personel'}`
    const body = last.content.slice(0, 120)
    playNewAppointmentSound()
    toast.info(title, {
      description: body,
      action: { label: 'Mesajlar', onClick: () => setView('chat') },
    })
    if (document.hidden) {
      showDesktopNotification(title, { body, tag: `gnc-msg-${last.id}`, onClick: () => setView('chat') })
    }
  }, [unread, setView])

  useEffect(() => {
    const announced = readAnnounced()
    const fresh = (feed?.notifications ?? []).filter((n) => n.type === 'task_reminder' && !announced.includes(n.id))
    if (fresh.length === 0) return
    try {
      localStorage.setItem(ANNOUNCED_KEY, JSON.stringify([...announced, ...fresh.map((n) => n.id)].slice(-200)))
    } catch {
      return // kaydedilemezse her dakika yeniden çalmasın
    }
    playNewAppointmentSound()
    for (const n of fresh.slice(0, 3)) {
      toast.warning(`Görev hatırlatması: ${n.title}`, {
        description: n.description,
        action: { label: 'Görevler', onClick: () => setView('tasks') },
        duration: 9000,
      })
    }
    if (document.hidden) {
      showDesktopNotification(
        fresh.length > 1 ? `${fresh.length} görev hatırlatması` : 'Görev hatırlatması',
        { body: fresh[0].title, tag: fresh[0].id, onClick: () => setView('tasks') },
      )
    }
  }, [feed, setView])

  return null
}
