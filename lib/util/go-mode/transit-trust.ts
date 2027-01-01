import type { Leg } from '@opentripplanner/types'

import { calculateDistance, matchPositionToRoute } from './position-matching'
import { getLegRouteId } from './departure-anchor'
import { hasUsablePosition } from './vehicle-matching'
import { orderedStopsOnLeg } from './next-stop'
import type { RouteMatchResult } from './position-matching'
import type { VehicleMatchResult, VehiclePosition } from './vehicle-matching'

/**
 * Trust gates for the transit portion of a live trip.
 *
 * On the 7/29 ride a stale GTFS-RT position let the opposite-direction Orange
 * Line hijack the vehicle match for two ticks; the riding fact rebound onto
 * the wrong trip and the boarded-earlier auto-replan cascaded the rider onto
 * itineraries they weren't on. Every predicate here exists to make sure that
 * chain needs sustained, mutually consistent, FRESH evidence before any
 * aboard-state fact is rewritten or an auto-replan fires. All pure — the
 * callers in actions/go-mode.ts supply state.
 */

// A GTFS-RT vehicle record whose feed timestamp (`seconds`) is older than
// this is not evidence — the 7/29 flap was driven entirely by a position the
// bus had outrun.
export const VEHICLE_RECORD_STALE_SEC = 120

// "The bus is verifiably still at/near the boarding stop" — same scale as the
// transit on-route threshold (position-matching.ts), measured on the
// VEHICLE's position, never the rider's.
export const VEHICLE_AT_BOARD_STOP_M = 250

// "The RIDER is standing at the boarding stop." Much tighter than the vehicle
// radius: a bus 250 m out is arriving, a rider 250 m out is still walking.
// Lives here because two rules read it — classifyMissedBus (is this miss
// definitive?) and realtimeBoardIsSpent (backlog 17.18) — and they must not
// each grow their own number.
export const RIDER_AT_BOARD_STOP_M = 50

// Past this separation a "confirmed" match is no longer describing the bus the
// rider is on. Feed lag on freeway BRT can genuinely put the published position
// several hundred metres from the rider, and MAX_ADJUSTED_RADIUS_METERS (2500,
// vehicle-matching.ts) is already the widest the matcher will reach for a
// moving rider — so anything beyond that is not lag, it is a different vehicle
// or a ride that ended. Demotes to 'medium'; never drops.
export const CONFIRMED_MATCH_MAX_SEPARATION_M = 2500

// How many consecutive 1/s vehicle matches must agree before the sticky
// riding.tripId may rebind to a different trip. Today's promotion needs only
// 2 — exactly what the 7/29 flap survived. Eight is still fast for a real
// correction (~8s). Ticks alone are not enough, though — see the frame count
// below, which 2026-09-28 showed a stale feed can beat eight ticks without.
export const RIDING_REBIND_MIN_CONSECUTIVE = 8

// ...and how many DISTINCT feed frames of the challenger that run must rest on
// (35.1). The matcher runs once a second, the feed publishes a frame every
// 15-20 s, so eight ticks can be one frame scored eight times: on 2026-09-28
// the rebind to bus 8151 passed at 17:22:56 on nine ticks against a single
// 8151 frame and a single 8220 frame. Three frames is ~30-60 s at that
// cadence — longer than any stale-frame flap recorded (the 09-28 one lasted
// 44 s, the 7/29 one two ticks), and a real early board, where the rider sits
// on the other bus for the whole leg, clears it within the first minute.
// Counted by the caller as changes of the matched record's `seconds`
// (performVehicleMatching, `vehicleMatch.consecutiveFrames`).
export const RIDING_REBIND_MIN_FRAMES = 3

/** Has a run of matches lasted long enough, in ticks AND in feed frames, to
 * move the sticky riding fact? */
function runIsSustained(
  vehicleMatchState: {
    consecutiveFrames?: number
    consecutiveMatches?: number
  } | null
): boolean {
  return (
    (vehicleMatchState?.consecutiveMatches ?? 0) >=
      RIDING_REBIND_MIN_CONSECUTIVE &&
    (vehicleMatchState?.consecutiveFrames ?? 0) >= RIDING_REBIND_MIN_FRAMES
  )
}

