// ============================================================
// SEKTÖR (MESLEK GRUBU) NORMALİZASYON KATMANI
//
// SORUN (denetim bulgusu #2): Müşteri sektörü üç farklı yerden
// besleniyordu ve her biri farklı sözlük kullanıyordu:
//   1. Müşteri formu        → SECTORS (kanonik 21 değer)
//   2. Lead dönüşümü        → ham Maps/OSM kategorisi
//      ("Diş Kliniği", "Kuaför & Güzellik", "Market"...)
//   3. Toplu CSV içe aktarma → serbest metin (hiç doğrulama yok)
//
// Sonuç: SECTORS listesinde olmayan sektör değerine sahip
// müşteriler sektöre göre filtrelenemez (sessiz ölü filtre) ve
// düzenleme diyaloglarında mevcut değerleri boş görünürdü.
//
// ÇÖZÜM: Tek bir normalizeSector() fonksiyonu — girdi ne olursa
// olsun kanonik SECTORS değerlerinden birini döndürür.
// Kullanım: lead → müşteri dönüşümü, müşteri oluşturma,
// toplu içe aktarma.
// ============================================================

import { SECTORS } from './constants'

const CANONICAL: readonly string[] = SECTORS

// Ham Maps/OSM kategorisi + yaygın serbest metin → kanonik sektör.
// Anahtarlar tr-TR toLocaleLowerCase ile karşılaştırılır.
const SECTOR_ALIASES: Record<string, string> = {
  // --- Sağlık ---
  'diş kliniği': 'Diş Sağlığı',
  'dis klinigi': 'Diş Sağlığı',
  'diş': 'Diş Sağlığı',
  'dental': 'Diş Sağlığı',
  'implant merkezi': 'Diş Sağlığı',
  'ağız ve diş sağlığı': 'Diş Sağlığı',
  'eczane': 'Sağlık',
  'ecza': 'Sağlık',
  'hastane': 'Sağlık',
  'poliklinik': 'Sağlık',
  'aile hekimliği': 'Sağlık',
  'tıp merkezi': 'Sağlık',
  'fizyoterapi': 'Sağlık',
  'optik': 'Sağlık',
  'göz': 'Sağlık',

  // --- Güzellik & Bakım ---
  'kuaför & güzellik': 'Güzellik & Bakım',
  'kuaför': 'Güzellik & Bakım',
  'kuafor': 'Güzellik & Bakım',
  'berber': 'Güzellik & Bakım',
  'güzellik salonu': 'Güzellik & Bakım',
  'saç tasarım': 'Güzellik & Bakım',
  'güzellik merkezi': 'Güzellik & Bakım',
  'estetik': 'Güzellik & Bakım',
  'spa': 'Güzellik & Bakım',

  // --- Restoran & Kafe ---
  'restoran': 'Restoran & Kafe',
  'kafe': 'Restoran & Kafe',
  'cafe': 'Restoran & Kafe',
  'coffee': 'Restoran & Kafe',
  'lokanta': 'Restoran & Kafe',
  'yemek evi': 'Restoran & Kafe',
  'mutfak': 'Restoran & Kafe',
  'fast food': 'Restoran & Kafe',
  'büfe': 'Restoran & Kafe',

  // --- Gıda & İçecek ---
  'pastane': 'Gıda & İçecek',
  'fırın': 'Gıda & İçecek',
  'firin': 'Gıda & İçecek',
  'kasap': 'Gıda & İçecek',
  'şarküteri': 'Gıda & İçecek',
  'sarkuteri': 'Gıda & İçecek',
  'manav': 'Gıda & İçecek',
  'kuruyemiş': 'Gıda & İçecek',

  // --- Perakende ---
  'market': 'Perakende',
  'süper market': 'Perakende',
  'super market': 'Perakende',
  'bakkal': 'Perakende',
  'butik & perakende': 'Perakende',
  'butik': 'Perakende',
  'mağaza': 'Perakende',
  'magaza': 'Perakende',
  'alışveriş': 'Perakende',

  // --- Otomotiv ---
  'otomotiv': 'Otomotiv',
  'oto': 'Otomotiv',
  'oto servis': 'Otomotiv',
  'araç': 'Otomotiv',
  'arac': 'Otomotiv',
  'benzinlik': 'Otomotiv',
  'akaryakıt': 'Otomotiv',
  'lastik': 'Otomotiv',
  'oto yıkama': 'Otomotiv',

  // --- Spor & Fitness ---
  'spor salonu': 'Spor & Fitness',
  'fitness': 'Spor & Fitness',
  'gym': 'Spor & Fitness',
  'pilates': 'Spor & Fitness',
  'yoga': 'Spor & Fitness',
  'crossfit': 'Spor & Fitness',

  // --- Veteriner ---
  'veteriner kliniği': 'Veteriner',
  'veteriner': 'Veteriner',
  'pet shop': 'Veteriner',
  'petshop': 'Veteriner',
  'pet': 'Veteriner',

  // --- Hukuk ---
  'hukuk bürosu': 'Hukuk',
  'hukuk burosu': 'Hukuk',
  'avukat': 'Hukuk',
  'avukatlık': 'Hukuk',

  // --- Finans & Muhasebe ---
  'mali müşavirlik': 'Finans & Muhasebe',
  'mali musavirlik': 'Finans & Muhasebe',
  'muhasebe': 'Finans & Muhasebe',
  'sigorta': 'Sigorta',
  'finans': 'Finans & Muhasebe',

  // --- Eğitim ---
  'eğitim': 'Eğitim',
  'egitim': 'Eğitim',
  'kurs': 'Eğitim',
  'etüt merkezi': 'Eğitim',
  'etut merkezi': 'Eğitim',
  'dershane': 'Eğitim',
  'anaokulu': 'Eğitim',
  'kreş': 'Eğitim',
  'sürücü kursu': 'Eğitim',

  // --- İnşaat & Gayrimenkul ---
  'emlak': 'İnşaat & Gayrimenkul',
  'gayrimenkul': 'İnşaat & Gayrimenkul',
  'inşaat': 'İnşaat & Gayrimenkul',
  'insaat': 'İnşaat & Gayrimenkul',
  'mimarlık': 'İnşaat & Gayrimenkul',
  'interior': 'İnşaat & Gayrimenkul',

  // --- Turizm & Otelcilik ---
  'otel': 'Turizm & Otelcilik',
  'hotel': 'Turizm & Otelcilik',
  'pansiyon': 'Turizm & Otelcilik',
  'apart': 'Turizm & Otelcilik',
  'turizm': 'Turizm & Otelcilik',
  'gezi': 'Turizm & Otelcilik',

  // --- Teknoloji & Yazılım ---
  'teknoloji': 'Teknoloji & Yazılım',
  'yazılım': 'Teknoloji & Yazılım',
  'yazilim': 'Teknoloji & Yazılım',
  'bilişim': 'Teknoloji & Yazılım',
  'bilisim': 'Teknoloji & Yazılım',
  'telefon tamiri': 'Teknoloji & Yazılım',
  'bilgisayar': 'Teknoloji & Yazılım',
  'bilişim & telekom': 'Teknoloji & Yazılım',

  // --- Medya & Reklam ---
  'medya': 'Medya & Reklam',
  'reklam': 'Medya & Reklam',
  'matbaa': 'Medya & Reklam',
  'fotoğraf': 'Fotoğraf & Video',
  'fotograf': 'Fotoğraf & Video',
  'fotoğrafçı': 'Fotoğraf & Video',
  'fotografcı': 'Fotoğraf & Video',
  'video': 'Fotoğraf & Video',

  // --- Lojistik ---
  'lojistik': 'Lojistik & Taşımacılık',
  'taşımacılık': 'Lojistik & Taşımacılık',
  'tasimacilik': 'Lojistik & Taşımacılık',
  'nakliye': 'Lojistik & Taşımacılık',
  'nakliyat': 'Lojistik & Taşımacılık',
  'kargo': 'Lojistik & Taşımacılık',
  'taksi': 'Lojistik & Taşımacılık',

  // --- Üretim / Tarım ---
  'üretim': 'Üretim',
  'uretim': 'Üretim',
  'fabrika': 'Üretim',
  'atölye': 'Üretim',
  'atolye': 'Üretim',
  'tarım': 'Tarım & Hayvancılık',
  'tarim': 'Tarım & Hayvancılık',
  'hayvancılık': 'Tarım & Hayvancılık',
  'sera': 'Tarım & Hayvancılık',

  // --- Tekstil ---
  'tekstil': 'Tekstil',
  'terzi': 'Tekstil',
  'kuru temizleme': 'Tekstil',
  'konfeksiyon': 'Tekstil',

  // --- Enerji ---
  'enerji': 'Enerji',
  'elektrik': 'Enerji',
  'güneş': 'Enerji',
  'gunes': 'Enerji',
  'tesisat': 'Enerji',

  // --- E-Ticaret ---
  'e-ticaret': 'E-Ticaret',
  'eticaret': 'E-Ticaret',
  'e ticaret': 'E-Ticaret',
  'online satış': 'E-Ticaret',

  // --- Danışmanlık ---
  'danışmanlık': 'Danışmanlık',
  'danismanlik': 'Danışmanlık',
  'danışman': 'Danışmanlık',

  // --- Mobilya & Dekorasyon ---
  'mobilya': 'Mobilya & Dekorasyon',
  'dekorasyon': 'Mobilya & Dekorasyon',
  'züccaciye': 'Mobilya & Dekorasyon',
  'zuccaciye': 'Mobilya & Dekorasyon',

  // --- Çiçekçilik ---
  'çiçekçilik': 'Çiçekçilik',
  'cicekcilik': 'Çiçekçilik',
  'çiçek': 'Çiçekçilik',
  'cicek': 'Çiçekçilik',

  // --- Temizlik ---
  'temizlik': 'Temizlik Hizmetleri',
  'temizlik hizmetleri': 'Temizlik Hizmetleri',

  // --- Eğlence / genel ---
  'eğlence': 'Medya & Reklam',
  'eglence': 'Medya & Reklam',
  'işletme': 'Danışmanlık',
  'isletme': 'Danışmanlık',
}

