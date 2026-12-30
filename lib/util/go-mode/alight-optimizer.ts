import type { Itinerary } from '@opentripplanner/types'

import {
  demoteTokenTransitHops,
  demoteTokenTransitHopsBy,
  transitRouteSignature
} from '../itinerary'

import { calculateDistance } from './position-matching'
import {
  decodeTripShape,
  metersPastOnShape,
  projectForwardOnShape,
  SHAPE_NEAR_M,
  stopPositionsOnShape
} from './geometry'
import { getLegRouteId } from './departure-anchor'
import { legTripId } from './leg-merge'

// --- Types ---

export interface TripStop {
  code?: string
  id: string // gtfsId
  lat: number
  lon: number
  name: string
}

export interface TripStopTime {
  arrivalDelay?: number
  realtimeArrival?: number // GTFS seconds-after-midnight (live, GPS-fed)
  realtimeState?: string
  scheduledArrival?: number
  scheduledDeparture: number // GTFS seconds-after-midnight
  serviceDay?: number // epoch seconds at the service day's start
  stop: TripStop
}

/**
 * OTP realtimeState values where the time reflects live (GPS-derived) vehicle
 * data rather than the static schedule.
 */
export const LIVE_REALTIME_STATES = new Set(['UPDATED', 'ADDED', 'MODIFIED'])

/** Whether a trip stop time carries a usable live arrival prediction. */
export function hasLiveArrival(st: TripStopTime): boolean {
  return (
    !!st.realtimeState &&
    LIVE_REALTIME_STATES.has(st.realtimeState) &&
    st.realtimeArrival != null &&
    st.serviceDay != null
  )
}

/**
 * Where a stop sits in this trip's own stop list: exact id first, then the
 * stop NAME. Shared stations exist under several GTFS feeds (e.g. Burnsville
 * Transit Station is both 1:xxxx and MVTA's 2:31929), and a plan leg may
 * reference the twin feed's id — an exact-id-only match then never finds it.
 * Returns -1 when neither resolves.
 *
 * liveStopArrival and buildOnboardItinerary's alight resolution share this.
 * They used to differ, which was a real defect: liveStopArrival would resolve
 * a twin-feed stop by name and hand back a valid arrival epoch for a stopId
 * the builder's id-only findIndex never matched — so the builder fell through
 * to `boardIdx + 1` and silently collapsed the whole ride to one stop pair.
 */
export function findStopTimeIndex(
  stopTimes: TripStopTime[],
  stopGtfsId: string | null | undefined,
  stopName?: string | null
): number {
  if (!stopGtfsId && !stopName) return -1
  const byId = stopGtfsId
    ? stopTimes.findIndex((s) => s.stop?.id === stopGtfsId)
    : -1
  if (byId >= 0) return byId
  return stopName ? stopTimes.findIndex((s) => s.stop?.name === stopName) : -1
}

/**
 * Where a BUILT onboard itinerary actually puts the rider back on the pavement:
 * the end of its leg on the boarded trip.
 *
 * An alight option's `stopId`/`stopName` are the PLANNING ANCHOR — the stop its
 * onward plan was fetched from — and that is not always where the ride ends.
 * OTP's onward plan legitimately opens with the boarded trip CONTINUING (the
 * `otherThanPreferredRoutesPenalty` bias at the fetch makes it common), and
 * `mergeAdjacentSameTripLegs` then folds that leg into the synthesized bus leg,
 * correctly, into one continuous ride running on to ITS alight stop. The anchor
 * is then a stop the rider rides straight past.
 *
 * Returns null when the itinerary carries no leg on that trip, and when the
 * boarded trip id is unknown — callers keep the anchor in both cases.
 */
export function builtAlightStop(
  itinerary: Itinerary | null | undefined,
  boardedTripId: string | null | undefined
): { stopId: string; stopName: string } | null {
  if (!boardedTripId) return null
  const leg: any = (itinerary?.legs || []).find(
    (l: any) => l.transitLeg && legTripId(l) === boardedTripId
  )
  const to = leg?.to
  const stopId = to?.stop?.gtfsId || to?.stop?.id || to?.stopId
  if (!stopId || !to?.name) return null
  return { stopId, stopName: to.name }
}

/**
 * The absolute epoch (ms) a trip reaches a given stop, preferring OTP's live
 * (GPS-fed) realtimeArrival and falling back to the schedule. Returns null when
 * the stop isn't in this trip's stop times or has no usable time. Used to keep
 * the trip-overview transit rows current mid-ride.
 */
/**
 * Where the bus actually is right now, for projecting the rest of its run.
 *
 * Supplied ONLY for the trip the rider is verifiably aboard. For a leg they
 * have not boarded yet, "now" says nothing about where that bus is, and the
 * absolute timetable is the honest answer.
 */
export interface TripAnchor {
  nextStopId?: string | null
  nowMs: number
  userPos: LatLon | null
}

export function liveStopArrival(
  stopTimes: TripStopTime[],
  stopGtfsId: string | null | undefined,
  stopName?: string | null,
  anchor?: TripAnchor | null
): { epoch: number; projected?: boolean; realtime: boolean } | null {
  if (!stopGtfsId && !stopName) return null
  const idx = findStopTimeIndex(stopTimes, stopGtfsId, stopName)
  const st = idx >= 0 ? stopTimes[idx] : undefined
  // serviceDay <= 0 means the stop times carry no service-date context (OTP's
  // dateless trip.stoptimes returns -1) — an absolute epoch would be garbage.
  if (!st || st.serviceDay == null || st.serviceDay <= 0) return null
  if (hasLiveArrival(st)) {
    return {
      epoch:
        ((st.serviceDay as number) + (st.realtimeArrival as number)) * 1000,
      realtime: true
    }
  }
  if (st.scheduledArrival == null) return null

  // No realtime for this stop. The absolute timetable epoch is the WRONG answer
  // for a bus already running late: it is a moment that has passed, so
  // mergeLiveTimePoint clamps it to nowMs and it then tracks the clock instead
  // of predicting anything. getDownstreamStops has always projected instead —
  // now + the scheduled running time still ahead — and this is the same basis,
  // so the trip sheet and the alight optimizer stop disagreeing about one stop.
  //
  // Only forwards. A stop BEHIND the anchor is history: the bus really did pass
  // it in the past, and projecting would invent a future for something already
  // done.
  if (anchor) {
    const anchorIdx = findAnchorIndex(
      stopTimes,
      anchor.nextStopId,
      anchor.userPos
    )
    const anchorDeparture = stopTimes[anchorIdx]?.scheduledDeparture
    if (anchorDeparture != null && idx >= anchorIdx) {
      return {
        epoch: anchor.nowMs + (st.scheduledArrival - anchorDeparture) * 1000,
        projected: true,
        realtime: false
      }
    }
  }

  return {
    epoch: (st.serviceDay + st.scheduledArrival) * 1000,
    realtime: false
  }
}

/** A board/alight epoch with its provenance. Mirrors live-itinerary's TimePoint. */
export interface LiveTimePoint {
  epoch: number
  /** The epoch is a clamp floor ("no earlier than this"), not an estimate. */
  isFloor?: boolean
  projected?: boolean
  realtime: boolean
}

/**
 * Merge one board/alight time against its previous value so the display never
 * regresses. As a vehicle nears (or passes) a stop, OTP commonly stops
 * publishing a live prediction for it and liveStopArrival falls back to the
 * SCHEDULE — on 7/12 the alight time jumped backwards from a live 14:07:27 to
 * a scheduled 14:01:00 (already in the past) and froze there, styled live.
 * Rules: live data always wins (predictions may legitimately move earlier);
 * without live data the best-known epoch is KEPT AS IT IS and flagged
 * `isFloor` once it falls behind `now`.
 *
 * Kept as it is, not raised — changed 2026-09-22, backlog 17.19. Until then
 * this returned `Math.max(kept.epoch, nowMs)`, which re-valued the epoch to
 * the current millisecond on every 20 s refresh poll: measured on the 09-15
 * ride (session `mu346i5y-ng2uqc`), 35 SET_LIVE_LEG_TIMES dispatches between
 * 15:37:39.122 and 15:49:00 carried a board epoch equal to `now` (15:37:59.128,
 * 15:38:20.107, …), and a 725-second reconstruction of that cadence produces
 * 123 of them. The raise existed so a DISPLAYED time never walks backwards —
 * but since 17.6 nothing displays a floored value at all: `legBoard` refuses to
 * publish one, buildLiveItinerary keeps the plan's own time, and the pacing
 * card and the pushes read `boardRealtime`. So the raise bought nothing and
 * cost a fabricated number that read as a bus perpetually about to leave.
 *
 * The flag is derived from `nowMs` on every call rather than latched, which is
 * what makes "is this stale?" answerable without anybody having to remember.
 */
export function mergeLiveTimePoint(
  prev: LiveTimePoint | null,
  next: LiveTimePoint | null,
  nowMs: number
): LiveTimePoint | null {
  if (next?.realtime) return next
  // A fresh projection is anchored to where the bus is NOW, so it supersedes a
  // stale one rather than being held back by "never walk backwards" — that rule
  // exists to stop a schedule fallback dragging a live time into the past, not
  // to freeze an estimate that is being recomputed every poll.
  if (next?.projected) return next
  const kept = prev ?? next
  if (!kept) return null
  return {
    epoch: kept.epoch,
    // The value has gone by: it is a bound ("no earlier than this"), not a
    // prediction. Said out loud so a wait is never computed from it (backlog
    // 17.6). Sticky once set — a schedule that was stale a minute ago did not
    // become evidence by being re-read.
    isFloor: kept.epoch < nowMs || !!kept.isFloor,
    projected: kept.projected,
    realtime: false
  }
}

