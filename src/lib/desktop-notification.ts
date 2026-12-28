// Masaüstü / telefon bildirimi — sayfa açık ama başka sekme/uygulama öndeyken.
// Android Chrome'da `new Notification` hata verir; orada service worker kullanılır.
export function showDesktopNotification(
  title: string,
  opts: { body: string; tag: string; onClick?: () => void },
): void {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
  const options = { body: opts.body, tag: opts.tag, icon: '/icons/icon-192.png' }
  try {
    const n = new Notification(title, options)
    n.onclick = () => {
      window.focus()
      opts.onClick?.()
      n.close()
    }
  } catch {
    void navigator.serviceWorker?.ready
      .then((reg) => reg.showNotification(title, options))
      .catch(() => {})
  }
}
