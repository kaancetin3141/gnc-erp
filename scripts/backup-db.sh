#!/usr/bin/env bash
# GNC CRM — SQLite veritabanı yedekleme scripti (cron; eski Job ID: 430621)
# db/custom.db -> db/backups/custom-<timestamp>.db  (son 20 yedek saklanır)
# DAYANIKLILIK NOTU (7 Ara 2026 güncellemesi): Bu repo PUBLIC olduğu için
# latest.db'in git'e commit edilmesi müşteri verisi sızıntısıydı; repo sahibi
# dosyayı repodan çıkardı ve .gitignore'daki istisnayı kaldırdı. Bu script
# artık latest.db'i YALNIZCA YEREL kopya olarak yazar — git'e ASLA göndermez.
# Ortam sıfırlamalarına karşı ek sigorta: eski git geçmişi 'local-history'
# dalında korunur (kurtarma: git show local-history:db/backups/latest.db
# > db/backups/kurtarilan.db). Kalıcı çözüm önerisi: repoyu private yapmak.
set -u

SRC_DIR="/home/z/my-project/db"
SRC="$SRC_DIR/custom.db"
DEST_DIR="$SRC_DIR/backups"
KEEP=20
TS="$(date +%Y%m%d-%H%M%S)"

# --- Otomatik kurtarma: ortam sifirlanmasi sonrasi bos/eksik DB kontrolu ---
# Ortam sifirlanmalarinda gitignored db/ tamamen silinir (dosya YOK olur) veya
# dev sunucu otomatik baslayip BOS db olusturur (11-12 ve 12 Ara olaylari).
# User tablosu bos/eksik ise (uygulama 0 kullaniciyla kullanilamaz)
# local-history dalindaki son DOLU yedegi geri yukler; dolu yedek bulunamazsa
# yedek alip UYARI verir. Bu blok dosya-varlik kontrolunden ONCE gelmeli.
USER_COUNT=$(bun run /home/z/my-project/scripts/db-user-count.mjs "$SRC" 2>/dev/null || echo 0)
if [ ! -f "$SRC" ] || [ "$USER_COUNT" = "0" ]; then
  if [ "$USER_COUNT" = "0" ]; then
    echo "UYARI: Veritabanı boş veya yok (kullanıcı: 0) — ortam sıfırlanması olabilir, local-history'den kurtarma deneniyor..."
  fi
  RESTORED=0
  for c in $(git -C /home/z/my-project log --format=%h -8 refs/heads/local-history 2>/dev/null); do
    if git -C /home/z/my-project show "$c:db/backups/latest.db" > /tmp/lh-candidate.db 2>/dev/null; then
      C=$(bun run /home/z/my-project/scripts/db-user-count.mjs /tmp/lh-candidate.db 2>/dev/null || echo 0)
      if [ -n "$C" ] && [ "$C" != "0" ]; then
        cp /tmp/lh-candidate.db "$SRC" && rm -f "$SRC-wal" "$SRC-shm"
        echo "KURTARILDI: $c commit'indeki yedek db/custom.db'e geri yüklendi (kullanıcı: $C)"
        RESTORED=1
        break
      fi
    fi
  done
  rm -f /tmp/lh-candidate.db
  if [ "$RESTORED" = "1" ]; then
    (bunx prisma db push >/dev/null 2>&1 || echo "UYARI: prisma db push başarısız — şema farkı olabilir, manuel kontrol önerilir")
    if pgrep -f "bun run dev" >/dev/null 2>&1; then
      pkill -f "bun run dev" 2>/dev/null; sleep 2
      (cd /home/z/my-project && nohup bun run dev > dev.log 2>&1 &)
      echo "DEV: Çalışan sunucu, dosya değiştiği için yeniden başlatıldı"
    else
      (cd /home/z/my-project && nohup bun run dev > dev.log 2>&1 &)
      echo "DEV: Sunucu çalışmıyordu, kurtarma sonrası başlatıldı"
    fi
  else
    echo "HATA: local-history'de dolu yedek bulunamadı — yedek yine de alınıyor, MANUEL MÜDAHALE GEREKLİ"
  fi