/**
 * How stale a non-live epoch must be before it stops being an estimate.
 *
 * The test runs on the 1 Hz position tick. Until 2026-09-04 it raised a stale
 * epoch to `nowMs` exactly — a new value every single second, and a
 * SET_LIVE_LEG_TIMES dispatch behind each one (measured on the kerb ride,
 * session mtn4ui3s-xfjx8m: 11:17:30 -> 11:22:42, boardEpoch equal to the
 * current second on all 312 consecutive ticks). Nothing displays seconds: the
 * trip sheet, the pacing card and the alight banner all round to the minute,
 * so a value still inside the displayed minute is not yet stale and nothing
 * needs saying about it.
 */
export const LIVE_TIME_STALE_GRANULARITY_MS = 60000

/**
 * Mark every non-live epoch that has fallen behind the displayed minute as a
 * FLOOR — a bound, not a prediction (backlog 17.6). Returns the updated record,
 * or null when nothing changed, so callers can skip the dispatch.
 *
 * It marks; it no longer moves. Renamed from `clampNonLiveLegTimes` on
 * 2026-09-22 (backlog 17.19), because the clamp it was named for is gone.
 *
 * WHAT WENT WRONG, measured on the 09-15 ride (session `mu346i5y-ng2uqc`,
 * leg 0, straight from the day file). The 2026-09-04 design was "bridge the
 * poll gap ONCE; marking the record (`boardClamped`) stops the walk". In
 * practice the next 20-second refresh poll rebuilt the entry from scratch and
 * the flag went with it, so the latch was set and undone ELEVEN times in twelve
 * minutes — 15:38:00, 15:39:00 … 15:49:00, each with `boardClamped: true` and
 * each gone 20 s later — while ~30 further dispatches carried a board epoch
 * equal to the current millisecond with no flag at all. The 312-tick behaviour
 * the 09-04 fix was meant to end was still happening, at 20-second granularity
 * instead of one-second. A 725-second reconstruction of that cadence measured
 * 12 re-latches and 123 now-valued epochs before this change, 0 and 0 after.
 *
 * A latch is the wrong shape for this. `boardIsFloor` is DERIVED — "is this
 * epoch behind the displayed minute?" is a question the clock answers on every
 * call, so there is nothing to remember, nothing to rebuild away, and no
 * second field that can disagree with the first. `boardClamped` is deleted
 * rather than fixed: with no epoch being walked forward there is no walk to
 * stop, and a departed run is classifyMissedBus's story to tell.
 *
 * Nothing downstream changes shape. `boardIsFloor`/`alightIsFloor` mean exactly
 * what they meant after 17.6 — `legBoard` still refuses to publish a floored
 * epoch, buildLiveItinerary still keeps the plan's own time, and the pushes
 * still read `boardRealtime`. What is gone is the fabricated number underneath
 * the flag.
 */
export function markStaleLegTimes<
  T extends {
    alightEpoch: number | null
    alightIsFloor?: boolean
    alightRealtime?: boolean
    boardEpoch: number | null
    boardIsFloor?: boolean
    boardRealtime?: boolean
    realtime: boolean
  }
>(
  times: Record<number, T> | null | undefined,
  nowMs: number
): Record<number, T> | null {
  if (!times) return null
  const floorMs =
    Math.floor(nowMs / LIVE_TIME_STALE_GRANULARITY_MS) *
    LIVE_TIME_STALE_GRANULARITY_MS
  let changed = false
  const out: Record<number, T> = {}
  for (const key of Object.keys(times)) {
    const idx = Number(key)
    const t = times[idx]
    let next = t
    if (
      !(t.alightRealtime ?? t.realtime) &&
      !t.alightIsFloor &&
      t.alightEpoch != null &&
      t.alightEpoch < floorMs
    ) {
      next = { ...next, alightIsFloor: true }
    }
    if (
      !(t.boardRealtime ?? t.realtime) &&
      !t.boardIsFloor &&
      t.boardEpoch != null &&
      t.boardEpoch < floorMs
    ) {
      next = { ...next, boardIsFloor: true }
    }
    // No inversion repair here any more. The leg could only arrive before it
    // departed because the board end was being raised past a still-past alight
    // (the 2026-09-01 Orange Line trip-ender: a live alight dragged up to `now`
    // once a second, `timeRemaining` printing exactly 400.0 s on every tick).
    // Neither end moves now, so the two stay wherever the feed and the plan put
    // them, which is the only honest place for them to be.
    if (next !== t) {
      changed = true
      out[idx] = next
    } else {
      out[idx] = t
    }
  }
  return changed ? out : null
}

/**
 * Choose which service-date instance of a trip the rider is actually on.
 * A trip id names a run on EVERY day it operates; findTrip fetches both
 * today's and yesterday's instances (an after-midnight ride belongs to
 * yesterday's service day). Preference: an instance with live (GPS-fed)
 * realtime beats schedule-only; ties break on whose scheduled time window
 * is closest to `nowMs`. Instances without service-date context
 * (serviceDay <= 0) are unusable and dropped.
 */
export function pickTripServiceInstance(
  instances: Array<TripStopTime[] | null | undefined>,
  nowMs: number
): TripStopTime[] {
  const usable = instances
    .map((sts) => sts || [])
    .filter(
      (sts) => sts.length > 0 && sts.every((st) => (st.serviceDay ?? 0) > 0)
    )
  if (usable.length <= 1) return usable[0] || []

  const score = (sts: TripStopTime[]) => {
    const live = sts.some((st) => hasLiveArrival(st))
    const firstSt = sts[0]
    const lastSt = sts[sts.length - 1]
    const first =
      ((firstSt.serviceDay as number) +
        (firstSt.scheduledDeparture ?? firstSt.scheduledArrival ?? 0)) *
      1000
    const last =
      ((lastSt.serviceDay as number) +
        (lastSt.scheduledArrival ?? lastSt.scheduledDeparture ?? 0)) *
      1000
    const dist = nowMs < first ? first - nowMs : nowMs > last ? nowMs - last : 0
    return { dist, live }
  }
  return usable
    .map((sts) => ({ s: score(sts), sts }))
    .sort((a, b) =>
      a.s.live !== b.s.live ? (a.s.live ? -1 : 1) : a.s.dist - b.s.dist
    )[0].sts
}

/** Shape of a findTrip() response (lib/actions/apiV2.js findTrip). */
export interface TripSchedule {
  geometry?: { length: number; points: string }
  id: string
  route?: any
  stopTimes: TripStopTime[]
  tripHeadsign?: string
}

export interface DownstreamStop {
  /**
   * busArrivalEpoch is a FLOOR — "no earlier than this" — rather than an
   * estimate of when the bus gets here.
   *
   * The schedule chain below is seeded at `nowMs`, and the ANCHOR stop's own
   * projection lands exactly there, because the anchor is the bus's next stop
   * and its offset from itself is zero. "The bus is at its next stop right
   * now" is a bound, not a prediction: it is still travelling to it. Measured
   * 2026-09-15 (backlog 17.6) at two moments on the same ride: the 15:46:02
   * candidate for I-35W & 66th St carried busArrivalEpoch = now for a stop the
   * bus did not reach until ~15:49:45 (3m43s early), and the 15:47:42 option
   * set in `orange-alight-rank-0915-1534.json` carries
   * `busArrivalEpoch: 1789505250813` — 15:47:30.813, `realtime: false`, the
   * millisecond the trip was read — for the same stop, 2m14s early. Both
   * reached scoreAlightOption directly.
   *
   * A stop floored onto a previous stop that was itself a floor inherits the
   * flag; a stop floored onto a LIVE neighbour does not, because there the
   * floor is the inversion guard doing its job against real data.
   */
  arrivalIsFloor: boolean
  /** Absolute epoch (ms) the bus is expected to reach this stop. */
  busArrivalEpoch: number
  /** Straight-line meters from this stop to the rider's destination. */
  distanceToDest: number
  /** True when busArrivalEpoch came from live (GPS-fed) realtime data. */
  realtime: boolean
  scheduledDeparture: number
  stop: TripStop
  /** Index of this stop within trip.stopTimes. */
  stopIndexInTrip: number
}

interface LatLon {
  /** The fix's reported accuracy, metres, when it came from a GPS fix. */
  accuracy?: number | null
  lat: number
  lon: number
}

/**
 * findAnchorIndex's answer when NOTHING said where the bus is — no usable
 * nextStopId and no position fix.
 */
export const ANCHOR_UNKNOWN = -1

/**
 * A rider this far past a stop along the run, or less, is still AT it — a bus
 * dwelling at its stop, a fix a few metres long — and it stays the anchor.
 * Past it by more, the bus has left it and the anchor is the stop after
 * (75.8). The onboard Confirm's "first stop still ahead" allows the same 30 m
 * (geometry.ts firstStopAheadOnShape, 64.1).
 */
export const ANCHOR_PAST_STOP_M = 30

/**
 * Has the rider gone PAST `stopTimes[idx]` along the run (75.8)? Measured on
 * the trip's own shape when it has one; otherwise on the straight lines
 * between the stop and its neighbours in stop order — past it toward the next
 * stop, and not still short of it coming from the previous one, so a sharp
 * turn at the stop cannot pass for having left it.
 */
function isPastStop(
  stopTimes: TripStopTime[],
  idx: number,
  userPos: LatLon,
  shape: Array<[number, number]> | null
): boolean {
  const onShape = metersPastOnShape(shape, {
    anchorIndex: Math.max(0, idx - 1),
    point: [userPos.lat, userPos.lon],
    stopIndex: idx,
    stops: stopTimes.map((st) => st.stop ?? null)
  })
  if (onShape != null) return onShape > ANCHOR_PAST_STOP_M

  const here = stopTimes[idx]?.stop
  const next = stopTimes[idx + 1]?.stop
  const prev = idx > 0 ? stopTimes[idx - 1]?.stop : null
  if (here?.lat == null || here?.lon == null) return false
  if (next?.lat == null || next?.lon == null) return false
  // Local equirectangular metres around the stop: ample at stop spacing.
  const cosLat = Math.cos((here.lat * Math.PI) / 180)
  const xy = (p: LatLon): [number, number] => [
    (p.lon - here.lon) * cosLat * 111_320,
    (p.lat - here.lat) * 111_320
  ]
  // Metres `p` lies along the line a→b, measured from a (negative: before a).
  const along = (a: LatLon, b: LatLon, p: LatLon): number | null => {
    const [ax, ay] = xy(a)
    const [bx, by] = xy(b)
    const [px, py] = xy(p)
    const len = Math.hypot(bx - ax, by - ay)
    if (!(len > 0)) return null
    return ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / len
  }
  const pastTowardNext = along(here, next, userPos)
  if (pastTowardNext == null || pastTowardNext <= ANCHOR_PAST_STOP_M) {
    return false
  }
  if (prev?.lat == null || prev?.lon == null) return true
  // `here` is the frame's origin, so this is the length prev→here.
  const approachLen = Math.hypot(...xy(prev))
  const approach = along(prev, here, userPos)
  return approach == null || approach - approachLen > -ANCHOR_PAST_STOP_M
}

