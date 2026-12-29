import {
  Activity, AlertTriangle, Baby, Banknote, Briefcase, Building2, Cake, Calendar, Camera, Car, Check, CheckCircle2,
  ClipboardList, Clock, Cloud, CloudFog, CloudLightning, CloudRain, CloudSnow, CloudSun, Coffee, Crown, Dumbbell,
  Eye, Factory, FileArchive, FileImage, FileSpreadsheet, FileText, Flame, Flower2, Fuel, Gift, Globe, GraduationCap,
  Hammer, Headphones, HeartPulse, Home, Hotel, Hourglass, IceCreamCone, Laptop, LineChart, Map as MapIcon, MapPin,
  Martini, Megaphone, Moon, Package, Paintbrush, Paperclip, PartyPopper, PawPrint, Phone, Pill, Pin, Receipt, Scale,
  Scissors, Shield, Shirt, ShoppingBag, ShoppingCart, Shuffle, Sofa, Sparkles, SprayCan, Star, Store, Sun, Target, Trophy,
  Truck, User, UtensilsCrossed, Warehouse, Wheat, Wrench, Zap, Brain, CupSoda, Sandwich, Salad, Pizza, Fish, Beef,
  type LucideIcon,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { BRAND_LOGOS } from './brand-logos'

/** Kendi çizdiğimiz 3B görseller (public/3b/<ad>.webp). Büyük gösterimlerde kullanılır. */
const RENDERED = new Set([
  'berber', 'kuafor', 'disci', 'guzellik', 'spa', 'dovme', 'dukkan', 'kahve', 'sepet', 'bina', 'grafik', 'takvim',
  'kupa', 'hediye', 'zil', 'gunes', 'parcali', 'bulut', 'yagmur', 'kar', 'firtina', 'sis', 'alev', 'kumsaati',
  'konum', 'cuzdan', 'fis',
])

function Tooth({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden className={className}>
      <path d="M8 2.3c-1.1 0-1.7.6-2.8.6-1.9 0-2.9 1.4-2.9 3.8 0 2.1.8 3.5 1.2 5.5.3 1.4.5 2.5 1.3 2.5.9 0 1-1.5 1.3-3.1.2-1.1.6-1.9 1.9-1.9s1.7.8 1.9 1.9c.3 1.6.4 3.1 1.3 3.1.8 0 1-1.1 1.3-2.5.4-2 1.2-3.4 1.2-5.5 0-2.4-1-3.8-2.9-3.8-1.1 0-1.7-.6-2.8-.6Z" />
    </svg>
  )
}

const LINE: Record<string, LucideIcon | typeof Tooth> = {
  berber: Scissors, kuafor: Scissors, disci: Tooth, guzellik: Sparkles, spa: Flower2, dovme: Paintbrush, dukkan: Store,
  kahve: Coffee, sepet: ShoppingCart, bina: Building2, grafik: LineChart, takvim: Calendar, kupa: Trophy, hediye: Gift,
  zil: Activity, gunes: Sun, parcali: CloudSun, bulut: Cloud, yagmur: CloudRain, kar: CloudSnow, firtina: CloudLightning,
  sis: CloudFog, alev: Flame, kumsaati: Hourglass, konum: MapPin, cuzdan: Banknote,
  ev: Home, tac: Crown, kalkan: Shield, liste: ClipboardList, canta: Briefcase, goz: Eye, koli: Package, kokteyl: Martini,
  servis: UtensilsCrossed, fis: Receipt, depo: Warehouse, fabrika: Factory, dunya: Globe, kulaklik: Headphones, kisi: User,
  saglik: HeartPulse, pati: PawPrint, alisveris: ShoppingBag, insaat: Hammer, araba: Car, egitim: GraduationCap,
  bilgisayar: Laptop, terazi: Scale, beyin: Brain, kamyon: Truck, bugday: Wheat, otel: Hotel, megafon: Megaphone,
  kamera: Camera, simsek: Zap, giyim: Shirt, koltuk: Sofa, temizlik: SprayCan, ekmek: Sandwich, spor: Dumbbell,
  ilac: Pill, anahtar: Wrench, yakit: Fuel, eglence: PartyPopper, telefon: Phone, atac: Paperclip, belge: FileText,
  resim: FileImage, tablo: FileSpreadsheet, arsiv: FileArchive, pasta: Cake, uyku: Moon, hedef: Target, raptiye: Pin,
  uyari: AlertTriangle, onay: Check, tamam: CheckCircle2, saat: Clock, yildiz: Star, harita: MapIcon, karistir: Shuffle,
  para: Banknote, bebek: Baby, soguk: CupSoda, tatli: IceCreamCone, salata: Salad, pizza: Pizza, balik: Fish, et: Beef,
}

/**
 * Eski kayıtlarda ikon yerine emoji saklanmış olabilir (kafe kategorileri).
 * Veriyi değiştirmeden aynı anlama gelen simge gösterilir.
 */
const LEGACY: [RegExp, string][] = [
  [/[\u2615\u{1F375}\u{1FAD6}]/u, 'kahve'],
  [/[\u{1F964}\u{1F9C3}\u{1F9CA}\u{1F943}\u{1F95B}]/u, 'soguk'],
  [/[\u{1F377}-\u{1F37B}\u{1F942}]/u, 'kokteyl'],
  [/[\u{1F366}-\u{1F370}\u{1F382}\u{1F9C1}\u{1F967}\u{1F36E}\u{1F36F}]/u, 'tatli'],
  [/[\u{1F957}\u{1F96C}\u{1F966}\u{1F345}]/u, 'salata'],
  [/[\u{1F355}]/u, 'pizza'],
  [/[\u{1F41F}\u{1F420}\u{1F363}\u{1F364}]/u, 'balik'],
  [/[\u{1F354}\u{1F356}\u{1F357}\u{1F969}\u{1F959}\u{1F32F}]/u, 'et'],
  [/[\u{1F35E}\u{1F950}\u{1F956}\u{1F968}\u{1F96A}\u{1F373}]/u, 'ekmek'],
]

export function resolveIconName(value: string | null | undefined, fallback = 'servis'): string {
  if (!value) return fallback
  if (value in LINE || value in BRAND_LOGOS) return value
  return LEGACY.find(([re]) => re.test(value))?.[1] ?? fallback
}

/** Kafe menü kategorileri için seçilebilen simgeler. */
export const MENU_ICONS: { value: string; label: string }[] = [
  { value: 'kahve', label: 'Sıcak içecek' }, { value: 'soguk', label: 'Soğuk içecek' }, { value: 'kokteyl', label: 'Kokteyl' },
  { value: 'servis', label: 'Ana yemek' }, { value: 'tatli', label: 'Tatlı' }, { value: 'salata', label: 'Salata' },
  { value: 'pizza', label: 'Pizza' }, { value: 'et', label: 'Et' }, { value: 'balik', label: 'Balık' }, { value: 'ekmek', label: 'Kahvaltı ve fırın' },
]

interface AppIconProps {
  name: string | null | undefined
  /** Görsel olsa bile çizgi simgeyi kullan (küçük yazı yanı, rozet). */
  line?: boolean
  className?: string
}

/** Uygulamadaki bütün emoji yerlerinin karşılığı: 3B görsel, marka logosu ya da çizgi simge. */
export function AppIcon({ name, line = false, className }: AppIconProps) {
  const key = resolveIconName(name, 'bina')
  if (key in BRAND_LOGOS) {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={cn('inline-block h-[1em] w-[1em] shrink-0', className)}>
        <path d={BRAND_LOGOS[key]} />
      </svg>
    )
  }
  if (!line && RENDERED.has(key)) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={`/3b/${key}.webp`} alt="" width={256} height={256} loading="lazy" className={cn('inline-block h-[1.6em] w-[1.6em] shrink-0 object-contain', className)} />
  }
  const Icon = LINE[key] ?? Building2
  return <Icon aria-hidden className={cn('inline-block h-[1.15em] w-[1.15em] shrink-0 align-[-0.15em]', className)} />
}

/** Yıldızlı puan: ekran okuyucu "4 / 5 yıldız" okur. */
export function StarRating({ value, className }: { value: number; className?: string }) {
  return (
    <span role="img" aria-label={`${value} / 5 yıldız`} className={cn('inline-flex items-center gap-px', className)}>
      {[1, 2, 3, 4, 5].map((i) => (
        <Star key={i} aria-hidden className={cn('h-[1em] w-[1em]', i <= value ? 'fill-current' : 'opacity-30')} />
      ))}
    </span>
  )
}
