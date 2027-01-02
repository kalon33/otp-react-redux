import { PlannedTrip } from './planned-trips'

import { reminderTimesMs } from './trip-reminder'

/**
 * The server-side half of the planned-trip reminders: when a
 * live_transit_world instance is configured, its Web Push relay
 * (POST /api/push-schedule, /api/push-cancel) delivers each reminder even
 * with this webapp fully closed — the in-page scheduler only covers an
 * open (foreground or background) tab.
 *
 * The relay is stateless about subscribers: the browser's push
 * subscription (endpoint + keys) rides on every schedule request, kept in
 * this module after the first subscribe, and ltw persists only the pending
 * sends. Nothing here throws at the caller: push is an enhancement, and a
 * relay down or a permission refused must never break saving a trip.
 */

/** One reminder the relay should deliver. */
export interface ReminderPush {
  /** The localized body the notification shows. */
  body: string
  /** The lead this reminder rings at, in minutes. */
  lead: number
  /** Epoch ms of the notification's moment (departure minus the lead). */
  sendAtMs: number
}

/** The push tag of one trip's reminders — also the cancel key. */
export function reminderPushTag(tripId: string): string {
  return `otp-trip-reminder-${tripId}`
}

/** The base64url VAPID public key → the Uint8Array pushManager wants. */
export function vapidKeyToBytes(vapidPublicKey: string): Uint8Array | null {
  try {
    const padded = vapidPublicKey.replace(/-/g, '+').replace(/_/g, '/')
    const base64 = padded + '='.repeat((4 - (padded.length % 4)) % 4)
    const raw = atob(base64)
    const out = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

let relayBase: string | null = null
let vapidPublicKey: string | null = null

/**
 * Wire the relay from the app config (the same live_transit_world
 * instance that relays travelynx check-ins and carriage advice) and its
 * VAPID public key — without both, every call below is a silent no-op.
 */
export function configurePushRelay(
  apiBaseUrl?: string | null,
  pushVapidPublicKey?: string | null
): void {
  relayBase = apiBaseUrl ? apiBaseUrl.replace(/\/+$/, '') : null
  vapidPublicKey = pushVapidPublicKey || null
}

/** The configured relay base, exposed for the settings UI's diagnostics. */
export function pushRelayBase(): string | null {
  return relayBase
}

export interface PushSubscriptionJson {
  endpoint: string
  keys: { auth: string; p256dh: string }
}

let cachedSubscription: PushSubscriptionJson | null = null

/**
 * The browser's push subscription, creating it on first use: service
 * worker registered at the app root, notification permission asked, then
 * pushManager.subscribe with the relay's VAPID key. Null — never an
 * exception — when anything is missing (no relay configured, permission
 * refused, no service-worker support, subscribe refused).
 */
export async function ensurePushSubscription(): Promise<PushSubscriptionJson | null> {
  if (!relayBase || !vapidPublicKey) return null
  if (typeof Notification === 'undefined') return null
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return null
  }
  try {
    if (Notification.permission === 'default') {
      await Notification.requestPermission()
    }
    if (Notification.permission !== 'granted') return null
    const registration = await navigator.serviceWorker.register('/sw.js')
    await navigator.serviceWorker.ready
    let subscription = await registration.pushManager.getSubscription()
    if (!subscription) {
      const applicationServerKey = vapidKeyToBytes(vapidPublicKey)
      if (!applicationServerKey) return null
      subscription = await registration.pushManager.subscribe({
        applicationServerKey,
        userVisibleOnly: true
      })
    }
    const json = subscription.toJSON() as {
      endpoint?: string
      keys?: { auth?: string; p256dh?: string }
    }
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return null
    cachedSubscription = {
      endpoint: json.endpoint,
      keys: { auth: json.keys.auth, p256dh: json.keys.p256dh }
    }
    return cachedSubscription
  } catch {
    // Subscribe can be refused (blocked notifications, private mode), the
    // relay can be down: the reminders simply stay in-tab only.
    return null
  }
}

/**
 * Hand the relay every reminder to send, cancelling the previous ones
 * first (a re-saved trip re-books its whole reminder set).
 */
export async function syncTripReminderPushes(
  trip: PlannedTrip,
  bodies: (lead: number, sendAtMs: number) => string,
  now = Date.now()
): Promise<boolean> {
  if (!relayBase) return false
  const tag = reminderPushTag(trip.id)
  await cancelTripReminderPushes(trip.id)
  const times = reminderTimesMs(trip, now)
  if (!times.length) return true
  const subscription = await ensurePushSubscription()
  if (!subscription) return false
  const leads = trip.reminderLeads
  let scheduled = 0
  for (let i = 0; i < times.length; i++) {
    const lead = leads[i]
    try {
      const response = await fetch(`${relayBase}/api/push-schedule`, {
        body: JSON.stringify({
          body: bodies(lead, times[i]),
          endpoint: subscription.endpoint,
          keys: subscription.keys,
          send_at_ms: times[i],
          tag: `${tag}-${lead}`,
          title: trip.name
        }),
        headers: { 'Content-Type': 'application/json' },
        method: 'POST'
      })
      if (response.ok) scheduled++
    } catch {
      // One refused reminder costs that reminder, not the trip.
    }
  }
  return scheduled > 0
}

/** Withdraw every pending push of one trip (deleted or re-saved trip). */
export async function cancelTripReminderPushes(tripId: string): Promise<void> {
  if (!relayBase) return
  try {
    await fetch(`${relayBase}/api/push-cancel`, {
      body: JSON.stringify({ tag: `${reminderPushTag(tripId)}-` }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST'
    })
  } catch {
    // The relay is down: its pending sends lapse on their own (15 min
    // past their moment, the relay drops them undelivered).
  }
}