// You can't be aboard a bus that hasn't left yet: riding this much before the
// planned board time proves the rider caught an earlier departure.
export const EARLY_BOARD_MIN_MS = 120000

// ...but only of a riding fact that has stood this long, unless the rider said
// so (a confirmed match) or the match behind it is a sustained run (77.2(b)).
// On 2026-12-09 the clock proof fired at 12:35:43 on a fact set at 12:35:42
// from one 94 s-old frame of a train the rider was never on, and replaced the
// rest of their trip. A minute is the ~3-frame span RIDING_REBIND_MIN_FRAMES
// already asks of a rebind.
export const EARLY_BOARD_MIN_HOLD_MS = 60000

// A GPS fix older than this can't vouch for where the rider is NOW. Native
// cadence is ~1/s and the browser transit poll is 10s — 15s tolerates one
// missed poll before the fix stops driving stop counts.
export const FIX_STALE_MS = 15000

// Fixes worse than this still draw the blue dot, they just don't drive stop
// counts — below the walk on-route threshold, so a fix this bad couldn't even
// prove the rider is on a sidewalk.
export const FIX_ACCURACY_MAX_M = 100

// A fix whose accuracy radius is this wide cannot say which leg the rider is
// on, whether they left the route, or how far along it they are — it is
// stored (the blue dot, the replan origin's own guard, onboard confirm) but
// the trip holds still on it (backlog 80.1). On 2026-12-22 a 1129 m fix
// marked a rider standing at the stop `deviated` for 2 min 34 s and a 1414 m
// fix stepped them onto the bus leg 4 min 44 s early, 596 m from the stop.
// Measured over the 94 replay fixtures (130,507 fixes): 113 above 300 m
// (0.09 %), 57 above 500 m, 34 above 1 km; the 12-22 ride's next worst was
// 183 m.
export const COARSE_FIX_HOLD_M = 300

/** True for a fix too coarse to move the trip (see COARSE_FIX_HOLD_M). */
export function isCoarseFix(
  position: GeolocationPosition | null | undefined
): boolean {
  const accuracy = position?.coords?.accuracy
  return typeof accuracy === 'number' && accuracy > COARSE_FIX_HOLD_M
}

// The badge says "On/Tracking Bus" only while the match's lastSeen is younger
// than this (same scale as RIDING_OFFROUTE_CLEAR_MS). On 7/29 a confirmed
// match froze at its confirmation-time record and looked healthy for the rest
// of the ride.
export const VEHICLE_MATCH_FRESH_MS = 90000

/** A live vehicle record plus how old its feed timestamp is. */
export interface VehicleRecordLookup {
  /** Seconds since the feed last updated this vehicle; null when the record
   * carries no usable timestamp (unknown age — treated like the null
   * headsign/accuracy cases: it can't prove freshness, but it never blocks). */
  ageSec: number | null
  vehicle: VehiclePosition
}

function toRecord(
  vehicle: VehiclePosition,
  nowMs: number
): VehicleRecordLookup {
  const seconds = vehicle.seconds
  return {
    ageSec:
      typeof seconds === 'number' && Number.isFinite(seconds)
        ? nowMs / 1000 - seconds
        : null,
    vehicle
  }
}

/** The live record of the vehicle serving a given GTFS trip, if any. */
export function findVehicleForTrip(
  vehicles: VehiclePosition[] | null | undefined,
  tripId: string | null | undefined,
  nowMs: number
): VehicleRecordLookup | null {
  if (!vehicles || tripId == null) return null
  const vehicle = vehicles.find((v) => v.tripId === tripId)
  return vehicle ? toRecord(vehicle, nowMs) : null
}

/** The live record for a specific vehicle id, if the feed has one. */
export function findVehicleById(
  vehicles: VehiclePosition[] | null | undefined,
  vehicleId: string | null | undefined,
  nowMs: number
): VehicleRecordLookup | null {
  if (!vehicles || vehicleId == null) return null
  // Prefer a record that actually carries a position — one vehicleId can have
  // several, and the coordinateless ghost is often first (see 8/2 note on
  // refreshConfirmedMatch). Falling back to any record keeps this honest about
  // presence when the feed publishes nothing better.
  const forVehicle = vehicles.filter((v) => v.vehicleId === vehicleId)
  const vehicle = forVehicle.find(hasUsablePosition) ?? forVehicle[0]
  return vehicle ? toRecord(vehicle, nowMs) : null
}