/**
 * A fix this coarse, or coarser, never overrules the feed's next stop (77.1):
 * it cannot say which side of a stop the rider is on.
 */
export const ANCHOR_FIX_ACCURACY_MAX_M = 50

/** Is `userPos` good enough to place the rider against a stop? */
function fixIsSharp(userPos: LatLon | null | undefined): userPos is LatLon {
  if (!userPos) return false
  if (!Number.isFinite(userPos.lat) || !Number.isFinite(userPos.lon)) {
    return false
  }
  // Unknown accuracy is taken at its word (a test's bare point, a sim);
  // a non-finite one (an old fix, anchorFixOf) is no evidence at all.
  const acc = userPos.accuracy
  return (
    acc == null || (Number.isFinite(acc) && acc <= ANCHOR_FIX_ACCURACY_MAX_M)
  )
}

/**
 * The stop the bus is heading to, by the RIDER's fix, when the feed's
 * `nextStopId` names one the rider is already past (77.1) — else `feedIdx`.
 *
 * 2026-12-09 12:13:39 (session `mxgfreod-33mc2s`): the 546's last feed frame
 * was 52 s old and still named 98th St W & James Circle as its next stop. The
 * rider, on the bus, stood at 98th & Humboldt — 228 m PAST it, on a 4 m fix.
 * Trusting the frame put James Circle at the top of the get-off list, and the
 * trip the rider started from it opened its 546 leg at 100 %.
 *
 * The feed loses only to a fix that says so plainly: sharp (accuracy within
 * ANCHOR_FIX_ACCURACY_MAX_M), on the run's own shape (within SHAPE_NEAR_M, or
 * its own accuracy if wider), and past the feed's stop by more than
 * ANCHOR_PAST_STOP_M and by more than its own accuracy. The answer is then the
 * first stop the rider is not more than ANCHOR_PAST_STOP_M past — the same
 * "at a stop" allowance as 75.8 and the Confirm's re-check (64.1). A rider
 * still SHORT of the feed's stop is never moved: the bus is approaching it,
 * and that is what the feed is for (22.1's rider was 2.6 km short of it).
 * No shape, no fix, or past the end of the run: the feed stands.
 */
export function riderAnchorIndex(
  stopTimes: TripStopTime[],
  feedIdx: number,
  userPos: LatLon | null | undefined,
  shape: Array<[number, number]> | null | undefined
): number {
  return (
    placeRiderPastFeedStop(stopTimes, feedIdx, userPos, shape)?.ahead ?? feedIdx
  )
}

/**
 * riderAnchorIndex's measurement: null when the feed's stop stands, else the
 * first stop the rider is not more than ANCHOR_PAST_STOP_M past (`ahead`) and
 * the last stop they have reached, counting one up to ANCHOR_PAST_STOP_M
 * ahead of them as reached (`reached`, never before the feed's stop).
 */
function placeRiderPastFeedStop(
  stopTimes: TripStopTime[],
  feedIdx: number,
  userPos: LatLon | null | undefined,
  shape: Array<[number, number]> | null | undefined
): { ahead: number; reached: number } | null {
  if (feedIdx < 0 || feedIdx >= stopTimes.length) return null
  if (!shape?.length || !fixIsSharp(userPos)) return null
  const positions = stopPositionsOnShape(
    shape,
    stopTimes.map((st) => st.stop ?? null)
  )
  const feedPos = positions[feedIdx]
  if (!feedPos) return null
  // Searched forward of the stop BEFORE the feed's, so a rider still between
  // the two is found there (negative "past") rather than further on.
  let from: typeof positions[number] = null
  for (let i = feedIdx - 1; i >= 0 && !from; i--) from = positions[i]
  const point = projectForwardOnShape(
    shape,
    [userPos.lat, userPos.lon],
    from ?? 0
  )
  if (!point) return null
  const acc = Number.isFinite(userPos.accuracy)
    ? (userPos.accuracy as number)
    : 0
  if (point.offM > Math.max(SHAPE_NEAR_M, acc)) return null
  if (point.alongM - feedPos.alongM <= Math.max(ANCHOR_PAST_STOP_M, acc)) {
    return null
  }
  let reached = feedIdx
  for (let i = feedIdx + 1; i < stopTimes.length; i++) {
    const pos = positions[i]
    if (!pos) continue
    if (pos.alongM <= point.alongM + ANCHOR_PAST_STOP_M) reached = i
    if (pos.alongM >= point.alongM - ANCHOR_PAST_STOP_M) {
      return { ahead: i, reached }
    }
  }
  // Past the end of the run: nothing ahead to move to.
  return null
}

/**
 * Is `stop` where the rider is standing — within ANCHOR_PAST_STOP_M of a
 * sharp fix (77.1)? Never a place to get off: the trip built to it ends where
 * it starts. On 2026-12-09 the Confirm's re-check took 98th & Humboldt, 5 m
 * from the rider, as "the first stop ahead", and the 546 leg built to it
 * opened at 100 % and handed the rider "Board 539" while still on the 546.
 */
export function stopIsUnderfoot(
  stop: { lat?: number | null; lon?: number | null } | null | undefined,
  userPos: LatLon | null | undefined
): boolean {
  if (stop?.lat == null || stop?.lon == null || !fixIsSharp(userPos)) {
    return false
  }
  return (
    calculateDistance(userPos.lat, userPos.lon, stop.lat, stop.lon) <=
    ANCHOR_PAST_STOP_M
  )
}

/**
 * The get-off candidates without the stop(s) under the rider's feet (77.1):
 * leading stops of `downstream` within ANCHOR_PAST_STOP_M of a sharp fix.
 * Only the leading ones — a loop that comes back past the rider later is
 * another visit, and not this function's business.
 */
export function dropStopsUnderfoot<T extends { stop: TripStop }>(
  downstream: T[],
  userPos: LatLon | null | undefined
): T[] {
  let skip = 0
  while (
    skip < downstream.length &&
    stopIsUnderfoot(downstream[skip].stop, userPos)
  ) {
    skip++
  }
  return skip ? downstream.slice(skip) : downstream
}

/**
 * Where an aboard leg on `trip` starts — as buildOnboardItinerary boards it:
 * the bus's next stop, else the stop nearest the rider; 0 with neither.
 *
 * When a sharp fix is past the feed's next stop (77.1) the leg starts at the
 * last stop the RIDER has reached instead (the stop they are at, within
 * ANCHOR_PAST_STOP_M, or the one they last passed) — not the stop ahead, so
 * the rider is on the leg rather than short of its first vertex (22.1's
 * "2379m from route"). On 2026-12-09 that is Humboldt, where the rider stood,
 * rather than the frame's James Circle 228 m behind. The 2026-09-22 boarded-
 * earlier splice (no-replan-at-transit-pace-0922) keeps its Lake St start:
 * the rider was 250 m past it and Lake St is still the last stop reached.
 */
export function onboardBoardIndex(
  trip: { geometry?: { points?: string } | null; stopTimes?: any[] } | null,
  nextStopId: string | null | undefined,
  userPos: LatLon | null | undefined
): number {
  const stopTimes: any[] = trip?.stopTimes || []
  if (nextStopId) {
    const i = stopTimes.findIndex((st: any) => st.stop?.id === nextStopId)
    if (i >= 0) {
      const placed = placeRiderPastFeedStop(
        stopTimes,
        i,
        userPos,
        userPos ? decodeTripShape(trip as any) : null
      )
      return placed ? placed.reached : i
    }
    return 0
  }
  if (!userPos) return 0
  let boardIdx = 0
  let bestDist = Infinity
  stopTimes.forEach((st: any, i: number) => {
    if (st.stop?.lat == null || st.stop?.lon == null) return
    const d = calculateDistance(
      userPos.lat,
      userPos.lon,
      st.stop.lat,
      st.stop.lon
    )
    if (d < bestDist) {
      bestDist = d
      boardIdx = i
    }
  })
  return boardIdx
}

/**
 * Would an aboard leg on `trip` to this alight stop end where the rider
 * already is, or behind them (77.1)? True only on evidence: a sharp fix, the
 * trip's shape, and the stop placed on it no more than ANCHOR_PAST_STOP_M
 * ahead of the fix. buildOnboardItinerary's roll-back would otherwise build
 * that leg — ending at or behind the rider — and the tick reads it as done on
 * its first pass. Callers refuse such a stop instead. Without the evidence
 * (no fix, no shape, a stop not on the trip) the answer is false and nothing
 * changes.
 */
export function aboardLegEndsAtRider(
  trip: { geometry?: { points?: string } | null; stopTimes?: any[] } | null,
  nextStopId: string | null | undefined,
  alight: { stopId?: string | null; stopName?: string | null },
  userPos: LatLon | null | undefined
): boolean {
  const stopTimes: any[] = trip?.stopTimes || []
  if (!stopTimes.length || !fixIsSharp(userPos)) return false
  const alightIdx = findStopTimeIndex(stopTimes, alight.stopId, alight.stopName)
  if (alightIdx < 0) return false
  const shape = decodeTripShape(trip)
  if (!shape) return false
  const boardIdx = onboardBoardIndex(trip, nextStopId, userPos)
  const past = metersPastOnShape(shape, {
    anchorIndex: Math.max(0, Math.min(boardIdx, alightIdx) - 1),
    point: [userPos.lat, userPos.lon],
    stopIndex: alightIdx,
    stops: stopTimes.map((st: any) => st?.stop ?? null)
  })
  return past != null && past >= -ANCHOR_PAST_STOP_M
}

