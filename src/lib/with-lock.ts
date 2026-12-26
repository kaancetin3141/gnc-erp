// Aynı anahtarla gelen işleri sıraya sokar (numara üretimi, stok ve randevu
// kontrolü gibi "önce oku, sonra yaz" adımları için).
// shortcut: tek Node süreci içinde geçerli; uygulama birden çok süreçte
// koşacaksa veritabanı düzeyinde benzersizlik kısıtı gerekir.

const store = globalThis as unknown as { gncLocks?: Map<string, Promise<unknown>> }
const tails = (store.gncLocks ??= new Map())

export function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (tails.get(key) ?? Promise.resolve()).then(fn)
  const tail = run
    .catch(() => null)
    .then(() => {
      if (tails.get(key) === tail) tails.delete(key)
    })
  tails.set(key, tail)
  return run
}