/** Fresh enough to count as evidence about where the bus is right now.
 * A null ageSec passes: Metro Transit's live feed returns lastUpdated: null
 * for a good share of in-service vehicles, so "no timestamp" is normal, not
 * suspect — same policy as null headsigns/accuracy (never block a decision on
 * data a feed simply doesn't publish). The 7/29 flap carried a KNOWN-stale
 * timestamp, which this still rejects. */
export function isVehicleRecordFresh(
  record: VehicleRecordLookup | null
): boolean {
  return (
    record != null &&
    (record.ageSec == null || record.ageSec <= VEHICLE_RECORD_STALE_SEC)
  )
}

/**
 * The live record of the bus the rider is on, per the sticky riding fact:
 * vehicle id first (the physical bus is what the rider boarded), trip id as
 * the fallback when confirmation never captured a vehicle. Callers pass the
 * feed for riding.routeId — pure, so replay serves recorded snapshots.
 */
export function findRidingVehicle(
  vehicles: VehiclePosition[] | null | undefined,
  riding: { tripId: string | null; vehicleId: string | null } | null,
  nowMs: number
): VehicleRecordLookup | null {
  if (!riding) return null
  return (
    findVehicleById(vehicles, riding.vehicleId, nowMs) ??
    findVehicleForTrip(vehicles, riding.tripId, nowMs)
  )
}

/**
 * Is a confirmed vehicle match still evidence that the rider is ABOARD?
 *
 * A confirmed match is the rider's own assertion and outlives a lot on purpose
 * — STOP_GO_MODE keeps it, session restore keeps it — but it does not outlive
 * getting off. 8/9 19:29:13: the rider alighted at 19:27:43, and 90 s later the
 * onboard flow read the surviving match for trip 1:1085482 as proof they were
 * still on it and put them back on that bus. Alighting from a trip disproves a
 * match for that same trip (by trip OR by vehicle: a match re-anchored to the
 * bus's next block trip is the same physical bus they stepped off).
 *
 * Deliberately NOT a distance or motion test. On 8/9 the bus was 118 m away and
 * closing — 19 s later it was 4 m away — so proximity would have blocked a bus
 * the rider may well have been boarding. What they had stopped doing is riding
 * THAT trip; what they might do next is the rider's to say.
 */
export function matchProvesAboard(
  match: { tripId?: string | null; vehicleId?: string | null } | null,
  alightedFrom: { tripId?: string | null; vehicleId?: string | null } | null
): boolean {
  if (!match?.tripId) return false
  if (!alightedFrom) return true
  if (alightedFrom.tripId != null && alightedFrom.tripId === match.tripId) {
    return false
  }
  return !(
    alightedFrom.vehicleId != null && alightedFrom.vehicleId === match.vehicleId
  )
}

/**
 * Refresh a user/auto-confirmed vehicle match from the feed record of the SAME
 * vehicle — never re-match. Before 7/29 a confirmed match froze whole: its
 * lastSeen/nextStopId stayed at confirmation time for the rest of the ride, so
 * staleness was invisible and nextStopId was useless as a progress source.
 * Null when the vehicle is absent from the feed — the caller dispatches
 * nothing and lastSeen ages honestly.
 *
 * One vehicleId can have MORE THAN ONE record: on 8/2 Metro Transit published
 * a coordinateless ghost for 1:8223's next block trip alongside the live one,
 * and taking the first match copied the ghost's tripId into the confirmed
 * match every tick — which armed the boarded-earlier replan forever. So pick
 * deliberately: a record that says where the bus is, and among those the one
 * still serving the trip we already believed.
 */