/**
 * Find the index of the stop the bus is currently heading to (its anchor):
 * 1. Prefer the vehicle's reported nextStopId — unless a sharp fix on the
 *    run's shape is past it (riderAnchorIndex, 77.1).
 * 2. Otherwise the stop nearest the rider's GPS position — or the stop after
 *    it, when the rider is already past it along the run (75.8).
 * 3. Otherwise ANCHOR_UNKNOWN — NOT index 0.
 *
 * Clause 3 used to be "otherwise the first stop", and index 0 is a lie that
 * looks like an answer. 2026-09-13 11:38:38: the rider tapped Stop and then
 * "I'm on the bus" 1.3 s later, `STOP_GO_MODE` had reset `tracking` (it keeps
 * `riding` and the confirmed match, not a GPS sample), `beginOnboardFlow`
 * re-adopts a remembered vehicle with `nextStopId: null` on purpose, and the
 * first `UPDATE_POSITION` landed 689 ms AFTER the optimize built its
 * candidates. Both inputs were absent for less than a second, and the rider —
 * at Lexington Pkwy, westbound — was offered Union Depot, Capitol/Rice and
 * Victoria: the start of the Green Line, 4.7 km BEHIND them.
 *
 * The trip's first stop is a defensible default only when the rider is at the
 * start of the line, and in that case a fix says so. With no evidence at all,
 * the honest output is none: getDownstreamStops returns an empty list, the
 * caller shows the rider nothing rather than the wrong end of the line, and
 * loadOnboardScheduleAndOptimize waits (bounded) for the fix before asking.
 */
function findAnchorIndex(
  stopTimes: TripStopTime[],
  nextStopId: string | null | undefined,
  userPos: LatLon | null,
  shape: Array<[number, number]> | null = null
): number {
  if (nextStopId) {
    const idx = stopTimes.findIndex((st) => st.stop?.id === nextStopId)
    if (idx >= 0) return riderAnchorIndex(stopTimes, idx, userPos, shape)
  }
  if (userPos) {
    let bestIdx = 0
    let bestDist = Infinity
    stopTimes.forEach((st, i) => {
      const d = calculateDistance(
        userPos.lat,
        userPos.lon,
        st.stop.lat,
        st.stop.lon
      )
      if (d < bestDist) {
        bestDist = d
        bestIdx = i
      }
    })
    // 75.8: the nearest stop is the one the bus has just LEFT whenever it is
    // past the midpoint to the next. 2026-10-29 00:20:28, sim stack: Orange
    // trip 1:1270445, the rider 880 m past Marquette Ave & 11th St and 1907 m
    // short of I-35W & Lake St (the feed's own next stop) — nearest was 11th
    // St, so six of 18 options were a 3-minute "ride" back to a stop behind
    // the bus. On the remembered-vehicle path nextStopId is null on purpose
    // (beginOnboardFlow), so this clause is the anchor there.
    if (
      bestIdx + 1 < stopTimes.length &&
      isPastStop(stopTimes, bestIdx, userPos, shape)
    ) {
      return bestIdx + 1
    }
    return bestIdx
  }
  return ANCHOR_UNKNOWN
}

/**
 * Compute the stops still ahead of the rider on the current trip, each tagged
 * with the absolute time the bus is expected to reach it and its distance to
 * the destination.
 *
 * Per stop we prefer OTP's live realtimeArrival (which the agency derives from
 * the vehicle's GPS via GTFS-RT) — that is the actual GPS-based arrival
 * prediction. When a stop has no realtime data we fall back to the schedule,
 * anchored to `nowMs` at the bus's next stop so the estimate still self-corrects
 * for delay already accrued (rather than relying on absolute GTFS service-day
 * times that may have drifted).
 *
 * A live arrival is discarded when it is INVERTED — behind the clock, or behind
 * a stop the bus has not reached yet. 2026-08-09: on trip 1:1085482 stop
 * 1:53313 came back UPDATED with arrivalDelay 0 (19:20:00) while the three
 * stops AFTER it carried 664/617/605 s of delay, so the feed claimed the bus
 * would reach it 9m13.9s before the moment we read it. That epoch is what
 * fetchCandidatePlan sends as the onward plan's departure time, so OTP planned
 * from the past and offered a route 22 that had already gone.
 *
 * Strictly an inversion guard, NOT a floor — the same rule as the bus-leg guard
 * in buildOnboardItinerary. A live arrival merely EARLIER than schedule is a bus
 * running ahead, which is exactly what realtime exists to tell us.
 */
export function getDownstreamStops(
  trip: TripSchedule | null,
  vehicle: { nextStopId?: string | null } | null,
  userPos: LatLon | null,
  dest: LatLon,
  nowMs: number
): DownstreamStop[] {
  const stopTimes = trip?.stopTimes || []
  if (stopTimes.length === 0) return []

  const anchorIdx = findAnchorIndex(
    stopTimes,
    vehicle?.nextStopId,
    userPos,
    userPos ? decodeTripShape(trip) : null
  )
  // No nextStopId and no fix: we do not know where on this run the rider is,
  // and every stop below would be measured from the terminus they started
  // from. Empty, not "the whole line from stop 0" — see findAnchorIndex.
  if (anchorIdx === ANCHOR_UNKNOWN) return []
  const anchorDeparture = stopTimes[anchorIdx].scheduledDeparture

  const downstream: DownstreamStop[] = []
  // The last arrival we accepted, so a stop cannot be reached before the stop
  // before it. Seeded to nowMs: nothing ahead of the bus is already behind us.
  let prevEpoch = nowMs
  // ...and that seed is a FLOOR, not a prediction — see DownstreamStop
  // .arrivalIsFloor. Carried forward so a stop floored onto it inherits the
  // provenance instead of laundering it.
  let prevIsFloor = true
  for (let i = anchorIdx; i < stopTimes.length; i++) {
    const st = stopTimes[i]
    if (!st.stop || st.stop.lat == null || st.stop.lon == null) continue
    const scheduleEpoch =
      nowMs + (st.scheduledDeparture - anchorDeparture) * 1000
    const live = hasLiveArrival(st)
    const liveEpoch = live
      ? ((st.serviceDay as number) + (st.realtimeArrival as number)) * 1000
      : null
    // Inversion, not earliness: a live arrival is kept unless it lands before
    // the last stop we accepted (prevEpoch starts at nowMs, so this also
    // rejects anything already behind the clock). An arrival merely earlier
    // than SCHEDULE is a bus running ahead and passes straight through.
    //
    // The schedule fallback is floored to prevEpoch as well, so once a live
    // neighbour reveals accrued delay the schedule-only stops after it inherit
    // it instead of being re-anchored to an undelayed now.
    const useLive = liveEpoch != null && liveEpoch >= prevEpoch
    const busArrivalEpoch = useLive
      ? liveEpoch
      : Math.max(scheduleEpoch, prevEpoch)
    // The floor won, and the thing it floored onto was itself a floor. Note
    // `<=`: at the anchor stop scheduleEpoch IS prevEpoch (offset zero from
    // itself), which is exactly the 17.6 case.
    const arrivalIsFloor: boolean =
      !useLive && scheduleEpoch <= prevEpoch && prevIsFloor
    prevEpoch = busArrivalEpoch
    prevIsFloor = arrivalIsFloor
    downstream.push({
      arrivalIsFloor,
      busArrivalEpoch,
      distanceToDest: calculateDistance(
        st.stop.lat,
        st.stop.lon,
        dest.lat,
        dest.lon
      ),
      realtime: useLive,
      scheduledDeparture: st.scheduledDeparture,
      stop: st.stop,
      stopIndexInTrip: i
    })
  }
  return downstream
}

/**
 * Pick a bounded set of candidate alight stops to actually plan from. The bus
 * passes closest to the destination at one stop; the best alight point is
 * usually at or just before/after that stop, so we keep a window around it
 * (plus the very next stop as an early-exit option) and never ride far past it.
 */
export function selectCandidateStops(
  downstream: DownstreamStop[],
  maxCandidates = 5
): DownstreamStop[] {
  if (downstream.length === 0) return []

  // Stop where the bus is physically closest to the destination.
  let closestPos = 0
  downstream.forEach((d, i) => {
    if (d.distanceToDest < downstream[closestPos].distanceToDest) closestPos = i
  })

  // Don't bother riding more than two stops past the closest approach.
  const upper = Math.min(downstream.length, closestPos + 3)
  const pool = downstream.slice(0, upper)

  if (pool.length <= maxCandidates) return pool

  // Even sample across the pool, then force-include the first stop (earliest
  // exit) and the closest-approach stop so neither is lost to sampling.
  const picked = new Map<number, DownstreamStop>()
  const step = (pool.length - 1) / (maxCandidates - 1)
  for (let k = 0; k < maxCandidates; k++) {
    const idx = Math.round(k * step)
    picked.set(idx, pool[idx])
  }
  picked.set(0, pool[0])
  picked.set(closestPos, pool[closestPos])

  return Array.from(picked.values()).sort(
    (a, b) => a.stopIndexInTrip - b.stopIndexInTrip
  )
}

