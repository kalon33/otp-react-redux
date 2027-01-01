import type { Leg } from '@opentripplanner/types'

import { bearingBetween } from './turn-view'
import { calculateDistance, decodeLegGeometry } from './position-matching'
import { COMPANY_APART_M } from './vehicle-company'
import {
  findVehicleById,
  FIX_ACCURACY_MAX_M,
  FIX_STALE_MS,
  shouldRebindRidingTrip,
  VEHICLE_RECORD_STALE_SEC
} from './transit-trust'
import { hasUsablePosition } from './vehicle-matching'
import type { RidingState } from './types'
import type { RouteMatchResult } from './position-matching'
import type { VehicleCompany } from './vehicle-company'
import type { VehicleMatchResult, VehiclePosition } from './vehicle-matching'

/**
 * Deciding the sticky "riding" fact, as a pure function.
 *
 * This logic used to live inline in handlePositionUpdate, the one part of Go
 * Mode with no test coverage at all — which is where every riding bug of
 * 2026-08-27 lived. Extracting it follows the same shape the rest of this
 * module already uses (a pure evaluator, with the caller owning dispatch).
 */

/** How much progress along a transit leg counts as being aboard it. */
export const RIDING_MIN_PROGRESS = 0.05

/**
 * GPS alone may only ESTABLISH riding within this distance of the leg's shape.
 *
 * The matcher's transit corridor is 250m because sparse polylines demand it —
 * but that is a statement about the match being usable, not about the rider
 * being on a bus. On 2026-08-27 a rider biking a street 248m from a parallel
 * bus route crossed RIDING_MIN_PROGRESS and was declared aboard, which armed a
 * boarded-earlier auto-replan that threw away the bike leg they were actually
 * on. A trusted vehicle match is exempt: it is direct evidence, and it is what
 * keeps the boarded-earlier rescue working. Retention is also exempt — a rider
 * already established keeps the wide corridor, so an urban canyon does not
 * shed the fact (only the sustained off-route timer does).
 */
export const RIDING_ESTABLISH_MAX_DISTANCE_M = 100

/**
 * Rider ground speed that corroborates "I am on a moving vehicle" when nothing
 * else does. Deliberately above a brisk walk and below traffic speed: the point
 * is only to separate a rider standing at a kerb from one being carried.
 */
export const RIDING_ESTABLISH_MIN_SPEED_MPS = 3

/**
 * How close to a transit leg's BOARDING STOP counts as waiting at it.
 *
 * Generous on purpose: a BRT station platform, its two entrances and the kerb
 * a local stops at are all "at the stop", and the fix taken under a shelter is
 * not a good one.
 */
export const BOARD_STOP_DWELL_RADIUS_M = 120

/**
 * How long the rider must have been at the boarding stop before GPS alone may
 * assert they are aboard. The rider's own spec, in his words: "only board
 * after rider is at bus station for x minutes, then begins moving".
 *
 * This is the gate that was missing on 2026-09-01. At 10:47:15 the rider was
 * cycling at 8.0 m/s, 4.3 km from the leg's boarding stop, with no vehicle
 * anywhere in the feed — and the ONLY thing that changed on the tick that
 * declared them aboard was distanceFromRoute crossing
 * RIDING_ESTABLISH_MAX_DISTANCE_M as the bike path converged on the Orange
 * Line's geometry (108.1 m at 10:47:14, 100.0 m at 10:47:15). Proximity to a
 * bus route plus motion is what a cyclist riding beside one looks like.
 *
 * A minute rather than "x minutes": the rider prefers gentle figures, and a
 * minute is already longer than every false board on record survived.
 */
export const BOARD_STOP_DWELL_MIN_MS = 60_000

/**
 * The most one tick may add to the dwell. A backgrounded app delivers fixes
 * minutes apart; those gaps are not proof the rider stood at the kerb.
 */
export const BOARD_STOP_DWELL_MAX_STEP_MS = 10_000

/**
 * A fix this uncertain places the rider nowhere in particular, so it may not
 * ESTABLISH aboard-ness however close its projection lands. On 2026-08-31 at
 * 17:15:01 a fix reporting 1254.7 m of accuracy and no speed at all projected
 * 20.3 m from the shape at progressAlongLeg 0.0514 — a hair over
 * RIDING_MIN_PROGRESS — and boarded the rider 6m22s early (backlog 4.4).
 *
 * Same figure and meaning as transit-trust's FIX_ACCURACY_MAX_M; kept local
 * because transit-trust imports this module.
 */
export const RIDING_ESTABLISH_MAX_ACCURACY_M = 100

/**
 * Consecutive same-vehicle polls before the boarding prompt may auto-confirm a
 * vehicle on the rider's behalf.
 *
 * On 2026-09-01 ride 1, 08:26:26, ONE poll did it: `consecutiveMatches: 1`,
 * confidence `medium`, the bus 135 m away and its `nextStopId` still the
 * rider's own boarding stop — i.e. it had not arrived. The auto-confirm minted
 * `confidence: "confirmed"` and CONFIRM_VEHICLE's SET_RIDING landed 3 ms
 * later, so the whole board decision rested on a single poll of a bus that was
 * still approaching. Three polls is ~3 s of agreement, which is what the
 * matcher's own promotion to 'high' already asks for and no more.
 */
export const BOARD_AUTO_CONFIRM_MIN_CONSECUTIVE = 3

/**
 * The rider's continuous wait at one leg's boarding stop.
 *
 * Kept on the trip session rather than derived per tick: "how long have they
 * been here" is not a function of one position, and the whole point of the
 * gate is that it cannot be satisfied by a single fix.
 */
export interface BoardStopDwell {
  /** ms spent continuously within BOARD_STOP_DWELL_RADIUS_M of the stop. */
  dwellMs: number
  /** The fix clock of the last tick folded in. */
  lastTickMs: number
  /** Which leg's boarding stop this dwell is about. */
  legIndex: number
}

/**
 * Fold one fix into the boarding-stop dwell.
 *
 * Leaving the radius, or moving to a different leg, restarts the count from
 * zero — a rider who cycled past a stop has not waited at it. An unknown
 * distance (a leg with no stop coordinates) also clears, because the honest
 * answer to "have they waited here" is then "we cannot say", and this gate
 * exists to refuse on exactly that.
 */
export function trackBoardStopDwell(
  prev: BoardStopDwell | null,
  sample: {
    distanceToBoardStopM: number | null
    legIndex: number
    nowMs: number
  }
): BoardStopDwell | null {
  const { distanceToBoardStopM, legIndex, nowMs } = sample
  const awayFromStop =
    distanceToBoardStopM == null ||
    !Number.isFinite(distanceToBoardStopM) ||
    distanceToBoardStopM > BOARD_STOP_DWELL_RADIUS_M

  // A different leg's boarding stop is a different question; start again.
  if (prev == null || prev.legIndex !== legIndex) {
    return awayFromStop ? null : { dwellMs: 0, lastTickMs: nowMs, legIndex }
  }

  // Once the wait has actually run its course it is a FACT about this leg, not
  // a condition the rider has to keep satisfying — and leaving the stop is
  // precisely what boarding looks like.
  //
  // Without this latch the gate is unsatisfiable on any transit leg longer
  // than BOARD_STOP_DWELL_RADIUS_M / RIDING_MIN_PROGRESS (~2.4 km), because
  // GPS establishment ALSO needs progressAlongLeg >= RIDING_MIN_PROGRESS: on
  // the 2026-07-29 Orange Line leg (13,279 m) 5% is 664 m down the freeway,
  // some 550 m past the point where the dwell had already been erased. The
  // recorded ride shows exactly that — 332 s of genuine waiting at I-35W &
  // 46th St Station, discarded at 17:28:03 as the bus pulled away, so the
  // riding fact could only ever come from whatever the vehicle feed said next.
  const waitCompleted = prev.dwellMs >= BOARD_STOP_DWELL_MIN_MS
  if (awayFromStop) {
    return waitCompleted ? { ...prev, lastTickMs: nowMs } : null
  }

  const step = Math.min(
    Math.max(0, nowMs - prev.lastTickMs),
    BOARD_STOP_DWELL_MAX_STEP_MS
  )
  return {
    dwellMs: prev.dwellMs + step,
    lastTickMs: nowMs,
    legIndex
  }
}

/**
 * Has the matched vehicle actually got to the rider's boarding stop?
 *
 * A GTFS-RT record whose `nextStopId` IS the boarding stop is a bus that has
 * not arrived yet: on 2026-09-01 ride 1 the rider stood on the platform at
 * 0.0-0.9 m/s while 8139 reported `nextStopId: 1:56831` — "I-35W & 98th St
 * Station", the rider's own stop — 127-135 m out, and the app declared them
 * aboard it. Once the bus is at or past the stop its next stop is a different
 * one, which is the cheapest honest statement that boarding was possible.
 *
 * A feed that publishes no next stop, or a leg with no boarding stop id,
 * passes: never block a decision on data an agency simply does not publish
 * (the same policy as the null headsign and null accuracy cases above).
 *
 * ...but `nextStopId` alone is not the whole statement, because it does not
 * distinguish a bus APPROACHING the stop from one standing AT it. Metro
 * Transit keeps naming the current stop while the doors are open: measured on
 * `orange-line-0729.json`, 8140 reported `stopStatus: "STOPPED_AT"` with
 * `nextStopId: "1:53543"` — the rider's own stop — on all five records from
 * 17:27:49 to 17:28:48, sitting 39 m and then 23-25 m off the I-35W & 46th St
 * platform at `speed: 0`. It only named a different stop (`1:52719`) at
 * 17:28:52, ON DEPARTURE, by which time it was already 230 m up the freeway.
 * So the plain rule refuses exactly the bus the rider is stepping onto, for
 * the whole minute it is boardable (6.38).
 *
 * `stopStatus` is the field that separates the two cases, so a `STOPPED_AT`
 * naming the boarding stop counts as REACHED. This cannot weaken the
 * 2026-09-01 ride 1 refusal that the gate exists for: 8139 was 127-135 m out
 * and `IN_TRANSIT_TO`, which still fails. A record with no `stopStatus` (or
 * any other status) falls through to the original comparison unchanged.
 */
export function vehicleReachedBoardStop(
  match:
    | { nextStopId?: string | null; stopStatus?: string | null }
    | null
    | undefined,
  matchedLeg: Leg | null | undefined
): boolean {
  const boardStopId =
    (matchedLeg as any)?.from?.stopId ?? (matchedLeg as any)?.from?.stopCode
  const nextStopId = match?.nextStopId
  if (!boardStopId || nextStopId == null) return true
  if (nextStopId !== boardStopId) return true
  // Same stop named — the dwelling case is the only one that is nonetheless
  // "reached". Compared case-insensitively: the field arrives as the GTFS-RT
  // enum name from some producers and lower-cased from others.
  return String(match?.stopStatus ?? '').toUpperCase() === 'STOPPED_AT'
}

/**
 * Every stop id this leg is known to call at, or null when the leg does not
 * say. Ids arrive in three shapes on the same object — `1:53543` on
 * `from`/`to`, the bare code `53543` beside it, and a base64 `Stop:1:52719`
 * on `intermediateStops` — so everything is reduced to the trailing segment.
 *
 * Null unless the leg ENUMERATES its calls: a leg carrying only `from` and
 * `to` may still stop ten times in between (several recorded fixtures have an
 * empty `intermediateStops`), and "not in the list" would then be a statement
 * about the recording rather than about the bus.
 */