export function refreshConfirmedMatch(
  previousMatch: VehicleMatchResult,
  vehicles: VehiclePosition[] | null | undefined,
  riderLat: number,
  riderLon: number,
  nowMs: number
): VehicleMatchResult | null {
  if (!vehicles || previousMatch.vehicleId == null) return null
  const forVehicle = vehicles.filter(
    (v) => v.vehicleId === previousMatch.vehicleId && hasUsablePosition(v)
  )
  if (forVehicle.length === 0) return null
  const vehicle =
    forVehicle.find((v) => v.tripId === previousMatch.tripId) ?? forVehicle[0]
  const distanceMeters = Math.round(
    calculateDistance(riderLat, riderLon, vehicle.lat, vehicle.lon)
  )

  // A confirmed match is still the rider's own assertion, and a large distance
  // is still information rather than grounds to DROP it — that principle is
  // load-bearing and earned (the 8/2 ghost record). What was wrong was the
  // second half of the old reasoning: "VEHICLE_MATCH_FRESH_MS already handles
  // staleness" could never be true while lastSeen was stamped `nowMs` on every
  // successful refresh. A match the feed keeps publishing could not age out at
  // any distance, so on 2026-08-27 a "confirmed" match followed bus 1:1786
  // away from the rider at exactly rider speed, out to 13,322 m and across the
  // vehicle's rollover onto its next trip, with no mechanism able to end it.
  //
  // So: age honestly (below), and beyond a plainly impossible separation
  // DEMOTE rather than drop. Demotion just returns the match to the normal
  // matcher, which re-evaluates from scratch and can re-promote immediately if
  // the rider really is aboard — so a single bad reading is self-correcting and
  // the rider's assertion is never silently discarded.
  const implausiblyFar = distanceMeters > CONFIRMED_MATCH_MAX_SEPARATION_M

  // The feed's own observation time, not the moment we happened to poll. Falls
  // back to nowMs when the record carries no usable timestamp, so a feed
  // without `seconds` behaves exactly as before instead of reading as ancient.
  const observedMs =
    typeof vehicle.seconds === 'number' && Number.isFinite(vehicle.seconds)
      ? Math.min(nowMs, vehicle.seconds * 1000)
      : nowMs

  return {
    ...previousMatch,
    ...(implausiblyFar ? { confidence: 'medium' as const } : {}),
    // Sub-metre precision on a GTFS-RT position is noise; this value is only
    // ever displayed or threshold-compared.
    distanceMeters,
    frameLat: vehicle.lat,
    frameLon: vehicle.lon,
    frameSeconds:
      typeof vehicle.seconds === 'number' && Number.isFinite(vehicle.seconds)
        ? vehicle.seconds
        : null,
    lastSeen: observedMs,
    nextStopId: vehicle.nextStopId ?? previousMatch.nextStopId,
    // Headsign travels WITH the trip id. shouldReplanBoardedEarlier's
    // opposite-direction guard compares tripHeadsign against the leg; before
    // 8/2 the id was refreshed and the headsign was not, so the guard passed
    // on confirmation-time data while the id underneath had drifted.
    ...(vehicle.tripId != null && vehicle.tripId !== previousMatch.tripId
      ? {
          tripHeadsign: vehicle.tripHeadsign ?? null,
          tripId: vehicle.tripId
        }
      : { tripId: vehicle.tripId ?? previousMatch.tripId })
  }
}

/**
 * Does a vehicle match still speak for `routeId`? A match carries the route of
 * the vehicle it named; tracking a different route means the rider has moved
 * on to a different vehicle, and the old match must not stand in for the new
 * one (67.2).
 *
 * 2026-10-20, the 94 → Gold Line change at 5th St & Cedar: the 94's confirmed
 * match (1:2015) outlived TRANSITION_LEG 1 at 09:35:56, so every Gold Line
 * poll took the confirmed-refresh path, could not find 1:2015 in the 1:905
 * feed, and returned — no match, no boarding prompt, no SET_RIDING for the
 * 21 minutes the rider sat on train 8181.
 *
 * True when either side has no route (nothing to compare — the old
 * behaviour), when the routes are equal, or when `routeId` is reached from the
 * match's route by an interlined chain of legs: the rider stays seated while
 * the run changes its route number, so the bus they are on is the bus they
 * were on.
 */
export function matchFollowsRoute(
  match: { routeId?: string | null } | null | undefined,
  routeId: string | null | undefined,
  legs: ReadonlyArray<Leg | null | undefined> = []
): boolean {
  if (!match?.routeId || !routeId || match.routeId === routeId) return true
  for (let i = 0; i < legs.length; i++) {
    if (getLegRouteId(legs[i]) !== routeId) continue
    for (let j = i; j > 0 && legs[j]?.interlineWithPreviousLeg; j--) {
      if (getLegRouteId(legs[j - 1]) === match.routeId) return true
    }
  }
  return false
}

