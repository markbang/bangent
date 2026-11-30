// The app is a live window on the server, so no response is cached. The fetch listener keeps the app installable.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))
self.addEventListener('fetch', () => {})
