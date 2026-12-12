// Sandbox reset sonrası kurtarma + test işletmesi:
// - "adaw" tenant (randevü sektörü) + admin + Ahmet Kalın (usta)
// - Şık Kuaför provider: 3 hizmet, 2 personel, hizmet bağlantıları
// - Program Admini garanti (admin@gnccrm.app / 314159)
import { db } from '../src/lib/db'
import { getRolePermissions } from '../src/lib/rbac'
import { getSectorAdminPermissions } from '../src/lib/tenant-sector'
import { ensurePlatformAdmin } from '../src/lib/platform-admin'

async function main() {
  await ensurePlatformAdmin()
  console.log('OK: Program Admini hazır (admin / 314159)')

  const { default: bcrypt } = await import('bcryptjs')
  const hash = await bcrypt.hash('1234', 10)

  // eski test kayıtları varsa temizle
  const oldP = await db.serviceProvider.findUnique({ where: { slug: 'sik-kuafor' } })
  if (oldP) await db.serviceProvider.delete({ where: { id: oldP.id } })
  const oldT = await db.tenant.findFirst({ where: { name: 'adaw' } })
  if (oldT) await db.tenant.delete({ where: { id: oldT.id } })

  // tenant — randevü sektörü (kuaför işletmesi)
  const tenant = await db.tenant.create({
    data: { name: 'adaw', plan: 'business', defaultCurrency: 'TRY', country: 'TR', sector: 'appointments' },
  })

  // işletme admini
  await db.user.create({
    data: {
      tenantId: tenant.id, email: 'deneme123@deneme.com', name: 'deneme12', role: 'admin',
      permissions: JSON.stringify(Array.from(new Set([
        ...getRolePermissions('admin'),
        ...getSectorAdminPermissions('appointments'),
      ]))),
      status: 'active', passwordHash: hash,
    },
  })
  console.log('OK: deneme123@deneme.com (admin, şifre 1234)')

  // usta kullanıcı
  const ahmetUser = await db.user.create({
    data: {
      tenantId: tenant.id, email: 'ahmetkalın@gmail.com', name: 'Ahmet Kalın', role: 'usta',
      permissions: JSON.stringify(getRolePermissions('usta')),
      status: 'active', passwordHash: hash, title: 'Kuaför',
    },
  })
  console.log('OK: ahmetkalın@gmail.com (usta, şifre 1234)')

  // işletme + hizmetler + personel
  const wh = JSON.stringify({
    mon: { start: '09:00', end: '18:00' }, tue: { start: '09:00', end: '18:00' },
    wed: { start: '09:00', end: '18:00' }, thu: { start: '09:00', end: '18:00' },
    fri: { start: '09:00', end: '18:00' }, sat: { start: '10:00', end: '16:00' },
    sun: { closed: true },
  })
  const p = await db.serviceProvider.create({
    data: {
      tenantId: tenant.id, name: 'Şık Kuaför', slug: 'sik-kuafor', type: 'kuafor',
      address: 'Caferağa Mah. Moda Cad. No:12', city: 'İstanbul', district: 'Kadıköy',
      phone: '05001112233', email: 'info@sikkuafor.com', workingHours: wh,
      autoApprove: false, about: "Kadıköy'ün gözdelerinden Şık Kuaför — usta ellerde saç ve sakal bakımı.",
    },
  })
  const sac = await db.service.create({ data: { providerId: p.id, name: 'Saç Kesimi', duration: 30, price: 300, category: 'Saç', sortOrder: 1 } })
  const sakal = await db.service.create({ data: { providerId: p.id, name: 'Sakal Tıraşı', duration: 20, price: 150, category: 'Sakal', sortOrder: 2 } })
  const boya = await db.service.create({ data: { providerId: p.id, name: 'Saç Boyama', duration: 90, price: 900, category: 'Saç', sortOrder: 3 } })

  const ahmetStaff = await db.staff.create({ data: { providerId: p.id, userId: ahmetUser.id, name: 'Ahmet Kalın', title: 'Kuaför', sortOrder: 1 } })
  const mehmetStaff = await db.staff.create({ data: { providerId: p.id, name: 'Mehmet Yılmaz', title: 'Usta Berber', sortOrder: 2 } })
  await db.staffService.createMany({
    data: [
      { staffId: ahmetStaff.id, serviceId: sac.id }, { staffId: ahmetStaff.id, serviceId: sakal.id },
      { staffId: mehmetStaff.id, serviceId: sac.id }, { staffId: mehmetStaff.id, serviceId: boya.id },
    ],
  })
  console.log('OK: Şık Kuaför hazır (slug: sik-kuafor, autoApprove: kapalı → onay akışı test edilebilir)')
  console.log('    Ahmet: kesim+sakal · Mehmet: kesim+boya · Ahmet Kalın kullanıcısı personele bağlı')
  await db.$disconnect()
}
main().catch(e => { console.error(e); process.exit(1) })
