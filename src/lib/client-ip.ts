// İstek sınırı için istemci IP'si. Vekil sunucu gerçek adresi X-Forwarded-For'un
// SONUNA ekler; baştaki değerleri istemci uydurabilir. Bu yüzden sağdan, kendi iç
// köprümüz (loopback) atlanarak okunur.
const LOOPBACK = /^(::1|(::ffff:)?127\.)/

export function clientIp(req: Request): string {
  const chain = (req.headers.get('x-forwarded-for') ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  return chain.findLast((ip) => !LOOPBACK.test(ip)) || req.headers.get('x-real-ip') || 'unknown'
}