/**
 * When the rider actually gets to the destination via this alight stop. Lower
 * is better; the return value is an arrival epoch (ms).
 *
 * The obvious arithmetic — `busArrivalEpoch + duration` — is wrong, and was
 * the ranking for months (backlog 15.9). OTP returns JUST-IN-TIME itineraries:
 * the access leg is shifted late so the rider waits at the origin rather than
 * on the platform, and `itinerary.duration` measures `startTime → endTime`.
 * It therefore EXCLUDES the dead gap between getting off the bus and the plan
 * starting, and the sum is the arrival time of a journey nobody takes. The
 * longer the wait, the better the option scored.
 *
 * Measured 2026-09-15 15:47:42 on the Orange Line (session mu346i5y-ng2uqc):
 * the list ranked the 16:49:39 arrival FIRST and the 16:25:39 arrival second —
 * a 24-minute inversion — and the rider picked what the list had put fifth.
 * At 15:43:06 the dead gaps in the same list ran 932–1957 s.
 *
 * So: the plan's own `endTime`, which is what the rider experiences. The
 * `Math.max` keeps the sum as a lower bound for the opposite failure — a bus
 * running later than the plan was built for pushes the whole onward journey
 * back, and `endTime` alone would not notice.
 *
 * `arrivalIsFloor` is why that bound is conditional. A floored bus arrival
 * (DownstreamStop.arrivalIsFloor, backlog 17.6 — "the bus is at its next stop
 * right now") makes the sum a lower bound of a lower bound, up to 3m43s early
 * on the same ride. A bound built on a bound is not evidence, so it is
 * dropped and `endTime` stands alone.
 *
 * Nothing downstream compensates for either: compareAlightOptions sorts on
 * this number and decorateAlightOptions only re-renders.
 */
export function scoreAlightOption(
  busArrivalEpoch: number,
  itinerary: Itinerary,
  { arrivalIsFloor = false }: { arrivalIsFloor?: boolean } = {}
): number {
  const viaDuration = busArrivalEpoch + (itinerary.duration || 0) * 1000
  const end = Number(itinerary.endTime)
  // Fails OPEN on a non-finite endTime, the same posture as
  // isReachableItinerary: synthetic data must not silently delete every
  // option, and the sum is the only figure left.
  if (!Number.isFinite(end)) return viaDuration
  if (arrivalIsFloor) return end
  return Math.max(end, viaDuration)
}

/** Result of planning the onward trip from one candidate alight stop. */
export interface AlightCandidateResult {
  busArrivalEpoch: number
  error?: boolean
  itineraries: Itinerary[]
  realtime: boolean
  stopId: string
  stopName: string
}

/**
 * How long the optimizer waits for ALL candidate plans before ranking whatever
 * came back.
 *
 * The per-request deadline in actions/api (GO_MODE_FETCH_TIMEOUT_MS, 12 s) is
 * the first line: it makes each candidate settle. This is the second, and it
 * exists because the first one is a promise about one fetch and this is a
 * promise to the rider about the whole answer. Before 2026-09-02 there was
 * neither: `Promise.all` over five candidate plans resolved only when the last
 * one did, and on 2026-08-31 three of the five never did — the rider watched an
 * empty panel for 9m11s (17:22:25 to CLEAR_ONBOARD at 17:31:36) and no state
 * anywhere said the search had failed.
 *
 * 15 s, comfortably past the per-request deadline so a straggler is normally
 * killed by its own timeout and this never fires. It is the backstop for the
 * failure the 08-31 log actually shows: a request that settles by no route at
 * all.
 */
export const ONBOARD_CANDIDATE_SETTLE_MS = 15000

/**
 * Why a candidate was substituted rather than answered.
 *
 * `'rejected'` is final — that request is over and nothing will arrive later.
 * `'timeout'` is not: the request is still in flight, and it is the only case
 * where a straggler can still land (see `onLate`). The optimizer counts them
 * apart so the rider is only told "still checking" about candidates that
 * really might still answer.
 */
export type UnsettledReason = 'rejected' | 'timeout'

/**
 * Wait for candidate plans, but not forever: whatever has settled by the
 * deadline is returned, and anything still outstanding is replaced by
 * `onTimeout(index, reason)` — for the optimizer, a result marked `error`,
 * which rankAlightOptions already skips.
 *
 * Two of five plans are a worse answer than five of five and a far better one
 * than no answer, which is what waiting for all five bought on 08-31.
 *
 * `onLate` closes the other half of that trade: a plan that lands AFTER the
 * deadline is otherwise thrown away, and the answer the rider is looking at
 * stays permanently short. This stays a pure utility — it has no store and no
 * idea what a re-rank would mean — so it only reports the late value and lets
 * the caller decide whether it is still safe to use.
 */
export async function settleCandidatePlans<T>(
  plans: Array<Promise<T>>,
  timeoutMs: number,
  onTimeout: (index: number, reason: UnsettledReason) => T,
  onLate?: (index: number, value: T) => void
): Promise<T[]> {
  if (!plans.length) return []
  const settled: Array<{ done: boolean; value?: T }> = plans.map(() => ({
    done: false
  }))
  // Indices the caller was handed a substitute for. Filled synchronously
  // below, before this function returns, so a plan whose `.then` runs in a
  // later microtask can never be reported both ways.
  const substituted = new Set<number>()
  let handedOff = false
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let timer: any = null
  const tracked = plans.map((plan, index) =>
    plan.then(
      (value) => {
        settled[index] = { done: true, value }
        // Landed after the answer was already handed to the caller.
        if (handedOff && substituted.has(index) && onLate) onLate(index, value)
      },
      () => {
        // A rejected plan is a failed candidate, not a failed optimize. The
        // fetch layer resolves rather than rejects, so this is belt and braces.
        settled[index] = { done: true, value: onTimeout(index, 'rejected') }
      }
    )
  )
  const deadline =
    timeoutMs > 0
      ? new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs)
        })
      : null
  await (deadline
    ? Promise.race([Promise.all(tracked), deadline])
    : Promise.all(tracked))
  if (timer) clearTimeout(timer)
  const results = settled.map((entry, index) => {
    if (entry.done) return entry.value as T
    substituted.add(index)
    return onTimeout(index, 'timeout')
  })
  handedOff = true
  return results
}

/**
 * How the aboard faster-route check paces its plans (56.1, 2026-10-19). Every
 * get-off check on ride `mvfqu4i0-yd2epd` sent 7-8 onward plans at once
 * (40 itineraries, 3600 s window each) and 3-7 of them hit the 12 s request
 * deadline every time, the planned stop among them at 16:07, 16:19, 16:25,
 * 16:49, 16:55 and 17:00 — so the check had no baseline and said nothing. The
 * server, not the phone: in the OTP container's GC log each of those 12 s
 * windows holds one or two Full GC pauses of ~2 s (2560 MB heap full, 23 Full
 * GCs 16:05-17:01, every one inside a burst), on a 2-vCPU box. The same plans
 * asked alone took 1.4-2.0 s; two at a time 1.6 / 3.0 s wall, no Full GC.
 *
 * So the plan the comparison cannot do without goes first, alone, and the rest
 * follow at most ABOARD_CHECK_MAX_CONCURRENT at a time. Nobody is watching a
 * background check, so trading ~10 s of wall time for answers is free.
 */
export const ABOARD_CHECK_MAX_CONCURRENT = 2
/** Backstop over the whole paced set (vs ONBOARD_CANDIDATE_SETTLE_MS for a
 * burst): the first plan plus four waves of two at ~2-3 s fit well inside. */
export const ABOARD_CHECK_SETTLE_MS = 30000

/**
 * Start candidate plans in a paced order instead of all at once: `firstIndex`
 * alone, then the rest with at most `maxConcurrent` in flight. Returns one
 * promise per index, for settleCandidatePlans.
 *
 * When the first one comes back `isFailure`, the rest are never sent and
 * resolve to `onSkip(index)`: the first is the one the caller cannot judge
 * without (the planned stop's baseline), and seven more plans at a server that
 * could not answer one alone is load for nothing. `stop()` keeps any plan not
 * yet started from starting (call it once the answer has been handed off).
 */
export function paceCandidatePlans<T>(
  count: number,
  start: (index: number) => Promise<T>,
  opts: {
    firstIndex?: number | null
    isFailure: (value: T) => boolean
    maxConcurrent: number
    onSkip: (index: number) => T
  }
): { plans: Array<Promise<T>>; stop: () => void } {
  const resolvers: Array<(v: T | Promise<T>) => void> = []
  const plans = Array.from(
    { length: count },
    (_, i) => new Promise<T>((resolve) => (resolvers[i] = resolve))
  )
  let stopped = false
  const first =
    opts.firstIndex != null && opts.firstIndex >= 0 && opts.firstIndex < count
      ? opts.firstIndex
      : null
  const queue: number[] = []
  for (let i = 0; i < count; i++) if (i !== first) queue.push(i)
  const width = Math.max(1, Math.floor(opts.maxConcurrent) || 1)
  let running = 0
  const skipRest = () => {
    while (queue.length) {
      const i = queue.shift() as number
      resolvers[i](opts.onSkip(i))
    }
  }
  const run = (i: number): Promise<T> => {
    let p: Promise<T>
    try {
      p = Promise.resolve(start(i))
    } catch (err) {
      p = Promise.reject(err)
    }
    resolvers[i](p)
    return p
  }
  const pump = () => {
    if (stopped) return skipRest()
    while (running < width && queue.length) {
      const i = queue.shift() as number
      running++
      const done = () => {
        running--
        pump()
      }
      run(i).then(done, done)
    }
  }
  if (first == null) {
    pump()
  } else {
    run(first).then(
      (value) => (opts.isFailure(value) ? skipRest() : pump()),
      () => skipRest()
    )
  }
  return {
    plans,
    stop: () => {
      stopped = true
      skipRest()
    }
  }
}

/** The chosen best stop to get off, with its remaining-journey itinerary. */
export interface AlightOption {
  /**
   * busArrivalEpoch is a clamp floor rather than an estimate — see
   * DownstreamStop.arrivalIsFloor. Carried this far because scoreAlightOption
   * needs it, and because a card must not quote a wait against it (17.6).
   */
  arrivalIsFloor?: boolean
  busArrivalEpoch: number
  itinerary: Itinerary
  realtime: boolean
  stopId: string
  stopName: string
}

/** Within this window two alight stops count as tied (see pickBestAlightOption). */
const TIE_MS = 180000

/**
 * "Getting off for a change" (77.4): inside the tie bucket, two options that
 * catch the SAME onward vehicle are told apart by spare time at the change. An
 * option whose spare time is at least this much below the group's best is
 * demoted below the rest of the bucket (ahead of street metres, behind route
 * and transfers). Inclusive: exactly two minutes counts.
 */
