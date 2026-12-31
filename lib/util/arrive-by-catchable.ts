/**
 * Arrive-by for today: what the results list may still offer (backlog 79.1,
 * 75.40; cycle 40 answers Q2 = A, Q3 = A, Q5 = B).
 *
 * An arrive-by search asks OTP for everything arriving in the two hours (four,
 * widened) before the chosen time. Asked late in that window most of the
 * answer has already left: on 2026-12-15 at 11:37 the rider's arrive-by-12:30
 * list was headed by trips that left at 10:24 ("Why are you showing me trips
 * that already occurred when I choose arrive by??"). Nothing dropped them, and
 * choosing Arrive sorted the list by arrival time ascending, so the ones that
 * left longest ago were on top.
 *
 * Everything here is display-level: the merged rows the list shows are
 * filtered and re-ordered on a COPY. The merge itself is shared (a WeakMap
 * keyed on the itineraries array, 66.4) and is never mutated, and the
 * itineraries' indices — which Go Mode, the URL and Start Trip read (23.5) —
 * never change.
 */
import { format, utcToZonedTime, zonedTimeToUtc } from 'date-fns-tz'

import { firstTransitLegIsRealtime } from './viewer'
import {
  getFirstLegStartTime,
  getLastLegEndTime,
  legLocationsAreEqual
} from './itinerary'

/* eslint-disable @typescript-eslint/no-explicit-any */
type Itin = any
type StartTime = { itinerary: Itin; legs: any[]; realtime: boolean }

const MINUTE_MS = 60000

/** Creates a start time object for the given itinerary. */
export function makeStartTime(itinerary: Itin): StartTime {
  return {
    itinerary,
    legs: itinerary.legs,
    realtime: firstTransitLegIsRealtime(itinerary)
  }
}

/**
 * Whether two itineraries board and alight every transit leg at the same
 * stops. The route-signature merge folds runs of the same routes together even
 * when they put the rider on or off a stop apart (98th St vs 66th St on the
 * Orange Line), and each departure it collects becomes a "You leave ..." time
 * link that makes its run active. A time link must change the time only, so a
 * run that boards or alights elsewhere is kept off the links and is offered
 * in the row's "Other stops" list instead (backlog 28.4, 21.5).
 */
export function sameTransitStops(itinerary: Itin, other: Itin): boolean {
  const legs = (itinerary.legs || []).filter((leg: any) => leg.transitLeg)
  const otherLegs = (other.legs || []).filter((leg: any) => leg.transitLeg)
  return (
    legs.length === otherLegs.length &&
    legs.every(
      (leg: any, i: number) =>
        legLocationsAreEqual(leg.from, otherLegs[i].from) &&
        legLocationsAreEqual(leg.to, otherLegs[i].to)
    )
  )
}

/**
 * The time that represents a row, from its departures sorted ascending: the
 * earliest one OTP returned, never one the stop's timetable filled in ahead of
 * it (backlog 36.1). With past departures removed first this is the next one
 * leaving, which is what an arrive-by card leads with (75.40, Q5 = B).
 */
export function earliestNonFill<T extends { itinerary: Itin }>(
  sortedTimes: T[]
): T | undefined {
  return (
    sortedTimes.find((time) => !time.itinerary.timetableFill) || sortedTimes[0]
  )
}

/**
 * The minute from which a departure still counts as catchable, or null when
 * nothing is to be hidden.
 *
 * Set only for an arrive-by search dated today in the home time zone: a search
 * for another day has nothing in the past, and returning null there (rather
 * than a clock that ticks) keeps the results list's memo intact (66.2). The
 * value is floored to the minute so the list is re-filtered at most once a
 * minute, and a departure in the current minute is still offered.
 */
export function catchableFromMinute(
  query: { date?: string; departArrive?: string } | null | undefined,
  homeTimezone: string | undefined,
  nowMs: number
): number | null {
  if (!query || query.departArrive !== 'ARRIVE' || !query.date) return null
  if (query.date !== dateOf(nowMs, homeTimezone)) return null
  return floorToMinute(nowMs)
}

const floorToMinute = (ms: number): number =>
  Math.floor(ms / MINUTE_MS) * MINUTE_MS

