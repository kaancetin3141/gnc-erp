import { Database } from 'bun:sqlite';
import bcrypt from 'bcryptjs';

const d = new Database('/home/z/my-project/db/custom.db');

// 1) Eski test randevularını sil (dec4-1633 yedeğinde 19 tane vardı; 11 Ara oturumunda temizlenmişti)
const a = d.query('SELECT COUNT(*) as c FROM Appointment').get().c;
const ac = d.query('SELECT COUNT(*) as c FROM AppointmentCustomer').get().c;
if (a > 0) d.run('DELETE FROM Appointment');
if (ac > 0) d.run('DELETE FROM AppointmentCustomer');
console.log('Randevu temizlendi:', a, '->', d.query('SELECT COUNT(*) as c FROM Appointment').get().c);
console.log('AppointmentCustomer temizlendi:', ac, '->', d.query('SELECT COUNT(*) as c FROM AppointmentCustomer').get().c);

// 2) admin@gnccrm.app kullanıcısı (4-12 Ara aralığında oluşturulmuştu, yedekte yok) — aynı parola ile yeniden
const hash = bcrypt.hashSync(process.env.PLATFORM_ADMIN_PASSWORD, 10);
const exists = d.query(`SELECT id, email FROM "User" WHERE email = 'admin@gnccrm.app'`).get();
if (exists) {
  d.run(`UPDATE "User" SET passwordHash = ?, role = 'superadmin' WHERE email = 'admin@gnccrm.app'`, [hash]);
  console.log('admin@gnccrm.app: parola güncellendi (superadmin)');
} else {
  // tenantId null (program admini bir tenant'a bağlı değil — program.admin@gnccrm.app gibi)
  const pa = d.query(`SELECT tenantId, name FROM "User" WHERE email = 'program.admin@gnccrm.app'`).get();
  d.run(
    `INSERT INTO "User" (id, email, name, passwordHash, role, tenantId, "createdAt", "updatedAt")
     VALUES (?, ?, ?, ?, 'superadmin', ?, datetime('now'), datetime('now'))`,
    [crypto.randomUUID(), 'admin@gnccrm.app', 'Program Admini', hash, pa ? pa.tenantId : null]
  );
  console.log('admin@gnccrm.app: OLUSTURULDU (superadmin)');
}
console.log('Toplam kullanici:', d.query('SELECT COUNT(*) as c FROM "User"').get().c);

// 3) Personel (usta) kontrolü
console.log('=== Staff ===');
const cols = d.query("SELECT name FROM pragma_table_info('Staff')").all().map(x => x.name);
for (const s of d.query('SELECT * FROM Staff').all())
  console.log(' ', s.name, '| rol:', s.role || '-', '| tel:', s.phone || '-');

d.close();