export const EARLIER_CHANGE_MIN_SLACK_MS = 120000

/**
 * How far before the rider is off the bus an onward plan may depart and still
 * count as catchable. The same 60 s call as DEPARTURE_OVERDUE_GRACE_MS in
 * departure-anchor.ts, deliberately a separate constant — that one means "a
 * departure you are a minute late for is still worth walking to", this one
 * means "a plan that left a minute ago is still catchable".
 */
const REACHABLE_TOLERANCE_MS = 60000

/**
 * Can the rider actually make this onward plan? They are on the bus until
 * busArrivalEpoch, so a plan that departed before then is a plan for someone
 * else.
 *
 * 2026-08-09: a poisoned realtime arrival anchored the query 9 minutes in the
 * past, and OTP honestly returned buses departing from that past moment — two
 * route 22s leaving at 19:20:01. Note which clause catches that: the `nowMs`
 * one. The busArrivalEpoch clause is inert there, because OTP did respect the
 * (lying) depart-after time it was given. Both are kept; they guard different
 * failures.
 *
 * getDownstreamStops now keeps the anchor honest, so this is the backstop for
 * the next feed anomaly of a shape we have not seen.
 *
 * Fails OPEN on a non-finite startTime. OTP always sets one, so its absence
 * means synthetic data — and a backstop that silently deletes every option on
 * an unexpected shape is worse than the bug it guards. (Not the same posture as
 * isUsableItinerary, which fails closed on a missing walkDistance; there the
 * missing field IS the thing being judged.)
 */
/**
 * How far past the alight an onward plan may still end. Generous on purpose —
 * a long suburban wait is a real answer — but short of a service-day rollover,
 * which is the thing that was being offered.
 */
const MAX_ONWARD_HORIZON_MS = 6 * 60 * 60 * 1000

function isReachableItinerary(
  itin: Itinerary,
  busArrivalEpoch: number,
  nowMs: number | null
): boolean {
  const start = Number(itin.startTime)
  if (!Number.isFinite(start)) return true
  if (start + REACHABLE_TOLERANCE_MS < busArrivalEpoch) return false
  if (nowMs != null && start + REACHABLE_TOLERANCE_MS < nowMs) return false
  // ...and not so far out that it is really tomorrow's trip. Only the lower
  // bound existed, so an onward connection on the NEXT service day was a legal,
  // rankable option: its overnight gap landed in the itinerary span and
  // timeRemaining reported 34 hours for a ride ending in fifteen minutes. A
  // rider getting off a bus is choosing what to do next, not next morning.
  const end = Number(itin.endTime)
  if (Number.isFinite(end) && end - busArrivalEpoch > MAX_ONWARD_HORIZON_MS) {
    return false
  }
  return true
}

/**
 * How far a street-only plan makes the rider travel, from its legs. Falls back
 * to `itinerary.walkDistance` only when the legs carry no distance (synthetic
 * fixtures); OTP legs always do. The fallback of last resort is Infinity, so a
 * plan nothing can measure is not offered.
 */
function streetDistance(itin: Itinerary): number {
  const measured = (itin.legs || []).reduce(
    (sum, leg) => sum + (Number(leg.distance) || 0),
    0
  )
  if (measured > 0) return measured
  return typeof itin.walkDistance === 'number' ? itin.walkDistance : Infinity
}

/**
 * Whether an onward itinerary is worth offering. A plan with a transit leg
 * always is. A street-only plan is judged by what it asks of the rider:
 *
 * - bike-only is always a real answer — "get off here and ride the rest of the
 *   way" is exactly the option the rider asked for on 2026-09-13 (backlog
 *   15.1), and the arrival sort decides where it lands against the bus
 *   options; a slow bike ranks low, it does not vanish;
 * - walk-only is kept only when the walk is short — OTP returns a
 *   walk-the-whole-way itinerary as a fallback even from a far stop, which we
 *   don't want to recommend; but a short final walk (alight stop ~at the
 *   destination) is legitimate.
 *
 * The walk is measured from the legs, not from `itinerary.walkDistance`: the
 * plan query never requests that field, so it was always undefined here and
 * `undefined ?? Infinity` failed every street-only plan closed. That is how a
 * 35-minute bike from Hamline Ave Station never made the list while three
 * bus-plus-bike options did.
 */
function isUsableItinerary(itin: Itinerary, walkOnlyMax: number): boolean {
  const legs = itin.legs || []
  if (legs.some((leg) => leg.transitLeg)) return true
  if (legs.some((leg) => leg.mode === 'BICYCLE')) return true
  return streetDistance(itin) <= walkOnlyMax
}

/**
 * The route an onward plan puts the rider on — its first transit leg. That is
 * the leg the rider chose when they planned the trip, and the one an alight
 * option can silently replace.
 */
export function onwardRouteOfItinerary(itinerary: Itinerary): string | null {
  const leg = (itinerary.legs || []).find((l) => l.transitLeg)
  return leg ? getLegRouteId(leg) : null
}

/**
 * Metres the rider must cover on their own (walk + bike) for an onward plan,
 * from the non-transit legs. Unlike streetDistance this leaves out the bus and
 * train legs, which would otherwise make a long ride look like a long walk.
 * Falls back to `itinerary.walkDistance` only when no leg carries a distance.
 */
export function accessStreetMeters(itin: Itinerary): number {
  const legs = itin.legs || []
  const measured = legs.reduce(
    (sum, leg) => sum + (leg.transitLeg ? 0 : Number(leg.distance) || 0),
    0
  )
  if (measured > 0) return measured
  if (legs.some((leg) => Number(leg.distance) > 0)) return 0
  return typeof itin.walkDistance === 'number' ? itin.walkDistance : 0
}

/**
 * Spare time at the change for an onward plan: when the first onward transit
 * leg (one not on the rider's own trip) starts, minus when the rider can be at
 * its boarding point — the bus's arrival at the alight stop (or the end of an
 * own-trip leg the plan starts with) plus the durations of the street legs in
 * between. OTP's street-leg start times are NOT used: it schedules them
 * just-in-time, so they say nothing about how early the rider gets there.
 * Null when it cannot be told: no onward leg, no trip id on it, a floored bus
 * arrival (17.6), or a non-finite number.
 */
export function changeSlackMs(
  option: {
    arrivalIsFloor?: boolean
    busArrivalEpoch: number
    itinerary: Itinerary
  },
  boardedTripId?: string | null
): number | null {
  if (option.arrivalIsFloor) return null
  let ref = Number(option.busArrivalEpoch)
  if (!Number.isFinite(ref)) return null
  for (const leg of (option.itinerary?.legs || []) as any[]) {
    if (leg.transitLeg) {
      const tripId = legTripId(leg)
      if (boardedTripId && tripId === boardedTripId) {
        const end = Number(leg.endTime)
        if (Number.isFinite(end)) ref = Math.max(ref, end)
        continue
      }
      if (!tripId) return null
      const start = Number(leg.startTime)
      if (!Number.isFinite(start)) return null
      return start - ref
    }
    const dur = Number.isFinite(Number(leg.duration))
      ? Number(leg.duration) * 1000
      : Number(leg.endTime) - Number(leg.startTime)
    if (!Number.isFinite(dur)) return null
    ref += dur
  }
  return null
}

/**
 * Order two scored options against the best arrival in the list. Options that
 * arrive within TIE_MS of `bestArrival` form one bucket and sit above everything
 * later; inside the bucket the order is the rider's own route, then fewer
 * transfers, then the fewest metres walked or biked (staying aboard longest),
 * then earlier arrival. Outside the bucket it is arrival alone. Comparing
 * against one fixed anchor — not pairwise — keeps the order transitive, so a
 * chain of options each 2 minutes apart cannot scramble the sort.
 * Returns <0 when `a` is better.
 *
 * The keepRouteId clause is deliberately INSIDE the bucket: the rider's chosen
 * route wins when the difference is noise, and a genuinely faster alternative
 * still ranks above it and stays visible. Never dropping it is
 * rankAlightOptions' job, not this comparator's.
 */
function compareAlightOptions(
  a: ScoredAlightOption,
  b: ScoredAlightOption,
  keepRouteId: string | null = null,
  bestArrival: number = Math.min(a.arrival, b.arrival)
): number {
  const aIn = a.arrival - bestArrival <= TIE_MS
  const bIn = b.arrival - bestArrival <= TIE_MS
  if (aIn !== bIn) return aIn ? -1 : 1
  if (aIn) {
    if (keepRouteId) {
      const dK =
        Number(onwardRouteOfItinerary(b.itinerary) === keepRouteId) -
        Number(onwardRouteOfItinerary(a.itinerary) === keepRouteId)
      if (dK !== 0) return dK
    }
    const dT = (a.itinerary.transfers ?? 0) - (b.itinerary.transfers ?? 0)
    if (dT !== 0) return dT
    const dS = Number(!!a.slackDemoted) - Number(!!b.slackDemoted)
    if (dS !== 0) return dS
    const dW = accessStreetMeters(a.itinerary) - accessStreetMeters(b.itinerary)
    if (dW !== 0) return dW
  }
  return a.arrival - b.arrival
}

/**
 * Flag, inside the tie bucket and per onward trip, the options with at least
 * EARLIER_CHANGE_MIN_SLACK_MS less spare time than the group's best. A
 * precomputed flag rather than a pairwise "2 min more" test, which is not
 * transitive. Options with unknown slack are never flagged and never count.
 */
function markSlackDemoted(
  scored: ScoredAlightOption[],
  bestArrival: number,
  boardedTripId?: string | null
): void {
  const groups = new Map<string, Array<[ScoredAlightOption, number]>>()
  scored.forEach((o) => {
    if (o.arrival - bestArrival > TIE_MS) return
    const slack = changeSlackMs(o, boardedTripId)
    if (slack === null) return
    const leg = (o.itinerary.legs || []).find(
      (l: any) =>
        l.transitLeg && !(boardedTripId && legTripId(l) === boardedTripId)
    )
    const key = leg ? legTripId(leg) : null
    if (!key) return
    groups.set(key, [...(groups.get(key) || []), [o, slack]])
  })
  groups.forEach((members) => {
    const best = Math.max(...members.map(([, s]) => s))
    members.forEach(([o, s]) => {
      if (best - s >= EARLIER_CHANGE_MIN_SLACK_MS) o.slackDemoted = true
    })
  })
}

