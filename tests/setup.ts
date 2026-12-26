// Testler HER ZAMAN geçici, boş bir SQLite dosyasında koşar; .env'deki gerçek
// DATABASE_URL burada ezildiği için canlı veriye dokunulamaz.
import { spawnSync } from 'child_process'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const file = join(mkdtempSync(join(tmpdir(), 'gnc-erp-test-')), 'test.db')
process.env.DATABASE_URL = `file:${file.replaceAll('\\', '/')}`

const push = spawnSync(
  process.execPath,
  ['node_modules/prisma/build/index.js', 'db', 'push', '--skip-generate'],
  { env: process.env, encoding: 'utf8' },
)
if (push.status !== 0) throw new Error(`Test veritabanı kurulamadı:\n${push.stdout}\n${push.stderr}`)