function legCalledStopKeys(matchedLeg: any): Set<string> | null {
  const intermediate = matchedLeg?.intermediateStops
  if (!Array.isArray(intermediate) || intermediate.length === 0) return null
  const keys = new Set<string>()
  const add = (v: unknown) => {
    if (typeof v === 'string' && v) keys.add(v.slice(v.lastIndexOf(':') + 1))
  }
  for (const place of [matchedLeg?.from, matchedLeg?.to, ...intermediate]) {
    add(place?.stopId)
    add(place?.stopCode)
    add(place?.stop?.gtfsId)
    add(place?.stop?.code)
  }
  return keys.size ? keys : null
}

/**
 * Is the vehicle heading for a stop this leg actually calls at?
 *
 * The other half of matchDescribesLeg. A route id says which SERVICE a match
 * is about; it says nothing about which way round the loop the bus is going,
 * and on 2026-07-29 that is the whole incident: one stale position for the
 * rider's own bus (8140 sat at the platform with speed 0 for 44 s after the
 * rider had already pulled away on it) let the OPPOSITE-direction Orange Line
 * across I-35W, 8141 on trip 1:1082792, win the match at 559 m and establish
 * the riding fact. Every direction gate the matcher owns was inert on that
 * data: the feed published `heading: null` for 8141 on the deciding snapshot,
 * and no `directionId` at all.
 *
 * Its next stop, though, was 1:53542 — the NORTHBOUND platform at 46th St —
 * and it never once named a stop on the rider's leg (1:17780, 1:53311,
 * 1:53313, 1:53314 followed). 8140 named nothing else: 1:53543, 1:52719,
 * 1:56832, 1:56884, 1:56833, the leg's five calls in order. Where the leg
 * lists its calls, "your bus is going to a stop you are not going to" is the
 * cheapest honest statement that a match is about a different bus, and it
 * holds when heading, direction_id and headsign are all missing.
 *
 * Silent on the data agencies omit: no next stop in the feed, or a leg that
 * does not enumerate its calls, passes — the same policy as the null headsign
 * and null accuracy cases.
 */
export function matchServesLegStops(
  match: { nextStopId?: string | null } | null | undefined,
  matchedLeg: Leg | null | undefined
): boolean {
  const nextStopId = match?.nextStopId
  if (nextStopId == null) return true
  const calls = legCalledStopKeys(matchedLeg as any)
  if (calls == null) return true
  return calls.has(nextStopId.slice(nextStopId.lastIndexOf(':') + 1))
}

/**
 * Has the bus the rider is riding gone past the stop this leg ends at?
 *
 * One of the two ways out of the riding-leg hold in `shouldTransitionToNextLeg`
 * (backlog 77.2a): a rider still aboard after the bus has left their get-off
 * stop behind is no longer being carried toward it, so the hold has nothing
 * left to protect.
 *
 * True when the vehicle's next stop is not one of this leg's calls (the leg
 * lists them from boarding to alight, so a stop outside that list is past the
 * end), or when it is STOPPED_AT the alight stop itself. Silent — false — on a
 * record with no next stop or a leg that does not enumerate its calls, the
 * same policy as {@link matchServesLegStops}: never conclude from data an
 * agency does not publish. Silence keeps the hold, which then releases on the
 * rider's own position (the get-off zone) instead.
 */
export function vehiclePassedLegEnd(
  match:
    | { nextStopId?: string | null; stopStatus?: string | null }
    | null
    | undefined,
  leg: Leg | null | undefined
): boolean {
  const key = stopKey(match?.nextStopId)
  if (key == null) return false
  const calls = legCalledStopKeys(leg as any)
  if (calls == null) return false
  if (!calls.has(key)) return true
  const to: any = (leg as any)?.to
  const alightKeys = [
    to?.stopId,
    to?.stopCode,
    to?.stop?.gtfsId,
    to?.stop?.code
  ]
    .map(stopKey)
    .filter((k): k is string => k != null)
  return (
    alightKeys.includes(key) &&
    String(match?.stopStatus ?? '').toUpperCase() === 'STOPPED_AT'
  )
}

/**
 * Does this riding fact rest on a real bus, or only on a projection?
 *
 * `route:<routeId>` ids are synthetic — minted by the riding lock and by
 * replanFromAboard, in no feed, refreshable by nothing — so they carry exactly
 * as much evidence as a null: none.
 */
export function ridingFactIsEvidenced(
  riding: { vehicleId: string | null } | null | undefined
): boolean {
  const id = riding?.vehicleId
  return !!id && !id.startsWith('route:')
}

/**
 * ─── Is a remembered riding fact still about NOW? (54.1, 15.3) ──────────────
 *
 * STOP_GO_MODE keeps `riding` on purpose (7/12: the rider backed out and
 * reopened "I'm on the bus" a moment later), but nothing re-evidences the fact
 * while Go Mode is off — no tick, no off-route clock — so it was kept for ever.
 * On 2026-10-15 (session mva4fpf5-hhg1cf) the Blue Line fact from 18:14:17
 * (vehicle 1:31286, trip 1:892049, northbound, a run that ended at Target
 * Field at 18:51) was re-confirmed by START_GO_MODE at 21:21:07 and silently
 * re-adopted by "I'm on the bus" at 21:26:13, for a rider going SOUTH near
 * Terminal 1: the first get-off list offered stations behind them, and the
 * stale match forced TRANSITION_LEG 1 five seconds into the 21:21 trip.
 *
 * A kept fact is dropped when any one of these says it is over:
 * - Go Mode was stopped more than RIDING_KEPT_MAX_MS ago (`keptAtMs`). The
 *   7/12 back-out-and-reopen is seconds; ten minutes is generous for it.
 * - The ridden trip's last stop time (realtime where published) is more than
 *   RIDING_TRIP_END_SLACK_MS past — nobody is aboard a run that has finished.
 * - A FRESH feed record for the remembered vehicle names a different trip: the
 *   train has moved on to its next run, the rider has not been carried along.
 *   "Fresh" here needs a known age: a record with no timestamp may be hours
 *   old in the route cache (nothing evicts it), and the cost of a wrong drop is
 *   a re-ask, so unknown evidence never drops the fact.
 * Unknown data (no trip record, no feed) never drops it either — the same
 * policy as everywhere else in this module.
 */
export const RIDING_KEPT_MAX_MS = 10 * 60_000

/** Slack past the ridden trip's final stop time before the fact is over. */
export const RIDING_TRIP_END_SLACK_MS = 10 * 60_000

export type RidingStaleReason =
  | 'kept-too-long'
  | 'trip-ended'
  | 'vehicle-on-other-trip'

interface TripStopTimeLike {
  realtimeArrival?: number | null
  scheduledArrival?: number | null
  serviceDay?: number | null
}

/** Epoch ms of a trip's last stop time, or null when the record cannot say. */
export function tripLastStopMs(
  trip: { stopTimes?: TripStopTimeLike[] | null } | null | undefined
): number | null {
  let last: number | null = null
  for (const st of trip?.stopTimes || []) {
    const sec = st?.realtimeArrival ?? st?.scheduledArrival
    if (typeof st?.serviceDay !== 'number' || typeof sec !== 'number') continue
    const ms = (st.serviceDay + sec) * 1000
    if (Number.isFinite(ms) && (last == null || ms > last)) last = ms
  }
  return last
}

/** Is the fact past its keep window (only meaningful while Go Mode is off)? */
export function ridingKeptTooLong(
  riding: Pick<RidingState, 'keptAtMs'> | null | undefined,
  nowMs: number
): boolean {
  const kept = riding?.keptAtMs
  return typeof kept === 'number' && nowMs - kept > RIDING_KEPT_MAX_MS
}

export function ridingFactStaleReason(input: {
  nowMs: number
  riding: RidingState | null | undefined
  /** transitIndex.trips[riding.tripId], when cached. */
  trip?: { stopTimes?: TripStopTimeLike[] | null } | null
  /** transitIndex.routes[riding.routeId].vehicles, when polled. */
  vehicles?: VehiclePosition[] | null
}): RidingStaleReason | null {
  const { nowMs, riding, trip, vehicles } = input
  if (!riding) return null
  if (ridingKeptTooLong(riding, nowMs)) return 'kept-too-long'
  const endMs = tripLastStopMs(trip)
  if (endMs != null && nowMs > endMs + RIDING_TRIP_END_SLACK_MS) {
    return 'trip-ended'
  }
  if (ridingFactIsEvidenced(riding) && riding.tripId) {
    const record = findVehicleById(vehicles, riding.vehicleId, nowMs)
    const feedTrip = record?.vehicle?.tripId ?? null
    if (
      record &&
      record.ageSec != null &&
      record.ageSec <= VEHICLE_RECORD_STALE_SEC &&
      feedTrip &&
      feedTrip !== riding.tripId
    ) {
      return 'vehicle-on-other-trip'
    }
  }
  return null
}

/** The fact is safe to adopt again without asking. */
export function ridingFactIsCurrent(
  input: Parameters<typeof ridingFactStaleReason>[0]
): boolean {
  return !!input.riding && ridingFactStaleReason(input) == null
}

/**
 * ─── Has the rider stepped off the leg the riding fact is about? (70.3) ─────
 *
 * The riding fact clears only on TRANSITION_LEG, and the board-time gate in
 * `shouldTransitionToNextLeg` holds that back — by design — while the next
 * bus is more than 5 min out. So at a bus-to-bus transfer stop the fact still
 * names the bus the rider just left, and its readers take it literally: the
 * reroute button hands off to the aboard flow and offers that bus's stops,
 * and a planner search is biased toward that bus's route.
 *
 * 2026-10-20, session `mvh6ypt8-rtb6ih`: the rider got off Gold Line bus 8233
 * at 6th St & Washington (leg 0 at 100 %, stopsRemaining 0 from 16:30:52) and
 * stood 3-22 m from the stop at 0-0.3 m/s. The 94 was 16:37:28, so no
 * transition. Bus 8233's frame 16:31:16 (received 16:31:51) named Smith Ave &
 * 5th St as its next stop — past the alight stop. The 16:32:03.962 reroute tap
 * opened the Gold Line's get-off list; the pick started a trip 431 m up the
 * line.
 *
 * True only when ALL hold:
 * - Go Mode active, an evidenced riding fact anchored to a leg;
 * - the trip's progress is on that leg and the leg is finished
 *   (stopsRemaining 0, or progress ≥ RIDDEN_LEG_DONE_PROGRESS);
 * - the rider's own fix is fresh (< FIX_STALE_MS), usable (accuracy ≤
 *   FIX_ACCURACY_MAX_M), within EARLY_ALIGHT_STOP_RADIUS_M of the leg's alight
 *   stop, and slower than RIDING_ESTABLISH_MIN_SPEED_MPS — a fix with no speed
 *   does not qualify;
 * - the ridden vehicle's feed record has a KNOWN age ≤ VEHICLE_RECORD_STALE_SEC,
 *   a position more than RIDING_ESTABLISH_MAX_DISTANCE_M from the rider's fix,
 *   and either names a different trip, or names a next stop that is none of
 *   this leg's calls (boarding stop through alight stop) — i.e. the bus has
 *   served the alight stop and left it without the rider.
 *
 * Unknown data never makes it true: no record, a record with no timestamp, no
 * next stop, an alight stop with no id. The safe direction is today's
 * behaviour (treat the rider as aboard).
 *
 * The bus dwelling at the alight stop with the rider still on it is NOT this:
 * its record names the alight stop itself (STOPPED_AT 6th St & Washington,
 * frames 16:30:36 and 16:30:44 on the same ride). A rider dwelling aboard at
 * an intermediate stop is not this either — the leg is not finished.
 *
 * This decides nothing about the fact itself — it is never cleared here, and
 * the TRANSITION_LEG lifecycle is unchanged. Readers that would act on "aboard"
 * ask this first.
 */