// tr-TR locale şart: standart toLowerCase 'İ' → 'i̇' (i + birleşen nokta)
// üretir ve 'İnşaat' gibi etiketler eşleşmeyi kaçırırdı.
function trLower(s: string): string {
  return s.toLocaleLowerCase('tr-TR')
}

/**
 * Herhangi bir sektör/kategori/metin girdisini kanonik SECTORS
 * değerine normalize eder.
 *
 * Öncelik:
 *  1. Girdi zaten kanonik değer → olduğu gibi döner
 *  2. Tam alias eşleşmesi (tr-TR küçük harf)
 *  3. Kapsayan eşleşme ("Anadolu Emlak Ltd." → "emlak" içerir)
 *  4. Eşleşme yoksa → 'Diğer'
 *
 * Boş/null/undefined → 'Diğer'
 */
export function normalizeSector(input: string | null | undefined): string {
  if (!input) return 'Diğer'
  const raw = input.trim()
  if (!raw) return 'Diğer'

  // 1) Zaten kanonik
  if (CANONICAL.includes(raw)) return raw

  // 2) Tam eşleşme
  const key = trLower(raw)
  const exact = SECTOR_ALIASES[key]
  if (exact && CANONICAL.includes(exact)) return exact

  // 3) Kapsayan eşleşme — en uzun alias kazanır (örn. "diş kliniği"
  // > "diş" ikisi de eşleşse bile daha spesifik olan kazanmalı)
  let best: { alias: string; target: string } | null = null
  for (const [alias, target] of Object.entries(SECTOR_ALIASES)) {
    if (key.includes(alias)) {
      if (!best || alias.length > best.alias.length) {
        best = { alias, target }
      }
    }
  }
  if (best && CANONICAL.includes(best.target)) return best.target

  return 'Diğer'
}
