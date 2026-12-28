import { expect, test } from 'bun:test'
import { db } from '@/lib/db'
import * as waitlist from '@/app/api/public/waitlist/route'
import { dateToLocalISO } from '@/lib/format'
import { signToken } from '@/lib/member-auth'
import { call, makeCompany } from './helpers'

const phone = '0532 765 43 21'
const lookup = (query: Record<string, string>, token?: string) =>
  call(waitlist.GET, {
    url: `http://localhost/api/public/waitlist?${new URLSearchParams(query)}`,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  })

test('bekleme listesi yalnız telefonla görülemez', async () => {
  const c = await makeCompany()
  await db.serviceProvider.create({ data: { tenantId: c.tenant.id, name: 'Salon', slug: 'salon-bekleme' } })
  const member = await db.member.create({ data: { name: 'Ayşe', phone: '905327654321', passwordHash: '-' } })
  const token = signToken(member.id)
  const added = await call(waitlist.POST, {
    headers: { authorization: `Bearer ${token}` },
    body: { providerSlug: 'salon-bekleme', customerName: 'Ayşe', customerPhone: phone, preferredDate: dateToLocalISO(new Date()) },
  })
  expect(added.status).toBe(201)
  const code = added.data.id.slice(-8).toUpperCase()

  expect((await lookup({ phone })).status).toBe(400)
  expect((await lookup({ phone, code: 'AAAAAAAA' })).data.total).toBe(0)
  expect((await lookup({ phone: '0532 765 43 22', code })).data.total).toBe(0)
  expect((await lookup({ phone, code })).data.total).toBe(1)
  expect((await lookup({}, token)).data.total).toBe(1)
  expect((await lookup({}, 'uydurma')).status).toBe(400)
})