export const RIDDEN_LEG_DONE_PROGRESS = 99.5

/**
 * The leg a progress reading is on is finished behind the rider: its stop
 * count has reached 0 (at or past the alight stop) or the rider is at the end
 * of its shape. `stopsRemaining` here is the tick's LATCHED count
 * (latchStopsRemaining), so a matcher that slides progress back once the rider
 * is off the shape cannot un-finish the leg. One definition, read by
 * riderLeftRiddenLeg (70.3) and by the missed-bus classifier (75.3).
 */
export function legFinishedBehindRider(
  progress:
    | { currentLegProgress?: number | null; stopsRemaining?: number | null }
    | null
    | undefined
): boolean {
  if (!progress) return false
  return (
    progress.stopsRemaining === 0 ||
    (typeof progress.currentLegProgress === 'number' &&
      progress.currentLegProgress >= RIDDEN_LEG_DONE_PROGRESS)
  )
}

export function riderLeftRiddenLeg(state: any, nowMs: number): boolean {
  const goMode = state?.otp?.goMode
  const riding: RidingState | null | undefined = goMode?.riding
  if (!goMode?.isActive || !riding || !(riding.legIndex >= 0)) return false
  if (!ridingFactIsEvidenced(riding)) return false
  const leg: any = goMode.activeItinerary?.legs?.[riding.legIndex]
  if (!leg?.transitLeg || leg.to?.lat == null || leg.to?.lon == null) {
    return false
  }

  const progress = goMode.progress
  if (!progress || progress.currentLegIndex !== riding.legIndex) return false
  if (!legFinishedBehindRider(progress)) return false

  const fix: GeolocationPosition | null = goMode.tracking?.lastPosition ?? null
  const at = Number(fix?.timestamp)
  if (!fix?.coords || !Number.isFinite(at)) return false
  if (!(nowMs - at < FIX_STALE_MS)) return false
  const accuracy = fix.coords.accuracy
  if (accuracy != null && !(accuracy <= FIX_ACCURACY_MAX_M)) return false
  const speed = fix.coords.speed
  if (speed == null || !(speed < RIDING_ESTABLISH_MIN_SPEED_MPS)) return false
  const toStop = calculateDistance(
    fix.coords.latitude,
    fix.coords.longitude,
    leg.to.lat,
    leg.to.lon
  )
  if (!(toStop <= EARLY_ALIGHT_STOP_RADIUS_M)) return false

  const vehicles: VehiclePosition[] | null =
    (riding.routeId &&
      state?.otp?.transitIndex?.routes?.[riding.routeId]?.vehicles) ||
    null
  const record = findVehicleById(vehicles, riding.vehicleId, nowMs)
  if (
    !record ||
    record.ageSec == null ||
    record.ageSec > VEHICLE_RECORD_STALE_SEC
  ) {
    return false
  }
  // The bus must also be somewhere the rider is not. A record that lags a bus
  // the rider is still on — pulling out of the alight stop, next stop already
  // the one after — sits at or behind the rider; one that is gone sits ahead
  // (bus 8233's 16:31:16 frame: ~190 m up 6th St). Same figure that says how
  // close a vehicle must be to establish riding it. No position: no evidence.
  const v = record.vehicle
  if (!hasUsablePosition(v)) return false
  const apart = calculateDistance(
    fix.coords.latitude,
    fix.coords.longitude,
    v.lat,
    v.lon
  )
  if (!(apart > RIDING_ESTABLISH_MAX_DISTANCE_M)) return false

  const feedTrip = v.tripId ?? null
  if (feedTrip && riding.tripId && feedTrip !== riding.tripId) return true

  const next = stopKey(v.nextStopId)
  if (next == null) return false
  const calls = legStopsInOrder(leg).map((s) => stopKey(s.stopId))
  // The alight stop must be identifiable, or "none of the leg's calls" would
  // read a bus still heading for it as gone.
  if (calls[calls.length - 1] == null) return false
  return !calls.includes(next)
}

/**
 * ─── The fact an onboard Confirm writes (backlog 64.3) ──────────────────────
 *
 * "I'm on the bus" → pick a stop → Confirm is the rider telling us, in so many
 * words, which bus they are on. Until 64.3 nothing wrote that down: the
 * Confirm dispatched `CONFIRM_VEHICLE` only, and the trip ran on whatever
 * riding fact happened to be in the store.
 *
 * On 2026-10-20 08:32:53 (session `mvgplnrw-yvtqga`) that was ride 1's fact
 * for the very same bus, 8222 — stamped `offRouteSince` 08:19:32.418 by ride
 * 1's first tick and kept across a Stop and a fresh "I'm on the bus" (the
 * onboard flow keeps Go Mode `isActive`, so START_GO_MODE carries the fact
 * on its non-restart path, `offRouteSince` and all). The first tick of the new
 * trip found it 13 minutes "off route" against the 90 s clock and dropped it
 * 21 ms after START_GO_MODE: a rider aboard at 14–16 m/s read `deviated`,
 * `waitingAtBoardingStop: true`, within 0.7 s.
 *
 * So the Confirm writes the fact fresh, for the vehicle and trip it confirms:
 * no off-route clock, not kept (the trip is live again), anchored on the leg
 * that rides this trip. The board time is the one thing kept — when the old
 * fact named the SAME trip it is the same boarding, so "boarded at" must not
 * jump to now (the 47.1 item (7) rule).
 *
 * Returns null when the trip cannot be named; nothing is written then and the
 * old behaviour stands.
 */
export function onboardConfirmRidingFact(input: {
  legs: Leg[] | null | undefined
  nowMs: number
  prior: RidingState | null | undefined
  trip:
    | {
        gtfsId?: string | null
        id?: string | null
        route?: { gtfsId?: string | null; id?: string | null } | null
        tripHeadsign?: string | null
      }
    | null
    | undefined
  vehicle:
    | {
        routeId?: string | null
        tripId?: string | null
        vehicleId?: string | null
      }
    | null
    | undefined
}): RidingState | null {
  const { legs, nowMs, prior, trip, vehicle } = input
  const tripId = trip?.id ?? trip?.gtfsId ?? vehicle?.tripId ?? null
  if (!tripId) return null
  const same = prior?.tripId === tripId ? prior : null
  const routeId =
    vehicle?.routeId ??
    trip?.route?.id ??
    trip?.route?.gtfsId ??
    same?.routeId ??
    null
  const fact: RidingState = {
    boardedAt:
      typeof same?.boardedAt === 'number' && Number.isFinite(same.boardedAt)
        ? same.boardedAt
        : nowMs,
    headsign: trip?.tripHeadsign ?? same?.headsign ?? null,
    keptAtMs: null,
    legIndex: -1,
    offRouteSince: null,
    routeId,
    routeShortName: same?.routeShortName ?? null,
    tripId,
    vehicleId:
      vehicle?.vehicleId ??
      same?.vehicleId ??
      (routeId ? `route:${routeId}` : null)
  }
  return { ...fact, legIndex: ridingTransitLegIndex(legs, fact) }
}

/**
 * ─── Getting off early, at a stop that is still on the route (backlog 8.11) ──
 *
 * The rider, 2026-08-27: *"I got off early for a transfer. It did not detect
 * that I had gotten off the bus… Only problem is I was not receiving
 * notifications then to board the next bus."*
 *
 * Until now the ONLY way out of `riding` was `offRouteSince` running past
 * `offRouteClearMs` (90 s) — i.e. the rider physically leaving the bus's
 * shape. A rider standing on the platform they alighted at never leaves it:
 * the stop is ON the route, `isOnRoute` stays true, `progressAlongLeg` stays
 * above RIDING_MIN_PROGRESS, and the fact is held for the rest of the leg. And
 * a held `riding` fact silences every boarding path there is —
 * `checkBoardVehicleApproach` is skipped while `goMode.riding` is set, and
 * `classifyMissedBus` opens with `if (riding) return null`.
 *
 * The evidence that separates "still aboard" from "watched it leave" is not
 * the rider's position at all — it is the rider's motion measured AGAINST the
 * matched vehicle's. Two bodies that were together and are now apart were not
 * together the whole time. `vehicleMatch.match` already carries the matched
 * vehicle's own id, its distance to the rider (refreshConfirmedMatch rewrites
 * `distanceMeters` from the feed on every poll) and its `nextStopId`; nothing
 * had ever compared them.
 *
 * The whole rule, and every number in it, exists to make ONE case impossible:
 * a bus dwelling at a stop with the rider aboard. Both are stationary and the
 * gap between them is ~0, so the divergence test cannot fire however long the
 * doors stay open — which is the case that made 6.38 rewrite the board gate.
 */

/**
 * The rider's ground speed above which they are not standing at a stop.
 *
 * Below RIDING_ESTABLISH_MIN_SPEED_MPS (3 m/s), which this module already
 * treats as "being carried by something", and above a brisk walk, so a rider
 * pacing a platform still reads as parked. A rider genuinely aboard a bus that
 * has covered EARLY_ALIGHT_VEHICLE_GAIN_M of ground cannot have been under
 * this figure for the whole window — that is the physical statement the gate
 * rests on.
 *
 * A fix with NO speed does not qualify. That is deliberate and it is the safe
 * direction: an unqualified tick only ever means "no clear this tick", so a
 * device that never publishes `coords.speed` keeps exactly today's behaviour
 * (the 90 s off-route timer) rather than getting a guess.
 */
export const EARLY_ALIGHT_RIDER_MAX_SPEED_MPS = 2

/**
 * How close to a stop of the ridden leg counts as standing at it. Same figure
 * and same meaning as BOARD_STOP_DWELL_RADIUS_M — a platform, its entrances
 * and the kerb are all "at the stop", and the fix taken under a shelter is not
 * a good one.
 */
export const EARLY_ALIGHT_STOP_RADIUS_M = 120

/**
 * How much the rider-to-vehicle gap must GROW, from its smallest reading while
 * the rider has been parked at this stop, before the two are diverging.
 *
 * Measured against the minimum rather than an absolute distance because a
 * GTFS-RT record lags a moving bus badly — on `orange-line-0729.json` bus 8140
 * was already 230 m up the freeway on the first record after departure, with
 * the rider aboard. Growth from the parked baseline is what a lagging feed
 * cannot manufacture: while the rider is aboard, every fresh record re-lands
 * near them and resets the minimum.
 *
 * 250 m is the figure this codebase already uses for "no longer at the stop"
 * (VEHICLE_AT_BOARD_STOP_M / BOARD_ARRIVE_METRES in the boarding alerts). It
 * is an order of magnitude outside GTFS-RT position noise, and at 10-13 m/s a
 * departing bus covers it in about 20 s.
 */
export const EARLY_ALIGHT_VEHICLE_GAIN_M = 250

/**
 * …and the gap must also be at least this wide in absolute terms, so that a
 * wobble around a near-zero baseline can never satisfy the growth test on its
 * own. Same 250 m, for the same reason.
 */
export const EARLY_ALIGHT_VEHICLE_MIN_M = 250

/**
 * A vehicle record older than this says nothing about where the bus is now, so
 * it may not be half of a divergence. Same figure as
 * VEHICLE_RECORD_STALE_SEC (120 s); kept local because transit-trust imports
 * this module.
 */
export const EARLY_ALIGHT_VEHICLE_MAX_AGE_MS = 120_000

/**
 * How many stops beyond the rider's own the vehicle's `nextStopId` has to name
 * before that alone counts as divergence.
 *
 * TWO, not one. While the rider is aboard and the bus is pulling out of stop
 * k, its `nextStopId` is k+1 while the nearest stop to the rider is still k —
 * that is the normal shape of riding a bus, and a one-stop rule would clear
 * the fact at every single stop of every leg. Two stops beyond means the bus
 * has served a whole stop that the rider, parked at k for the whole window,
 * did not.
 */