/** A lightweight signature of an onward journey (mode + route + endpoints per
 * leg, plus WHICH VEHICLE for each transit leg), used to drop duplicate options
 * the multi-stop search surfaces more than once. Mirrors
 * collectRerouteCandidates' dedup idiom in
 * lib/util/go-mode/reroute-candidates.ts.
 *
 * The vehicle half is backlog 17.20, and it is the difference between "the same
 * journey found twice" and "the next train". Without it the signature carried
 * no time of any kind, so every departure on a route chain collapsed into one
 * — and the survivor was whichever the score happened to rank first.
 *
 * Measured off `orange-onboard-1556.json` (2026-09-15 15:57:15, session
 * mu35fwv5-8lyyq1, Orange Line northbound): three Green Line plans out of
 * 2nd Ave S & 5th St ran `BICYCLE|TRAM 1:902 Nicollet Mall>Stadium Village
 * |BICYCLE` and reached the door at **16:25:39, 16:49:39 and 17:01:39** — 36
 * minutes apart, on trips `1:890194`, `1:900502` and `1:891229`. One signature.
 * Under the score that shipped that day the 16:49:39 ranked first of the three,
 * so the honest 16:25:39 — the earliest real arrival in the whole set, folded
 * in from the I-35W & Lake St candidate by foldSameRouteRelay — was deleted
 * here and never reached the screen. 15.9's score fix (`540b5373b`) reverses
 * which one survives; it does not stop one of them being deleted.
 *
 * A genuine duplicate still collapses: the same physical journey surfaced from
 * two anchor stops rides the same trip ids, and the relay fold shifts only
 * street legs, so the transit half is untouched by it. Street legs contribute
 * nothing new. The `startTime` fallback is for a transit leg with no trip id at
 * all (synthetic fixtures, a feed without trips) — absent both, the signature
 * is exactly what it was before, so this can only ever separate options, never
 * merge two that used to be distinct.
 */
export function journeySignature(stopId: string, itinerary: Itinerary): string {
  const legs = (itinerary.legs || [])
    .map((l: any) => {
      const shape = `${l.mode}:${l.routeId || l.route?.id || ''}:${
        l.from?.name || ''
      }>${l.to?.name || ''}`
      if (!l.transitLeg) return shape
      const tripId = legTripId(l)
      if (tripId) return `${shape}@${tripId}`
      const start = Number(l.startTime)
      return Number.isFinite(start) ? `${shape}@t${start}` : shape
    })
    .join('|')
  return `${stopId}#${legs}`
}

/** An option carrying the total arrival it was scored on. */
export type ScoredAlightOption = AlightOption & {
  arrival: number
  /** Set by rankAlightOptions (77.4); see EARLIER_CHANGE_MIN_SLACK_MS. */
  slackDemoted?: boolean
}

/** The trip the rider is physically aboard, as the relay fold needs it. */
export interface BoardedTrip {
  routeId?: string | null
  tripId?: string | null
}

/** Where a transit leg puts the rider back on the pavement, by stop id. */
function legAlightStopId(leg: any): string | null {
  const to = leg?.to
  return to?.stop?.gtfsId || to?.stop?.id || to?.stopId || null
}

/**
 * Fold away "get off this train and catch the NEXT one on the same route".
 *
 * An onward plan is fetched FROM a candidate stop, so OTP knows nothing about
 * the rider still being aboard; biased toward the boarded route
 * (`otherThanPreferredRoutesPenalty: 900`) it happily answers "board the Green
 * Line here" — and when the boarded trip has already left that stop in OTP's
 * model, the trip it boards is a LATER one. The two same-trip cases are
 * already handled (`mergeAdjacentSameTripLegs` folds the rider's own train
 * continuing into the synthesized bus leg); this is the different-`tripId`
 * twin, and nothing recognised it.
 *
 * 2026-09-13 11:39:53: the rider was aboard Green Line trip `1:879781` at
 * Lexington Pkwy. The Snelling candidate returned their own train continuing
 * to Raymond (11:43→11:48, folded) and the Lexington candidate returned Green
 * Line trip `1:905008` — the next train, 11:51→12:00 — then bike, arriving
 * 12:23:56. The first was dropped by 15.1's walkDistance bug, the second
 * survived, and the list offered METRO Green Line → METRO Green Line as a
 * transfer with a 16-minute wait at Snelling. Staying aboard reaches the same
 * Raymond Ave Station at 11:48 and the destination at 12:12:48 — eleven
 * minutes earlier, with no transfer. It is not a worse option; it is the same
 * option, described as a change of train.
 *
 * So: dominated, and folded into the stay-aboard journey it really is — the
 * relay leg (and whatever access leg fed it) is stripped, the option is
 * re-anchored to the stop that leg ended at with the boarded trip's OWN
 * arrival there, and it is re-scored. `journeySignature` then collapses it
 * into the genuine candidate for that stop when there is one, and when there
 * is not (the stop never made `selectCandidateStops`' bounded set) the rider
 * still gets the journey — which is why this folds rather than drops.
 *
 * THE CASE THIS MUST NOT EAT: a boarded trip that short-turns. If the run ends
 * before the stop the later train reaches, changing trains is the only way
 * there and the transfer is a real answer. `downstream` is exactly the test:
 * `getDownstreamStops` lists only the stops the BOARDED trip still serves
 * ahead of the rider, so a relay whose alight stop is not in it — or is not
 * strictly beyond the stop the plan was fetched from — is left alone.
 */
export function foldSameRouteRelay(
  option: ScoredAlightOption,
  boarded: BoardedTrip,
  downstream: DownstreamStop[]
): ScoredAlightOption | null {
  const { routeId, tripId } = boarded
  if (!routeId || !tripId) return option
  const legs: any[] = option.itinerary.legs || []
  const relayIdx = legs.findIndex((l) => l.transitLeg)
  if (relayIdx < 0) return option
  const relay = legs[relayIdx]
  if (getLegRouteId(relay) !== routeId) return option
  // The rider's OWN trip continuing: not a relay at all. Left alone so
  // mergeAdjacentSameTripLegs can splice it into one ride, which is what
  // builtAlightStop then reads the true alight stop off.
  if (legTripId(relay) === tripId) return option

  const relayEndStopId = legAlightStopId(relay)
  const stayAboard = relayEndStopId
    ? downstream.find((d) => d.stop.id === relayEndStopId)
    : undefined
  const anchor = downstream.find((d) => d.stop.id === option.stopId)
  if (
    !stayAboard ||
    !anchor ||
    stayAboard.stopIndexInTrip <= anchor.stopIndexInTrip
  ) {
    // The boarded trip does not serve that stop after this one — a short-turn,
    // or a later train running past this run's terminus. A real transfer.
    return option
  }

  const rest = legs.slice(relayIdx + 1)
  // The relay WAS the whole plan: "stay aboard to that stop" is the answer and
  // the stop's own candidate already says it. A zero-leg itinerary is not an
  // option, so drop rather than offer one.
  if (rest.length === 0) return null

  // The remainder was planned to start when the LATER train would have dropped
  // the rider; staying aboard puts them there earlier, so its times have to
  // move with them — otherwise the option renders a ride ending 11:48 above a
  // bike leg that departs at 12:00 and an arrival twelve minutes late.
  //
  // Only a street remainder may be shifted. A scheduled connection after the
  // alight does not move because the rider got there sooner — they wait — so
  // those legs keep their own times and the wait lands in the duration below,
  // which is what it costs.
  const delta = stayAboard.busArrivalEpoch - Number(relay.endTime)
  const shiftable = rest.every((l) => !l.transitLeg) && Number.isFinite(delta)
  const shifted = shiftable
    ? rest.map((l) => ({
        ...l,
        endTime: Number(l.endTime) + delta,
        startTime: Number(l.startTime) + delta
      }))
    : rest

  const lastEnd = Number(shifted[shifted.length - 1]?.endTime)
  const endTime = Number.isFinite(lastEnd)
    ? Math.max(lastEnd, stayAboard.busArrivalEpoch)
    : Number(option.itinerary.endTime)
  // Measured from the moment the rider is actually off the train, so the wait
  // for anything scheduled after it is inside the number rather than beside
  // it. scoreAlightOption then lands exactly on endTime.
  const startTime = stayAboard.busArrivalEpoch
  const itinerary = {
    ...option.itinerary,
    duration: Number.isFinite(endTime)
      ? (endTime - startTime) / 1000
      : option.itinerary.duration,
    endTime,
    legs: shifted,
    startTime,
    transfers: Math.max(0, shifted.filter((l) => l.transitLeg).length - 1)
  } as Itinerary
  return {
    ...option,
    // Re-anchored onto stayAboard, so the floor question is stayAboard's now.
    arrival: scoreAlightOption(startTime, itinerary, {
      arrivalIsFloor: stayAboard.arrivalIsFloor
    }),
    arrivalIsFloor: stayAboard.arrivalIsFloor,
    busArrivalEpoch: stayAboard.busArrivalEpoch,
    itinerary,
    realtime: stayAboard.realtime,
    stopId: stayAboard.stop.id,
    stopName: stayAboard.stop.name
  }
}

/**
 * Across the candidate alight stops whose onward plans came back, return the
 * best overall onward options ranked by the metrics that matter — earliest
 * total arrival (bus arrival at the stop + remaining-journey duration), then
 * fewer transfers, then less walking. Every usable itinerary from every stop is
 * a candidate (the rider doesn't care which stop, just the best journeys);
 * near-identical journeys are deduped and the list is capped at `limit`.
 *
 * `keepRouteId` is the route the rider already chose for the leg after this
 * bus. It never filters — it wins ties, and it holds the last slot so the cap
 * cannot cut it. Losing the chosen route to a display limit is the same failure
 * applyAutoReroute fixed by searching collectRerouteCandidates(all, 50) instead
 * of the five it shows.
 */
