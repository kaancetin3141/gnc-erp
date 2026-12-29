// Çek ve senet kuralları: hangi durumdan hangisine geçilir, hangisi kasaya yazılır.

export const DIRECTIONS = ['alinan', 'verilen'] as const
export type ChequeDirection = (typeof DIRECTIONS)[number]

export const STATUS_LABELS: Record<string, string> = {
  portfoyde: 'Portföyde',
  bankada: 'Bankada, tahsilde',
  tahsil: 'Tahsil edildi',
  ciro: 'Ciro edildi',
  bekliyor: 'Ödenecek',
  odendi: 'Ödendi',
  karsiliksiz: 'Karşılıksız',
  iade: 'İade edildi',
}

/** Parası henüz gelmemiş ya da çıkmamış kayıtlar */
export const OPEN_STATUSES = ['portfoyde', 'bankada', 'bekliyor']

export const initialStatus = (d: ChequeDirection) => (d === 'alinan' ? 'portfoyde' : 'bekliyor')

const NEXT: Record<ChequeDirection, Record<string, string[]>> = {
  alinan: {
    portfoyde: ['bankada', 'tahsil', 'ciro', 'karsiliksiz', 'iade'],
    bankada: ['tahsil', 'karsiliksiz', 'portfoyde'],
    // Yanlış işaretleme geri alınabilir; karşılıksız çek sonradan ödenebilir
    tahsil: ['portfoyde'],
    ciro: ['portfoyde', 'karsiliksiz'],
    karsiliksiz: ['tahsil', 'iade', 'portfoyde'],
    iade: ['portfoyde'],
  },
  verilen: {
    bekliyor: ['odendi', 'karsiliksiz', 'iade'],
    odendi: ['bekliyor'],
    karsiliksiz: ['odendi', 'bekliyor'],
    iade: ['bekliyor'],
  },
}

export const nextStatuses = (direction: string, status: string): string[] =>
  NEXT[direction as ChequeDirection]?.[status] ?? []

/** Bağlı faturayı kapatır: ciro edilen çekte para kasaya girmez ama müşterinin borcu biter */
export const paysInvoice = (status: string) => status === 'tahsil' || status === 'ciro'

/** Bu durumda para kasaya girmiş ya da çıkmış mıdır? */
export const isSettled = (status: string) => status === 'tahsil' || status === 'odendi'