/**
 * The BUS's own progress along the leg it serves — the rider is wherever
 * their bus is, however bad their phone's fix. Projects the vehicle's feed
 * position onto the single leg's geometry; the transit on-route threshold
 * applies, so a position that doesn't lie on the leg (wrong direction, feed
 * garbage) yields null rather than a bogus fraction. A lagging feed
 * under-reports progress, which over-counts stops remaining — conservative by
 * construction.
 */
export function vehicleProgressOnLeg(
  leg: Leg,
  vehicle: VehiclePosition
): number | null {
  if (vehicle?.lat == null || vehicle?.lon == null) return null
  const match = matchPositionToRoute([vehicle.lat, vehicle.lon], [leg], 0)
  return match?.isOnRoute ? match.progressAlongLeg : null
}

/**
 * Stop count from the feed's own "next stop" fact: exact stop identity on the
 * leg's ordered stop list, zero geometry guesswork. Null when the id is
 * unknown or off this leg (e.g. the bus is still upstream of the boarding
 * stop) — callers fall back to other sources.
 */
export function stopsAheadFromNextStopId(
  leg: Leg,
  nextStopId: string | null | undefined
): { nextStopName: string; stopsRemaining: number } | null {
  if (nextStopId == null) return null
  const ordered = orderedStopsOnLeg(leg)
  const idx = ordered.findIndex((s) => s.stopId === nextStopId)
  if (idx === -1) return null
  return {
    nextStopName: ordered[idx].name,
    stopsRemaining: ordered.length - idx
  }
}

/**
 * Has the bus already been past a given stop on its own run?
 *
 * Answered from the TRIP's ordered stop list (transitIndex.trips[id].stopTimes
 * — fetched every tick by refreshLiveLegTimes) rather than the leg's, because
 * the leg only knows the stops between boarding and alighting. On 2026-09-21
 * the planned Orange Line run was at Marquette & 11th (`1:53301`), five stops
 * BEFORE the boarding stop `1:17781` and not on the board leg at all, so a
 * leg-level lookup cannot tell "still coming, 2.5 km back" from "long gone".
 *
 * `null` means unanswerable — the trip record is not loaded, or one of the two
 * stops is not in its list — and every caller must treat that as no evidence
 * rather than as a "no".
 *
 * First occurrence wins. A trip that serves the same stop twice (a loop) would
 * be judged against its first visit; no Metro Transit pattern in the graph
 * does, and a wrong answer there is a "still coming", the safe direction.
 */
export function vehiclePassedStopOnTrip(
  stopIdsInOrder: Array<string | null | undefined> | null | undefined,
  stopId: string | null | undefined,
  nextStopId: string | null | undefined
): boolean | null {
  if (!Array.isArray(stopIdsInOrder) || !stopIdsInOrder.length) return null
  if (stopId == null || nextStopId == null) return null
  const stopIdx = stopIdsInOrder.indexOf(stopId)
  const nextIdx = stopIdsInOrder.indexOf(nextStopId)
  if (stopIdx === -1 || nextIdx === -1) return null
  // "Next stop is the one we care about" is not past it — the bus is pulling in.
  return nextIdx > stopIdx
}

/**
 * The trip's own vehicle, as both the missed-bus classifier and the board-time
 * rules read it. One shape, one reading — the two used to judge the same
 * record from two copies of the same arithmetic.
 */
export interface BoardVehicleEvidence {
  ageSec: number | null
  distanceToBoardStopM: number | null
  nextStopId: string | null
  /**
   * Whether the bus is already past the boarding stop on its own run
   * ({@link vehiclePassedStopOnTrip}). `null`/absent is unanswerable — no
   * evidence either way, never a "no".
   */
  passedBoardStop?: boolean | null
}

