// One-time cleanup Service Worker for /bloodsheet/ root after moving the PWA to /bloodsheet/app/.
// Unregisters itself and clears legacy root caches so visitors immediately receive the landing page.
self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('bloodsheet-')).map(k => caches.delete(k))))
      .then(() => self.registration.unregister())
      .then(() => self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
      .then(clients => {
        for (const client of clients) {
          if ('navigate' in client) client.navigate(client.url)
        }
      }),
  )
})
