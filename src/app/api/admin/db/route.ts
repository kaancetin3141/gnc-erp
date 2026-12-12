import { NextRequest } from 'next/server'
import { getSession, requireAuth, ok, err } from '@/lib/api-utils'
import { isSuperAdmin } from '@/lib/rbac'
import { ENUM_VALUES, findModel } from '@/lib/admin-db'
import { Prisma } from '@prisma/client'

// ============================================================
// GET /api/admin/db — Program Admini veritabanı gezgini (tablo listesi)
// Prisma DMMF'ten model listesi + satır sayıları. Yalnız superadmin.
// ============================================================

export async function GET(req: NextRequest) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr
  if (!isSuperAdmin(user!.role)) return err('Bu bölüm yalnız Program Admini içindir', 403)

  const items: Array<{
    name: string
    dbName: string
    count: number
    pk: string | null
    fields: Array<{
      key: string
      type: string
      kind: string
      required: boolean
      isId: boolean
      editable: boolean
      enumValues?: string[]
    }>
  }> = []

  for (const m of Prisma.dmmf?.datamodel?.models ?? []) {
    const info = findModel(m.name)
    if (!info || !info.delegate) continue
    let count = 0
    try {
      count = await (info.delegate.count as () => Promise<number>)()
    } catch {
      count = -1
    }
    items.push({
      name: m.name,
      dbName: m.dbName ?? m.name,
      count,
      pk: info.pk?.name ?? null,
      fields: info.fields.map((f) => ({
        key: f.name,
        type: f.type,
        kind: f.kind,
        required: f.isRequired,
        isId: f.isId,
        editable: !f.isId && !f.isUpdatedAt,
        enumValues: f.kind === 'enum' ? ENUM_VALUES.get(f.type) : undefined,
      })),
    })
  }

  items.sort((a, b) => a.name.localeCompare(b.name, 'tr'))
  return ok({ items, total: items.length })
}
