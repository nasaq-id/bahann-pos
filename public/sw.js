// LakuPOS Service Worker
// Caching strategies for offline POS support

// Static bumped to v3: v2's precache failed as a whole (it listed /offline, which does not exist), so clients
// install this worker again and precache each page on its own. The page and API caches keep their names: they hold
// what offline mode shows, and renaming them would drop it.
const STATIC_CACHE = 'lakupos-static-v3'
const DYNAMIC_CACHE = 'lakupos-dynamic-v1'
const API_CACHE = 'lakupos-api-v1'

// Pages kept for offline use. Each is cached on its own: one that fails (signed out, a redirect, a 404) is skipped
// and never stops the others or the install.
const PRECACHE_URLS = ['/', '/pos/sales', '/pos/notes', '/dashboard']

async function precache() {
  const cache = await caches.open(STATIC_CACHE)
  await Promise.all(
    PRECACHE_URLS.map(async (url) => {
      try {
        const response = await fetch(url, { credentials: 'same-origin', cache: 'reload' })
        // A redirected response cannot answer a navigation later, so only a direct 200 is kept.
        if (response.ok && !response.redirected) await cache.put(url, response)
      } catch {
        // Offline or refused: the page is cached the next time it is opened online.
      }
    }),
  )
}

// Install event - pre-cache critical pages
self.addEventListener('install', (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()))
})

// Activate event - clean up old caches
self.addEventListener('activate', (event) => {
  const validCaches = [STATIC_CACHE, DYNAMIC_CACHE, API_CACHE]
  event.waitUntil(
    caches
      .keys()
      .then((cacheNames) => {
        return Promise.all(
          cacheNames.map((name) => {
            if (!validCaches.includes(name)) {
              return caches.delete(name)
            }
          }),
        )
      })
      .then(() => self.clients.claim()),
  )
})

// Fetch event - different strategies per request type
self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)

  // Skip non-GET requests
  if (request.method !== 'GET') return

  // Skip chrome-extension and other non-http
  if (!url.protocol.startsWith('http')) return

  // The workshop station keeps its own offline copy in IndexedDB; caching these
  // large responses again here would only waste storage.
  if (url.pathname.startsWith('/api/trpc/') && url.pathname.includes('workshop.offline')) return

  // tRPC queries: Network-first with cache fallback
  if (url.pathname.startsWith('/api/trpc/')) {
    event.respondWith(networkFirst(request, API_CACHE))
    return
  }

  // Hashed build output never changes under the same URL: Cache-first
  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(cacheFirst(request, STATIC_CACHE))
    return
  }

  // Files from public/ keep their name when replaced (logo.svg, icons, landing
  // images), so check the network first and use the cached copy only offline.
  if (isStaticAsset(url.pathname)) {
    event.respondWith(networkFirst(request, STATIC_CACHE))
    return
  }

  // HTML pages: Network-first with cache fallback
  if (request.headers.get('accept')?.includes('text/html')) {
    event.respondWith(networkFirst(request, DYNAMIC_CACHE))
    return
  }

  // Everything else: Network-first
  event.respondWith(networkFirst(request, DYNAMIC_CACHE))
})

// Strategy: Cache-first (for static assets)
async function cacheFirst(request, cacheName) {
  const cached = await caches.match(request)
  if (cached) return cached

  try {
    const response = await fetch(request)
    if (response.ok) {
      const cache = await caches.open(cacheName)
      cache.put(request, response.clone())
    }
    return response
  } catch {
    return new Response('Offline', { status: 503 })
  }
}

// Strategy: Network-first (for dynamic content)
async function networkFirst(request, cacheName) {
  try {
    const response = await fetch(request)
    if (response.ok) {
      const cache = await caches.open(cacheName)
      cache.put(request, response.clone())
    }
    return response
  } catch {
    const cached = await caches.match(request)
    if (cached) return cached

    // A page opened with a different query (/pos/notes?note=…) is the same page.
    if (request.mode === 'navigate') {
      const page = await caches.match(request, { ignoreSearch: true })
      if (page) return page
    }

    // For HTML requests, the cached home page, else a plain offline answer
    if (request.headers.get('accept')?.includes('text/html')) {
      const home = await caches.match('/')
      if (home) return home
      return new Response('Offline', {
        status: 503,
        headers: { 'Content-Type': 'text/html' },
      })
    }

    return new Response('Offline', { status: 503 })
  }
}

// Check if URL is a static asset
function isStaticAsset(pathname) {
  return (
    /\.(js|css|woff2?|ttf|eot|svg|png|jpg|jpeg|gif|webp|ico|mp3|mp4)$/.test(pathname) ||
    pathname.startsWith('/_next/static/') ||
    pathname.startsWith('/icons/') ||
    pathname.startsWith('/favicon')
  )
}

// Handle messages from clients
self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') {
    self.skipWaiting()
  }

  // Cache invalidation from client
  if (event.data?.type === 'CLEAR_CACHE') {
    caches.keys().then((names) => {
      Promise.all(names.map((name) => caches.delete(name)))
    })
  }
})