export const EARLY_ALIGHT_VEHICLE_STOPS_AHEAD = 2

/**
 * Consecutive diverging ticks required. The same discipline 6.1's board gate
 * uses (BOARD_AUTO_CONFIRM_MIN_CONSECUTIVE = 3 polls) and the turn cues use
 * (STATIONARY_HOLD_TICKS = 3): one tick is a wobble, and a single bad fix or a
 * single ghost feed record must not be able to end a ride.
 */
export const EARLY_ALIGHT_MIN_TICKS = 5

/**
 * …sustained for this long. Half of RIDING_OFFROUTE_CLEAR_MS (90 s), which is
 * the only exit that exists today and which the rider was waiting out on
 * 08-27. Gentle on purpose: this is not a race with the off-route timer, it is
 * a second, better-evidenced door out of the same room, and the cost of
 * waiting three quarters of a minute for it is one missed boarding alert
 * cycle, while the cost of firing it early is throwing a rider off a bus they
 * are sitting on.
 */
export const EARLY_ALIGHT_MIN_MS = 45_000

/**
 * The most one tick may contribute. Same reason and same figure as
 * BOARD_STOP_DWELL_MAX_STEP_MS: a backgrounded app delivers fixes minutes
 * apart, and that gap is not 45 s of watching a bus drive away.
 */
export const EARLY_ALIGHT_MAX_STEP_MS = 10_000

/** A stop of the ridden leg, as this module needs to talk about one. */
export interface LegStop {
  /** Position in the leg's own call order — from = 0, to = last. */
  index: number
  lat: number
  lon: number
  name: string
  stopId: string | null
}

/** Ids arrive as `1:53543`, the bare `53543`, or a `Stop:1:52719` — normalize. */
function stopKey(v: unknown): string | null {
  if (typeof v !== 'string' || !v) return null
  return v.slice(v.lastIndexOf(':') + 1)
}

/**
 * The leg's stops in call order, from the boarding stop to the alight stop.
 *
 * `intermediatePlaces` is preferred over `intermediateStops` for the same
 * reason next-stop.ts prefers it (gtfsIds and arrival times), with the same
 * fallback when it carries entries that have no coordinates.
 */
export function legStopsInOrder(matchedLeg: any): LegStop[] {
  const places: any[] = matchedLeg?.intermediatePlaces || []
  const stops: any[] = matchedLeg?.intermediateStops || []
  const usable = (list: any[]) =>
    list.filter((p) => p?.lat != null && p?.lon != null)
  let intermediates = usable(places)
  if (places.length && intermediates.length < places.length) {
    const alt = usable(stops)
    if (alt.length > intermediates.length) intermediates = alt
  }
  const all = [matchedLeg?.from, ...intermediates, matchedLeg?.to]
  const out: LegStop[] = []
  for (const place of all) {
    if (place?.lat == null || place?.lon == null) continue
    out.push({
      index: out.length,
      lat: place.lat,
      lon: place.lon,
      name: place.name || 'Stop',
      stopId:
        place.stop?.gtfsId ??
        place.stopId ??
        place.stop?.code ??
        place.stopCode ??
        null
    })
  }
  return out
}

/**
 * The stop of this leg the rider is standing at, or null when they are not at
 * one — the ALIGHT stop excluded.
 *
 * Excluding the last stop is what keeps a missed alight (the rider stays
 * aboard past the stop they planned to get off at) out of this rule entirely:
 * that is a different story with a different fix, and this decision must never
 * be the thing that tells it. Everything from the boarding stop up to the last
 * intermediate is in scope — including the boarding stop itself, where "the
 * bus pulled away without me" is exactly the fact worth recording.
 */
export function riderStopOnLeg(
  matchedLeg: any,
  riderLat: number | null | undefined,
  riderLon: number | null | undefined,
  distanceM: (aLat: number, aLon: number, bLat: number, bLon: number) => number
): (LegStop & { distanceM: number }) | null {
  if (riderLat == null || riderLon == null) return null
  const stops = legStopsInOrder(matchedLeg)
  if (stops.length < 2) return null
  let best: (LegStop & { distanceM: number }) | null = null
  for (const stop of stops.slice(0, -1)) {
    const d = distanceM(riderLat, riderLon, stop.lat, stop.lon)
    if (!Number.isFinite(d)) continue
    if (best == null || d < best.distanceM) best = { ...stop, distanceM: d }
  }
  if (best == null || best.distanceM > EARLY_ALIGHT_STOP_RADIUS_M) return null
  return best
}

/**
 * Has the matched vehicle's own next stop moved EARLY_ALIGHT_VEHICLE_STOPS_AHEAD
 * or more past the stop the rider is standing at?
 *
 * Silent — false — on everything an agency may simply not publish: no next
 * stop, a next stop that is not one of this leg's calls, a rider stop with no
 * id. Same policy as the null-headsign and null-accuracy cases above: never
 * conclude from missing data.
 */
export function vehiclePassedRiderStop(
  matchedLeg: any,
  nextStopId: string | null | undefined,
  riderStopIndex: number | null | undefined
): boolean {
  const key = stopKey(nextStopId)
  if (key == null || riderStopIndex == null) return false
  const stops = legStopsInOrder(matchedLeg)
  const at = stops.findIndex((s) => stopKey(s.stopId) === key)
  if (at < 0) return false
  return at - riderStopIndex >= EARLY_ALIGHT_VEHICLE_STOPS_AHEAD
}

/**
 * The rider's continuous stay at one on-route stop, and how far the bus they
 * are supposedly aboard has got from them while they stayed.
 *
 * Held on the trip session for the same reason BoardStopDwell is: "have these
 * two been drifting apart" is not a function of one position, and the whole
 * point of the rule is that a single fix cannot answer it.
 */
export interface EarlyAlightWatch {
  /** ms spanned by those ticks, capped per tick at EARLY_ALIGHT_MAX_STEP_MS. */
  divergingMs: number
  /** Consecutive ticks whose divergence test passed. */
  divergingTicks: number
  /** The fix clock of the last tick folded in. */
  lastTickMs: number
  /** Which leg this watch is about. */
  legIndex: number
  /** Smallest rider-to-vehicle distance seen since the rider parked here. */
  minDistanceM: number | null
  stopId: string | null
  /** Which of the leg's stops the rider has been standing at. */
  stopIndex: number
  stopLat: number
  stopLon: number
  stopName: string
  /** The vehicle the divergence is about — the one `riding` names. */
  vehicleId: string
}

export interface EarlyAlightSample {
  /** The stop of the ridden leg the rider is at, per riderStopOnLeg. */
  atStop: LegStop | null
  legIndex: number
  nowMs: number
  riderSpeedMps: number | null
  /** Age of the matched vehicle's feed record, in ms. */
  vehicleAgeMs: number | null
  /** Rider-to-vehicle distance from the matched record, in metres. */
  vehicleDistanceM: number | null
  /** The matched vehicle's id — must be the one `riding` names. */
  vehicleId: string | null
  /** vehiclePassedRiderStop, measured by the caller against the same leg. */
  vehiclePassedStop: boolean
}

/**
 * Fold one tick into the divergence watch.
 *
 * The watch has two layers, and they reset for different reasons:
 *
 *  - the WATCH itself is open while the rider is parked at one stop of one leg
 *    with a fresh record of the vehicle they are supposed to be aboard. Moving
 *    off, moving to a different stop or leg, losing the vehicle, or the record
 *    going stale closes it and the baseline starts again;
 *  - the STREAK inside it counts consecutive ticks that actually diverge. A
 *    tick that is merely not-yet-divergent keeps the watch (and folds its
 *    distance into the baseline minimum) but zeroes the streak, which is what
 *    makes a single wobbling reading worthless.
 */
export function trackEarlyAlight(
  prev: EarlyAlightWatch | null,
  sample: EarlyAlightSample
): EarlyAlightWatch | null {
  const {
    atStop,
    legIndex,
    nowMs,
    riderSpeedMps,
    vehicleAgeMs,
    vehicleDistanceM,
    vehicleId,
    vehiclePassedStop
  } = sample

  const parked =
    riderSpeedMps != null &&
    Number.isFinite(riderSpeedMps) &&
    riderSpeedMps <= EARLY_ALIGHT_RIDER_MAX_SPEED_MPS
  // A synthetic `route:<routeId>` id is in no feed and carries no position, so
  // it is exactly as much evidence as a null — see ridingFactIsEvidenced.
  const recordUsable =
    vehicleId != null &&
    !!vehicleId &&
    !vehicleId.startsWith('route:') &&
    (vehicleAgeMs == null ||
      (Number.isFinite(vehicleAgeMs) &&
        vehicleAgeMs <= EARLY_ALIGHT_VEHICLE_MAX_AGE_MS))
  if (atStop == null || vehicleId == null || !parked || !recordUsable) {
    return null
  }

  const carried =
    prev != null &&
    prev.legIndex === legIndex &&
    prev.stopIndex === atStop.index &&
    prev.vehicleId === vehicleId
      ? prev
      : null
  const base: EarlyAlightWatch = carried ?? {
    divergingMs: 0,
    divergingTicks: 0,
    lastTickMs: nowMs,
    legIndex,
    minDistanceM: null,
    stopId: atStop.stopId,
    stopIndex: atStop.index,
    stopLat: atStop.lat,
    stopLon: atStop.lon,
    stopName: atStop.name,
    vehicleId
  }

  const d =
    vehicleDistanceM != null && Number.isFinite(vehicleDistanceM)
      ? vehicleDistanceM
      : null
  const minDistanceM =
    d == null
      ? base.minDistanceM
      : base.minDistanceM == null
      ? d
      : Math.min(base.minDistanceM, d)

  const grew =
    d != null &&
    minDistanceM != null &&
    d >= EARLY_ALIGHT_VEHICLE_MIN_M &&
    d - minDistanceM >= EARLY_ALIGHT_VEHICLE_GAIN_M
  const diverging = grew || vehiclePassedStop

  if (!diverging) {
    return {
      ...base,
      divergingMs: 0,
      divergingTicks: 0,
      lastTickMs: nowMs,
      minDistanceM
    }
  }
  // Time only accrues BETWEEN diverging ticks: the tick that opens a streak
  // contributes none, because the gap before it was not spent watching a bus
  // drive away. Capped per tick for the same reason BOARD_STOP_DWELL_MAX_STEP_MS
  // is — a backgrounded app delivers fixes minutes apart.
  const step =
    carried != null && base.divergingTicks > 0
      ? Math.min(Math.max(0, nowMs - base.lastTickMs), EARLY_ALIGHT_MAX_STEP_MS)
      : 0
  return {
    ...base,
    divergingMs: base.divergingMs + step,
    divergingTicks: base.divergingTicks + 1,
    lastTickMs: nowMs,
    minDistanceM
  }
}

/** Has the watch met both halves of the sustained-divergence bar? */
export function earlyAlightConfirmed(
  watch: EarlyAlightWatch | null | undefined,
  legIndex: number,
  vehicleId: string | null | undefined
): boolean {
  if (!watch) return false
  if (watch.legIndex !== legIndex) return false
  if (!vehicleId || watch.vehicleId !== vehicleId) return false
  return (
    watch.divergingTicks >= EARLY_ALIGHT_MIN_TICKS &&
    watch.divergingMs >= EARLY_ALIGHT_MIN_MS
  )
}

/**
 * The alight this decision records, and what the app should do about it: the
 * next boarding is re-anchored HERE, at the stop the rider actually stepped
 * off at, rather than at the alight stop the plan still names.
 */
