import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { createSession } from '@/lib/auth'

let seq = 0

// Yönetici oturumu, müşterisi ve ürünü olan boş bir şirket
export async function makeCompany(opts: { stock?: number; role?: string; permissions?: string[] } = {}) {
  const n = ++seq
  const tenant = await db.tenant.create({ data: { name: `Test Şirketi ${n}`, sector: 'crm' } })
  const user = await db.user.create({
    data: {
      tenantId: tenant.id,
      email: `test${n}@example.test`,
      name: 'Test Yönetici',
      passwordHash: '-',
      role: opts.role ?? 'admin',
      permissions: JSON.stringify(opts.permissions ?? ['erp.manage', 'irsaliye.view', 'irsaliye.manage', 'expenses.view']),
    },
  })
  const customer = await db.customer.create({ data: { tenantId: tenant.id, name: 'Müşteri' } })
  const product = await db.product.create({
    data: { tenantId: tenant.id, name: 'Ürün', price: 100, stock: opts.stock ?? 10 },
  })
  return { tenant, user, customer, product, token: await createSession(user.id) }
}

type Handler = (req: NextRequest, ctx: { params: Promise<any> }) => Promise<Response>

// Rota işleyicisini oturumla doğrudan çağırır
export async function call(
  handler: unknown,
  o: { token?: string; method?: string; body?: unknown; params?: Record<string, string>; url?: string; headers?: Record<string, string> } = {},
) {
  const res = await (handler as Handler)(
    new NextRequest(o.url ?? 'http://localhost/api/test', {
      method: o.method ?? (o.body === undefined ? 'GET' : 'POST'),
      headers: { ...(o.token ? { 'x-gnc-session': o.token } : {}), ...o.headers },
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
    }),
    { params: Promise.resolve(o.params ?? {}) },
  )
  return { status: res.status, data: (await res.json()) as any }
}

export const stockOf = async (id: string) => (await db.product.findUniqueOrThrow({ where: { id } })).stock

export async function cashOf(tenantId: string) {
  const rows = await db.cashTransaction.findMany({ where: { tenantId } })
  return rows.reduce((s, r) => s + (r.type === 'gelir' ? r.amount : -r.amount), 0)
}
