import { NextRequest } from 'next/server'
import { getSession, requireAuth, ok, err } from '@/lib/api-utils'
import { isSuperAdmin } from '@/lib/rbac'
import { coerceValue, findModel, SENSITIVE_FIELDS, type ScalarField } from '@/lib/admin-db'
import { writeAuditLog } from '@/lib/auth'

// ============================================================
// /api/admin/db/[table] — Program Admini satır düzenleme
//
//   GET    ?q=&limit=&offset=&orderBy=&dir=   → sayfalı satırlar
//   PATCH  { id, values: {alan: değer} }      → satır güncelle
//   DELETE { id }                             → satır sil
//
// Yalnız superadmin. Şifre/token alanları hiç dönmez ve düzenlenemez.
// Her değişiklik audit log'a yazılır.
// ============================================================

type Delegate = {
  findMany: (args: unknown) => Promise<Record<string, unknown>[]>
  count: (args?: unknown) => Promise<number>
  findUnique: (args: unknown) => Promise<Record<string, unknown> | null>
  update: (args: unknown) => Promise<Record<string, unknown>>
  delete: (args: unknown) => Promise<Record<string, unknown>>
}

function strip(row: Record<string, unknown>) {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(row)) {
    if (SENSITIVE_FIELDS.has(k)) continue
    out[k] = v
  }
  return out
}

async function guard(req: NextRequest, table: string) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return { error: authErr }
  if (!isSuperAdmin(user!.role)) {
    return { error: err('Bu bölüm yalnız Program Admini içindir', 403) }
  }
  const info = findModel(table)
  if (!info || !info.delegate || !info.pk) {
    return { error: err(`Tablo bulunamadı: ${table}`, 404) }
  }
  return { user: user!, info, delegate: info.delegate as unknown as Delegate }
}

function pkValue(info: ReturnType<typeof findModel>, raw: unknown) {
  if (!info?.pk) throw new Error('Bu tabloda tek alanlı birincil anahtar yok')
  return coerceValue(info.pk as ScalarField, raw)
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ table: string }> }) {
  const { table } = await params
  const g = await guard(req, table)
  if (g.error) return g.error
  const { info, delegate } = g

  const { searchParams } = new URL(req.url)
  const q = (searchParams.get('q') ?? '').trim()
  const limit = Math.min(100, Math.max(1, Number(searchParams.get('limit')) || 50))
  const offset = Math.max(0, Number(searchParams.get('offset')) || 0)
  const dir = searchParams.get('dir') === 'asc' ? 'asc' : 'desc'

  const fields = info!.fields
  const orderByField = searchParams.get('orderBy')
  const orderField =
    orderByField && fields.some((f) => f.name === orderByField) ? orderByField : info!.pk!.name

  const where: Record<string, unknown> = {}
  if (q) {
    const stringFields = fields.filter((f) => f.kind === 'scalar' && f.type === 'String')
    if (stringFields.length) {
      where.OR = stringFields.map((f) => ({ [f.name]: { contains: q } }))
    }
  }

  try {
    const [rows, total] = await Promise.all([
      delegate.findMany({
        where,
        orderBy: { [orderField]: dir },
        skip: offset,
        take: limit,
      }),
      delegate.count({ where }),
    ])
    return ok({
      table: table,
      items: rows.map(strip),
      total,
      limit,
      offset,
      pk: info!.pk!.name,
    })
  } catch (e) {
    console.error('[admin-db] list', e)
    return err('Satırlar okunamadı', 500)
  }
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ table: string }> }) {
  const { table } = await params
  const g = await guard(req, table)
  if (g.error) return g.error
  const { user, info, delegate } = g

  let body: { id?: unknown; values?: Record<string, unknown> } | null = null
  try {
    body = (await req.json()) as { id?: unknown; values?: Record<string, unknown> }
  } catch {
    return err('Geçersiz istek gövdesi', 400)
  }
  if (!body || body.id === undefined || body.id === null) return err('Satır kimliği gerekli', 400)
  if (!body.values || typeof body.values !== 'object') return err('Güncellenecek alanlar gerekli', 400)

  let id: unknown
  try {
    id = pkValue(info, body.id)
  } catch (e) {
    return err(e instanceof Error ? e.message : 'Geçersiz kimlik', 400)
  }

  // Yalnız düzenlenebilir, hassas olmayan, bilinen alanlar
  const data: Record<string, unknown> = {}
  try {
    for (const [key, raw] of Object.entries(body.values)) {
      const field = info!.fields.find((f) => f.name === key)
      if (!field || field.isId || field.isUpdatedAt) continue
      data[key] = coerceValue(field, raw)
    }
  } catch (e) {
    return err(e instanceof Error ? e.message : 'Geçersiz değer', 400)
  }
  if (Object.keys(data).length === 0) return err('Değiştirilecek alan yok', 400)

  try {
    const before = await delegate.findUnique({ where: { [info!.pk!.name]: id } })
    if (!before) return err('Kayıt bulunamadı', 404)

    const after = await delegate.update({
      where: { [info!.pk!.name]: id },
      data,
    })

    await writeAuditLog({
      tenantId: (before.tenantId as string) || user.tenantId,
      actorId: user.id,
      action: 'admin_db_update',
      entity: table,
      entityId: String(id),
      before: strip(before),
      after: strip(after),
    })

    return ok({ item: strip(after) })
  } catch (e) {
    console.error('[admin-db] update', e)
    const msg = e instanceof Error ? e.message : ''
    if (/foreign key|constraint/i.test(msg)) {
      return err('İlişkili kayıtlar nedeniyle güncellenemedi', 409)
    }
    return err('Kayıt güncellenemedi', 500)
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ table: string }> }) {
  const { table } = await params
  const g = await guard(req, table)
  if (g.error) return g.error
  const { user, info, delegate } = g

  // Kimlik ?id= ile (apiDelete gövde göndermiyor) ya da gövdeyle gelebilir.
  const { searchParams } = new URL(req.url)
  let rawId: unknown = searchParams.get('id')
  if (!rawId) {
    try {
      const body = (await req.json()) as { id?: unknown }
      rawId = body?.id
    } catch {
      // gövde yok
    }
  }
  if (rawId === undefined || rawId === null || rawId === '') {
    return err('Satır kimliği gerekli', 400)
  }

  let id: unknown
  try {
    id = pkValue(info, rawId)
  } catch (e) {
    return err(e instanceof Error ? e.message : 'Geçersiz kimlik', 400)
  }

  try {
    const before = await delegate.findUnique({ where: { [info!.pk!.name]: id } })
    if (!before) return err('Kayıt bulunamadı', 404)

    await delegate.delete({ where: { [info!.pk!.name]: id } })

    await writeAuditLog({
      tenantId: (before.tenantId as string) || user.tenantId,
      actorId: user.id,
      action: 'admin_db_delete',
      entity: table,
      entityId: String(id),
      before: strip(before),
    })

    return ok({ deleted: true })
  } catch (e) {
    console.error('[admin-db] delete', e)
    const msg = e instanceof Error ? e.message : ''
    if (/foreign key|constraint/i.test(msg)) {
      return err('Bu kayda bağlı veriler var (ilişki kısıtı) — önce bağlı kayıtları silin', 409)
    }
    return err('Kayıt silinemedi', 500)
  }
}
