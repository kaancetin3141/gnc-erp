import { Prisma } from '@prisma/client'
import { db } from '@/lib/db'

// ============================================================
// Program Admini veritabanı gezgini — ortak yardımcılar
// Yalnız superadmin uçlarında kullanılır.
// ============================================================

/** Hiçbir zaman gösterilmeyen/düzenlenemeyen alanlar */
export const SENSITIVE_FIELDS = new Set([
  'passwordHash',
  'token',
  'refreshToken',
  'accessToken',
  'secret',
  'apiKey',
  'webhookSecret',
  'privateKey',
])

/** Gezgin'de gösterilmeyen modeller (oturum/token tabloları) */
export const HIDDEN_MODELS = new Set(['Session'])

export const ENUM_VALUES = new Map<string, string[]>(
  (Prisma.dmmf?.datamodel?.enums ?? []).map((e) => [e.name, e.values.map((v) => v.name)]),
)

const MODELS = Prisma.dmmf?.datamodel?.models ?? []

export function delegateName(modelName: string): string {
  return modelName.charAt(0).toLowerCase() + modelName.slice(1)
}

export type ScalarField = {
  name: string
  type: string
  kind: string
  isId: boolean
  isRequired: boolean
  isUpdatedAt: boolean
  isList: boolean
  hasDefaultValue: boolean
  isReadOnly: boolean
}

export function findModel(table: string) {
  const model = MODELS.find((m) => m.name === table)
  if (!model || HIDDEN_MODELS.has(model.name)) return null
  const allFields = model.fields as unknown as ScalarField[]
  const fields = allFields
    .filter((f) => (f.kind === 'scalar' || f.kind === 'enum') && !f.isList)
    .filter((f) => !SENSITIVE_FIELDS.has(f.name))
  const pk = allFields.find((f) => f.isId) ?? null
  const modelDelegate = (db as unknown as Record<string, unknown>)[delegateName(model.name)] as
    | Record<string, (...args: unknown[]) => Promise<unknown>>
    | undefined
  return { model, fields, pk, delegate: modelDelegate }
}

/** Formdan gelen değeri Prisma alan tipine çevirir; hatalı değerde Error fırlatır. */
export function coerceValue(field: ScalarField, raw: unknown): unknown {
  if (raw === null || raw === undefined || raw === '') {
    if (field.isRequired) throw new Error(`${field.name} boş olamaz`)
    return null
  }

  if (field.kind === 'enum') {
    const allowed = ENUM_VALUES.get(field.type) ?? []
    const v = String(raw)
    if (!allowed.includes(v)) {
      throw new Error(`${field.name} için geçersiz değer (${allowed.join(', ')})`)
    }
    return v
  }

  switch (field.type) {
    case 'String':
      return String(raw)
    case 'Int':
    case 'BigInt': {
      const n = Number(raw)
      if (!Number.isFinite(n)) throw new Error(`${field.name} sayı olmalı`)
      return field.type === 'BigInt' ? BigInt(Math.trunc(n)) : Math.trunc(n)
    }
    case 'Float':
    case 'Decimal': {
      const n = Number(raw)
      if (!Number.isFinite(n)) throw new Error(`${field.name} sayı olmalı`)
      return n
    }
    case 'Boolean':
      return raw === true || raw === 'true' || raw === 1 || raw === '1'
    case 'DateTime': {
      const d = new Date(String(raw))
      if (isNaN(d.getTime())) throw new Error(`${field.name} geçerli bir tarih olmalı`)
      return d
    }
    case 'Json':
      try {
        return JSON.parse(String(raw))
      } catch {
        throw new Error(`${field.name} geçerli JSON olmalı`)
      }
    default:
      return String(raw)
  }
}