export interface EarlyAlightRecord {
  atMs: number
  /** The leg the rider got off, NOT the one they board next. */
  legIndex: number
  stopId: string | null
  stopLat: number
  stopLon: number
  stopName: string
  tripId: string | null
  vehicleId: string | null
}

export type RidingDecision =
  | { kind: 'none' }
  | { kind: 'set'; riding: RidingState }
  | { kind: 'markOffRoute'; riding: RidingState }
  | { kind: 'clear' }
  /**
   * The rider got off early, at a stop that is still on the route (8.11).
   * Distinct from `clear` because the caller has more to do than drop the
   * fact: it re-anchors the next boarding at `record.stopId` so the boarding
   * alerts and their vehicle poll start from there. See EARLY_ALIGHT_MIN_MS.
   */
  | { kind: 'alightedEarly'; record: EarlyAlightRecord }

export interface RidingDecisionInput {
  /**
   * How long the rider has waited at THIS leg's boarding stop, per
   * trackBoardStopDwell. Omitted (or null) reads as "no wait recorded", which
   * refuses a first GPS-only establishment — see BOARD_STOP_DWELL_MIN_MS.
   */
  boardStopDwellMs?: number | null
  /**
   * The riding fact the off-route clock dropped last on this trip, if any.
   * Re-establishing the SAME trip, bus and leg is the same boarding, so its
   * board time is kept rather than re-stamped (backlog 47.1: the 2026-10-12
   * detour re-stamped 16:17:26 as 16:31:43). Omitted (or null) is today's
   * behaviour exactly.
   */
  clearedRiding?: RidingState | null
  /**
   * The rider-versus-vehicle divergence watch for this leg, per
   * {@link trackEarlyAlight}. Omitted (or null) reads as "no divergence
   * observed", which is today's behaviour exactly.
   */
  earlyAlight?: EarlyAlightWatch | null
  /**
   * An early alight already recorded on this trip, per the last
   * `alightedEarly` decision. While it stands, nothing but a trusted match on
   * a DIFFERENT bus may put the rider back aboard that leg — the rider's own
   * tap goes through confirmVehicleSelection, which dispatches SET_RIDING
   * directly and never asks this function.
   */
  earlyAlightedFrom?: {
    legIndex: number
    tripId: string | null
    vehicleId: string | null
  } | null
  /**
   * The time-aligned company record for the vehicle this tick's match names
   * (`trackRidingCompany`, util/go-mode/vehicle-company): each of its feed
   * frames read against where the rider was at that frame's own moment. Read
   * only on a FIRST establishment from a match — see
   * {@link vehicleEstablishIsTimeAligned}. Omitted (or null) reads as "not
   * judged", which leaves the distinct-frame count to decide.
   */
  establishCompany?: VehicleCompany | null
  /** Reported accuracy of the fix behind this tick, in metres. */
  fixAccuracyM?: number | null
  /**
   * The bus the fact names is verifiably still with the rider — see
   * `ridingHeldByVehicle` (util/go-mode/vehicle-company). While true, being off
   * the leg's shape is the BUS's detour, not the rider leaving it, and the
   * off-route clock does not run. Omitted (or false) is today's behaviour.
   */
  heldByVehicle?: boolean
  /** The leg the matcher currently favours. */
  matchedLeg: Leg | null | undefined
  nowMs: number
  /** ms the rider must be off-route before the fact is dropped. */
  offRouteClearMs: number
  prevRiding: RidingState | null
  /**
   * The rider's own GPS course, when the fix carries one (iOS reports -1 for
   * "unknown"). Read only by {@link matchTripIsRollover}; omitted, the trip is
   * named exactly as before 62.1.
   */
  riderHeadingDeg?: number | null
  /** The rider's own GPS ground speed, when the fix carries one. */
  riderSpeedMps: number | null
  /**
   * The rider's position matched against the leg the RIDDEN TRIP is on, when
   * the matcher's own leg is not it — see the off-route branch in
   * {@link decideRiding}. Omitted (or null) restores the pre-23.2 behaviour
   * exactly: the fact is judged against whatever leg the matcher favours.
   */
  ridingCorridor?: Pick<RouteMatchResult, 'isOnRoute'> | null
  routeMatch: RouteMatchResult
  vehicleMatch: {
    consecutiveFrames?: number
    consecutiveMatches?: number
    match?: VehicleMatchResult | null
  } | null
}

function legRouteId(leg: any): string | null {
  return leg?.routeId ?? leg?.route?.gtfsId ?? leg?.route?.id ?? null
}

function legTripId(leg: any): string | null {
  return leg?.trip?.gtfsId ?? leg?.tripId ?? null
}

/**
 * How far along a leg still counts as "has not reached its first stop".
 *
 * The projection of a rider who is nowhere near a leg yet lands on its very
 * first vertex, and `progressAlongLeg` comes back a literal 0 — measured on
 * 2026-09-21 ride 2, eleven consecutive ticks at `0.0000` while the rider was
 * 2,584 m -> 235 m north of the leg's anchor stop. A hair of slack is allowed
 * so a shape whose first two vertices are centimetres apart still reads as
 * "not started".
 */
export const PRE_LEG_PROGRESS_MAX = 0.005

/**
 * Which leg carries the bus the riding fact NAMES?
 *
 * `riding.legIndex` is written by whoever established the fact, and the two
 * writers disagree about what it means. `decideRiding` only ever runs on a
 * transit leg, so its index is the ridden leg. `confirmVehicleSelection` — the
 * rider's own "I'm on the bus" — stamps `goMode.routeMatch.legIndex`, which on
 * 2026-09-21 ride 1 was **0, the bike leg** (`SET_RIDING legIndex: 0` at
 * 09:22:10, backlog 23.2b): the rider was aboard an Orange Line run while the
 * plan still had them cycling to Lake St for a bus an hour out.
 *
 * So the index is not the question — the TRIP is. Resolution order, the same
 * one `replanFromAboard` already uses for its splice anchor:
 *
 *  1. the leg whose own trip id IS `riding.tripId`. After a successful aboard
 *     re-plan that is the spliced bus leg, which is what makes every gate
 *     keyed on this self-terminating;
 *  2. `riding.legIndex` when it already points at a transit leg;
 *  3. the first transit leg AFTER it — the bus the rider is being carried
 *     toward on an access leg — but only when the routes agree, because a
 *     confirmed match on one route says nothing about a leg on another.
 *
 * Returns -1 when the fact names no trip, or when nothing above resolves.
 */
export function ridingTransitLegIndex(
  legs: Leg[] | null | undefined,
  riding: RidingState | null | undefined
): number {
  if (!riding?.tripId || !legs?.length) return -1

  const byTrip = legs.findIndex(
    (l: any) => l?.transitLeg && legTripId(l) === riding.tripId
  )
  if (byTrip >= 0) return byTrip

  const at = riding.legIndex ?? -1
  if (at >= 0 && (legs[at] as any)?.transitLeg) return at
  if (at < 0) return -1

  for (let i = at + 1; i < legs.length; i++) {
    const leg: any = legs[i]
    if (!leg?.transitLeg) continue
    const legRoute = legRouteId(leg)
    // Missing on either side passes, same policy as matchDescribesLeg: never
    // block on data a feed simply does not publish.
    if (
      riding.routeId != null &&
      legRoute != null &&
      riding.routeId !== legRoute
    ) {
      return -1
    }
    return i
  }
  return -1
}

/**
 * Is the rider verifiably aboard a bus that has not yet reached the start of
 * the leg it is being measured against?
 *
 * The 2026-09-21 ride-2 signature (backlog 22.1). `buildOnboardItinerary`
 * anchors the built bus leg at the vehicle's NEXT stop — 66th St — so a rider
 * already aboard 2.58 km north of it projects onto the leg's first vertex and
 * measures `distanceFromRoute` 2,584 m with `isOnRoute false`. Everything
 * downstream then called that a deviation: `determineTripStatus` returned
 * `deviated` for 116 s and `checkRouteDeviation` pushed a high-priority
 * "Off route — 2070m from the route" card at a rider whose header read
 * "On Bus #8228" on the same screen.
 *
 * That is not a rider who has left their route. It is a rider APPROACHING the
 * anchor, from inside the vehicle the anchor was derived from. Four facts have
 * to hold together, and each is a mis-read already on record:
 *
 *  - the riding fact names a trip AND a real bus (`ridingFactIsEvidenced`), so
 *    a GPS-only projection can never buy this exemption;
 *  - the leg being measured IS that bus's leg (`ridingTransitLegIndex`), not
 *    some other leg the matcher drifted onto;
 *  - the projection sits at the leg's very start — past that, an aboard rider
 *    off the shape is a real detour and must still be told;
 *  - when the bus's own feed record publishes a next stop, that stop is one of
 *    this leg's calls. A bus heading somewhere this leg never goes is not
 *    approaching its anchor. Null/unresolvable passes — never conclude from
 *    data an agency may not publish.
 */
export function aboardBeforeLegStart(input: {
  legs: Leg[] | null | undefined
  riding: RidingState | null | undefined
  routeMatch: RouteMatchResult | null | undefined
  /** The ridden vehicle's own next stop, when the feed publishes one. */
  vehicleNextStopId?: string | null
}): boolean {
  const { legs, riding, routeMatch, vehicleNextStopId } = input
  if (!routeMatch || routeMatch.isOnRoute) return false
  if (!riding?.tripId || !ridingFactIsEvidenced(riding)) return false
  if (routeMatch.progressAlongLeg > PRE_LEG_PROGRESS_MAX) return false

  const ridingLegIndex = ridingTransitLegIndex(legs, riding)
  if (ridingLegIndex < 0 || ridingLegIndex !== routeMatch.legIndex) return false

  const nextStop = stopKey(vehicleNextStopId)
  if (nextStop == null) return true
  const calls = legStopsInOrder(legs?.[ridingLegIndex])
  const known = calls.some((s) => stopKey(s.stopId) != null)
  if (!known) return true
  return calls.some((s) => stopKey(s.stopId) === nextStop)
}

/**
 * Does this vehicle match speak for the leg the matcher is on?
 *
 * A match is evidence about ONE bus on ONE route. A confirmed one is also the
 * stickiest fact Go Mode holds: refreshConfirmedMatch never re-matches, and a
 * SYNTHETIC vehicle id (`route:<routeId>`, minted by the riding lock and by
 * replanFromAboard) is in no feed at all, so it can never be refreshed, demoted
 * or aged out. It simply persists — across the alight, across the bike leg,
 * across the transfer.
 *
 * On 2026-08-31 that is exactly what happened. The Orange Line match (route
 * 1:904, trip 1:1268645, vehicle route:1:904, "confirmed" since 17:15:01) was
 * still held when the rider reached the 539's leg at 17:35:57, and decideRiding
 * ranked it ABOVE the leg's own trip id. So the riding fact was established on
 * the 539 carrying the Orange Line's identity — which shouldReplanBoardedEarlier
 * compares against the planned leg's trip and can never match. It fired three
 * times in 2m14s and cost the rider their 539.
 *
 * A route disagreement is the cheapest honest statement of "this match is not
 * about that bus". Missing on either side passes: the matcher does not always
 * carry a routeId, and a decision must never be blocked on data a feed simply
 * does not publish (same policy as the null headsign/accuracy cases).
 */
export function matchDescribesLeg(
  match: { routeId?: string | null } | null | undefined,
  matchedLeg: Leg | null | undefined
): boolean {
  const matchRouteId = match?.routeId ?? null
  const legRoute = legRouteId(matchedLeg)
  if (matchRouteId == null || legRoute == null) return true
  return matchRouteId === legRoute
}

/** Loose headsign agreement — either side may be absent or differently cased. */
function headsignsAgree(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false
  return (
    (a?.trim?.()?.toLowerCase?.() || a) === (b?.trim?.()?.toLowerCase?.() || b)
  )
}