export function rankAlightOptions(
  results: AlightCandidateResult[],
  {
    boarded = null,
    downstream = null,
    keepRouteId = null,
    limit = 5,
    nowMs = null,
    tokenHopMaxMeters,
    tokenHopToleranceMs,
    walkOnlyMax = 1200
  }: {
    boarded?: BoardedTrip | null
    downstream?: DownstreamStop[] | null
    keepRouteId?: string | null
    limit?: number
    nowMs?: number | null
    tokenHopMaxMeters?: number
    tokenHopToleranceMs?: number
    walkOnlyMax?: number
  } = {}
): AlightOption[] {
  const scored: ScoredAlightOption[] = []
  // AlightCandidateResult does not carry the provenance of its own
  // busArrivalEpoch — the candidate fetch copies the epoch and nothing else —
  // so it is read back off the downstream list the epochs came from. Absent
  // `downstream` (every caller that cannot say what the rider is aboard), the
  // flag is simply unknown and the score keeps its lower bound.
  const floorByStopId = new Map<string, boolean>()
  ;(downstream || []).forEach((d) => {
    if (d.stop?.id) floorByStopId.set(d.stop.id, d.arrivalIsFloor)
  })
  results.forEach((r) => {
    if (!r || r.error) return
    const arrivalIsFloor = floorByStopId.get(r.stopId) ?? false
    ;(r.itineraries || []).forEach((itin) => {
      if (!isUsableItinerary(itin, walkOnlyMax)) return
      if (!isReachableItinerary(itin, r.busArrivalEpoch, nowMs)) return
      const option: ScoredAlightOption = {
        arrival: scoreAlightOption(r.busArrivalEpoch, itin, { arrivalIsFloor }),
        arrivalIsFloor,
        busArrivalEpoch: r.busArrivalEpoch,
        itinerary: itin,
        realtime: r.realtime,
        stopId: r.stopId,
        stopName: r.stopName
      }
      // Same route, different trip = the next train, not a transfer. Folded
      // into the stay-aboard journey before it can be ranked as one; a
      // no-op for every caller that cannot say what the rider is aboard.
      const folded =
        boarded && downstream
          ? foldSameRouteRelay(option, boarded, downstream)
          : option
      if (!folded) return
      scored.push(folded)
    })
  })

  const bestArrival = scored.reduce((m, o) => Math.min(m, o.arrival), Infinity)
  markSlackDemoted(scored, bestArrival, boarded?.tripId)
  scored.sort((a, b) => compareAlightOptions(a, b, keepRouteId, bestArrival))

  // An onward plan that ends with a token bus hop does not get to sit above the
  // same journey without it (4.2). Applied BEFORE the dedupe and the cap, so a
  // hop-free sibling that the arrival sort had pushed past `limit` gets its
  // place back rather than being cut and then not found. Reorders only —
  // keepRouteId's held slot below still works off the full deduped list, so the
  // rider's own route can never be demoted out of the answer.
  const ordered = demoteTokenTransitHopsBy(
    scored,
    (option) => option.itinerary,
    { maxHopMeters: tokenHopMaxMeters, toleranceMs: tokenHopToleranceMs }
  )

  const strip = (option: ScoredAlightOption): AlightOption => ({
    arrivalIsFloor: option.arrivalIsFloor,
    busArrivalEpoch: option.busArrivalEpoch,
    itinerary: option.itinerary,
    realtime: option.realtime,
    stopId: option.stopId,
    stopName: option.stopName
  })

  const seen = new Set<string>()
  const ranked: AlightOption[] = []
  const deduped: ScoredAlightOption[] = []
  for (const option of ordered) {
    const sig = journeySignature(option.stopId, option.itinerary)
    if (seen.has(sig)) continue
    seen.add(sig)
    deduped.push(option)
    if (ranked.length < limit) ranked.push(strip(option))
  }

  // The least-street option inside the tie bucket holds a slot too (54.2): the
  // 130 m stay-aboard transfer was cut by the pool cap while longer bike
  // options kept their places. Normally it already ranks near the top of the
  // bucket; this only matters when keep-route options crowd it out.
  if (ranked.length >= limit && deduped.length > ranked.length) {
    const inBucket = deduped.filter((o) => o.arrival - bestArrival <= TIE_MS)
    const pool = inBucket.some((o) => !o.slackDemoted)
      ? inBucket.filter((o) => !o.slackDemoted)
      : inBucket
    const least = pool.reduce<ScoredAlightOption | null>(
      (m, o) =>
        !m || accessStreetMeters(o.itinerary) < accessStreetMeters(m.itinerary)
          ? o
          : m,
      null
    )
    if (least) {
      const sig = journeySignature(least.stopId, least.itinerary)
      const present = ranked.some(
        (o) => journeySignature(o.stopId, o.itinerary) === sig
      )
      if (!present) ranked[ranked.length - 1] = strip(least)
    }
  }

  // The chosen route holds a slot. It is already ranked ahead of anything it
  // ties with; if it is genuinely slower than `limit` alternatives it lands in
  // the last one rather than vanishing. Replacing the last entry keeps the list
  // exactly as long as the caller asked for.
  if (keepRouteId && ranked.length >= limit) {
    const alreadyKept = ranked.some(
      (o) => onwardRouteOfItinerary(o.itinerary) === keepRouteId
    )
    const chosen = deduped.find(
      (o) => onwardRouteOfItinerary(o.itinerary) === keepRouteId
    )
    if (!alreadyKept && chosen) ranked[ranked.length - 1] = strip(chosen)
  }
  return ranked
}

/**
 * The single best stop to get off — the top of the ranked list. Retained for
 * callers that only want one option.
 */
export function pickBestAlightOption(
  results: AlightCandidateResult[],
  {
    nowMs = null,
    walkOnlyMax = 1200
  }: { nowMs?: number | null; walkOnlyMax?: number } = {}
): AlightOption | null {
  return rankAlightOptions(results, { nowMs, walkOnlyMax })[0] ?? null
}

/**
 * From ranked alight options, the best one that keeps the rider on the route
 * they already chose. Returns null when nothing onward runs that route — the
 * caller must then ASK rather than apply, because an automatic update that
 * picks a different route is the one thing the rider has ruled out.
 *
 * The AlightOption twin of pickSameRouteReroute (lib/util/state.js): same
 * contract, but it returns the option rather than the itinerary, because the
 * alight stop it carries is half the answer. The options arrive already sorted,
 * so "best" is simply the first match.
 */
export function pickSameRouteAlight(
  options: AlightOption[] | null | undefined,
  routeId: string | null | undefined
): AlightOption | null {
  if (!routeId) return null
  return (
    (options || []).find(
      (o) => onwardRouteOfItinerary(o.itinerary) === routeId
    ) ?? null
  )
}

/**
 * One row of the onboard "where do you want to get off?" list.
 *
 * `option` is what the row renders and what a tap starts; `variants` is every
 * option that folded into it, `option` first.
 */
export interface OnboardOptionGroup<T> {
  option: T
  variants: T[]
}

/** The itinerary an onboard option DISPLAYS: current-bus leg included. */
function displayItineraryOf(option: {
  displayItinerary?: Itinerary
  itinerary: Itinerary
}): Itinerary {
  return option.displayItinerary || option.itinerary
}

/**
 * Fold the ranked alight options into display rows, the way the planner's
 * results list folds its itineraries.
 *
 * The rider, 2026-08-27: *"on the already on the bus search they aren't
 * stacked, just a list of the same routes."* They were right — five ranked
 * options off one bus are routinely the SAME route chain reached from five
 * different alight stops, and `mergeByRouteSignature` (which fixed exactly
 * this on the planner path, `0d37eed2`) is applied in
 * narrative-itineraries.js and nowhere else. So this is the same idiom on the
 * onboard path: group by `transitRouteSignature` of the displayed itinerary,
 * keep the best-ranked member as the row, and hang the rest off it for the
 * drill-down (the alight stop each one uses is a real choice — it can be a
 * mile of closing bike either way — so nothing is dropped).
 *
 * An itinerary with no transit after the bus has an empty signature; those are
 * NOT grouped together, for the same reason `itinerariesAreEqual` refuses to —
 * "bike from 98th St" and "bike from Nicollet" share nothing but the absence
 * of a route.
 *
 * Rows are then reordered by `demoteTokenTransitHops`, which the planner list
 * applies to its own merged rows: a 602 m hop that ends in a 1743 m bike does
 * not get to sit above the same journey without it. Reorder only; nothing is
 * removed.
 */
export function groupAlightOptionsByRoute<
  T extends { displayItinerary?: Itinerary; itinerary: Itinerary }
>(
  options: T[] | null | undefined,
  {
    maxHopMeters,
    toleranceMs
  }: { maxHopMeters?: number; toleranceMs?: number } = {}
): Array<OnboardOptionGroup<T>> {
  const groups: Array<OnboardOptionGroup<T>> = []
  const bySignature = new Map<string, OnboardOptionGroup<T>>()

  ;(options || []).forEach((option) => {
    if (!option) return
    const signature = transitRouteSignature(displayItineraryOf(option))
    const existing = signature ? bySignature.get(signature) : undefined
    if (existing) {
      existing.variants.push(option)
      return
    }
    const group: OnboardOptionGroup<T> = { option, variants: [option] }
    if (signature) bySignature.set(signature, group)
    groups.push(group)
  })

  if (groups.length < 2) return groups

  // demoteTokenTransitHops is a stable partition over itineraries, so tag each
  // row's displayed itinerary with its position, reorder, and read the rows
  // back out. The tag is a shallow copy: nothing the caller holds is mutated.
  const tagged = groups.map((group, index) =>
    Object.assign({}, displayItineraryOf(group.option), {
      __groupIndex: index
    })
  )
  return demoteTokenTransitHops(tagged, { maxHopMeters, toleranceMs }).map(
    (itin) => groups[itin.__groupIndex]
  )
}
