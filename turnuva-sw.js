/*
 * turnuva-sw.js — okul turnuvası öğretmen bildirimleri (service worker).
 *
 * Yalnız anlık bildirim (Web Push) için: sayfaları önbelleğe almaz, ağ
 * isteklerine karışmaz. Bildirim metni sunucuda bu cihazın anahtarıyla
 * şifrelenir; tarayıcı çözüp buraya verir.
 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('push', event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data ? event.data.text() : '' }; }
  const title = data.title || '🔔 Hakem çağrısı';
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || 'Bir masa hakem çağırdı.',
    tag: data.tag || 'hakem',
    renotify: true,
    requireInteraction: true,
    icon: '/assets/turnuva/ikon-192.png',
    badge: '/assets/turnuva/ikon-192.png',
    data: { url: data.url || '/turnuva.html#ogretmen/canli' },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/turnuva.html#ogretmen/canli', self.location.origin).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).pathname.endsWith('/turnuva.html') && 'focus' in w) {
        await w.focus();
        if ('navigate' in w) await w.navigate(url).catch(() => {});
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});