/** The calendar date of an instant in the home time zone. */
function dateOf(ms: number, homeTimezone: string | undefined): string {
  return homeTimezone
    ? format(utcToZonedTime(ms, homeTimezone), 'yyyy-MM-dd', {
        timeZone: homeTimezone
      })
    : format(ms, 'yyyy-MM-dd')
}

/**
 * The minute before which a departure time on the opened card has already
 * left, for a leave-now or depart-at search for today (backlog 82.2); null
 * for arrive-by (above) and for another day.
 */
export function departedBeforeMinute(
  query: { date?: string; departArrive?: string } | null | undefined,
  homeTimezone: string | undefined,
  nowMs: number
): number | null {
  if (!query || query.departArrive === 'ARRIVE') return null
  if (query.date && query.date !== dateOf(nowMs, homeTimezone)) return null
  return floorToMinute(nowMs)
}

/** The arrive-by time of a search, as epoch ms in the home time zone. */
export function arriveByEpochMs(
  query: { date?: string; departArrive?: string; time?: string } | null,
  homeTimezone: string | undefined
): number | null {
  if (!query || query.departArrive !== 'ARRIVE') return null
  if (!query.date || !query.time) return null
  const ms = homeTimezone
    ? zonedTimeToUtc(`${query.date} ${query.time}`, homeTimezone).getTime()
    : new Date(`${query.date}T${query.time}`).getTime()
  return Number.isFinite(ms) ? ms : null
}

const startOf = (time: StartTime): number => getFirstLegStartTime(time.legs)

/**
 * Leg route alternates ("546 / 547") for a row's new lead, collected from the
 * row's catchable variants the way the merge collects them: same leg position,
 * same mode, another route. Recomputed because a departure that left may have
 * been the only run of an alternate route. Returns the lead's own legs when
 * there is nothing to change, and never mutates them (the lead is shared with
 * the merge).
 */
function legsWithAlternates(lead: Itin, variants: Itin[]): any[] {
  let changed = false
  const legs = (lead.legs || []).map((leg: any, index: number) => {
    let alternates: Record<string, any> | undefined
    variants.forEach((variant) => {
      if (variant === lead) return
      const other = variant.legs?.[index]
      if (
        other?.routeId &&
        leg?.routeId &&
        other.routeId !== leg.routeId &&
        other.mode === leg.mode
      ) {
        if (!alternates) alternates = {}
        alternates[other.routeId] = { ...other }
      }
    })
    if (!alternates && !leg?.alternateRoutes) return leg
    changed = true
    const { alternateRoutes, ...rest } = leg
    return alternates ? { ...rest, alternateRoutes: alternates } : rest
  })
  return changed ? legs : lead.legs
}

/**
 * One result row with its departures that have already left removed, or null
 * when nothing in it can still be caught. Returns the row itself, untouched,
 * when nothing in it has left.
 *
 * The row is re-led by its next catchable departure (the existing "earliest
 * non-fill" rule, Q5 = B) and gets new `allStartTimes` / `sameShapeVariants`
 * lists holding only catchable entries; the lead's departure times keep only
 * runs boarding and alighting where the lead does (28.4).
 */
export function catchableRow(row: Itin, nowMinute: number): Itin | null {
  const times: StartTime[] | undefined = row.allStartTimes
  const variants: Itin[] | undefined = row.sameShapeVariants
  if (!times?.length && !variants?.length) {
    return row.startTime >= nowMinute ? row : null
  }
  const keptTimes = (times || []).filter((time) => startOf(time) >= nowMinute)
  const keptVariants = (variants || []).filter(
    (variant) => variant.startTime >= nowMinute
  )
  if (
    row.startTime >= nowMinute &&
    keptTimes.length === (times?.length || 0) &&
    keptVariants.length === (variants?.length || 0)
  ) {
    return row
  }

  let lead: Itin
  let allStartTimes: StartTime[]
  if (keptTimes.length) {
    allStartTimes = [...keptTimes].sort((a, b) => startOf(a) - startOf(b))
    lead = earliestNonFill(allStartTimes)?.itinerary
  } else if (keptVariants.length) {
    // Every time at the row's own stops has left, but a run from another stop
    // of the same shape ("Other stops") has not: it leads, with the times of
    // its own stops.
    const sorted = [...keptVariants].sort((a, b) => a.startTime - b.startTime)
    lead = sorted.find((variant) => !variant.timetableFill) || sorted[0]
    allStartTimes = []
    sorted.forEach((variant) => {
      if (
        sameTransitStops(lead, variant) &&
        !allStartTimes.some((time) => startOf(time) === variant.startTime)
      ) {
        allStartTimes.push(makeStartTime(variant))
      }
    })
  } else {
    return null
  }

  const sameShapeVariants = variants
    ? [lead, ...keptVariants.filter((variant) => variant !== lead)]
    : undefined
  const legs = legsWithAlternates(lead, sameShapeVariants || [lead])
  return {
    ...lead,
    allStartTimes,
    legs,
    ...(sameShapeVariants ? { sameShapeVariants } : {})
  }
}

