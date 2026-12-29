// ============================================================
// TENANT SEKTÖR TESPİTİ
//
// Bir tenant'ın (şirketin) adından hangi sektöre ait olduğunu belirler.
// Tüm süperapp modülleri için ortak kullanılır:
//   - dashboard (sektör bazlı özet)
//   - rbac (admin rolüne verilecek sektör yetkileri)
//   - sidebar (sektöre göre menü varsayılanları)
// ============================================================

export type TenantSector = 'crm' | 'cafe' | 'market' | 'site' | 'appointments'

// Sector → insan-okur etiket + ikon + renk
export const SECTOR_META: Record<TenantSector, {
  label: string
  shortLabel: string
  iconName: string
  gradient: string // tailwind gradient classes
  accent: string // tailwind text color class
  badge: string
}> = {
  crm: {
    label: 'CRM & Satış',
    shortLabel: 'CRM',
    iconName: 'grafik',
    gradient: 'from-sky-500 to-blue-600',
    accent: 'text-sky-600',
    badge: 'bg-sky-100 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300',
  },
  cafe: {
    label: 'Kafe & Restoran',
    shortLabel: 'Kafe',
    iconName: 'kahve',
    gradient: 'from-amber-500 to-orange-600',
    accent: 'text-amber-600',
    badge: 'bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300',
  },
  market: {
    label: 'Market & Bakkal',
    shortLabel: 'Market',
    iconName: 'sepet',
    gradient: 'from-emerald-500 to-teal-600',
    accent: 'text-emerald-600',
    badge: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300',
  },
  site: {
    label: 'Site & Apartman Yönetimi',
    shortLabel: 'Site',
    iconName: 'bina',
    gradient: 'from-violet-500 to-purple-600',
    accent: 'text-violet-600',
    badge: 'bg-violet-100 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300',
  },
  appointments: {
    label: 'Randevu & Hizmet',
    shortLabel: 'Randevu',
    iconName: 'kuafor',
    gradient: 'from-pink-500 to-rose-600',
    accent: 'text-pink-600',
    badge: 'bg-pink-100 text-pink-700 dark:bg-pink-950/40 dark:text-pink-300',
  },
}

// ============================================================
// KAYIT SİTEMİ SEKTÖR KATALOĞU
// "Yeni Şirket Kur" adımında kurucunun seçtiği işletme türü.
// Her sektör kendi modül setini, admin yetkilerini ve arayüz
// vurgusunu belirler.
// ============================================================
export const SECTOR_OPTIONS: {
  value: TenantSector
  label: string
  iconName: string
  description: string
  examples: string
}[] = [
  {
    value: 'crm',
    label: 'CRM & Satış',
    iconName: 'grafik',
    description: 'Müşteri takibi, teklif, fatura, sipariş ve satış hattı',
    examples: 'Ticaret, imalat, ajans, servis firması',
  },
  {
    value: 'cafe',
    label: 'Kafe & Restoran',
    iconName: 'kahve',
    description: 'Masa yönetimi, menü, adisyon, mutfak ve bar ekranı',
    examples: 'Kafe, restoran, pastane, büfe',
  },
  {
    value: 'market',
    label: 'Market & Bakkal',
    iconName: 'sepet',
    description: 'Hızlı kasa, barkod okutma, raf ve stok yönetimi',
    examples: 'Market, bakkal, kuruyemişçi, kasap',
  },
  {
    value: 'site',
    label: 'Site Yönetimi',
    iconName: 'bina',
    description: 'Aidat tahsilatı, daire/sakin takibi, duyuru ve şikayet',
    examples: 'Site, apartman, rezidans yönetimi',
  },
  {
    value: 'appointments',
    label: 'Berber & Kuaför',
    iconName: 'berber',
    description: 'Randevu defteri, usta-çırak takvimi, sadakat kartı',
    examples: 'Berber, kuaför, güzellik salonu, diş kliniği',
  },
]

/** Bir değerin geçerli sektör olup olmadığı (API doğrulaması için) */
export function isTenantSector(value: unknown): value is TenantSector {
  return typeof value === 'string' && value in SECTOR_META
}

/**
 * Tenant'ın ETKİN sektörü — açık seçim (Tenant.sector) önceliklidir;
 * null/eksikse şirket adından otomatik tespite düşer (eski kayıtlar).
 * Tüm tüketiciler (auth, dashboard, reports, sidebar) bu fonksiyonu kullanır.
 */
export function resolveTenantSector(
  tenant: { name?: string | null; sector?: string | null } | null | undefined,
): TenantSector {
  if (tenant?.sector && isTenantSector(tenant.sector)) return tenant.sector
  return getTenantSector(tenant?.name)
}

/**
 * Sektöre göre admin rolüne verilecek modül yetkileri.
 * TEK KAYNAK — buildSessionUser, login ve register aynı listeyi kullanır
 * (önceden 3 kopya vardı ve birbirinden sappmıştı).
 */
export function getSectorAdminPermissions(sector: TenantSector): string[] {
  switch (sector) {
    case 'cafe':
      return ['cafe.view', 'cafe.manage', 'cafe.orders', 'cafe.bar', 'cafe.kitchen']
    case 'market':
      // Market admini: SADECE market modülü — teklif/fatura/üretim (ERP)
      // CRM sektörünün alanıdır, market akışının dışındadır.
      return ['market.view', 'market.pos', 'market.stock', 'market.manage']
    case 'site':
      return ['site.view', 'site.manage']
    case 'appointments':
      return ['appointments.view', 'appointments.manage']
    default:
      // CRM/ERP şirketleri
      return [
        'customers.view.own', 'customers.view.team', 'customers.view.all',
        'customers.edit', 'customers.delete',
        'leads.import', 'leads.view', 'leads.edit', 'maps.search',
        'deals.manage', 'tasks.manage', 'tasks.view',
        'erp.manage', 'production.view', 'production.manage',
      ]
  }
}