/**
 * Is there enough evidence to assert, for the FIRST time on this trip, that the
 * rider is aboard a run that is not the one they planned?
 *
 * shouldRebindRidingTrip deliberately waves through first establishment — all
 * of its hysteresis protects *re*binds. That left the very first SET_RIDING,
 * the one that anchors everything downstream, completely unchecked. On
 * 2026-08-27 that is how a rider standing still at 6th St S was bound to the
 * INBOUND 94 (trip 1:1184013, headsign "Express / I-94 / Downtown Mpls") when
 * their leg was the outbound run (trip 1:1177858, "Downtown St Paul"). Because
 * classifyMissedBus opens with `if (riding) return null`, that one assertion
 * disabled missed-bus detection for the whole ten-minute wait.
 *
 * Claiming a DIFFERENT run than planned is a real claim — the rider may well
 * have caught an earlier bus — so it is allowed, but it now has to be
 * corroborated by something: the same headsign (an earlier run of the same
 * service), or the rider actually being carried somewhere.
 */
export function firstEstablishmentIsCorroborated(input: {
  matchedLeg: Leg | null | undefined
  riderSpeedMps: number | null
  ridingTripId: string | null
  vehicleMatch: VehicleMatchResult | null | undefined
  vehicleTrusted: boolean
}): boolean {
  const {
    matchedLeg,
    riderSpeedMps,
    ridingTripId,
    vehicleMatch,
    vehicleTrusted
  } = input
  const plannedTripId = legTripId(matchedLeg)

  // Riding the run we planned needs no extra proof; this is the normal case.
  if (!plannedTripId || !ridingTripId || ridingTripId === plannedTripId) {
    return true
  }

  if (!vehicleTrusted) return false

  const headsignAgrees = headsignsAgree(
    vehicleMatch?.tripHeadsign,
    (matchedLeg as any)?.headsign
  )
  const beingCarried =
    riderSpeedMps != null && riderSpeedMps > RIDING_ESTABLISH_MIN_SPEED_MPS

  return headsignAgrees || beingCarried
}

/**
 * Distinct feed frames a `high` match must rest on before it may, by itself,
 * put a rider aboard for the first time when the rider's own track cannot
 * vouch for the frame (77.2(b), 35.1's establish half).
 */
export const ESTABLISH_MIN_FRAMES = 2

/**
 * Does a vehicle match say the rider is aboard at more than one moment — or at
 * the one moment it describes?
 *
 * The matcher runs every second and the feed publishes a frame every 15-40 s,
 * so the tick count that promotes a match to `high` (two same-vehicle ticks)
 * can be ONE frame scored twice. On 2026-12-09 (ride `mxgfreod-33mc2s`) that
 * was the whole boarding: Blue Line train 1:31170 matched `low` at 12:35:40
 * and `high` at 12:35:41 on the same frame (12:34:08, 94 s old, speed 0,
 * heading null, 312 m from the rider), riding was established at 12:35:42 and
 * a boarded-earlier re-plan replaced the rest of the rider's trip at 12:35:43
 * — while the rider rode the 539 west at 12-17 m/s. Read against where the
 * rider WAS at each of that train's frames, it was 1,059 m (12:34:08), 746 m
 * (12:34:38), 380 m (12:35:16) and 652 m (12:36:08) away: never once beside
 * them.
 *
 * The question a single frame CAN answer is the time-aligned one, the same
 * one 47.1 asks to keep a fact (`trackVehicleCompany`): was the rider at that
 * vehicle when the feed saw it there? So a first establishment from a match
 * needs one of:
 *  - the rider's word — a `confirmed` match (their tap, the onboard flow);
 *  - the company record for THIS vehicle reading together (its frame within
 *    COMPANY_TOGETHER_M of the rider's fix at the frame's own timestamp);
 *  - or, when the rider's track cannot judge the frame (no fix near its
 *    moment), {@link ESTABLISH_MIN_FRAMES} distinct frames.
 * A latest frame that reads APART (over COMPANY_APART_M at its own moment)
 * refuses whatever the frame count says: on 12-09 the train's second frame
 * came at 12:35:58, still 746 m from where the rider had been.
 *
 * Only the first establishment asks. Refreshes, re-binds (35.1's
 * RIDING_REBIND_MIN_FRAMES) and naming the bus of a GPS-established fact are
 * untouched.
 */
export function vehicleEstablishIsTimeAligned(input: {
  company: VehicleCompany | null | undefined
  consecutiveFrames: number | null | undefined
  match: VehicleMatchResult | null | undefined
}): boolean {
  const { company, consecutiveFrames, match } = input
  if (!match?.vehicleId) return false
  if (match.confidence === 'confirmed') return true
  const record = company?.vehicleId === match.vehicleId ? company : null
  if (record?.lastDistanceM != null && record.lastDistanceM > COMPANY_APART_M) {
    return false
  }
  if (record?.verdict === 'together') return true
  return (consecutiveFrames ?? 0) >= ESTABLISH_MIN_FRAMES
}

/**
 * How far the rider's own course may sit from the leg's bearing and still read
 * as "carried along this leg" — well inside the matcher's 120° opposing gate,
 * since the question here is the opposite one: is this unmistakably the leg's
 * own direction?
 */
export const RIDING_ALONG_LEG_MAX_DEG = 45

/** Distance ahead along the leg that the leg's local bearing is taken over —
 * long enough to step past the few-metre jogs a stop's polyline starts with
 * (the 465's first segment at Oak St & Washington is 4 m long and points east
 * on a westbound leg). */
const LEG_BEARING_SPAN_M = 20

/** The leg's own bearing from the start of `segmentIndex`, over at least
 * LEG_BEARING_SPAN_M of its shape; null when the leg has no usable geometry. */
function legBearingAt(leg: Leg, segmentIndex: number): number | null {
  const pts = decodeLegGeometry(leg)
  const from = Math.max(0, segmentIndex)
  if (from >= pts.length - 1) return null
  let to = from + 1
  while (
    to < pts.length - 1 &&
    calculateDistance(pts[from][0], pts[from][1], pts[to][0], pts[to][1]) <
      LEG_BEARING_SPAN_M
  ) {
    to++
  }
  return bearingBetween(pts[from], pts[to])
}

/**
 * Is the trusted match's trip id a stale label for the plan's own run (62.1)?
 *
 * A bus finishing one run and starting the next keeps reporting the run it
 * just finished until the feed rolls it over. On 2026-10-19 MVTA bus 2:4054
 * reported 2:t64A "North to UMN" (direction 0, no next stop) for ten minutes
 * at the UMN end — including the 17:18:04 tick the rider was carried away
 * aboard it on the plan's 2:t6B2 "South to Burnsville TS", the same block's
 * next run. Letting that match name the trip put a run that never calls at
 * the leg's stops into the riding fact: 79 s of timetable-only leg times and a
 * flip to t6B2 at 17:19:23 on the same bus and boardedAt.
 *
 * The feed's own heading and direction cannot tell this from a genuinely
 * wrong-way bus — they agree with the stale label (184° at speed 0, direction
 * 0) — and the stale trip's stop list is a fetch the decision does not have.
 * The rider's own motion can: a rider carried along the leg's bearing is on a
 * bus going the leg's way, whatever the label says; one aboard the 2026-08-27
 * inbound 94 is carried against it, and that bus's trip is still named.
 *
 * All of: the match names a different trip than the plan, its headsign
 * contradicts the leg's (both known — an earlier run of the same service
 * agrees and is untouched), the rider is carried (the same speed the
 * first-establishment gate asks), and their course is within
 * RIDING_ALONG_LEG_MAX_DEG of the leg's bearing at their projection. Any
 * missing input answers false — the pre-62.1 naming.
 */
export function matchTripIsRollover(input: {
  match: { tripHeadsign?: string | null; tripId?: string | null } | null
  matchedLeg: Leg | null | undefined
  riderHeadingDeg?: number | null
  riderSpeedMps: number | null
  routeMatch: Pick<RouteMatchResult, 'segmentIndex'>
}): boolean {
  const { match, matchedLeg, riderHeadingDeg, riderSpeedMps, routeMatch } =
    input
  const plannedTripId = legTripId(matchedLeg)
  if (!plannedTripId || !match?.tripId || match.tripId === plannedTripId) {
    return false
  }
  const legHeadsign = (matchedLeg as any)?.headsign
  if (!match.tripHeadsign || !legHeadsign) return false
  if (headsignsAgree(match.tripHeadsign, legHeadsign)) return false
  if (
    riderSpeedMps == null ||
    !(riderSpeedMps > RIDING_ESTABLISH_MIN_SPEED_MPS)
  )
    return false
  if (
    riderHeadingDeg == null ||
    !Number.isFinite(riderHeadingDeg) ||
    riderHeadingDeg < 0
  ) {
    return false
  }
  const legBearing = legBearingAt(
    matchedLeg as Leg,
    routeMatch.segmentIndex ?? 0
  )
  if (legBearing == null) return false
  const diff = Math.abs(riderHeadingDeg - legBearing) % 360
  return (diff > 180 ? 360 - diff : diff) <= RIDING_ALONG_LEG_MAX_DEG
}

/**
 * Establish, refresh, mark off-route, or drop the riding fact for this tick.
 */