/**
 * Does the bus's OWN record place it short of the boarding stop — i.e. is
 * there positive evidence that this boarding has not happened yet?
 *
 * Extracted 2026-09-22 from classifyMissedBus, which has asked exactly this
 * since 2026-07-29 (MISSED_BUS fired while bus 8140 was pulling in 111 m from
 * the stop) and gained the trip-order arm on 2026-09-21 (backlog 25.1: the
 * rider stood 14-23 m from the kerb while their bus ran 2.5 km up I-35W, five
 * stops short, too far for either distance test to see). The board-time rules
 * now ask the same question of the same record, and sharing the predicate is
 * what keeps them from drifting apart.
 *
 * FALSE means "no such evidence", not "the bus has gone": a stale record, a
 * missing one, or a bus whose position says nothing all answer false. Callers
 * must treat it as silence.
 *
 * `riderAtBoardStop` is the rider's own corroboration for the trip-order arm
 * only — standing where the bus must still come, with a live record of that
 * bus upstream of the stop, there is nothing yet to have missed.
 */
export function vehicleShortOfBoardStop(
  vehicle: BoardVehicleEvidence | null | undefined,
  boardStopId: string | null | undefined,
  riderAtBoardStop = false
): boolean {
  if (!vehicle) return false
  // Same freshness policy as isVehicleRecordFresh, which takes a whole lookup
  // record; this one is handed just the fields the rules read.
  if (vehicle.ageSec != null && vehicle.ageSec > VEHICLE_RECORD_STALE_SEC) {
    return false
  }
  // Nothing below can vouch for a bus we can SEE is past the stop — a bus
  // 200 m beyond the kerb is inside VEHICLE_AT_BOARD_STOP_M and gone.
  if (vehicle.passedBoardStop === true) return false
  return (
    (boardStopId != null && vehicle.nextStopId === boardStopId) ||
    (vehicle.distanceToBoardStopM != null &&
      vehicle.distanceToBoardStopM <= VEHICLE_AT_BOARD_STOP_M) ||
    (vehicle.passedBoardStop === false && riderAtBoardStop)
  )
}

/** The trip's stops in service order, as transitIndex.trips[id] stores them. */
export function tripStopIdsInOrder(
  trip: {
    stopTimes?: Array<{ stop?: { gtfsId?: string; id?: string } }>
  } | null
): string[] | null {
  const stopTimes = trip?.stopTimes
  if (!Array.isArray(stopTimes) || !stopTimes.length) return null
  return stopTimes.map((st) => st?.stop?.id ?? st?.stop?.gtfsId ?? '')
}

/**
 * Is the rider's own GPS sound enough to drive stop counting? The same rule
 * getNextStopOnRide already applies (match anchored to the leg the rider is
 * on, and on-route), extended with fix staleness and accuracy: a 20s-old or
 * 150m-accurate fix still draws the map dot, but "N stops remaining" from it
 * is a guess. Null accuracy passes — don't distrust data a platform simply
 * doesn't report.
 */
export function assessRiderGpsTrust({
  accuracy,
  anchorLegIndex,
  fixAgeMs,
  routeMatch
}: {
  accuracy: number | null | undefined
  anchorLegIndex: number
  fixAgeMs: number
  routeMatch: RouteMatchResult | null
}): boolean {
  return (
    routeMatch != null &&
    routeMatch.legIndex === anchorLegIndex &&
    routeMatch.isOnRoute &&
    fixAgeMs < FIX_STALE_MS &&
    (accuracy == null || accuracy <= FIX_ACCURACY_MAX_M)
  )
}

/**
 * Headsign consistency, tolerant of missing data: equal (trimmed,
 * case-insensitive) when both sides are known; a null on either side passes —
 * never block a decision on data a feed simply doesn't publish.
 */
function headsignsConsistent(
  a: string | null | undefined,
  b: string | null | undefined
): boolean {
  if (a == null || b == null) return true
  return (
    (a?.trim?.()?.toLowerCase?.() || a) === (b?.trim?.()?.toLowerCase?.() || b)
  )
}

/**
 * May the sticky riding.tripId be (re)written to `candidateTripId`?
 *
 * Establishing the fact and refreshing it on the same trip stay instant; a
 * REBIND — declaring the rider is on a different bus than we thought — needs
 * a sustained run of consecutive matches — in ticks and in distinct feed
 * frames — AND a headsign consistent with the ride. On 7/29 two ticks of a stale-feed mismatch ("Orange Downtown
 * Minneapolis" vs the ride's "Orange Burnsville") rewrote riding.tripId and
 * armed the boarded-earlier replan; this blocks that twice over.
 */
