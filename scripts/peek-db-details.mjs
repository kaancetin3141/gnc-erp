import { Database } from 'bun:sqlite';

const d = new Database(process.argv[2] || '/tmp/dec04-1633.db', { readonly: true });

console.log('=== User (email, name, role) ===');
for (const u of d.query('SELECT email, name, role, "createdAt" as c FROM "User" ORDER BY "createdAt" DESC LIMIT 25').all())
  console.log(`  ${u.email} | ${u.name || '-'} | ${u.role}`);

console.log('=== Tenant (name) ===');
for (const t of d.query('SELECT name FROM "Tenant"').all()) console.log(`  ${t.name}`);

console.log('=== ServiceProvider ===');
for (const p of d.query('SELECT name, slug, "isActive" as a FROM "ServiceProvider"').all()) console.log(`  ${p.name} (${p.slug}) aktif=${p.a}`);

console.log('=== Service ===');
for (const s of d.query('SELECT name, price FROM "Service"').all()) console.log(`  ${s.name} - ${s.price}`);

console.log('=== Appointment son 8 ===');
for (const a of d.query('SELECT "customerName" as n, date, time, status FROM "Appointment" ORDER BY "createdAt" DESC LIMIT 8').all())
  console.log(`  ${a.n} | ${a.date} ${a.time} | ${a.status}`);

console.log('=== Customer son 10 ===');
for (const c of d.query('SELECT name, phone FROM "Customer" ORDER BY "createdAt" DESC LIMIT 10').all())
  console.log(`  ${c.name} | ${c.phone || '-'}`);

d.close();
