// Verilen SQLite dosyasindaki User satir sayisini yazar.
// Hata/bozuk/eksik durumda 0 yazar (backup script otomatik kurtarma karari icin).
const path = process.argv[2];
if (!path) { console.log(0); process.exit(0); }
try {
  const { Database } = await import('bun:sqlite');
  const d = new Database(path, { readonly: true });
  const has = d.query("SELECT name FROM sqlite_master WHERE type='table' AND name='User'").get();
  const c = has ? d.query('SELECT COUNT(*) as c FROM "User"').get().c : 0;
  d.close();
  console.log(String(c));
} catch {
  console.log(0);
}
process.exit(0);