export function shouldRebindRidingTrip(
  riding: { headsign: string | null; tripId: string | null } | null,
  candidateTripId: string | null,
  matchedLeg: { headsign?: string | null } | null,
  vehicleMatchState: {
    consecutiveFrames?: number
    consecutiveMatches?: number
    match?: { tripHeadsign?: string | null } | null
  } | null
): boolean {
  // First establishment — nothing held yet to protect.
  if (!riding || riding.tripId == null) return true
  // Same trip: a refresh (legIndex change, offRouteSince clear), never gated.
  if (candidateTripId === riding.tripId) return true
  if (!runIsSustained(vehicleMatchState)) return false
  return headsignsConsistent(
    vehicleMatchState?.match?.tripHeadsign ?? null,
    riding.headsign ?? matchedLeg?.headsign ?? null
  )
}

/**
 * Should the boarded-earlier auto-replan fire for the leg the rider is on?
 *
 * The legitimate case — the rider caught an earlier run of the same route —
 * still fires: a sustained trusted match on a different trip with the same
 * headsign and a fresh feed record, or simply being aboard before the planned
 * bus could exist. What can no longer fire is the 7/29 signature: a
 * flap-promoted match on an opposite-direction vehicle whose own feed record
 * was the stale thing that caused the flap. Defense in depth behind the
 * rebind hysteresis — this is the trigger that actually replaces the
 * itinerary. Attempt/rate-limit bookkeeping stays with the caller.
 *
 * Two things bound the time-based proof, both from 2026-08-28. It cannot fire
 * at all when the rider is on the trip the plan already names, and it measures
 * earliness against the feed's board time rather than the timetable's — a bus
 * running ahead of schedule is not an earlier bus.
 *
 * A third, from 2026-08-31, bounds the IDENTITY: a riding trip the plan itself
 * assigns to another leg is a stale anchor, not an earlier run. See
 * plannedTripIds below.
 */
