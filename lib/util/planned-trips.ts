import { getItem, storeItem } from './safe-storage'

import { cleanReminderLeads } from './trip-reminder'

/**
 * Planned trips (cycle 30): the rider plans a trip in advance — future
 * date/time, places, modes, preferences — names it, and brings it back with
 * one tap to re-plan it exactly as saved. A separate history records every
 * planning (a fresh search or a reprise of a saved trip) and keeps only the
 * last `retention days`, configurable from the panel (7 by default).
 *
 * Pure helpers plus the readers and writers of three storage keys. Nothing
 * else in the app touches them. The stored data is never trusted: parsing
 * drops anything malformed and never throws — a bad entry costs that entry,
 * not the list.
 */

/** localStorage keys, without safe-storage's "otp." prefix. */
export const PLANNED_TRIPS_KEY = 'plannedTrips'
export const PLANNED_TRIP_HISTORY_KEY = 'plannedTripHistory'
export const PLANNED_TRIP_RETENTION_KEY = 'plannedTripRetentionDays'

export const MAX_PLANNED_TRIPS = 20
export const MAX_HISTORY_ENTRIES = 100
export const MAX_NAME_CHARS = 40
export const MAX_ID_CHARS = 64

/**
 * Byte budget of the history list: localStorage is a scarce, shared pool
 * (a common quota is 5 MB for the whole origin) and each full planning
 * snapshot runs into kilobytes — the rider report of 2027-01-01 measured
 * the panel's storage taking "pas mal de place". Once the entries exceed
 * this budget the oldest ones drop until the list fits.
 */
export const MAX_HISTORY_BYTES = 250_000

/** How long the history keeps a planning, in days. */
export const DEFAULT_RETENTION_DAYS = 7
export const RETENTION_CHOICES_DAYS = [3, 7, 14, 30]

/**
 * A full planning query snapshot, the shape `formatRecentSearch` builds:
 * the trip options (from, to, date, time, departArrive, modeButtons,
 * modeSettings, ...) plus the `modes` the plan actually went out with.
 */
export interface PlannedTripQuery {
  [key: string]: unknown
}

export interface PlannedTrip {
  /** Stable across renames. */
  id: string
  /** What the rider called it: "Dentist Thursday". Unique, ignoring case. */
  name: string
  query: PlannedTripQuery
  /**
   * Reminder leads in minutes, descending (2 h, 1 h, 10 min — empty = no
   * reminder): the scheduler fires one notification per lead, that long
   * before the saved departure time. Cleaned by cleanReminderLeads
   * (util/trip-reminder), never trusted from storage.
   */
  reminderLeads: number[]
  /** Epoch ms of the save. */
  savedAt: number
}

export interface PlannedTripHistoryEntry {
  id: string
  query: PlannedTripQuery
  /** Epoch ms of the planning. */
  timestamp: number
}

export type PlannedTripError =
  | 'noName'
  | 'noQuery'
  | 'exists'
  | 'full'
  | 'missing'

export type PlannedTripWrite =
  | { ok: true; replaced: boolean; trip: PlannedTrip; trips: PlannedTrip[] }
  | { error: PlannedTripError; existing?: PlannedTrip; ok: false }

/** A name as it is stored: trimmed, inner runs of space collapsed, ≤40. */
export function cleanTripName(name: unknown): string {
  if (typeof name !== 'string') return ''
  return name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_CHARS).trim()
}

const sameName = (a: string, b: string) =>
  a.toLocaleLowerCase() === b.toLocaleLowerCase()

export function findTripByName(
  trips: PlannedTrip[],
  name: string
): PlannedTrip | undefined {
  const wanted = cleanTripName(name)
  if (!wanted) return undefined
  return trips.find((trip) => sameName(trip.name, wanted))
}

/** A query is worth saving when it has both endpoints. */
export function isPlannableQuery(query: unknown): boolean {
  const q = query as { from?: unknown; to?: unknown }
  return !!q && !!q.from && !!q.to
}

function parseId(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : ''
}

/** One stored trip, or null when it is not one. Never throws. */
function parsePlannedTrip(raw: any): PlannedTrip | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = parseId(raw.id)
  const name = cleanTripName(raw.name)
  if (!id || id.length > MAX_ID_CHARS || !name) return null
  if (!isPlannableQuery(raw.query)) return null
  const savedAt =
    typeof raw.savedAt === 'number' && Number.isFinite(raw.savedAt)
      ? raw.savedAt
      : 0
  return {
    id,
    name,
    query: raw.query,
    // The first release stored a single lead; it reads back as a one-entry
    // list, so a rider who saved a reminder yesterday keeps it today.
    reminderLeads: cleanReminderLeads(raw.reminderLeads ?? raw.reminderMinutes),
    savedAt
  }
}

/**
 * A list as it arrives (storage) → the trips the app will use: malformed
 * entries dropped, ids and names unique (first wins), at most
 * MAX_PLANNED_TRIPS. Anything that is not a list is []. Never throws.
 */