export function decideRiding(input: RidingDecisionInput): RidingDecision {
  const {
    boardStopDwellMs,
    clearedRiding,
    earlyAlight,
    earlyAlightedFrom,
    establishCompany,
    fixAccuracyM,
    heldByVehicle,
    matchedLeg,
    nowMs,
    offRouteClearMs,
    prevRiding,
    riderHeadingDeg,
    riderSpeedMps,
    ridingCorridor,
    routeMatch,
    vehicleMatch
  } = input

  const onTransit = routeMatch.isOnRoute && !!(matchedLeg as any)?.transitLeg
  if (!onTransit) {
    if (!prevRiding) return { kind: 'none' }
    // Whose geometry is this fact being judged against?
    //
    // The off-route clock below used to run against whatever leg the matcher
    // favours, and on an ACCESS leg that is the wrong shape entirely. On
    // 2026-09-21 ride 1 the rider confirmed Orange Line 8228 at 09:22:10 while
    // the current leg was the bike leg to Lake St; every tick after that
    // measured them against the BIKE path (192 m -> 1,166 m away, because they
    // were on a bus doing 28 m/s down I-35W), `offRouteSince` was stamped at
    // 09:22:11.077, and `CLEAR_RIDING` landed 91 s later at 09:23:42.054 —
    // the rider's own statement of which bus they were on, dropped by a
    // measurement that was never about that bus (backlog 23.2d).
    //
    // So when the caller can hand us a match against the leg the ridden TRIP
    // is on, that match is the authority: on its shape the fact refreshes, off
    // it the clock runs exactly as before. Absent (no corridor resolvable, a
    // fact with no trip, or one no real bus stands behind) nothing changes.
    if (
      ridingCorridor?.isOnRoute === true &&
      prevRiding.tripId != null &&
      ridingFactIsEvidenced(prevRiding)
    ) {
      return prevRiding.offRouteSince == null
        ? { kind: 'none' }
        : { kind: 'set', riding: { ...prevRiding, offRouteSince: null } }
    }
    // The bus itself is off its shape, with the rider in it (47.1).
    //
    // On 2026-10-12 bus 8143 detoured ~750 m east of the Orange Line for nine
    // minutes with the rider aboard. The corridor above cannot see that — the
    // ridden trip's shape is the very one the bus had left — so the clock
    // stamped 16:23:00 and dropped the fact at 16:24:31, while every frame of
    // 8143, read against the rider at that frame's own moment, was within
    // 30 m. When the caller can say the named bus is still WITH the rider
    // (confirmed match, time-aligned company, not silent past the cap), the
    // fact refreshes exactly as on the corridor; the moment that evidence
    // lapses or turns apart, the clock runs as before.
    if (
      heldByVehicle === true &&
      prevRiding.tripId != null &&
      ridingFactIsEvidenced(prevRiding)
    ) {
      return prevRiding.offRouteSince == null
        ? { kind: 'none' }
        : { kind: 'set', riding: { ...prevRiding, offRouteSince: null } }
    }
    if (prevRiding.offRouteSince == null) {
      return {
        kind: 'markOffRoute',
        riding: { ...prevRiding, offRouteSince: nowMs }
      }
    }
    return nowMs - prevRiding.offRouteSince > offRouteClearMs
      ? { kind: 'clear' }
      : { kind: 'none' }
  }

  // Sustained divergence: the rider has stood at an on-route stop of this leg
  // while the bus they are supposedly aboard drove away from them (8.11). This
  // is checked BEFORE anything that could refresh the fact, because every
  // establish/refresh path below reads as "still riding" for exactly the
  // situation this describes — the rider is on the shape, past
  // RIDING_MIN_PROGRESS, with a confirmed match still naming their bus.
  if (
    prevRiding &&
    earlyAlightConfirmed(earlyAlight, routeMatch.legIndex, prevRiding.vehicleId)
  ) {
    const watch = earlyAlight as EarlyAlightWatch
    return {
      kind: 'alightedEarly',
      record: {
        atMs: nowMs,
        legIndex: routeMatch.legIndex,
        stopId: watch.stopId,
        stopLat: watch.stopLat,
        stopLon: watch.stopLon,
        stopName: watch.stopName,
        tripId: prevRiding.tripId,
        vehicleId: prevRiding.vehicleId
      }
    }
  }

  const match = vehicleMatch?.match ?? null
  const vehicleTrusted =
    match?.confidence === 'confirmed' || match?.confidence === 'high'
  // Trusted AND about this leg. A confirmed match for a different route is not
  // evidence the rider is aboard THIS bus, and it must not get to name this
  // ride's trip or vehicle — see matchDescribesLeg for the 8/31 transfer.
  const vehicleSpeaksForLeg =
    vehicleTrusted &&
    matchDescribesLeg(match, matchedLeg) &&
    matchServesLegStops(match, matchedLeg)
  // What a NEW claim of aboard-ness from GPS alone has to prove.
  //
  // Route proximity plus motion is not it: that is a cyclist riding beside a
  // bus route, which is what the rider was on 2026-09-01 (ride 2, 10:47:15 —
  // 8.0 m/s, 4.3 km from the boarding stop, `vehicleId: null`,
  // `confidence: "none"`, zero nearby vehicles, and the only quantity that
  // moved was distanceFromRoute crossing 100 m). Three things now have to hold
  // together, and each of them is a false board already on record:
  //
  //   - the projection is tight to the shape (the 8/27 parallel-street board);
  //   - the fix is good enough to mean anything (the 8/31 1254 m board, 4.4);
  //   - the rider WAITED at this leg's boarding stop and then moved along the
  //     shape — the rider's own spec, and the only one of the three that a
  //     bicycle overtaking a bus route cannot satisfy.
  //
  // A fact already held is exempt from all of it: refreshes and the
  // offRouteSince reset must not pause just because the rider projects far
  // from a sparse shape, or because their fix degraded in a tunnel.
  const fixIsSound =
    fixAccuracyM == null ||
    !Number.isFinite(fixAccuracyM) ||
    fixAccuracyM <= RIDING_ESTABLISH_MAX_ACCURACY_M
  const waitedAtBoardStop = (boardStopDwellMs ?? 0) >= BOARD_STOP_DWELL_MIN_MS
  const gpsMayEstablish =
    routeMatch.distanceFromRoute <= RIDING_ESTABLISH_MAX_DISTANCE_M &&
    fixIsSound &&
    waitedAtBoardStop
  const gpsPlausiblyAboard =
    routeMatch.progressAlongLeg >= RIDING_MIN_PROGRESS &&
    (prevRiding != null || gpsMayEstablish)
  // A trusted match is direct evidence — but on a FIRST establishment it has
  // to be evidence that boarding was possible. On 2026-09-01 ride 1 the bus
  // was still reporting the rider's own stop as its next one when the match
  // was confirmed; the rider was on the platform watching it approach.
  //
  // ...and evidence about the moment it describes, not one frame scored on
  // successive ticks (77.2(b): 2026-12-09, a 94 s-old frame of a train the
  // rider was 1 km from when the feed saw it) — vehicleEstablishIsTimeAligned.
  const vehicleMayEstablish =
    vehicleSpeaksForLeg &&
    (prevRiding != null ||
      (vehicleReachedBoardStop(match, matchedLeg) &&
        vehicleEstablishIsTimeAligned({
          company: establishCompany,
          consecutiveFrames: vehicleMatch?.consecutiveFrames,
          match
        })))
  const aboard = vehicleMayEstablish || gpsPlausiblyAboard
  if (!aboard) return { kind: 'none' }

  // …and the rider cannot be put back on the bus they just stepped off.
  //
  // Without this the fix would be inert: the tick after `alightedEarly` the
  // rider is still standing on the shape at progressAlongLeg well past
  // RIDING_MIN_PROGRESS, and a `confirmed` match is the stickiest fact Go Mode
  // holds (refreshConfirmedMatch never re-matches), so the very next tick
  // would re-establish the identical fact. Only a trusted match naming a
  // DIFFERENT bus gets through; the rider's own "I'm on the bus" bypasses this
  // function entirely (confirmVehicleSelection dispatches SET_RIDING).
  if (!prevRiding && earlyAlightedFrom?.legIndex === routeMatch.legIndex) {
    // Only the MATCH is asked, never the leg: the leg's own trip id IS the run
    // the rider alighted from, for the whole of the leg, so consulting it
    // would refuse every re-boarding there is — including the next run of the
    // same route from the same platform, which is the ordinary thing to do
    // after getting off early.
    const sameBus =
      (match?.vehicleId != null &&
        match.vehicleId === earlyAlightedFrom.vehicleId) ||
      (match?.tripId != null && match.tripId === earlyAlightedFrom.tripId)
    if (sameBus || !vehicleSpeaksForLeg) return { kind: 'none' }
  }

  // The trip the rider is ACTUALLY on: a trusted vehicle match knows its
  // GTFS-RT trip, which outranks the planned leg's — the rider may have caught
  // an earlier run of the same route, and the boarded-earlier replan, next-stop
  // anchoring and live leg times all key off this id.
  //
  // Naming asks vehicleSpeaksForLeg, not vehicleMayEstablish: "may this match
  // assert, by itself, that the rider is aboard" and "which bus is it" are
  // different questions, and the first one has already been answered by the
  // time this line runs. Tying them together is what broke 2026-07-29 — GPS
  // established the ride at 17:28:34 while the matcher held 8140 at high
  // confidence, but the board-stop gate (8140's feed record still named the
  // rider's own stop, 44 s stale) suppressed the naming too, so the fact went
  // in with `vehicleId: null` and the first bus it ever named was whatever the
  // feed flapped to. A match that cannot establish can still identify.
  const claimedTripId =
    (vehicleSpeaksForLeg ? match?.tripId : null) ||
    legTripId(matchedLeg) ||
    prevRiding?.tripId ||
    null
  // …unless that trip id is the bus's stale label for the plan's own run
  // (62.1): the match still names its VEHICLE below, just not the trip.
  const ridingTripId =
    vehicleSpeaksForLeg &&
    matchTripIsRollover({
      match,
      matchedLeg,
      riderHeadingDeg,
      riderSpeedMps,
      routeMatch
    })
      ? legTripId(matchedLeg)
      : claimedTripId

  const isFirstEstablishment = !prevRiding || prevRiding.tripId == null
  // Judged on what the match CLAIMS, not on the renamed trip: renaming must
  // never buy an establishment the 2026-08-27 gate would refuse.
  if (
    isFirstEstablishment &&
    !firstEstablishmentIsCorroborated({
      matchedLeg,
      riderSpeedMps,
      ridingTripId: claimedTripId,
      vehicleMatch: match,
      vehicleTrusted: vehicleSpeaksForLeg
    })
  ) {
    return { kind: 'none' }
  }

  // Rebind hysteresis: rewriting riding.tripId to a DIFFERENT trip arms the
  // boarded-earlier replan, so it needs sustained consistent evidence. On 7/29
  // a two-tick stale-feed flap onto the opposite-direction Orange Line rebound
  // the ride and cascaded into auto-replans. When a rebind is disallowed,
  // refreshes (legIndex change, offRouteSince clear) still go out with the
  // EXISTING trip/vehicle.
  const rebindAllowed = shouldRebindRidingTrip(
    prevRiding,
    ridingTripId,
    (matchedLeg as any) ?? null,
    vehicleMatch
  )
  const nextTripId = rebindAllowed ? ridingTripId : prevRiding?.tripId ?? null
  // A match that does not speak for this leg may not name its vehicle either —
  // the same gate the trip id gets above. Whatever was already held is kept, so
  // a leg the matcher merely lost sight of does not shed its bus.
  const nextVehicleId = rebindAllowed
    ? (vehicleSpeaksForLeg ? match?.vehicleId : null) ??
      prevRiding?.vehicleId ??
      null
    : prevRiding?.vehicleId ?? null

  const changed =
    !prevRiding ||
    prevRiding.legIndex !== routeMatch.legIndex ||
    prevRiding.tripId !== nextTripId ||
    // Learning WHICH bus is a change worth recording — and it is the moment
    // the board time above is re-stamped, so it must reach the store.
    prevRiding.vehicleId !== nextVehicleId ||
    prevRiding.offRouteSince != null
  if (!changed) return { kind: 'none' }

  // A board time is only as good as the evidence behind it. On 2026-09-01
  // ride 2 the GPS-only fact of 10:47:15 was carried through the 10:50:55
  // CONFIRM_VEHICLE untouched, so the recorded boarding stayed 3m40s early
  // even once a real bus (1:8216, 127.9 m) had been identified. When
  // unevidenced state first gains a real vehicle id, the confirmation IS the
  // boarding moment.
  //
  // And a fact the off-route clock dropped, coming back on the SAME trip, bus
  // and leg, is the same boarding: the 2026-10-12 detour lost 16:17:26 to a
  // re-stamp at 16:31:43 (47.1).
  const resumesClearedFact =
    prevRiding == null &&
    clearedRiding != null &&
    clearedRiding.tripId != null &&
    clearedRiding.tripId === nextTripId &&
    ridingFactIsEvidenced(clearedRiding) &&
    clearedRiding.vehicleId === nextVehicleId &&
    clearedRiding.legIndex === routeMatch.legIndex
  const boardedAt = resumesClearedFact
    ? clearedRiding.boardedAt
    : prevRiding != null &&
      (ridingFactIsEvidenced(prevRiding) ||
        !ridingFactIsEvidenced({ vehicleId: nextVehicleId }))
    ? prevRiding.boardedAt
    : nowMs

  return {
    kind: 'set',
    riding: {
      boardedAt,
      headsign: (matchedLeg as any)?.headsign ?? null,
      legIndex: routeMatch.legIndex,
      offRouteSince: null,
      routeId: legRouteId(matchedLeg),
      routeShortName:
        (matchedLeg as any)?.routeShortName ??
        (matchedLeg as any)?.route?.shortName ??
        null,
      tripId: nextTripId,
      vehicleId: nextVehicleId
    }
  }
}

