// Demo verisiyle gelen hesaplar. Şifreleri herkese açık (depoda yazılı) olduğundan
// yalnız sunucuda GNC_DEMO_LOGIN=1 iken bu şifreyle girilebilir.

export const DEMO_PASSWORD = '1234'

export const DEMO_GROUPS: { label: string; accounts: { email: string; name: string; role: string; badge: string }[] }[] = [
  {
    label: 'CRM / ERP (Ana)',
    accounts: [
      { email: 'demo@anadolu.com', name: 'Demir Yıldız', role: 'Yönetici (Admin)', badge: 'emerald' },
      { email: 'ayse.kaya@anadolu.com', name: 'Ayşe Kaya', role: 'Satış Müdürü', badge: 'sky' },
    ],
  },
  {
    label: 'Diğer Modüller',
    accounts: [
      { email: 'admin@sikkafe.com', name: 'Şık Kafe', role: 'Kafe Yöneticisi', badge: 'orange' },
      { email: 'admin@anadolumarket.com', name: 'Anadolu Market', role: 'Market Yöneticisi', badge: 'lime' },
      { email: 'admin@sikkuaför.com', name: 'Şık Kuaför', role: 'Kuaför Yöneticisi', badge: 'rose' },
      { email: 'admin@parksitesi.com', name: 'Park Sitesi', role: 'Site Yöneticisi', badge: 'violet' },
    ],
  },
  {
    label: 'Berber / Kuaför Personeli (Usta)',
    accounts: [
      { email: 'ahmet@sikkuaför.com', name: 'Ahmet Usta', role: 'Usta Berber — kendi randevu/izin/hizmet', badge: 'teal' },
    ],
  },
]

const DEMO_DOMAINS = ['anadolu.com', 'egeticaret.com', 'sikkafe.com', 'anadolumarket.com', 'sikkuaför.com', 'parksitesi.com']
// Demo satış temsilcilerinin alan adı her yüklemede rastgele seçilir (gmail, outlook...)
const DEMO_REPS = ['zeynep.arslan', 'ahmet.celik', 'elif.sahin', 'burak.ozturk', 'okan.yild.r.m', 'deniz.aslan']

export function isDemoEmail(email: string): boolean {
  const at = email.lastIndexOf('@')
  return DEMO_DOMAINS.includes(email.slice(at + 1)) || DEMO_REPS.includes(email.slice(0, at))
}

export const demoLoginEnabled = () => process.env.GNC_DEMO_LOGIN === '1'