// ============================================================
// SEKTÖR → GÖRÜNÜR MODÜLLER (sidebar görünüm anahtarları)
//
// Sidebar, kullanıcının permission'larına EK OLARAK tenant'ın sektörüne
// göre bu listeye göre filtrelenir: kafe işletmesi Market/Site/ERP
// modüllerini görmez. superadmin (program yöneticisi) filtreden muaftır.
// 'users' / 'settings' her sektörde bulunur (personel + şirket yönetimi).
// ============================================================
export const SECTOR_VIEWS: Record<TenantSector, readonly string[]> = {
  crm: [
    'dashboard', 'customers', 'leads-maps', 'pipeline', 'tasks', 'chat',
    'whatsapp-hub', 'support', 'reports', 'erp', 'quotes', 'invoices',
    'orders', 'production', 'irsaliye', 'expenses', 'hr', 'social',
    'users', 'settings',
  ],
  cafe: [
    'dashboard', 'customers', 'chat', 'whatsapp-hub', 'reports',
    'expenses', 'cafe', 'hr', 'users', 'settings',
  ],
  market: [
    'dashboard', 'customers', 'chat', 'reports', 'erp', 'expenses',
    'market', 'hr', 'users', 'settings',
  ],
  site: [
    'dashboard', 'chat', 'reports', 'expenses', 'site', 'resident-portal',
    'users', 'settings',
  ],
  appointments: [
    'dashboard', 'customers', 'chat', 'whatsapp-hub', 'reports',
    'expenses', 'appointments', 'hr', 'users', 'settings',
  ],
}

/**
 * Tenant adından sektör tespiti.
 * getAdminPermissionsForTenant ile AYNI mantık — tek kaynak.
 */
export function getTenantSector(tenantName: string | undefined | null): TenantSector {
  if (!tenantName) return 'crm'
  // tr-TR locale şart: JS'in standart toLowerCase'i 'İ' → 'i̇' (i + birleşen nokta)
  // üretir; 'GÜZELLİK MERKEZİ' gibi isimler 'güzellik' eşleşmesini kaçırırdı.
  const name = tenantName.toLocaleLowerCase('tr-TR')

  // Kafe şirketi
  if (name.includes('kafe') || name.includes('restoran') || name.includes('cafe')) {
    return 'cafe'
  }
  // Market şirketi
  if (name.includes('market') || name.includes('bakkal')) {
    return 'market'
  }
  // Site şirketi
  if (name.includes('site') || name.includes('apartman') || name.includes('yönetim')) {
    return 'site'
  }
  // Randevu şirketi (kuaför/berber/güzellik/diş)
  if (
    name.includes('kuaför') ||
    name.includes('berber') ||
    name.includes('güzellik') ||
    name.includes('diş')
  ) {
    return 'appointments'
  }
  // Default → CRM/ERP
  return 'crm'
}

// ============================================================
// YETKİ MATRİSİ — SEKTÖRE GÖRE GÖRÜNÜR GRUPLAR
//
// Admin Paneli > "Müşteriler & Roller" > UserDetail (sağ panel)
// "Tanımlı Yetkiler" bölümünde, kullanıcı rolü bazında hangi
// permission gruplarının gösterileceğini belirler.
//
// Mantık:
//   - superadmin → null döner (tüm grupları görür)
//   - admin (şirket admini) → SADECE kendi sektörünün grupları
//
// Bu fonksiyon sadece UI'da filtreleme yapar. Backend (RBAC) her
// zaman gerçek permission listesini döner; bu, görsel olarak admin
// rolündeki bir kullanıcının kendi sektörüyle ilgili olmayan
// grupları görmesini engeller (örn. kafe admini "Market" grubunu
// göremez).
// ============================================================

export const ALL_PERMISSION_GROUP_NAMES = [
  'Genel',
  'Müşteriler',
  'Potansiyel Müşteri',
  'Satış',
  'Raporlar',
  'İletişim',
  'Yönetim',
  'ERP',
  'Üretim',
  'Giderler',
  'Kafe',
  'Market',
  'Site Yönetimi',
  'Randevu',
  'Sosyal Medya',
  'İnsan Kaynakları',
  'Destek Masası',
] as const

/**
 * Bir sektör için Admin Paneli Yetki Matrisi'nde görünür olan
 * permission grup adlarını döner.
 *
 * @param sector tenant sektörü (getTenantSector() çıktısı)
 * @returns görünecek grup adları; null ise filtre yok (superadmin → tümü)
 */
export function getVisiblePermissionGroups(
  sector: TenantSector | 'platform',
): readonly string[] | null {
  switch (sector) {
    case 'cafe':
      return ['Genel', 'Kafe']
    case 'market':
      return ['Genel', 'Market']
    case 'site':
      return ['Genel', 'Site Yönetimi']
    case 'appointments':
      return ['Genel', 'Randevu']
    case 'crm':
      // CRM/Satış/Ticaret şirketleri → tüm CRM + ERP + üretim +
      // gider + rapor + iletişim + yönetim + İK + destek grupları
      return [
        'Genel',
        'Müşteriler',
        'Potansiyel Müşteri',
        'Satış',
        'ERP',
        'Üretim',
        'Giderler',
        'Raporlar',
        'İletişim',
        'Yönetim',
        'İnsan Kaynakları',
        'Destek Masası',
      ]
    case 'platform':
      // Platform tenant'ı (GNC Süperapp) — tüm gruplar görünür
      return null
    default:
      return ['Genel']
  }
}