export function shouldReplanBoardedEarlier({
  liveBoardEpochMs,
  nowMs,
  plannedTripIds,
  ridingBoardedAtMs,
  ridingLeg,
  ridingTripId,
  vehicleMatchState,
  vehicleRecord
}: {
  /** The ridden leg's board time as the feed currently predicts it, or null
   * when there is no realtime one. Callers resolve `boardRealtime &&
   * boardEpoch != null` themselves, the same shape checkBoardVehicleApproach
   * takes. */
  liveBoardEpochMs?: number | null
  nowMs: number
  /** Every leg's trip id in the itinerary this leg belongs to, in leg order —
   * the caller just maps over activeItinerary.legs. Optional: omitted, the
   * stale-anchor gate below simply does not apply. */
  plannedTripIds?: (string | null | undefined)[] | null
  /** When the riding fact was established (`riding.boardedAt`). The clock
   * proof needs it to have stood EARLY_BOARD_MIN_HOLD_MS, unless the match is
   * confirmed or a sustained run; omitted, only those two arm it. */
  ridingBoardedAtMs?: number | null
  ridingLeg: Leg
  /** The sticky riding fact's trip — the identity replanFromAboard will
   * actually build its splice from. See the trigger/remedy note below. */
  ridingTripId?: string | null
  vehicleMatchState: {
    consecutiveFrames?: number
    consecutiveMatches?: number
    match?: VehicleMatchResult | null
  } | null
  vehicleRecord: VehicleRecordLookup | null
}): boolean {
  const plannedTripId =
    (ridingLeg as any)?.trip?.gtfsId || (ridingLeg as any)?.tripId
  const matched = vehicleMatchState?.match

  // Boarding the trip the itinerary planned is never an early board, whatever
  // the clock says — there is nothing to re-plan TO. On 2026-08-28 the rider
  // caught their own Orange Line while it was running 4m45s ahead of schedule;
  // the clock test below read that lead as proof of an earlier run and swapped
  // the itinerary out from under them mid-ride, re-indexing the legs and
  // pushing a high-priority card. Both identities are checked because either
  // one being the planned trip is enough: the match is what the trigger sees,
  // riding.tripId is what the remedy would splice from.
  if (
    plannedTripId != null &&
    (matched?.tripId === plannedTripId || ridingTripId === plannedTripId)
  ) {
    return false
  }

  // The riding fact names a trip the PLAN ITSELF puts on a DIFFERENT leg. That
  // is not "you caught an earlier run of this route" — there is no earlier run
  // in it at all. It is an identity carried across a leg change, and the remedy
  // would splice from a bus the rider has already got off.
  //
  // 2026-08-31, at the transfer: riding held the Orange Line's trip 1:1268645
  // (leg 0, ridden and finished) while anchored to the 539 at leg 2. Neither
  // identity equalled leg 2's planned trip, so the short-circuit above missed,
  // and the clock test below — which had no identity gate of its own — fired on
  // a board time three minutes out. Each applied itinerary then put that same
  // Orange trip back at leg 0 and pushed the onward bus 44 minutes away, so the
  // trigger got STRONGER every cycle: a loop that could not satisfy itself,
  // stopped only by the caller's three-attempt cap, at a cost of 35 minutes.
  //
  // Same lesson as 8/2 — gate on the identity the REMEDY will use — extended
  // from the trip-mismatch branch to the whole function, because the clock
  // branch is reachable without any vehicle evidence whatsoever.
  const ridingTripIsAnotherLegs =
    ridingTripId != null &&
    ridingTripId !== plannedTripId &&
    (plannedTripIds ?? []).some((id) => id != null && id === ridingTripId)
  if (ridingTripIsAnotherLegs) return false

  // 'confirmed' needs no sustained run: match promotion never produces it —
  // only an explicit rider confirmation or the riding lock in beginGoMode
  // does, and refreshConfirmedMatch never re-matches — so a flap cannot reach
  // it. It also CANNOT satisfy a run: the confirmed-refresh dispatch doesn't
  // maintain consecutiveMatches, so requiring one made this gate unreachable
  // exactly when the rider had already told us which bus they're on.
  const sustained =
    matched?.confidence === 'confirmed' || runIsSustained(vehicleMatchState)
  const tripMismatch =
    (matched?.confidence === 'confirmed' || matched?.confidence === 'high') &&
    matched?.tripId != null &&
    plannedTripId != null &&
    matched.tripId !== plannedTripId &&
    // Gate on the identity the REMEDY will use, not just the one the trigger
    // sees. replanFromAboard splices from riding.tripId, which is frozen once
    // a vehicle is confirmed (shouldRebindRidingTrip is dead-gated on
    // consecutiveMatches), while match.tripId is rewritten every poll. On 8/2
    // that mismatch made the replan unable to ever satisfy its own trigger —
    // all nine applied itineraries were byte-identical — so no cooldown could
    // have terminated it. With this conjunct the loop is self-terminating by
    // construction: after a successful splice legs[busLeg].tripId ===
    // riding.tripId, so the trigger is false on the next tick.
    ridingTripId != null &&
    ridingTripId !== plannedTripId &&
    sustained &&
    // An opposite-direction same-route vehicle can never be "the earlier bus
    // you boarded".
    headsignsConsistent(
      matched?.tripHeadsign ?? null,
      (ridingLeg as any)?.headsign ?? null
    ) &&
    isVehicleRecordFresh(vehicleRecord)
  // Measure "before the bus could exist" against the bus, not the timetable.
  // The plan's startTime never moves, so a route running ahead of schedule
  // looks identical to a rider who caught the previous run — and EARLY_BOARD_
  // MIN_MS is only two minutes, which BRT beats routinely. Prefer the live
  // board epoch when the feed has a realtime one; fall back to the plan only
  // when it does not, which is the same live-first order shouldTransitionTo-
  // NextLeg and getEffectiveBoardTimeMs already use.
  const boardMs = liveBoardEpochMs ?? Number(ridingLeg.startTime)
  const factHeld =
    sustained ||
    (ridingBoardedAtMs != null &&
      nowMs - ridingBoardedAtMs >= EARLY_BOARD_MIN_HOLD_MS)
  const aboardBeforePlanned = nowMs < boardMs - EARLY_BOARD_MIN_MS && factHeld
  return tripMismatch || aboardBeforePlanned
}