export function parsePlannedTrips(raw: unknown): PlannedTrip[] {
  try {
    if (!Array.isArray(raw)) return []
    const out: PlannedTrip[] = []
    for (const entry of raw) {
      if (out.length >= MAX_PLANNED_TRIPS) break
      let parsed: PlannedTrip | null = null
      try {
        parsed = parsePlannedTrip(entry)
      } catch {
        // One hostile entry costs that entry, not the list.
      }
      if (!parsed) continue
      if (
        out.some((t) => t.id === parsed!.id || sameName(t.name, parsed!.name))
      ) {
        continue
      }
      out.push(parsed)
    }
    return out
  } catch {
    return []
  }
}

/** The saved trips on this phone. Never throws. */
export function loadPlannedTrips(): PlannedTrip[] {
  try {
    return parsePlannedTrips(getItem(PLANNED_TRIPS_KEY, []))
  } catch {
    return []
  }
}

/** The ONE writer of `otp.plannedTrips`. A refused write is not fatal. */
export function persistPlannedTrips(trips: PlannedTrip[]): void {
  try {
    storeItem(PLANNED_TRIPS_KEY, trips)
  } catch {
    // Storage full or blocked: the caller still holds the list for this launch.
  }
}

export function newPlannedTripId(): string {
  return `trip-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 8)}`
}

/**
 * Save (or replace) the trip called `name` with `query`. A taken name needs
 * `replace`: the write comes back `exists` so the UI can ask first.
 */
export function savePlannedTrip(
  name: string,
  query: unknown,
  replace = false,
  reminderLeads: number[] = []
): PlannedTripWrite {
  const clean = cleanTripName(name)
  if (!clean) return { error: 'noName', ok: false }
  if (!isPlannableQuery(query)) return { error: 'noQuery', ok: false }
  const trips = loadPlannedTrips()
  const existing = findTripByName(trips, clean)
  if (existing && !replace) {
    return { error: 'exists', existing, ok: false }
  }
  let next: PlannedTrip[]
  if (existing) {
    next = trips.map((trip) =>
      trip.id === existing.id
        ? {
            ...trip,
            name: clean,
            query: query as PlannedTripQuery,
            reminderLeads: cleanReminderLeads(reminderLeads),
            savedAt: Date.now()
          }
        : trip
    )
  } else {
    if (trips.length >= MAX_PLANNED_TRIPS) {
      return { error: 'full', ok: false }
    }
    next = [
      ...trips,
      {
        id: newPlannedTripId(),
        name: clean,
        query: query as PlannedTripQuery,
        reminderLeads: cleanReminderLeads(reminderLeads),
        savedAt: Date.now()
      }
    ]
  }
  persistPlannedTrips(next)
  const trip = findTripByName(next, clean)!
  return { ok: true, replaced: !!existing, trip, trips: next }
}

/**
 * Set the reminder leads of the trip with this id (an empty list
 * disables). The saved query is untouched — the reminders ride along, they
 * do not re-plan.
 */
export function setTripReminderLeads(
  id: string,
  leads: number[]
): PlannedTrip[] {
  const next = loadPlannedTrips().map((trip) =>
    trip.id === id
      ? { ...trip, reminderLeads: cleanReminderLeads(leads) }
      : trip
  )
  persistPlannedTrips(next)
  return next
}

/**
 * Delete the trip with this id (a rename writes back the list itself).
 */
export function deletePlannedTrip(id: string): PlannedTrip[] {
  const next = loadPlannedTrips().filter((trip) => trip.id !== id)
  persistPlannedTrips(next)
  return next
}

/** How long the history keeps entries. Default 7 days. */
export function getHistoryRetentionDays(): number {
  const raw = getItem(PLANNED_TRIP_RETENTION_KEY, null)
  const days = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(days) || days < 1) return DEFAULT_RETENTION_DAYS
  return Math.min(Math.floor(days), 365)
}

export function setHistoryRetentionDays(days: number): void {
  // Anything below one day is not a retention the rider asked for: it
  // restores the default rather than storing a degenerate window.
  const clean =
    Number.isFinite(days) && days >= 1
      ? Math.min(Math.floor(days), 365)
      : DEFAULT_RETENTION_DAYS
  try {
    storeItem(PLANNED_TRIP_RETENTION_KEY, clean)
  } catch {
    // Best-effort setting; the default retention still applies.
  }
}

/** History entries younger than `days` (most recent first), capped in count
 * and in stored bytes: the oldest entries drop until the list fits the
 * byte budget (each full snapshot runs into kilobytes — see
 * MAX_HISTORY_BYTES). */
export function pruneHistoryEntries(
  entries: PlannedTripHistoryEntry[],
  retentionDays: number,
  now = Date.now()
): PlannedTripHistoryEntry[] {
  const cutoff = now - retentionDays * 24 * 60 * 60 * 1000
  const kept = entries
    .filter((entry) => entry.timestamp > cutoff)
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, MAX_HISTORY_ENTRIES)
  try {
    let size = JSON.stringify(kept).length
    while (size > MAX_HISTORY_BYTES && kept.length > 1) {
      // The last entry is the oldest after the descending sort.
      const [dropped] = kept.splice(kept.length - 1, 1)
      size -= JSON.stringify(dropped).length
    }
  } catch {
    // Unserializable entry: the count cap alone governs.
  }
  return kept
}

