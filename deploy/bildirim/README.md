# Bildirimler — sunucu kurulumu

## Kurulum

```bash
sudo bash /opt/gnc/gnc-erp/deploy/bildirim/kur.sh            # hazırlar, kimseye bir şey göndermez
sudo bash /opt/gnc/gnc-erp/deploy/bildirim/kur.sh --baslat   # otomatik gönderimi açar
sudo bash /opt/gnc/gnc-erp/deploy/bildirim/kur.sh --kaldir   # geri alır
```

İlk komut, şu an kaç hatırlatmanın gideceğini `{"due": N}` olarak yazar.
Elle girilecek anahtar yoktur: `CRON_SECRET` ve `CHAT_INTERNAL_SECRET` eksikse
üretilip `/opt/gnc/gnc-erp/.env` dosyasına yazılır. `AUTOMATION_PASSWORD` artık kullanılmaz.

`gnc-inc/deploy/kurulum.sh` ERP'nin `.env` dosyasını baştan yazar; o betik
yeniden çalıştırılırsa ardından `kur.sh` de çalıştırılmalıdır.

## Ne çalışıyor?

| Bildirim | Nasıl çalışır | Gerekenler |
|---|---|---|
| Yaklaşan randevu hatırlatması | cron, 15 dk | E-posta için şirketin SMTP ayarı; yoksa WhatsApp Merkezi kuyruğuna düşer, personel tek tıkla gönderir |
| Süresi geçen talebin kapanması | cron, 15 dk | — |
| Üyelik bitiş hatırlatması | cron, günde 1 (09:00 sonrası) | Müşteriye e-posta için SMTP; görev her durumda açılır |
| Aranmayan müşteri görevi | cron, günde 1, şirket başına en çok 20 | Görevler > Otomasyon açık |
| Sohbet ve kafe siparişi (anlık) | `gnc-chat` (pm2, iç port 3013) | `CHAT_INTERNAL_SECRET`; kapalıysa ekranlar yoklamayla güncellenir |
| Zil, ses, masaüstü uyarısı | tarayıcı | CRM sekmesi açık + bildirim izni |
| Randevu onayı, şifre sıfırlama, belge e-postası | işlem anında | SMTP |

SMTP: CRM > Ayarlar > SMTP (her şirket kendi bilgisini girer).

## Birikmiş hatırlatma neden gitmez?

Yalnız önümüzdeki 24 saatin onaylı randevuları alınır; geçmiş randevu ve süresi
dolmuş üyelik hiç seçilmez. Her randevu ve üyelik yalnız bir kez hatırlatılır.

## Canlı bağlantı

Tarayıcı `crm.../canli` adresine bağlanır, Next.js bunu `127.0.0.1:3013`'e aktarır.
nginx değişikliği gerekmez; nginx `Upgrade` başlıklarını geçirmiyorsa bağlantı
WebSocket yerine uzun yoklamayla çalışır.

## Kapsam dışı

`/api/cron/social-publish` bilerek zamanlanmadı: açılırsa zamanı geçmiş bütün
planlı sosyal medya gönderilerini yayınlamaya çalışır. Önce o kayıtlar gözden geçirilmeli.
