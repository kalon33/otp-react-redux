import { useEffect, useRef } from 'react'
import { useIntl } from 'react-intl'

import { loadPlannedTrips } from '../../util/planned-trips'
import { tripsWithReminder } from '../../util/trip-reminder'

/**
 * The trip-reminder scheduler: a headless component (renders null) that
 * re-scans the saved trips every 30 seconds and arms one setTimeout per
 * upcoming reminder, firing a browser notification — through the service
 * worker when the app has one (notifications outlive a backgrounded tab
 * better), else a plain Notification.
 *
 * Honest limits, by design: notifications fire while the webapp's tab or
 * PWA is alive, foreground or background — timers and the page are paused
 * by the OS only when the app is killed, and a killed app cannot be woken
 * without a server-side push infrastructure (not in scope here). A
 * reminder whose firing time is already past when scanned is dropped
 * (tripsWithReminder filters it): the departure moment is gone.
 *
 * Re-scanning on an interval (rather than only at save time) keeps the
 * schedule correct across midnight, storage edits from another tab and
 * trips whose reminder was armed then deleted.
 */
const RESCAN_MS = 30_000

function showNotification(
  registration: ServiceWorkerRegistration | null,
  title: string,
  options: NotificationOptions
): Notification | undefined {
  if (registration) {
    registration.showNotification(title, options)
    return undefined
  }
  return new Notification(title, options)
}

function TripReminderScheduler(): null {
  const intl = useIntl()
  // The fired-timers guard: a reminder fires once even across re-scans.
  const fired = useRef<Set<string>>(new Set())

  useEffect(() => {
    let timers: number[] = []

    const arm = () => {
      timers.forEach((t) => clearTimeout(t))
      timers = []
      // The permission ask happens in the save form; the scheduler only
      // acts on an already-granted permission.
      if (typeof Notification === 'undefined') return
      if (Notification.permission !== 'granted') return
      const now = Date.now()
      for (const { at, lead, trip } of tripsWithReminder(
        loadPlannedTrips(),
        now
      )) {
        // One firing per (trip, lead): a trip with 2 h, 1 h and 10 min
        // leads rings three times, each lead exactly once.
        const firedKey = `${trip.id}:${lead}`
        if (fired.current.has(firedKey)) continue
        const delay = Math.max(0, at - now)
        // Cap the armed delay: a timer armed for hours out is re-armed by
        // the next rescan anyway; capping keeps a tab wake-up cheap.
        if (delay > RESCAN_MS) continue
        fired.current.add(firedKey)
        const timer = window.setTimeout(() => {
          const fire = async () => {
            let registration: ServiceWorkerRegistration | null = null
            try {
              registration =
                (await navigator.serviceWorker?.getRegistration?.()) ?? null
            } catch {
              // No service worker, or the lookup failed: a plain
              // Notification still works while the page is alive.
            }
            showNotification(registration, trip.name, {
              body: intl.formatMessage(
                { id: 'components.PlannedTrips.reminderBody' },
                {
                  minutes: lead,
                  name: trip.name,
                  time: new Date(at)
                }
              ),
              lang: intl.locale,
              tag: `otp-trip-reminder-${trip.id}-${lead}`
            })
          }
          fire()
        }, delay)
        timers.push(timer)
      }
    }

    arm()
    const scan = window.setInterval(arm, RESCAN_MS)
    return () => {
      window.clearInterval(scan)
      timers.forEach((t) => clearTimeout(t))
    }
  }, [intl])

  return null
}

export default TripReminderScheduler
