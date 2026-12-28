#!/bin/bash
# ============================================================
# GNC ERP — bildirim kurulumu (canlı sunucu, /opt/gnc düzeni)
#
#   sudo bash /opt/gnc/gnc-erp/deploy/bildirim/kur.sh            # 1) hazırla + say
#   sudo bash /opt/gnc/gnc-erp/deploy/bildirim/kur.sh --baslat   # 2) otomatik gönderimi aç
#   sudo bash /opt/gnc/gnc-erp/deploy/bildirim/kur.sh --kaldir   # geri al
#
# 1. adım müşteriye hiçbir şey göndermez: eksik iç anahtarları üretir, canlı
# sohbet servisini açar ve şu an kaç hatırlatma gideceğini söyler.
# Tekrar çalıştırmak güvenlidir; var olan anahtarlara dokunmaz.
# ============================================================
set -euo pipefail

ERP_DIR="${GNC_ERP_DIR:-/opt/gnc/gnc-erp}"
STATE_DIR="${GNC_STATE_DIR:-/var/lib/gnc}"
LOG_DIR="${GNC_LOG_DIR:-/var/log/gnc}"
GOREV="$ERP_DIR/deploy/bildirim/gnc-erp-gorev.sh"
MIN_FREE_MB=150

info() { echo "[+] $*"; }
warn() { echo "[!] $*"; }
die()  { echo "[x] $*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "Root olarak çalıştırın: sudo bash $0"
command -v pm2 >/dev/null || die "pm2 bulunamadı"
[[ -f "$ERP_DIR/.env" ]] || die "$ERP_DIR/.env yok"
mkdir -p "$STATE_DIR" "$LOG_DIR"

# Diğer cron kayıtlarını (yedek, bekçi, otomatik güncelleme) korur. Önce tamamı
# okunur, sonra yazılır.
cron_yaz() {
  local kalan
  kalan=$(crontab -l 2>/dev/null | grep -v 'gnc-erp-gorev' || true)
  printf '%s\n' "$kalan" "$@" | sed '/^$/d' | crontab -
}

if [[ "${1:-}" == "--kaldir" ]]; then
  cron_yaz
  pm2 delete gnc-chat >/dev/null 2>&1 || true
  pm2 save >/dev/null 2>&1 || true
  info "Otomatik görev ve canlı sohbet servisi kaldırıldı (anahtarlar .env'de duruyor)."
  exit 0
fi

# Etkin ERP süreci: normalde gnc-erp:3001, mavi-yeşil yayında durum dosyasındaki
ERP_NAME=gnc-erp; ERP_PORT="${GNC_ERP_PORT:-3001}"; MAVI_YESIL=0
if [[ -f "$STATE_DIR/erp-slot" ]]; then
  read -r _ ERP_NAME ERP_PORT <"$STATE_DIR/erp-slot"
  MAVI_YESIL=1
fi

# 1) İç anahtarlar — yalnız eksikse üretilir
YENI=0
for key in CRON_SECRET CHAT_INTERNAL_SECRET; do
  if grep -qE "^$key=.+" "$ERP_DIR/.env"; then
    info "$key zaten tanımlı"
  else
    [[ -z "$(tail -c1 "$ERP_DIR/.env")" ]] || echo >>"$ERP_DIR/.env"
    echo "$key=$(openssl rand -hex 32)" >>"$ERP_DIR/.env"
    info "$key üretildi"
    YENI=1
  fi
done
chmod 600 "$ERP_DIR/.env"

# Next.js .env'i derleme anında standalone klasörüne kopyalar; yeni anahtarların
# yeniden derleme beklemeden geçerli olması için kopyayı da güncelle.
STANDALONE="$ERP_DIR/.next/standalone"
if [[ -f "$STANDALONE/server.js" ]] && ! cmp -s "$ERP_DIR/.env" "$STANDALONE/.env"; then
  install -m 600 "$ERP_DIR/.env" "$STANDALONE/.env"
  YENI=1
fi
if [[ $YENI -eq 1 ]]; then
  [[ $MAVI_YESIL -eq 0 ]] || warn "Mavi-yeşil yayın: anahtarlar öteki sürümün klasörüne sonraki yayında geçer."
  info "$ERP_NAME yeniden başlatılıyor (birkaç saniye)…"
  pm2 restart "$ERP_NAME" >/dev/null
fi
for _ in $(seq 1 30); do
  curl -sf -o /dev/null -m 3 "http://127.0.0.1:$ERP_PORT/api/health" && break
  sleep 1
done

SAYIM=$(bash "$GOREV" --say) || die "ERP hatırlatma ucuna ulaşılamadı. Yeni sürüm yayında mı? Kontrol: pm2 logs $ERP_NAME"
[[ "$SAYIM" == *'"due"'* ]] || die "Beklenmeyen yanıt: $SAYIM"

# 2) Canlı sohbet servisi
BUN=$(command -v bun || echo /root/.bun/bin/bun)
FREE_MB=$(awk '/MemAvailable/ {printf "%d", $2/1024}' /proc/meminfo)
if pm2 describe gnc-chat >/dev/null 2>&1; then
  pm2 restart gnc-chat >/dev/null
  info "Canlı sohbet servisi yeniden başlatıldı"
elif [[ ! -x "$BUN" ]]; then
  warn "bun bulunamadı — canlı sohbet servisi atlandı"
elif (( FREE_MB < MIN_FREE_MB )); then
  warn "Boş bellek ${FREE_MB}MB (<${MIN_FREE_MB}MB) — canlı sohbet servisi atlandı. Mesajlar yine 15-60 sn içinde görünür."
else
  # İç köprü (3100) mavi-yeşil geçişte de doğru sürümü gösterir
  ERP_URL="http://127.0.0.1:$ERP_PORT"
  curl -sf -o /dev/null -m 3 http://127.0.0.1:3100/api/health && ERP_URL="http://127.0.0.1:3100"
  # bun, çalıştığı klasördeki .env'i (CHAT_INTERNAL_SECRET) kendisi okur
  ERP_URL="$ERP_URL" pm2 start "$BUN" --name gnc-chat --cwd "$ERP_DIR" --interpreter none \
    --max-memory-restart 120M -- --smol mini-services/chat-service/index.ts >/dev/null
  info "Canlı sohbet servisi başlatıldı (iç port 3013)"
fi
pm2 save >/dev/null
sleep 2
curl -sf -m 3 http://127.0.0.1:3013/health && echo || warn "Canlı sohbet servisi yanıt vermiyor: pm2 logs gnc-chat"

# 3) Zamanlanmış görev
info "Şu an gönderilecek randevu hatırlatması: $SAYIM"
if [[ "${1:-}" == "--baslat" ]]; then
  cron_yaz "*/15 * * * * bash $GOREV >> $LOG_DIR/erp-gorev.log 2>&1"
  info "Otomatik gönderim AÇIK. İzleme: tail -f $LOG_DIR/erp-gorev.log"
else
  info "Otomatik gönderim henüz KAPALI. Açmak için: sudo bash $0 --baslat"
fi
