import { afterEach, expect, test } from 'bun:test'
import bcrypt from 'bcryptjs'
import { createHmac } from 'crypto'
import { db } from '@/lib/db'
import * as auth from '@/app/api/auth/route'
import * as register from '@/app/api/auth/register/route'
import * as seedRealistic from '@/app/api/seed-realistic/route'
import * as cashAccounts from '@/app/api/cash/accounts/route'
import * as cashTransactions from '@/app/api/cash/transactions/route'
import { clientIp } from '@/lib/client-ip'
import { createShareToken, verifyShareToken } from '@/lib/pdf/share-token'
import { DEMO_PASSWORD, isDemoEmail } from '@/lib/demo-accounts'
import { ensurePlatformAdmin } from '@/lib/platform-admin'
import { getFxToTry } from '@/lib/fx-server'
import { call, makeCompany } from './helpers'

afterEach(() => {
  delete process.env.GNC_DEMO_LOGIN
  delete process.env.PLATFORM_ADMIN_PASSWORD
  delete process.env.CRON_SECRET
})

const login = (email: string, password: string) => call(auth.POST, { body: { email, password } })

test('demo hesabına herkese açık şifreyle yalnız demo açıkken girilir', async () => {
  const c = await makeCompany()
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 4)
  await db.user.update({ where: { id: c.user.id }, data: { email: 'demo@anadolu.com', passwordHash } })

  expect((await call(auth.GET)).data.demo).toBe(false)
  expect((await login('demo@anadolu.com', DEMO_PASSWORD)).status).toBe(403)

  process.env.GNC_DEMO_LOGIN = '1'
  expect((await call(auth.GET)).data.demo).toBe(true)
  const ok = await login('demo@anadolu.com', DEMO_PASSWORD)
  expect(ok.status).toBe(200)
  expect(ok.data.mustChangePassword).toBe(true)
})

test('demo kapalıyken gerçek hesaplar ve şifresi değişmiş demo hesapları etkilenmez', async () => {
  const c = await makeCompany()
  await db.user.update({
    where: { id: c.user.id },
    data: { email: 'demo@egeticaret.com', passwordHash: await bcrypt.hash('baska-sifre', 4) },
  })
  expect((await login('demo@egeticaret.com', 'baska-sifre')).status).toBe(200)
  expect(isDemoEmail('ali@gercekfirma.com')).toBe(false)
})

test('Program Admini şifresi yalnız ortam değişkeninden gelir ve mevcut şifre ezilmez', async () => {
  await ensurePlatformAdmin()
  expect(await db.user.count({ where: { email: 'admin@gnccrm.app' } })).toBe(0)

  process.env.PLATFORM_ADMIN_PASSWORD = 'ilk-kurulum-sifresi'
  await ensurePlatformAdmin()
  expect((await login('admin', 'ilk-kurulum-sifresi')).status).toBe(200)

  process.env.PLATFORM_ADMIN_PASSWORD = 'sonradan-degisen'
  await ensurePlatformAdmin()
  expect((await login('admin', 'sonradan-degisen')).status).toBe(401)
})

test('demo verisi yükleme ucu oturumsuz ve şirket yöneticisine kapalıdır', async () => {
  const c = await makeCompany()
  expect((await call(seedRealistic.POST, { method: 'POST' })).status).toBe(403)
  expect((await call(seedRealistic.POST, { method: 'POST', token: c.token })).status).toBe(403)
  process.env.CRON_SECRET = 'dogru'
  expect((await call(seedRealistic.POST, { method: 'POST', headers: { 'x-cron-secret': 'yanlis' } })).status).toBe(403)
})

test('istemci IP adresi başlık uydurarak değiştirilemez', () => {
  const ip = (h: Record<string, string>) => clientIp(new Request('http://x', { headers: h }))
  expect(ip({ 'x-forwarded-for': '1.1.1.1, 9.9.9.9' })).toBe('9.9.9.9')
  expect(ip({ 'x-forwarded-for': '1.1.1.1, 9.9.9.9, 127.0.0.1' })).toBe('9.9.9.9')
  expect(ip({ 'x-forwarded-for': '127.0.0.1', 'x-real-ip': '8.8.8.8' })).toBe('8.8.8.8')
  expect(ip({})).toBe('unknown')
})

test('depoda yazılı eski anahtarla imzalanmış belge linki geçersizdir', () => {
  const exp = Date.now() + 60_000
  const forged = createHmac('sha256', 'gnc-pdf-share-2026-secret').update(`invoice:x:${exp}`).digest('base64url')
  expect(verifyShareToken('invoice', 'x', `${exp}.${forged}`)).toBe(false)
  expect(verifyShareToken('invoice', 'x', createShareToken('invoice', 'x').token)).toBe(true)
})

test('kasa toplamları dövizi TRY karşılığına çevirir', async () => {
  const c = await makeCompany()
  for (const [currency, amount] of [['TRY', 100], ['USD', 10]] as const) {
    const a = await db.cashAccount.create({ data: { tenantId: c.tenant.id, name: currency, currency } })
    await db.cashTransaction.create({
      data: { tenantId: c.tenant.id, accountId: a.id, type: 'gelir', amount, description: 'x' },
    })
  }
  const expected = 100 + 10 * (await getFxToTry()).rates.USD
  expect((await call(cashAccounts.GET, { token: c.token })).data.totalBalance).toBeCloseTo(expected)
  expect((await call(cashTransactions.GET, { token: c.token })).data.summary.income).toBeCloseTo(expected)
})

test('davet koduyla kayıt olan personele benzersiz kod verilir', async () => {
  const c = await makeCompany()
  await db.tenant.update({ where: { id: c.tenant.id }, data: { inviteCode: 'GNC-TEST1' } })
  const join = (n: number) =>
    call(register.POST, {
      body: { mode: 'join', name: `Personel ${n}`, email: `p${n}@example.test`, password: 'guclu-sifre-1', inviteCode: 'GNC-TEST1' },
    })
  expect((await join(1)).status).toBeLessThan(300)
  await db.user.delete({ where: { id: c.user.id } }) // sayıya dayalı kod burada çakışırdı
  expect((await join(2)).status).toBeLessThan(300)
  const codes = (await db.user.findMany({ where: { tenantId: c.tenant.id } })).map((u) => u.employeeCode)
  expect(new Set(codes).size).toBe(2)
})
