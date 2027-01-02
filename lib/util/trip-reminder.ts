import { PlannedTrip } from './planned-trips'

/**
 * Trip reminders (cycle 30): a saved planned trip can carry several lead
 * times in minutes — the scheduler (components/form/trip-reminder-scheduler)
 * fires one browser notification per lead before the trip's saved departure
 * time, even with the webapp in the background (the tab or PWA must stay
 * alive; a killed app cannot be reached without a server-side push).
 *
 * The rider's case (2027-01-02): "2 h, 1 h et 10 min avant" — wake up early,
 * confirm the timing, then leave.
 *
 * Pure time math only: parsing the OTP query's `date`/`time` (local time,
 * the format the planning form writes), computing when each reminder is due
 * and clamping the leads. Nothing here touches storage, timers or the
 * Notification API — those stay testable-free and swappable.
 */

/** Default lead when the rider switches reminders on without picking: 5 min. */
export const DEFAULT_REMINDER_LEAD = 5

/** Anything above two hours is a planner, not a nudge. */
export const MAX_REMINDER_LEAD = 120

/** The most leads one trip carries — beyond three is noise, not planning. */
export const MAX_REMINDER_LEADS = 3

/**
 * Choices offered next to the toggle, in minutes. The hour-sized leads are
 * the rider's wake-up use case: a departure at 8:00 planned with a 1 h
 * lead rings at 7:00, early enough to get up for it.
 */
export const REMINDER_CHOICES_MINUTES = [3, 5, 10, 15, 30, 60, 120]

/**
 * The leads a trip carries: numbers 1..120, deduplicated, descending (the
 * earliest ringing first), at most MAX_REMINDER_LEADS. Accepts a single
 * number (the first release's shape) or a list; anything unreadable is
 * dropped, never a throw.
 */
export function cleanReminderLeads(raw: unknown): number[] {
  const values = Array.isArray(raw) ? raw : [raw]
  const out: number[] = []
  for (const entry of values) {
    const minutes = typeof entry === 'number' ? entry : Number(entry)
    if (!Number.isFinite(minutes) || minutes < 1) continue
    const clamped = Math.min(Math.floor(minutes), MAX_REMINDER_LEAD)
    if (!out.includes(clamped)) out.push(clamped)
  }
  return out.sort((a, b) => b - a).slice(0, MAX_REMINDER_LEADS)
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
 * When each of the trip's notifications must fire, or null when there is
 * nothing to schedule: no lead, an unreadable departure, or a lead whose
 * firing time is already past — a reminder for a departure five minutes ago
 * is noise.
 */
export function reminderTimesMs(trip: PlannedTrip, now = Date.now()): number[] {
  const departure = tripDepartureMs(trip.query, now)
  if (departure === null) return []
  const out: number[] = []
  for (const lead of trip.reminderLeads) {
    const at = departure - lead * 60 * 1000
    if (at > now) out.push(at)
  }
  return out
}

/**
 * The trips needing reminders, earliest firing first, one entry per lead
 * still ahead (a trip with leads 2 h and 10 min yields two entries).
 */
export function tripsWithReminder(
  trips: PlannedTrip[],
  now = Date.now()
): { at: number; lead: number; trip: PlannedTrip }[] {
  const out: { at: number; lead: number; trip: PlannedTrip }[] = []
  for (const trip of trips) {
    const departure = tripDepartureMs(trip.query, now)
    if (departure === null) continue
    for (const lead of trip.reminderLeads) {
      const at = departure - lead * 60 * 1000
      if (at > now) out.push({ at, lead, trip })
    }
  }
  return out.sort((a, b) => a.at - b.at)
}
