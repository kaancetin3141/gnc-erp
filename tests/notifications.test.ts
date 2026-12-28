import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createServer, type Server, type Socket } from 'net'
import { db } from '@/lib/db'
import * as reminders from '@/app/api/cron/reminders/route'
import * as daily from '@/app/api/cron/daily/route'
import * as ics from '@/app/api/public/appointments/ics/route'
import * as notifications from '@/app/api/notifications/route'
import * as appointment from '@/app/api/appointments/providers/[id]/appointments/[appointmentId]/route'
import { NextRequest } from 'next/server'
import { call, makeCompany } from './helpers'

const HOUR = 60 * 60 * 1000
const SECRET = { 'x-cron-secret': 'cron-test' }
const inHours = (h: number) => new Date(Date.now() + h * HOUR)
const run = () => call(reminders.POST, { method: 'POST', headers: SECRET })
const runDaily = () => call(daily.POST, { method: 'POST', headers: SECRET })

beforeEach(async () => {
  process.env.CRON_SECRET = 'cron-test'
  await db.tenant.deleteMany() // görevler bütün şirketleri tarar; testler birbirini etkilemesin
})
afterEach(() => {
  delete process.env.CRON_SECRET
})

async function makeProvider() {
  const c = await makeCompany()
  const provider = await db.serviceProvider.create({
    data: { tenantId: c.tenant.id, name: 'Şık Kuaför', phone: '05550000000' },
  })
  const book = (data: Record<string, unknown> = {}) =>
    db.appointment.create({
      data: {
        providerId: provider.id, customerName: 'Ayşe', customerPhone: '0555 111 22 33',
        status: 'onaylandi', date: inHours(20), createdAt: inHours(-48), ...data,
      } as any,
    })
  const queue = () => db.whatsAppMessage.findMany({ where: { tenantId: c.tenant.id } })
  return { ...c, provider, book, queue }
}

