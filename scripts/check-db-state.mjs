import { db } from '/home/z/my-project/src/lib/db.ts';

const [users, tenants, providers, appointments, services, customers] = await Promise.all([
  db.user.count(),
  db.tenant.count(),
  db.serviceProvider.count(),
  db.appointment.count(),
  db.service.count(),
  db.customer.count(),
]);

console.log('User:', users);
console.log('Tenant:', tenants);
console.log('ServiceProvider:', providers);
console.log('Service:', services);
console.log('Appointment:', appointments);
console.log('Customer:', customers);

const provs = await db.serviceProvider.findMany({ select: { name: true, slug: true, isActive: true } });
console.log('Providers:', JSON.stringify(provs, null, 1));
const tnts = await db.tenant.findMany({ select: { name: true, id: true } });
console.log('Tenants:', JSON.stringify(tnts, null, 1));
const usrs = await db.user.findMany({ select: { email: true, role: true, name: true } });
console.log('Users:', JSON.stringify(usrs, null, 1));

await db.$disconnect();
process.exit(0);