fi

mkdir -p "$DEST_DIR"
DEST="$DEST_DIR/custom-$TS.db"

cp "$SRC" "$DEST" || { echo "HATA: Kopyalama başarısız"; exit 1; }

# WAL/SHM yan dosyaları varsa onları da al (tutarlılık için)
for ext in wal shm; do
  [ -f "$SRC-$ext" ] && cp "$SRC-$ext" "$DEST-$ext" 2>/dev/null
done

# Bütünlük kontrolü: SQLite başlık imzası (ilk 16 bayt: "SQLite format 3\0")
HDR_SRC="$(head -c 16 "$SRC" | od -An -c | tr -d ' \n')"
HDR_DST="$(head -c 16 "$DEST" | od -An -c | tr -d ' \n')"
if [ "$HDR_SRC" != "$HDR_DST" ]; then
  echo "HATA: Yedek bütünlük kontrolü geçemedi (başlık uyuşmuyor)"
  rm -f "$DEST"
  exit 1
fi

# Eski yedekleri temizle: en yeniler hariç KEEP adedini sil
ls -1t "$DEST_DIR"/custom-*.db 2>/dev/null | tail -n +$((KEEP + 1)) | while read -r old; do
  rm -f "$old" "$old-wal" "$old-shm"
done

# --- Yerel kalıcı kopya: db/backups/latest.db (git'e GÖNDERİLMEZ) ---
# Repo public olduğu için DB içeriği GitHub'a asla girmez (bkz. başlık notu).
# .gitignore db/backups/ dizinini tamamen yok sayar; commit denemesi YOK.
LATEST="$DEST_DIR/latest.db"
if cp "$SRC" "$LATEST"; then
  echo "LATEST: Yerel kopya güncellendi (git'e gönderilmez — repo public)"
else
  echo "UYARI: Kalıcı kopya (latest.db) yazılamadı"
fi

# --- Dayaniklilik: latest.db'i YEREL 'local-history' dalina da isle ---
# Ortam sifirlanmalarinda /home/z/my-project altinda yalnizca git icerigi
# korunur; gitignored db/ dosyalari silinir. Bu yüzden yedegi yerel dala
# islemek (plumbing ile, worktree degismez, PUSH EDILMEZ) son yedegi
# sifirlanmalardan korur. 11-12 Ara 2026 veri kaybi sonrasi eklendi.
(
  [ "$(git branch --show-current 2>/dev/null)" != "local-history" ] || exit 0
  blob=$(git hash-object -w "$SRC" 2>/dev/null) || exit 0
  backups_tree=$(printf '100644 blob %s\tlatest.db\n' "$blob" | git mktree 2>/dev/null) || exit 0
  db_tree=$(printf '040000 tree %s\tbackups\n' "$backups_tree" | git mktree 2>/dev/null) || exit 0
  root=$(printf '040000 tree %s\tdb\n' "$db_tree" | git mktree 2>/dev/null) || exit 0
  parent=$(git rev-parse refs/heads/local-history 2>/dev/null)
  if [ -n "$parent" ]; then
    commit=$(git commit-tree "$root" -p "$parent" -m "chore(db): otomatik yedek $TS (local-history)") || exit 0
  else
    commit=$(git commit-tree "$root" -m "chore(db): otomatik yedek $TS (local-history)") || exit 0
  fi
  git update-ref refs/heads/local-history "$commit" 2>/dev/null || exit 0
  echo "LOCAL-HISTORY: yedek yerel dala islendi (${commit:0:7})"
) || echo "UYARI: local-history kaydi atlandi (yedek yerel dosyalarda mevcut)"

SIZE_SRC=$(stat -c%s "$SRC")
SIZE_DST=$(stat -c%s "$DEST")
COUNT=$(ls -1 "$DEST_DIR"/custom-*.db 2>/dev/null | wc -l)
echo "OK: Yedek alındı -> $DEST ($SIZE_DST bayt / kaynak $SIZE_SRC bayt)"
echo "Toplam yedek sayısı: $COUNT (limit $KEEP)"
