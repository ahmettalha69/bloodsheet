const CACHE_NAME = 'bloodsheet-__BUILD_HASH__'
const PRECACHE_URLS = [
  './',
  './index.html',
  './app_host.js',
  './abi.js',
  './trap.js',
  './window.js',
  './render.js',
  './editor.js',
  './ui.wgsl',
  './surface.wasm',
  './manifest.webmanifest',
  './icon.svg',
]

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  )
})

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', event => {
  const request = event.request
  if (request.method !== 'GET') return
  let url
  try {
    url = new URL(request.url)
  } catch {
    return
  }
  if (url.origin !== self.location.origin) return
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME)
    const cached = await cache.match(request)
    if (cached) return cached
    try {
      const response = await fetch(request)
      if (response && response.ok && response.type === 'basic') {
        cache.put(request, response.clone()).catch(() => {})
      }
      return response
    } catch {
      if (request.mode === 'navigate') {
        const fallback = await cache.match('./index.html') || await cache.match('./')
        if (fallback) return fallback
      }
      return Response.error()
    }
  })())
})