function parseHistoryEntry(raw: any): PlannedTripHistoryEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = parseId(raw.id)
  const timestamp =
    typeof raw.timestamp === 'number' && Number.isFinite(raw.timestamp)
      ? raw.timestamp
      : 0
  if (
    !id ||
    id.length > MAX_ID_CHARS ||
    !timestamp ||
    !isPlannableQuery(raw.query)
  ) {
    return null
  }
  return { id, query: raw.query, timestamp }
}

export function parseHistory(raw: unknown): PlannedTripHistoryEntry[] {
  try {
    if (!Array.isArray(raw)) return []
    const out: PlannedTripHistoryEntry[] = []
    for (const entry of raw) {
      let parsed: PlannedTripHistoryEntry | null = null
      try {
        parsed = parseHistoryEntry(entry)
      } catch {
        // One hostile entry costs that entry, not the list.
      }
      if (parsed) out.push(parsed)
    }
    return out
  } catch {
    return []
  }
}

/** The history on this phone, pruned by the configured retention. Never
 * throws. Entries recorded before the slimming are migrated in place on
 * the first read, so the storage shrinks without the rider doing
 * anything. */
export function loadPlannedTripHistory(): PlannedTripHistoryEntry[] {
  try {
    const pruned = pruneHistoryEntries(
      parseHistory(getItem(PLANNED_TRIP_HISTORY_KEY, [])).map((entry) => ({
        ...entry,
        query: slimHistoryQuery(entry.query)
      })),
      getHistoryRetentionDays()
    )
    persistPlannedTripHistory(pruned)
    return pruned
  } catch {
    return []
  }
}

/** The ONE writer of `otp.plannedTripHistory`. */
export function persistPlannedTripHistory(
  entries: PlannedTripHistoryEntry[]
): void {
  try {
    storeItem(PLANNED_TRIP_HISTORY_KEY, entries)
  } catch {
    // Storage full or blocked: the history keeps what it already holds.
  }
}

/**
 * The stored form of a history entry's query. `modes` never rides along:
 * the resume path derives it from `modeButtons`/`modeSettings` (see
 * planned-trips.tsx onResume), and it is the fattest object of the
 * snapshot — a day of re-plannings without it saves hundreds of
 * kilobytes of localStorage (rider report 2027-01-01: the panel's
 * storage "prend pas mal de place").
 */
export function slimHistoryQuery(query: unknown): PlannedTripQuery {
  const { modes: _modes, ...rest } = (query ?? {}) as {
    [key: string]: unknown
    modes?: unknown
  }
  return rest as PlannedTripQuery
}

/**
 * Record one planning — a fresh search or a reprise of a saved trip — as a
 * history entry, then prune by the configured retention. A reprise of the
 * same trip is the rider consulting their plan, not a second trip: an
 * entry with the same query inside the last 24 h is folded into the
 * previous one (its timestamp moves up) instead of piling a second
 * full snapshot onto the storage.
 */
export function recordPlannedTripInHistory(
  query: unknown
): PlannedTripHistoryEntry[] {
  if (!isPlannableQuery(query)) return loadPlannedTripHistory()
  const now = Date.now()
  const slim = slimHistoryQuery(query)
  const entries = parseHistory(getItem(PLANNED_TRIP_HISTORY_KEY, [])).map(
    (entry) => ({ ...entry, query: slimHistoryQuery(entry.query) })
  )
  const entry: PlannedTripHistoryEntry = {
    id: newPlannedTripId(),
    query: slim,
    timestamp: now
  }
  let next: PlannedTripHistoryEntry[]
  const sameDay = entries.findIndex(
    (e) =>
      now - e.timestamp < 24 * 60 * 60 * 1000 &&
      JSON.stringify(e.query) === JSON.stringify(slim)
  )
  if (sameDay >= 0) {
    next = entries.map((e, i) => (i === sameDay ? { ...e, timestamp: now } : e))
  } else {
    next = [...entries, entry]
  }
  const pruned = pruneHistoryEntries(next, getHistoryRetentionDays(), now)
  persistPlannedTripHistory(pruned)
  return pruned
}

/**
 * The snapshot of the rider's latest planning, kept for the panel's
 * "Save this trip" button so it saves exactly what was planned — modes
 * included — without rebuilding the query from the UI state.
 */
export const LAST_PLANNED_SEARCH_KEY = 'lastPlannedSearch'

export function storeLastPlannedSearch(query: unknown): void {
  if (!isPlannableQuery(query)) return
  try {
    storeItem(LAST_PLANNED_SEARCH_KEY, { query, timestamp: Date.now() })
  } catch {
    // Best-effort snapshot; the panel just disables its save button.
  }
}

export function loadLastPlannedSearch(): PlannedTripQuery | null {
  try {
    const raw = getItem(LAST_PLANNED_SEARCH_KEY, null) as {
      query?: unknown
    } | null
    return raw && isPlannableQuery(raw.query)
      ? (raw.query as PlannedTripQuery)
      : null
  } catch {
    return null
  }
}