/**
 * ─── Noticing a boarding the plan did not expect (backlog 23.6) ─────────────
 *
 * The rider, 2026-09-21 09:21:52: *"if I'm waiting at the stop and then I
 * begin moving rapidly away…. It's pretty safe to assume I'm on the bus. What
 * went wrong here?"*
 *
 * What went wrong is that nothing in Go Mode could reach that conclusion. On
 * an ACCESS leg every automatic path is closed by construction:
 * `performVehicleMatching` can only auto-confirm through
 * `shouldShowBoardingPrompt`, which refuses while
 * `boardingPrompt.transitLegEnteredAt` is null, and the only writer of that
 * stamp is `startVehicleTracking`, armed on transit legs; and `decideRiding`
 * above returns at `onTransit` before it evaluates anything. So between
 * 09:20:05 and 09:22:08 the rider did 12-30 m/s down I-35W with their bus in
 * the polled feed and the app learned it only when they tapped the button
 * (23.2). This is the automatic half.
 *
 * It is also the exact shape of every false board on record, so the bar is
 * that history, not convenience. 2026-08-27: a cyclist 248 m from a parallel
 * bus route, declared aboard on route proximity. 2026-09-01 ride 1: one poll,
 * a bus 135 m out whose own next stop was still the rider's platform.
 * 2026-09-01 ride 2: 8.01 m/s, 4.3 km from the boarding stop, `vehicleId:
 * null`, zero vehicles in the feed — nothing moved on the deciding tick but
 * `distanceFromRoute` crossing 100 m as a bike path converged on the Orange
 * Line. Each of those was fixed by ADDING evidence, and none of those gates is
 * relaxed here: this path asks for all of them at once, plus motion no
 * bicycle produces, sustained.
 *
 * Four facts, on the same tick, for {@link ACCESS_BOARD_MIN_TICKS} consecutive
 * ticks spanning {@link ACCESS_BOARD_MIN_MS}, all naming ONE vehicle:
 *
 *  1. transit-pace motion — {@link ACCESS_BOARD_MIN_SPEED_MPS};
 *  2. the rider's own fix projected onto the NEXT TRANSIT LEG's shape, inside
 *     {@link RIDING_ESTABLISH_MAX_DISTANCE_M} of it. Route GEOMETRY, never
 *     stop proximity — the rider's standing rule — and the tight establish
 *     bound rather than the matcher's 250 m usable-corridor, because 250 m is
 *     what the 8/27 parallel-street board came in under;
 *  3. a vehicle of that route matched to the rider on the ordinary terms:
 *     `confidence` high or confirmed, {@link matchDescribesLeg} and
 *     {@link matchServesLegStops} (it is about THIS leg, and it is going
 *     somewhere this leg goes), {@link vehicleReachedBoardStop} (a bus still
 *     naming the rider's own stop has not arrived), and
 *     {@link BOARD_AUTO_CONFIRM_MIN_CONSECUTIVE} consecutive polls. Every one
 *     of those is the rule `decideRiding` already applies to a first
 *     establishment — there is deliberately no second matcher here;
 *  4. a fix good enough to place the rider at all,
 *     {@link RIDING_ESTABLISH_MAX_ACCURACY_M} (the 8/31 1,254 m board).
 *
 * "The rider started biking fast downhill beside a busway" fails 1 and 3 and
 * usually 2. A cyclist keeping pace with a bus in traffic fails 1. A bus on
 * the other carriageway fails 3 twice over.
 *
 * Measured on the recorded rides, ticks where all four hold at once:
 *  - `bike-false-board-1029` ride 2, the 10:47:15 board: **0 of 1,058**
 *    access-leg ticks. Gate 1 passes on one tick (a 13.0 m/s GPS spike at
 *    10:34:13, 1,073 m off the corridor), gate 3 on none — the feed had no
 *    vehicle anywhere near them for the whole ride.
 *  - `0921-0902-orange-lake-st`: all four from 09:20:17, held 104 ticks.
 */

/**
 * Ground speed that no rider produces under their own power.
 *
 * NOT {@link RIDING_ESTABLISH_MIN_SPEED_MPS} (3 m/s) — that number only
 * separates a rider standing at a kerb from one being carried, and it is
 * allowed to be that low because the gates beside it are doing the work. This
 * one has to separate a rider on a BICYCLE from a rider on a bus, on a leg the
 * plan says they are cycling.
 *
 * 12 m/s is 27 mph. It is the ride-watch daemon's own
 * `ACCESS_TRANSIT_SPEED_MPS`, chosen there against the same evidence: above
 * any bicycle, above the 5.9 m/s that `early-leg-transition` measured on a
 * rider genuinely sprinting for a station (2026-09-09 08:24:55), and below a
 * freeway. The 2026-09-01 cyclist who was falsely boarded was doing 8.01 m/s.
 * Its rule fired on this very ride at 09:20:25, twenty seconds in.
 *
 * The cost of setting it here is honest and worth stating: a local bus crawling
 * through city traffic never reaches 27 mph, so this path will not notice that
 * boarding. The rider's own "I'm on the bus" still does (23.2), and a gate that
 * guesses is the thing this whole module exists to prevent.
 */
export const ACCESS_BOARD_MIN_SPEED_MPS = 12

/**
 * Consecutive qualifying ticks before the app boards the rider on its own.
 *
 * Five, the same figure as {@link EARLY_ALIGHT_MIN_TICKS} and for the same
 * reason: "is this still true" is not a question a single fix can answer, and
 * five is what the other sustained rule in this module already asks.
 */
export const ACCESS_BOARD_MIN_TICKS = 5

/**
 * ...and how long those ticks must span.
 *
 * Twenty seconds — the daemon's `ACCESS_TRANSIT_SPEED_MS`, measured on the
 * 2026-09-13 Green Line ride, where "20 s so a single absurd fix cannot fire
 * it" was written against a device that has reported 1,414 m of accuracy. Two
 * clocks rather than one because tick rate is not constant: five ticks can be
 * five seconds on a good fix stream, and twenty seconds can be two ticks on a
 * backgrounded phone.
 */
export const ACCESS_BOARD_MIN_MS = 20_000

/**
 * The most one tick may add to the hold, as {@link BOARD_STOP_DWELL_MAX_STEP_MS}
 * is to the dwell: a phone that delivered no fixes for four minutes has not
 * observed four minutes of anything.
 */
export const ACCESS_BOARD_MAX_STEP_MS = 10_000

/** The four gates of {@link trackAccessBoard}, evaluated on one tick. */
export interface AccessBoardGates {
  /** The fix places the rider well enough to mean anything. */
  fixSound: boolean
  /** The rider is on the next transit leg's own shape, tightly. */
  onCorridor: boolean
  /** Transit-pace motion. */
  transitPace: boolean
  /** A trusted, sustained, leg-appropriate vehicle match. */
  vehicleEvidence: boolean
}

export interface AccessBoardSample {
  /** The next TRANSIT leg — the one the rider is being carried toward. */
  boardLeg: Leg | null | undefined
  /** Its index in the itinerary. */
  boardLegIndex: number
  /** Reported accuracy of the fix behind this tick, in metres. */
  fixAccuracyM: number | null
  /** The ACCESS leg the matcher is on. */
  legIndex: number
  nowMs: number
  riderSpeedMps: number | null
  /**
   * The rider's position matched against the BOARD leg's shape — not against
   * the access leg the matcher favours. Null reads as "cannot say", which
   * fails the gate.
   */
  routeMatch:
    | Pick<RouteMatchResult, 'distanceFromRoute' | 'isOnRoute'>
    | null
    | undefined
  vehicleMatch: {
    consecutiveMatches?: number
    match?: VehicleMatchResult | null
  } | null
}

/** Evaluate the four gates for one tick. Every one of them is a refusal. */
export function accessBoardGates(sample: AccessBoardSample): AccessBoardGates {
  const { boardLeg, fixAccuracyM, riderSpeedMps, routeMatch, vehicleMatch } =
    sample
  const match = vehicleMatch?.match ?? null
  return {
    fixSound:
      fixAccuracyM == null ||
      !Number.isFinite(fixAccuracyM) ||
      fixAccuracyM <= RIDING_ESTABLISH_MAX_ACCURACY_M,
    onCorridor:
      routeMatch?.isOnRoute === true &&
      Number.isFinite(routeMatch.distanceFromRoute) &&
      routeMatch.distanceFromRoute <= RIDING_ESTABLISH_MAX_DISTANCE_M,
    transitPace:
      riderSpeedMps != null &&
      Number.isFinite(riderSpeedMps) &&
      riderSpeedMps >= ACCESS_BOARD_MIN_SPEED_MPS,
    vehicleEvidence:
      !!match?.vehicleId &&
      (match.confidence === 'confirmed' || match.confidence === 'high') &&
      matchDescribesLeg(match, boardLeg) &&
      matchServesLegStops(match, boardLeg) &&
      vehicleReachedBoardStop(match, boardLeg) &&
      (vehicleMatch?.consecutiveMatches ?? 0) >=
        BOARD_AUTO_CONFIRM_MIN_CONSECUTIVE
  }
}

/** A run of ticks on which all four gates held, about one bus. */
export interface AccessBoardWatch {
  /** The transit leg the rider is being carried toward. */
  boardLegIndex: number
  /** ms spanned by the run, capped per tick. */
  heldMs: number
  /** The fix clock of the last tick folded in. */
  lastTickMs: number
  /** The ACCESS leg this run is about. */
  legIndex: number
  /** Qualifying ticks in the run. */
  ticks: number
  /** The run's trip, as the matched vehicle's feed record has it. */
  tripId: string | null
  /** The one vehicle every tick of the run agreed on. */
  vehicleId: string
}

/**
 * Fold one access-leg tick into the run.
 *
 * Anything that breaks the claim restarts it from nothing: a gate that fails,
 * a different vehicle, a different leg. Returning null rather than a zeroed
 * run is deliberate — there is no such thing as a partially-observed boarding
 * to carry forward.
 */
export function trackAccessBoard(
  prev: AccessBoardWatch | null,
  sample: AccessBoardSample
): AccessBoardWatch | null {
  const { boardLegIndex, legIndex, nowMs, vehicleMatch } = sample
  const gates = accessBoardGates(sample)
  if (
    !gates.transitPace ||
    !gates.onCorridor ||
    !gates.vehicleEvidence ||
    !gates.fixSound
  ) {
    return null
  }
  const match = vehicleMatch?.match
  const vehicleId = match?.vehicleId as string
  const opening: AccessBoardWatch = {
    boardLegIndex,
    heldMs: 0,
    lastTickMs: nowMs,
    legIndex,
    ticks: 1,
    tripId: match?.tripId ?? null,
    vehicleId
  }
  if (
    !prev ||
    prev.legIndex !== legIndex ||
    prev.boardLegIndex !== boardLegIndex ||
    prev.vehicleId !== vehicleId
  ) {
    return opening
  }
  const step = Math.min(
    Math.max(0, nowMs - prev.lastTickMs),
    ACCESS_BOARD_MAX_STEP_MS
  )
  return {
    ...prev,
    heldMs: prev.heldMs + step,
    lastTickMs: nowMs,
    ticks: prev.ticks + 1,
    // Keep the first trip id the run saw unless the feed has since supplied
    // one: the id is the thing the aboard re-plan splices from.
    tripId: prev.tripId ?? match?.tripId ?? null
  }
}

/** Has the run met both halves of the sustained bar? */
export function accessBoardEstablished(
  watch: AccessBoardWatch | null | undefined
): boolean {
  if (!watch) return false
  return (
    watch.ticks >= ACCESS_BOARD_MIN_TICKS && watch.heldMs >= ACCESS_BOARD_MIN_MS
  )
}
