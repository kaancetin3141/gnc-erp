#!/bin/bash
# ============================================================
# GNC ERP — zamanlanmış bildirim görevleri (cron: 15 dakikada bir)
#
#  · Her turda : yaklaşan randevu hatırlatmaları + süresi geçen talepler
#  · Günde 1 kez: üyelik hatırlatmaları + aranmayan müşteri görevleri
#                 (09:00'dan sonraki ilk başarılı turda, Türkiye saatiyle)
#
# Sürekli çalışan bir servis değildir; iş bitince kapanır, bellek tutmaz.
# Kurulum: deploy/bildirim/kur.sh
# ============================================================
set -uo pipefail

ERP_DIR="${GNC_ERP_DIR:-/opt/gnc/gnc-erp}"
STATE_DIR="${GNC_STATE_DIR:-/var/lib/gnc}"
STAMP="$STATE_DIR/erp-gunluk-gorev"

log() { echo "$(date '+%F %T') [erp-gorev] $*"; }

# Önceki tur hâlâ sürüyorsa (yavaş e-posta sunucusu) üst üste binme
exec 9>"$STATE_DIR/erp-gorev.lock"
flock -n 9 || exit 0

SECRET=$(sed -n 's/^CRON_SECRET=//p' "$ERP_DIR/.env" 2>/dev/null | tail -1 | tr -d "\"'\r")
[[ -n "$SECRET" ]] || { log "CRON_SECRET yok — önce kur.sh çalıştırın"; exit 1; }

# Mavi-yeşil yayında etkin port durum dosyasından okunur: "blue gnc-erp 3001"
PORT="${GNC_ERP_PORT:-3001}"
if [[ -f "$STATE_DIR/erp-slot" ]]; then
  read -r _ _ slot_port <"$STATE_DIR/erp-slot" || true
  PORT="${slot_port:-$PORT}"
fi

# Şifre komut satırında (ps çıktısında) görünmesin diye curl'e stdin'den verilir
cagir() {
  printf 'header = "x-cron-secret: %s"\n' "$SECRET" |
    curl -sS --fail -m 600 -K - "$@"
}

if [[ "${1:-}" == "--say" ]]; then # hiçbir şey göndermeden: kaç hatırlatma var?
  cagir "http://127.0.0.1:$PORT/api/cron/reminders"
  exit
fi

# Yayın güncellenirken ERP birkaç dakika kapalıdır; sonraki tur yakalar
if out=$(cagir -X POST "http://127.0.0.1:$PORT/api/cron/reminders" 2>&1); then
  log "hatırlatma: $out"
else
  log "ERP yanıt vermedi, sonraki turda denenecek: $out"
  exit 0
fi

today=$(TZ=Europe/Istanbul date +%F)
hour=$(TZ=Europe/Istanbul date +%-H)
if (( hour >= 9 && hour < 21 )) && [[ "$(cat "$STAMP" 2>/dev/null)" != "$today" ]]; then
  if out=$(cagir -X POST "http://127.0.0.1:$PORT/api/cron/daily" 2>&1); then
    echo "$today" >"$STAMP"
    log "günlük: $out"
  else
    log "günlük görev başarısız, sonraki turda denenecek: $out"
  fi
fi
