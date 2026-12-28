// ============================================================
// GNC CRM — Chat Service (socket.io, mini-servis)
// ============================================================
// - Sadece YAYINCI: mesajlar REST (/api/messages) üzerinden yazılır,
//   CRM POST /internal/emit ile bu servise bildirir.
// - Tarayıcı CRM adresindeki /canli yolundan bağlanır (next.config.ts rewrites).
// - Kimlik doğrulama: socket.auth = { token } → CRM'in /api/auth/session ucu.
//   Veritabanına doğrudan bağlanmaz (Prisma yüklenmez → bellek düşük kalır).
// Ortam: CHAT_INTERNAL_SECRET (zorunlu, CRM ile aynı), ERP_URL
// ============================================================

import { createServer, type IncomingMessage, type ServerResponse } from 'http'
import { Server } from 'socket.io'

const PORT = 3013 // src/lib/chat-service-url.ts ile aynı olmalı
const ERP_URL = process.env.ERP_URL || 'http://127.0.0.1:3000'
const INTERNAL_SECRET = process.env.CHAT_INTERNAL_SECRET
if (!INTERNAL_SECRET) console.warn('CHAT_INTERNAL_SECRET tanımlı değil — canlı bildirimler kapalı')

const httpServer = createServer((req, res) => {
  const path = (req.url ?? '').split('?')[0]
  if (path === '/internal/emit') void handleInternalEmit(req, res)
  else if (path === '/health') respondJson(res, 200, { ok: true, online: onlineSockets.size, emit: !!INTERNAL_SECRET })
  else respondJson(res, 404, { error: 'not found' })
})

const io = new Server(httpServer, {
  path: '/canli',
  addTrailingSlash: false,
  pingTimeout: 60000,
  pingInterval: 25000,
})

// ─── Presence durumu ─────────────────────────────────────────
const onlineSockets = new Map<string, Set<string>>() // userId -> socketId seti
const userTenant = new Map<string, string>() // userId -> tenantId

function tenantOnlineIds(tenantId: string): string[] {
  const ids: string[] = []
  for (const uid of onlineSockets.keys()) {
    if (userTenant.get(uid) === tenantId) ids.push(uid)
  }
  return ids
}

function broadcastPresence(tenantId: string) {
  const ids = tenantOnlineIds(tenantId)
  for (const uid of ids) {
    io.to(`user:${uid}`).emit('presence:sync', { online: ids })
  }
  console.log(`[${ts()}] presence:sync → tenant=${tenantId} online=${ids.length}`)
}

function ts(): string {
  return new Date().toISOString()
}

// ─── Auth middleware ─────────────────────────────────────────
interface HandshakeUser {
  id: string
  name: string
  tenantId: string
}

io.use(async (socket, next) => {
  try {
    const token = (socket.handshake.auth?.token as string | undefined) ?? null
    if (!token || typeof token !== 'string') {
      return next(new Error('Oturum token\'ı gerekli'))
    }

    const res = await fetch(`${ERP_URL}/api/auth/session`, {
      headers: { 'x-gnc-session': token },
      signal: AbortSignal.timeout(5000),
    })
    const authUser = res.ok ? ((await res.json()) as { user?: HandshakeUser }).user : null

    if (!authUser) return next(new Error('Yetkisiz bağlantı'))

    socket.data.userId = authUser.id
    socket.data.userName = authUser.name
    socket.data.tenantId = authUser.tenantId
    next()
  } catch (e) {
    console.error(`[${ts()}] auth hatası:`, e)
    next(new Error('Kimlik doğrulanamadı'))
  }
})