// Gelen e-postaları toplayan en küçük SMTP sunucusu
async function fakeSmtp() {
  const mails: string[] = []
  const server: Server = createServer((s: Socket) => {
    let data = false
    let buf = ''
    s.write('220 test\r\n')
    s.on('data', (chunk) => {
      buf += chunk.toString()
      for (;;) {
        const end = data ? buf.indexOf('\r\n.\r\n') : buf.indexOf('\r\n')
        if (end < 0) return
        const line = buf.slice(0, end)
        buf = buf.slice(end + (data ? 5 : 2))
        if (data) { mails.push(line); data = false; s.write('250 ok\r\n') }
        else if (/^EHLO/i.test(line)) s.write('250-test\r\n250 AUTH PLAIN\r\n')
        else if (/^AUTH/i.test(line)) s.write('235 ok\r\n')
        else if (/^DATA/i.test(line)) { data = true; s.write('354 go\r\n') }
        else if (/^QUIT/i.test(line)) s.end('221 bye\r\n')
        else s.write('250 ok\r\n')
      }
    })
    s.on('error', () => {})
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port
  const configure = (tenantId: string) =>
    db.tenantSetting.create({
      data: { tenantId, key: 'smtp', value: JSON.stringify({ host: '127.0.0.1', port, user: 'u', pass: 'p', from: 'a@example.test' }) },
    })
  return { mails, configure, close: () => server.close() }
}

test('cron uçları anahtarsız ve yanlış anahtarla kapalıdır', async () => {
  for (const h of [undefined, { 'x-cron-secret': 'yanlis' }]) {
    expect((await call(reminders.POST, { method: 'POST', headers: h })).status).toBe(403)
    expect((await call(reminders.GET, { headers: h })).status).toBe(403)
    expect((await call(daily.POST, { method: 'POST', headers: h })).status).toBe(403)
  }
  delete process.env.CRON_SECRET
  expect((await run()).status).toBe(403)
})

test('birikmiş geçmiş randevular için hatırlatma gitmez', async () => {
  const p = await makeProvider()
  await p.book({ date: inHours(-1) })
  await p.book({ date: inHours(-100), createdAt: inHours(-200) })
  await p.book({ date: inHours(30) })
  await p.book({ status: 'iptal' })
  await p.book({ status: 'beklemede' })
  expect((await run()).data).toMatchObject({ emailed: 0, queued: 0 })
  expect(await p.queue()).toHaveLength(0)
})

test('hatırlatma bir kez gider; sayım ucu hiçbir şey göndermez', async () => {
  const p = await makeProvider()
  await p.book()
  expect((await call(reminders.GET, { headers: SECRET })).data.due).toBe(1)
  expect(await p.queue()).toHaveLength(0)

  const runs = await Promise.all([run(), run()])
  expect(runs[0].data.queued + runs[1].data.queued).toBe(1)
  expect((await run()).data.queued).toBe(0)
  const [msg] = await p.queue()
  expect(msg).toMatchObject({ contextType: 'randevu_hatirlatma', status: 'kuyrukta', phone: '+905551112233' })
})

test('onay bilgisi gönderilmiş randevu da hatırlatılır', async () => {
  const p = await makeProvider()
  await p.book({ reminderSent: true })
  expect((await run()).data.queued).toBe(1)
})

test('kısa süre kala alınan randevu 3 saat kala hatırlatılır, daha da geç alınan hatırlatılmaz', async () => {
  const p = await makeProvider()
  await p.book({ date: inHours(10), createdAt: inHours(-1) }) // henüz erken
  await p.book({ date: inHours(2), createdAt: inHours(-0.5) }) // az önce alındı
  expect((await run()).data.queued).toBe(0)
  await p.book({ date: inHours(2), createdAt: inHours(-6) })
  expect((await run()).data.queued).toBe(1)
})

test('SMTP varsa e-posta gider, WhatsApp kuyruğuna ayrıca düşmez', async () => {
  const p = await makeProvider()
  const smtp = await fakeSmtp()
  try {
    await smtp.configure(p.tenant.id)
    await p.book({ customerEmail: 'ayse@example.test' })
    expect((await run()).data).toMatchObject({ emailed: 1, queued: 0 })
    expect(smtp.mails).toHaveLength(1)
    expect(smtp.mails[0]).toContain('To: ayse@example.test')
  } finally {
    smtp.close()
  }
})

test('e-posta sunucusu çalışmıyorsa hatırlatma WhatsApp kuyruğuna düşer', async () => {
  const p = await makeProvider()
  const smtp = await fakeSmtp()
  await smtp.configure(p.tenant.id)
  smtp.close()
  await p.book({ customerEmail: 'ayse@example.test' })
  expect((await run()).data).toMatchObject({ emailed: 0, queued: 1 })
})

test('saati değişen randevunun eski hatırlatması kuyruktan düşer ve yenisi gönderilir', async () => {
  const p = await makeProvider()
  const a = await p.book()
  await run()
  const res = await call(appointment.PATCH, {
    token: p.token, method: 'PATCH', body: { date: inHours(22).toISOString() },
    params: { id: p.provider.id, appointmentId: a.id },
  })
  expect(res.status).toBe(200)
  expect((await run()).data).toMatchObject({ queued: 1, outdatedCancelled: 1 })
  expect((await p.queue()).map((m) => m.status).sort()).toEqual(['iptal', 'kuyrukta'])
})

test('günlük görev açık olan bütün şirketlerde çalışır, kapalı olanı atlar', async () => {
  const [a, b, off] = [await makeCompany(), await makeCompany(), await makeCompany()]
  await db.tenantSetting.create({ data: { tenantId: off.tenant.id, key: 'automation.enabled', value: 'false' } })
  for (const c of [a, b, off]) {
    await db.customer.update({ where: { id: c.customer.id }, data: { ownerId: c.user.id } })
  }
  expect((await runDaily()).data).toMatchObject({ tenants: 2, tasksCreated: 2, failed: 0 })
  expect((await runDaily()).data.tasksCreated).toBe(0)
  expect(await db.task.count({ where: { tenantId: off.tenant.id } })).toBe(0)
})

test('üyelik hatırlatma görevi yöneticiye atanır; süresi dolmuş üyelik atlanır', async () => {
  const c = await makeCompany()
  const pkg = await db.membershipPackage.create({ data: { tenantId: c.tenant.id, name: 'Aylık', price: 100 } })
  const sub = (expiryDate: Date) =>
    db.memberPackage.create({ data: { tenantId: c.tenant.id, packageId: pkg.id, customerName: 'Ali', expiryDate } })
  await sub(inHours(48))
  await sub(inHours(-48))
  expect((await runDaily()).data.membershipsReminded).toBe(1)
  const [task] = await db.task.findMany({ where: { tenantId: c.tenant.id } })
  expect(task.assigneeId).toBe(c.user.id)
  expect((await runDaily()).data.membershipsReminded).toBe(0)
})

test('görev hatırlatması saati gelince zilde görünür', async () => {
  const c = await makeCompany()
  const add = (title: string, reminderTime: string, dueDate = new Date()) =>
    db.task.create({ data: { tenantId: c.tenant.id, title, dueDate, reminderTime, assigneeId: c.user.id } })
  await add('saati geldi', '00:00')
  await add('saati gelmedi', '24:00')
  await add('yarının görevi', '00:00', inHours(26))
  const { data } = await call(notifications.GET, { token: c.token })
  const hits = data.notifications.filter((n: any) => n.type === 'task_reminder').map((n: any) => n.title)
  expect(hits).toEqual(['saati geldi'])
})

test('yeni WhatsApp mesajı zil bildirimini yeniler', async () => {
  const c = await makeCompany()
  const feedId = async () =>
    (await call(notifications.GET, { token: c.token })).data.notifications.find((n: any) => n.type === 'whatsapp_queued').id
  const add = (at: number) =>
    db.whatsAppMessage.create({ data: { tenantId: c.tenant.id, phone: '+905551112233', body: 'x', createdAt: inHours(at) } })
  await add(-2)
  const first = await feedId()
  expect(await feedId()).toBe(first)
  await add(-1)
  expect(await feedId()).not.toBe(first)
})

test('takvim dosyası randevunun gerçek saatini yazar', async () => {
  const p = await makeProvider()
  const a = await p.book({ date: new Date('2027-01-05T14:30:00+03:00') })
  const res = await ics.GET(new NextRequest(`http://x/api/public/appointments/ics?code=${a.id.slice(-8).toUpperCase()}`))
  expect(await res.text()).toContain('DTSTART:20270105T113000Z')
})
