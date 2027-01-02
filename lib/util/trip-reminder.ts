import { PlannedTrip } from './planned-trips'

/**
 * Trip reminders (cycle 30): a saved planned trip can carry a lead time in
 * minutes — the scheduler (components/form/trip-reminder-scheduler) fires a
 * browser notification that many minutes before the trip's saved departure
 * time, even with the webapp in the background (the tab or PWA must stay
 * alive; a killed app cannot be reached without a server-side push).
 *
 * Pure time math only: parsing the OTP query's `date`/`time` (local time,
 * the format the planning form writes), computing when a reminder is due
 * and clamping the lead the rider typed. Nothing here touches storage,
 * timers or the Notification API — those stay testable-free and swappable.
 */

/** Default lead: notify 5 minutes before the saved departure time. */
export const DEFAULT_REMINDER_MINUTES = 5

/** 0 means "no reminder"; anything above two hours is a planner, not a nudge. */
export const MAX_REMINDER_MINUTES = 120

/**
 * Choices offered next to the toggle, in minutes. The hour-sized leads are
 * the rider's wake-up use case (2027-01-02): a departure at 8:00 planned
 * with a 1 h lead rings at 7:00, early enough to get up for it.
 */
export const REMINDER_CHOICES_MINUTES = [3, 5, 10, 15, 30, 60, 120]

/**
 * The stored lead: a number 1..120 when the rider asked for a reminder,
 * 0 when they did not. Anything unreadable is 0 — never a throw, never a
 * degenerate "remind me in 0 minutes" loop.
 */
export function cleanReminderMinutes(raw: unknown): number {
  const minutes = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(minutes) || minutes < 1) return 0
  return Math.min(Math.floor(minutes), MAX_REMINDER_MINUTES)
}

/**
 * The departure moment of a saved query, in epoch ms, interpreted in the
 * browser's local timezone — the planning form's `date` (YYYY-MM-DD) and
 * `time` (HH:mm) are local by construction. Invalid, absent or absurd
 * values return null; a time without a date is not a moment anyone can be
 * reminded of.
 */
export function tripDepartureMs(
  query: { date?: unknown; time?: unknown },
  now = Date.now()
): number | null {
  if (!query || typeof query !== 'object') return null
  const date = typeof query.date === 'string' ? query.date.trim() : ''
  const time = typeof query.time === 'string' ? query.time.trim() : ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{1,2}:\d{2}/.test(time)) {
    return null
  }
  const parsed = new Date(
    `${date}T${time.length === 4 ? time : time.slice(0, 5)}`
  )
  const ms = parsed.getTime()
  if (!Number.isFinite(ms)) return null
  // A date outside a sane window around "now" (10 years) is a parse artifact
  // (or a joke): firing a notification for it is worse than firing none.
  if (Math.abs(ms - now) > 10 * 365 * 24 * 60 * 60 * 1000) return null
  return ms
}

/**
 * When the notification for `trip` must fire, or null when there is nothing
 * to schedule: no lead (0), an unreadable departure, or a departure already
 * past its lead time — a reminder for a departure five minutes ago is noise.
 */
export function reminderTimeMs(
  trip: PlannedTrip,
  now = Date.now()
): number | null {
  const lead = cleanReminderMinutes(trip.reminderMinutes)
  if (!lead) return null
  const departure = tripDepartureMs(trip.query, now)
  if (departure === null) return null
  const at = departure - lead * 60 * 1000
  return at > now ? at : null
}

/**
 * The trips needing a reminder, earliest first, with their firing time.
 */
export function tripsWithReminder(
  trips: PlannedTrip[],
  now = Date.now()
): { at: number; trip: PlannedTrip }[] {
  const out: { at: number; trip: PlannedTrip }[] = []
  for (const trip of trips) {
    const at = reminderTimeMs(trip, now)
    if (at !== null) out.push({ at, trip })
  }
  return out.sort((a, b) => a.at - b.at)
}