// ─── Bağlantı yaşam döngüsü ──────────────────────────────────
io.on('connection', (socket) => {
  const userId = socket.data.userId as string
  const userName = socket.data.userName as string
  const tenantId = socket.data.tenantId as string

  socket.join(`user:${userId}`)
  // Tenant odası: kafe sipariş akışı gibi tenant geneli canlı eventler için
  // (komi → barmen/mutfak → kasa ekranları aynı tenant içinde anında güncellenir)
  socket.join(`tenant:${tenantId}`)

  const firstSocket = !onlineSockets.has(userId)
  if (firstSocket) onlineSockets.set(userId, new Set())
  onlineSockets.get(userId)!.add(socket.id)
  userTenant.set(userId, tenantId)

  socket.emit('presence:sync', { online: tenantOnlineIds(tenantId) })
  if (firstSocket) broadcastPresence(tenantId)
  console.log(`[${ts()}] bağlandı: ${userName} (${userId}) socket=${socket.id}`)

  // Tenant bazlı online kullanıcı listesi (client isteği)
  socket.on('presence:list', () => {
    socket.emit('presence:list', { online: tenantOnlineIds(tenantId) })
  })

  // Yazıyor göstergesi: client emit eder → karşı odaya yayınlanır
  socket.on('chat:typing', (data: { toUserId?: string } | undefined) => {
    const toUserId = data?.toUserId
    if (!toUserId || userTenant.get(toUserId) !== tenantId) return // yalnız kendi şirketi
    io.to(`user:${toUserId}`).emit('chat:typing', {
      fromUserId: userId,
      fromName: userName,
      toUserId,
    })
  })

  // Görüldü bilgisi: okuyan → mesajın sahibine yayınlanır
  socket.on('chat:read', (data: { senderId?: string } | undefined) => {
    const senderId = data?.senderId
    if (!senderId || userTenant.get(senderId) !== tenantId) return // yalnız kendi şirketi
    io.to(`user:${senderId}`).emit('chat:read', { readerId: userId, senderId })
  })

  socket.on('disconnect', () => {
    const set = onlineSockets.get(userId)
    if (set) {
      set.delete(socket.id)
      if (set.size === 0) {
        onlineSockets.delete(userId)
        userTenant.delete(userId)
        broadcastPresence(tenantId)
      }
    }
    console.log(`[${ts()}] ayrıldı: ${userName} (${userId}) socket=${socket.id}`)
  })

  socket.on('error', (error) => {
    console.error(`[${ts()}] socket hatası (${socket.id}):`, error)
  })
})

// ─── Internal REST: POST /internal/emit ──────────────────────
interface InternalEmitBody {
  secret?: string
  event?: 'message' | 'read' | 'cafe'
  receiverId?: string | null
  senderId?: string | null
  readerId?: string | null
  message?: unknown
  // event === 'cafe' için: tenant odasına yayınlanır
  cafeEvent?: 'order-update' | 'table-update' | 'menu-update' | 'kasa-update'
  tenantId?: string
  cafeId?: string
  payload?: unknown
}

function readJsonBody(req: IncomingMessage): Promise<InternalEmitBody> {
  return new Promise((resolve, reject) => {
    let body = ''
    req.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8')
      if (body.length > 1_000_000) {
        reject(new Error('body too large'))
        req.destroy()
      }
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(body || '{}') as InternalEmitBody)
      } catch {
        reject(new Error('invalid json'))
      }
    })
    req.on('error', reject)
  })
}

function respondJson(res: ServerResponse, status: number, payload: unknown) {
  if (res.writableEnded) return
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(payload))
}

async function handleInternalEmit(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'POST') {
    respondJson(res, 405, { error: 'method not allowed' })
    return
  }
  try {
    const body = await readJsonBody(req)
    if (!INTERNAL_SECRET || body.secret !== INTERNAL_SECRET) {
      respondJson(res, 401, { error: 'invalid secret' })
      return
    }

    if (body.event === 'read') {
      const { senderId, readerId } = body
      if (senderId && readerId) {
        io.to(`user:${senderId}`).emit('chat:read', { readerId, senderId })
      }
    } else if (body.event === 'cafe') {
      // Kafe sipariş akışı: tenant odasına canlı bildirim
      // (komi sipariş açar → barmen/mutfak/kasa ekranları anında güncellenir)
      const { cafeEvent, tenantId: tid, cafeId: cid, payload } = body
      if (cafeEvent && tid) {
        io.to(`tenant:${tid}`).emit(`cafe:${cafeEvent}`, { cafeId: cid, payload })
        console.log(`[${ts()}] cafe:${cafeEvent} → tenant=${tid} cafe=${cid ?? '-'}`)
      }
    } else {
      // Yeni mesaj: alıcı odası + gönderen odası (kendi diğer sekmeleri)
      const { receiverId, senderId, message } = body
      if (receiverId && message) {
        io.to(`user:${receiverId}`).emit('chat:message', message)
      }
      if (senderId && message) {
        io.to(`user:${senderId}`).emit('chat:message', message)
      }
      console.log(
        `[${ts()}] chat:message → receiver=${receiverId ?? '-'} sender=${senderId ?? '-'}`,
      )
    }

    respondJson(res, 200, { ok: true })
  } catch (e) {
    console.error(`[${ts()}] internal/emit hatası:`, e)
    respondJson(res, 400, { error: 'bad request' })
  }
}

// ─── Başlat ──────────────────────────────────────────────────
httpServer.listen(PORT, '127.0.0.1', () => {
  console.log(`[${ts()}] GNC Chat Service http://127.0.0.1:${PORT} üzerinde çalışıyor (CRM: ${ERP_URL})`)
})

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    console.log(`[${ts()}] ${signal} — kapanılıyor…`)
    void io.close().finally(() => process.exit(0))
  })
}
