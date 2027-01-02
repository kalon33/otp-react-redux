// The trip-reminder push service worker: shows the notifications the
// live_transit_world relay delivers (aes128gcm/VAPID — see that repo's
// transit-push crate), when the webapp itself is fully closed. The
// in-page scheduler (components/form/trip-reminder-scheduler) covers the
// open-tab case; both fire at the same moment, and the notification tag
// (otp-trip-reminder-<tripId>-<lead>) makes the browser replace the first
// with the second instead of piling two identical notifications.

globalThis.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch (e) {
    data = {}
  }
  const title = (data && data.title) || 'otp-react-redux'
  const options = {
    body: (data && data.body) || '',
    icon: '/icon-192x192.png',
    tag: (data && data.tag) || undefined
  }
  event.waitUntil(globalThis.registration.showNotification(title, options))
})

globalThis.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(
    globalThis.clients
      .matchAll({ includeUncontrolled: true, type: 'window' })
      .then((clientList) => {
        for (let i = 0; i < clientList.length; i++) {
          const client = clientList[i]
          if ('focus' in client) {
            return client.focus()
          }
        }
        return globalThis.clients.openWindow('/')
      })
  )
})