/** The rows the list may still show: rows with nothing catchable are gone. */
export function catchableRows(rows: Itin[], nowMinute: number): Itin[] {
  const out: Itin[] = []
  rows.forEach((row) => {
    const kept = catchableRow(row, nowMinute)
    if (kept) out.push(kept)
  })
  return out
}

/**
 * The selected (expanded) card's own departure and variant lists without the
 * ones that have left. The card itself always stays, and so does its own
 * entry in each list, so the card never loses track of which time it is.
 * `keepStart` also keeps the departure the card was opened on, so that it does
 * not drop out when another time is tapped (82.2).
 */
export function catchableCard(
  itinerary: Itin,
  nowMinute: number | null,
  keepStart?: number
): Itin {
  if (!itinerary || nowMinute == null) return itinerary
  const self = itinerary.index
  const times: StartTime[] | undefined = itinerary.allStartTimes
  const variants: Itin[] | undefined = itinerary.sameShapeVariants
  const keptTimes = times?.filter(
    (time) =>
      time.itinerary.index === self ||
      startOf(time) >= nowMinute ||
      startOf(time) === keepStart
  )
  const keptVariants = variants?.filter(
    (variant) =>
      variant.index === self ||
      variant.startTime >= nowMinute ||
      variant.startTime === keepStart
  )
  if (
    (keptTimes?.length || 0) === (times?.length || 0) &&
    (keptVariants?.length || 0) === (variants?.length || 0)
  ) {
    return itinerary
  }
  return {
    ...itinerary,
    allStartTimes: keptTimes,
    sameShapeVariants: keptVariants
  }
}

/** Every departure time a row holds, its own included. */
function rowTimes(row: Itin): { endTime: number; startTime: number }[] {
  const times: StartTime[] | undefined = row.allStartTimes
  if (times?.length) {
    return times.map((time) => ({
      endTime: getLastLegEndTime(time.legs),
      startTime: startOf(time)
    }))
  }
  return [{ endTime: row.endTime, startTime: row.startTime }]
}

/**
 * Whether every row of a non-empty answer has already left: the arrive-by
 * empty state (Q3 = A) shows instead of the list.
 */
export function everyTripHasLeft(rows: Itin[], nowMinute: number): boolean {
  return (
    rows.length > 0 &&
    rows.every(
      (row) =>
        rowTimes(row).every((time) => time.startTime < nowMinute) &&
        (row.sameShapeVariants || []).every(
          (variant: Itin) => variant.startTime < nowMinute
        )
    )
  )
}

/**
 * Arrive-by order (Q2 = A, "closest to your time on top"): rows by the LATEST
 * arrival among their departures, so with the default DESC the row that still
 * gets you there nearest your time leads. Sorting by the row's headline (its
 * next departure) would bury a frequent route's 12:25 arrival under a once-only
 * 12:15. Ties go to the row leaving sooner, whichever the direction. Sorts a
 * copy; the input is not touched.
 */
export function sortArriveByRows(
  rows: Itin[],
  direction: 'ASC' | 'DESC' | string | undefined
): Itin[] {
  const dirFactor = direction === 'ASC' ? 1 : -1
  const keyed = rows.map((row) => {
    const times = rowTimes(row)
    return {
      latestArrival: Math.max(...times.map((time) => time.endTime)),
      nextDeparture: Math.min(...times.map((time) => time.startTime)),
      row
    }
  })
  keyed.sort(
    (a, b) =>
      dirFactor * (a.latestArrival - b.latestArrival) ||
      a.nextDeparture - b.nextDeparture
  )
  return keyed.map((entry) => entry.row)
}
