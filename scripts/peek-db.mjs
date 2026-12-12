import { Database } from 'bun:sqlite';

const path = process.argv[2];
if (!path) { console.log('Kullanim: bun run peek-db.mjs <dosya>'); process.exit(1); }

const d = new Database(path, { readonly: true });

// Gerçek tablo adlarını bul (Prisma @@map olabilir)
const tables = d.query("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
console.log(`Dosya: ${path}`);
console.log('Tablolar:', tables.map(t => t.name).join(', '));

// İlgi çekici tabloların satır sayıları
const interesting = tables
  .map(t => t.name)
  .filter(n => /^(User|user|Tenant|tenant|ServiceProvider|serviceProvider|Appointment|appointment|Customer|customer|Service|service)$/i.test(n));

for (const t of interesting) {
  try {
    const c = d.query(`SELECT COUNT(*) as c FROM "${t}"`).get();
    console.log(`  ${t}: ${c.c}`);
  } catch (e) { console.log(`  ${t}: HATA ${e.message}`); }
}

// Hiç veri var mı? En dolu 10 tabloyu bul
const filled = [];
for (const t of tables.map(x => x.name)) {
  try {
    const c = d.query(`SELECT COUNT(*) as c FROM "${t}"`).get();
    if (c.c > 0) filled.push([t, c.c]);
  } catch {}
}
console.log('Veri içeren tablolar:', filled.length ? filled.map(([t, c]) => `${t}=${c}`).join(', ') : 'YOK (tamamen boş)');
d.close();
