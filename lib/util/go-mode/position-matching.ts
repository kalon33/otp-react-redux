import { decode } from '@mapbox/polyline'
// Aliased: matchPositionToRoute below has its own local `isTransitLeg`, a
// mode-based guess used to widen the on-route threshold. The two are not
// equivalent and reconciling them is its own change, so keep the names apart.
import { isTransitLeg as legIsTransit } from '@opentripplanner/core-utils/lib/itinerary'
import type { LatLngArray, Leg } from '@opentripplanner/types'

/**
 * Calculate distance between two lat/lng points using Haversine formula
 * @returns distance in meters
 *
 * A non-finite coordinate yields Infinity, not a number. Before 8/2 a null
 * coerced to 0 and the haversine happily returned 10,267,729m — the distance
 * from Minneapolis to null island — which read as a real (if absurd) position
 * rather than as missing data. Infinity specifically, NOT NaN: every caller
 * compares with `<` or `<=`, and NaN would silently flip all of them to false.
 * Infinity makes a coordinateless vehicle lose every comparison, which is the
 * intent.
 */
export function calculateDistance(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  if (
    !Number.isFinite(lat1) ||
    !Number.isFinite(lon1) ||
    !Number.isFinite(lat2) ||
    !Number.isFinite(lon2)
  ) {
    return Infinity
  }
  const R = 6371000 // Earth's radius in meters
  const φ1 = (lat1 * Math.PI) / 180
  const φ2 = (lat2 * Math.PI) / 180
  const Δφ = ((lat2 - lat1) * Math.PI) / 180
  const Δλ = ((lon2 - lon1) * Math.PI) / 180

  const a =
    Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2)
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))

  return R * c
}

/**
 * Calculate perpendicular distance from point to line segment
 */
function perpendicularDistance(
  point: LatLngArray,
  lineStart: LatLngArray,
  lineEnd: LatLngArray
): number {
  const [px, py] = point
  const [x1, y1] = lineStart
  const [x2, y2] = lineEnd

  const A = px - x1
  const B = py - y1
  const C = x2 - x1
  const D = y2 - y1

  const dot = A * C + B * D
  const lenSq = C * C + D * D
  let param = -1

  if (lenSq !== 0) {
    param = dot / lenSq
  }

  let xx, yy

  if (param < 0) {
    xx = x1
    yy = y1
  } else if (param > 1) {
    xx = x2
    yy = y2
  } else {
    xx = x1 + param * C
    yy = y1 + param * D
  }

  return calculateDistance(px, py, xx, yy)
}

/**
 * Project point onto line segment and calculate distance along segment
 * @returns Object with distance along segment (0-1) and perpendicular distance
 */
export function projectPointOntoSegment(
  point: LatLngArray,
  lineStart: LatLngArray,
  lineEnd: LatLngArray
): { alongSegment: number; perpDistance: number } {
  const [px, py] = point
  const [x1, y1] = lineStart
  const [x2, y2] = lineEnd

  const A = px - x1
  const B = py - y1
  const C = x2 - x1
  const D = y2 - y1

  const dot = A * C + B * D
  const lenSq = C * C + D * D

  let param = 0
  if (lenSq !== 0) {
    param = Math.max(0, Math.min(1, dot / lenSq))
  }

  const perpDistance = perpendicularDistance(point, lineStart, lineEnd)

  return {
    alongSegment: param,
    perpDistance
  }
}

/**
 * Decode a leg's polyline and return array of [lat, lng] coordinates
 */
export function decodeLegGeometry(leg: Leg): LatLngArray[] {
  if (!leg.legGeometry?.points) {
    return []
  }
  return decode(leg.legGeometry.points, 5) as LatLngArray[]
}

/**
 * Calculate cumulative distances along a polyline
 * @returns Array of cumulative distances in meters
 */
export function calculateCumulativeDistances(
  polyline: LatLngArray[]
): number[] {
  const distances: number[] = [0]
  let cumulative = 0

  for (let i = 1; i < polyline.length; i++) {
    const [lat1, lon1] = polyline[i - 1]
    const [lat2, lon2] = polyline[i]
    const segmentDistance = calculateDistance(lat1, lon1, lat2, lon2)
    cumulative += segmentDistance
    distances.push(cumulative)
  }

  return distances
}

// 75.37 (J8): the cumulative-distance array is a pure function of a leg's
// encoded polyline, yet matchPositionToRoute rebuilt it (a haversine per
// vertex, 57 % of the fixture replay's CPU) for up to three legs on every GPS
// fix. Cache it per `legGeometry` object — itineraries keep the same object
// across ticks — and verify the encoded `points` string is still the one it
// was built from, so an in-place edit can never serve a stale array. Callers
// only read the array; it is never handed out for mutation.
const cumulativeByGeometry = new WeakMap<
  { points?: string },
  { cumulative: number[]; points: string }
>()

function cumulativeDistancesForLeg(
  leg: Leg,
  polyline: LatLngArray[]
): number[] {
  const geometry = leg.legGeometry as { points?: string } | undefined
  const points = geometry?.points
  if (!geometry || typeof points !== 'string') {
    return calculateCumulativeDistances(polyline)
  }
  const hit = cumulativeByGeometry.get(geometry)
  if (hit && hit.points === points) return hit.cumulative
  const cumulative = calculateCumulativeDistances(polyline)
  cumulativeByGeometry.set(geometry, { cumulative, points })
  return cumulative
}

export interface RouteMatchResult {
  distanceFromRoute: number
  // 0-1
  isOnRoute: boolean
  legIndex: number
  /**
   * Fix timestamp at which this projection was last ESTABLISHED — not the time
   * it was last returned. A match held by the continuity gate keeps the stamp
   * it was born with, which is what lets the gate's budget grow while a hold
   * lasts (see ContinuityGate). Stamped only when a caller supplies a gate;
   * callers that pass none get the field-for-field old result.
   */
  matchedAtMs?: number
  nearestPoint: LatLngArray
  progressAlongLeg: number
  // 0-1
  progressAlongSegment: number
  /**
   * True when this projection was ESTABLISHED on a fix too coarse to place the
   * rider — see `fixAccuracyTrusted`. It is a guess, not a measurement, and the
   * continuity gate would otherwise defend it exactly as hard as a good one:
   * the opening match of a leg is ungated (`exceedsJumpBudget` returns false
   * with no previous match), so nothing stops a bad fix from seeding the very
   * projection every later fix is then measured against. Cleared by the first
   * trusted fix, which is re-seeded rather than gated. Set only when a caller
   * supplies a gate carrying `accuracyM`.
   */
  provisionalSeed?: boolean
  segmentIndex: number
  /**
   * The rider's fix at which `unaccountedPathM` last stood at zero — where the
   * ground this projection still owes began. `unaccountedPathM` is a scalar,
   * so a metre ridden AWAY from the leg buys as much catch-up as one ridden
   * beside it; the displacement from here keeps the direction the scalar
   * throws away (see `offCorridorAdvanceUnearned`, backlog 12.17's 2026-10-15
   * sighting). Set only alongside `unaccountedPathM`.
   */
  unaccountedFromFix?: LatLngArray
  /**
   * Ground metres the RIDER has covered that this projection never accounted
   * for — their own displacement, less however far the projection actually
   * moved along the leg, floored at zero and carried across ticks. Near zero
   * while the projection tracks the rider; it grows only when the rider is
   * moving and the projection is not, which is the one situation in which a
   * large re-snap is owed. Set only when a caller supplies `movedSinceFixM`;
   * callers that do not get the field-for-field old result.
   */
  unaccountedPathM?: number
}

/**
 * How close two candidate projections have to be, in perpendicular metres,
 * before the choice between them stops being a measurement.
 *
 * A shape that folds back on itself puts two segments underfoot at once. The
 * strict global minimum picks between them on a sub-metre difference that is
 * pure GPS noise, and the two answers are hundreds of metres apart ALONG the
 * leg. On 2026-08-28 that produced 165 m of "progress" per second, repeatedly,
 * on a 215 m access leg with the rider's fix 0–6 m from the line (21:41:00,
 * :04, :16, :17, :20, :32; 21:43:06, :10, :12) — the rider was as on-route as
 * it is possible to be, and the projection was still inventing motion. Over
 * the whole recorded ride, MORE THAN HALF the unexplained along-leg metres
 * (5,523 of 10,123) were logged while `isOnRoute` was true, which is why no
 * amount of off-corridor suppression reaches them.
 *
 * So among candidates that are within this band of the best one — genuinely
 * equally good statements about where the rider is — prefer the one that is
 * nearest to the projection already held. This can only ever REORDER a set of
 * near-ties: a candidate that is better by more than the band still wins
 * outright, so a real correction is never blocked and nothing can be pinned
 * for longer than it takes the rider to move the width of the band.
 *
 * This generalises what used to be BACKWARD_JUMP_HYSTERESIS_M, which applied
 * the same 5 m band in the backward direction only (the 465's downtown loop,
 * 2026-08-27) and therefore let every forward flip through.
 */
export const MATCH_NEAR_TIE_M = 5

/**
 * PROPOSED (backlog 21.3, measured 2026-09-21, nothing shipped).
 *
 * What multiple of the fix's own reported accuracy counts as "the same place",
 * and the ceiling on the band that produces.
 *
 * MATCH_NEAR_TIE_M is a fixed 5 m, and 5 m is a statement about GPS noise on a
 * GOOD fix. It says nothing about a fix that reports 59 m of uncertainty, and
 * on 2026-09-21 that is what decided a 105 m jump. Session `mub9m39o-9pmdbh`,
 * 08:49:07 local, the closing bike leg (1,477.7 m) of a self-overlapping path:
 * the projection held segment 6 while the rider rode ~250 m of a loop the
 * geometry does not follow, and on the first fix that moved (8.0 m step,
 * accuracy 59.1 m) the candidates were
 *
 *     seg 13   51.14 m perpendicular   progress 0.124980
 *     seg  6   59.96 m perpendicular   progress 0.053649   <- held
 *
 * — an 8.8 m difference, decided by an instrument reporting 59 m of error, and
 * worth 105 m of invented progress. The 5 m band did not reach it: one second
 * earlier the same two candidates sat 1.6 m apart and the band DID hold them
 * together, which is the whole point — the answer flipped because the fix got
 * worse, not because the rider moved. The same shape on 2026-09-20 18:11:41
 * (`mua45zwn-ik29ib`, 1,839.2 m bike leg, accuracy 14.6 m): seg 53 at 49.25 m
 * beat seg 45 at 58.65 m and moved the projection 120.8 m, to 99.19 % of a leg
 * the rider still had 74 m of.
 *
 * So the band is the fix's own accuracy, halved, floored at the old 5 m and
 * capped: as the instrument gets worse the search's willingness to move on a
 * small difference shrinks, and the continuity preference — nearest to the
 * projection already held — decides instead. It still cannot pin anyone: a
 * candidate better by more than the band wins outright.
 *
 * Both constants are fitted, not chosen:
 *
 *  - k = 0.5 is the largest value that leaves every existing matcher test
 *    passing. At k >= 0.65 `arrival-latch-0901` fails two cases, and the
 *    reason is worth keeping: that leg's START and END project 5.53 m apart in
 *    perpendicular distance (seg 0 at 137.99 m, seg 40 at 132.46 m, on a
 *    9.47 m fix), so any band wider than 5.53 m makes "0 %" and "100 %" a tie
 *    and the continuity rule answers 0 % — pre-empting the jump budget before
 *    it can ever release. A near-tie band and the 12.17 release gate are not
 *    independent, and this is where they collide.
 *  - The 25 m cap is what k = 0.5 asks for at the worst accuracy these
 *    recordings contain (~60 m). Uncapped at 50 m it measures the same; at
 *    k = 1 the projection pins for 281 consecutive ticks on the 2026-09-21
 *    ride against 107 unfixed, and four tests fail.
 *
 * Measured against the recordings, baseline -> k = 0.5:
 *
 *     2026-09-21 08:49:07   +105.4 m in one tick      -> no jump at all
 *     2026-09-20 18:11:41   +120.8 m in one tick      -> +36.0 then +77.1 m
 *     ride-long ticks >50 m excess   5 -> 3 (09-21),  1 -> 1 (09-20)
 *     longest run of unchanged progress  unchanged on every fixture
 */
export const MATCH_NEAR_TIE_ACCURACY_K = 0.5
export const MATCH_NEAR_TIE_MAX_M = 25

/**
 * The near-tie band for this fix, in perpendicular metres.
 *
 * Unknown, non-finite or non-positive accuracy reads as the old fixed band, so
 * a caller that supplies no `accuracyM` — and every caller that passes no
 * `gate` at all — is bit-for-bit unchanged.
 *
 * So does a fix past MATCH_FIX_ACCURACY_TRUSTED_M, and that is a deliberate
 * seam rather than an omission. An error bar the module has already decided it
 * does not believe is not evidence about how close two candidates are either,
 * and a projection born of one is governed by the provisional-seed path
 * (backlog 12.17), not by this. Measured: without this clause the synthetic
 * all-untrusted control in `untrusted-seed-0917` shortens from 23 held ticks
 * to 21 — no worse for the rider, but a change to 12.17's release arithmetic
 * that this row has no evidence to ask for.
 */
export function nearTieBandM(accuracyM?: number | null): number {
  if (
    accuracyM == null ||
    !Number.isFinite(accuracyM) ||
    accuracyM <= 0 ||
    !fixAccuracyTrusted(accuracyM)
  ) {
    return MATCH_NEAR_TIE_M
  }
  return Math.max(
    MATCH_NEAR_TIE_M,
    Math.min(MATCH_NEAR_TIE_MAX_M, MATCH_NEAR_TIE_ACCURACY_K * accuracyM)
  )
}

/** @deprecated Kept as the old name for the same band; prefer MATCH_NEAR_TIE_M. */
export const BACKWARD_JUMP_HYSTERESIS_M = MATCH_NEAR_TIE_M

// These corridors answer "is this match usable", nothing more. Transit shapes
// are sparse enough that a rider genuinely aboard can project 200m+ from the
// polyline, so the corridor must stay wide — but that makes isOnRoute far too
// weak to mean "plausibly aboard this vehicle". Anything deciding aboard-ness
// or off-route-ness needs its own, tighter figure (see riding.ts and
// checkRouteDeviation), derived from or reconciled with these so the matcher
// and its consumers can never disagree about the same metre.
export const MATCH_CORRIDOR_TRANSIT_M = 250
export const MATCH_CORRIDOR_ACTIVE_M = 100

/**
 * The projection may not travel faster than the rider plausibly can.
 *
 * On 2026-08-28, riding the Orange Line to the Fairgrounds and then biking, the
 * rider spent minutes at a sustained 121–133 m offset from the planned line
 * (Como Av, replanned around). A global-minimum scan has nothing to say about
 * WHEN a candidate became the nearest one, so the projection sat pinned on one
 * segment for 16–22 s and then, on a single ~14 m-accuracy fix one second after
 * the last, snapped 266 m down the leg (22:13:14Z; again 315 m at 22:15:55Z,
 * 179 m at 22:20:35Z). The same shape appears at the very start of the ride, on
 * a 215 m bike leg that folds back on itself: 165 m of "progress" in one second
 * at 21:41:04Z and 21:43:10Z, straddled by the reverse flip. That invented
 * motion is what ride-watch's two `progress-without-motion` findings fired on —
 * the rule was right and the matcher was wrong.
 *
 * BACKWARD_JUMP_HYSTERESIS_M cannot see any of this: it is a ±5 m near-tie
 * reorder, and these candidates win by more than that, most of them forward.
 *
 * So the movement a candidate implies is checked against a per-second ceiling
 * for the mode of the leg it moves along. The ceilings are deliberately far
 * above any real vehicle — this exists to reject 266 m in one second, not to
 * second-guess a bus. The Orange Line is BRT running I-35W at freeway speed
 * (~31 m/s) and Northstar tops out near 35 m/s, so transit gets 40.
 */
export const MATCH_JUMP_CEILING_WALK_MPS = 5
export const MATCH_JUMP_CEILING_BICYCLE_MPS = 15
export const MATCH_JUMP_CEILING_TRANSIT_MPS = 40

/**
 * Added to every budget. A projection legitimately slides along the shape by
 * more than the rider moves — sparse transit polylines, a segment change at a
 * bend, a couple of metres of jitter on each of the two fixes being compared.
 * Sized under MATCH_CORRIDOR_ACTIVE_M so a single slack-only step can never
 * cover a whole corridor width, and well over any observed per-fix jitter.
 */
export const MATCH_JUMP_SLACK_M = 50

/**
 * The same slack, for callers that can say how far the rider actually moved.
 *
 * MATCH_JUMP_SLACK_M has to be generous because the only other term in the
 * budget is a MODE ceiling — 15 m/s for a bicycle — which says nothing about
 * whether this particular rider moved at all. That is precisely the hole 6.5
 * fell through twice: 2026-09-01 08:56:20, a 6.9 m fix advanced the projection
 * 0.0958 -> 0.1519 of a ~1030 m leg (~53 m) at a corner where the shape doubles
 * back, and 11:10:06, a 4.3 m fix advanced it 0.000 -> 1.000 of a 1587 m leg.
 * Both sit under 50 + 15, so the ceiling never saw either.
 *
 * With the rider's own displacement in hand the slack no longer has to stand in
 * for it, so it can be half the size and still leave a moving rider several
 * times the headroom they use.
 */
export const MATCH_JUMP_SLACK_MOVED_M = 25

/**
 * How much further than the unaccounted ground the projection may travel when
 * it finally catches up.
 *
 * Displacement is a chord and the leg is a path, so the two are not the same
 * quantity: corners, a shape that doubles back, and a sparse transit polyline
 * all let honest along-leg movement exceed the straight line between fixes.
 * Doubling it is the allowance for that.
 */
export const MATCH_PATH_FACTOR = 2

/**
 * Same figure, and the same meaning, as `FIX_ACCURACY_MAX_M` in transit-trust —
 * duplicated rather than imported because transit-trust imports THIS module and
 * the cycle is not worth a shared constants file for one number. A fix that
 * cannot place the rider inside a city block is not evidence of highway-speed
 * travel, so it is held to the walking ceiling whatever the leg's mode.
 *
 * Note this gate would NOT have caught 8/28 on its own: those fixes reported
 * 3–22 m. Accuracy is the cheap half; the continuity window is load-bearing.
 */
export const MATCH_FIX_ACCURACY_TRUSTED_M = 100

/**
 * Optional continuity evidence for `matchPositionToRoute`, same shape and same
 * contract as `TransitionGate` below: supply nothing and the search behaves
 * exactly as it did before the gate existed.
 */
export type ContinuityGate = {
  /** Reported accuracy of THIS fix in metres (position.coords.accuracy). */
  accuracyM?: number | null
  /**
   * Ground metres between the PREVIOUS fix and this one. The rider's own
   * displacement is the self-calibrating half of the budget: a bus on a
   * freeway earns its own allowance, and a rider who has not moved earns
   * none. Optional — omit it and the budget is the mode ceiling alone,
   * exactly as before.
   */
  movedSinceFixM?: number | null
  /** Timestamp of THIS fix in epoch ms (position.timestamp). */
  nowMs?: number | null
  /**
   * When the held projection was established, epoch ms. Defaults to
   * `previousMatch.matchedAtMs`, which this function stamps itself, so callers
   * threading their previous match need not track it.
   */
  previousMatchMs?: number | null
}

/**
 * Is this fix good enough to ESTABLISH a projection, as opposed to merely to
 * move one?
 *
 * `jumpCeilingMps` already consults the same number, but only to lower the
 * ceiling a fix is allowed to move the projection BY. Nothing consulted it on
 * the way in, and that is the hole: on 2026-09-17 (`mu69yw00-bo98a0`, backlog
 * 12.17's ninth sighting) the trip's opening tick ran on a cached fix with
 * accuracy 207.7 m and no speed, the same stale fix was replayed as the opening
 * tick of the post-swap itinerary, and the projection it seeded — progress
 * 0.0034, 38.6 m from the route — was then defended for 23 ticks while the
 * phone delivered real 3.5–9 m fixes from 165 m away.
 *
 * Unknown accuracy reads as trusted: a caller that supplies no `accuracyM` gets
 * the behaviour it had before this existed.
 */
function fixAccuracyTrusted(accuracyM?: number | null): boolean {
  if (accuracyM == null || !Number.isFinite(accuracyM)) return true
  return accuracyM <= MATCH_FIX_ACCURACY_TRUSTED_M
}

function jumpCeilingMps(leg: Leg | undefined, accuracyM?: number | null) {
  if (
    accuracyM != null &&
    Number.isFinite(accuracyM) &&
    accuracyM > MATCH_FIX_ACCURACY_TRUSTED_M
  ) {
    return MATCH_JUMP_CEILING_WALK_MPS
  }
  switch (leg?.mode) {
    case 'WALK':
      return MATCH_JUMP_CEILING_WALK_MPS
    case 'BICYCLE':
    case 'SCOOTER':
    case 'MICROMOBILITY':
    case 'MICROMOBILITY_RENT':
      return MATCH_JUMP_CEILING_BICYCLE_MPS
    default:
      return MATCH_JUMP_CEILING_TRANSIT_MPS
  }
}

/**
 * Would accepting `winner` require the rider to have covered more ground than
 * the time since `previousMatch` was established allows?
 *
 * A first match, a caller with no clock, and a fix that arrives at or before
 * the held one (a device clock that stepped backwards) are all ungated: with no
 * elapsed time there is no budget to compare against, and rejecting on that
 * basis would strand every trip on its opening fix.
 */
function exceedsJumpBudget(
  winner: RouteMatchResult,
  winnerLegDistance: number,
  previousMatch: RouteMatchResult | null | undefined,
  legs: Leg[],
  gate: ContinuityGate,
  /**
   * Ground metres the rider has covered that the projection never accounted
   * for, this fix included. Null when the caller supplies no displacement,
   * which leaves the mode-ceiling budget untouched.
   */
  riderPathM: number | null
): boolean {
  if (previousMatch == null) return false
  // Elapsed is measured from when the held projection was ESTABLISHED, not from
  // the previous fix. That is the whole convergence story: while the gate holds
  // a match the clock keeps running against it, so the budget widens every tick
  // and a rider who genuinely moved — a tunnel, a dropped signal, a real 400 m
  // correction — is re-projected within a minute instead of being pinned to a
  // stale point forever. Nothing here can hold a match indefinitely.
  const heldSinceMs = gate.previousMatchMs ?? previousMatch.matchedAtMs
  if (gate.nowMs == null || heldSinceMs == null) return false
  const elapsedSec = (gate.nowMs - heldSinceMs) / 1000
  if (!Number.isFinite(elapsedSec) || elapsedSec <= 0) return false

  const movedM = continuityGapM(previousMatch, winner, winnerLegDistance)

  if (riderPathM == null || !Number.isFinite(riderPathM)) {
    return (
      movedM >
      MATCH_JUMP_SLACK_M +
        jumpCeilingMps(legs[winner.legIndex], gate.accuracyM) * elapsedSec
    )
  }

  // With the rider's own ground in hand the clock drops out of the budget
  // entirely, and that is the point.
  //
  // A mode ceiling is what the rider COULD have covered in the elapsed time,
  // which means it issues licence to a rider who has not moved — it only has
  // to be waited out. Replayed against ride 3's own track, the ceiling refused
  // the 1587 m snap on the tick it arrived and then admitted 1545 m of it two
  // minutes later, on a 16 m fix, purely because 15 m/s x 122 s had grown past
  // the whole leg. Session 1.4 recorded that shape in the abstract ("a rate
  // limiter defers a jump rather than removing it"); this is what the deferral
  // costs, and it is why Session 1.9 asked for the rider's own displacement in
  // its place.
  //
  // What is left is ground: what the rider has covered that the projection
  // never accounted for, plus this fix's own step. A projection that tracks
  // the rider is licensed by the step alone and never gated; one that has sat
  // still while the rider rode earns its correction at the rate they ride, and
  // one that wants to move a kilometre on a 4 m fix gets nothing.
  //
  // ...along ONE leg. A candidate on a different leg is not a claim about
  // progress at all: `continuityGapM` switches to the straight line between
  // the two nearest points, so what is being measured is the offset between
  // where one polyline ends and where the rider projects onto the next — a
  // change of reference line, not ground the projection says it covered.
  //
  // The halved slack was justified by displacement standing in for the mode
  // ceiling, and displacement is the wrong quantity here for the one case that
  // matters most: boarding. A rider waiting at the stop is stationary BY
  // DEFINITION — that is what waiting is — so they earn no ground allowance on
  // the tick the bus is finally due, and the leg-0 projection they are pinned
  // to can never reach leg 1. Measured on the 2026-08-27 board-gate fixture:
  // the bike leg's end and the bus leg's shape are 39.4 m apart, the rider's
  // step between ticks is 0.00 m, and the trip never boards on any tick. Every
  // sighting behind the ground budget (2026-09-01 08:56:20 and 11:10:06) is a
  // same-leg snap, so the leg boundary is not where its evidence lives.
  //
  // So across a leg boundary the original slack stands. The clock still drops
  // out — this is tighter than the mode-ceiling budget it replaced, which
  // would have added 15 m/s of licence on top — and the rider's own ground
  // still widens it.
  const slackM =
    winner.legIndex === previousMatch.legIndex
      ? MATCH_JUMP_SLACK_MOVED_M
      : MATCH_JUMP_SLACK_M
  return movedM > slackM + riderPathM * MATCH_PATH_FACTOR
}

/**
 * How far the projection would have to travel to get from `previousMatch` to
 * `candidate`, in metres — the same quantity the jump budget measures, and the
 * one the near-tie rule minimises.
 *
 * Across a leg boundary progress is not comparable, so the ground the
 * projected point itself covers stands in. An access leg and the transit leg
 * after it share an endpoint, so a real transition measures ~0 m.
 */
function continuityGapM(
  previousMatch: RouteMatchResult,
  candidate: RouteMatchResult,
  candidateLegDistance: number
): number {
  return candidate.legIndex === previousMatch.legIndex
    ? Math.abs(candidate.progressAlongLeg - previousMatch.progressAlongLeg) *
        candidateLegDistance
    : calculateDistance(
        previousMatch.nearestPoint[0],
        previousMatch.nearestPoint[1],
        candidate.nearestPoint[0],
        candidate.nearestPoint[1]
      )
}

/**
 * Would accepting `winner` move the projection FORWARD along the leg, off the
 * corridor, further than the rider has actually travelled in its direction?
 *
 * The ground budget in `exceedsJumpBudget` licenses a jump with
 * `unaccountedPathM`, a scalar: every metre the rider moves, in any direction,
 * buys two metres of catch-up. On a parallel street that is the point. Off the
 * corridor it is a hole, and 2026-10-15 21:38:56–21:39:42 (`mva4fpf5-hhg1cf`,
 * DEV `2026.1015.1`, backlog 12.17) fell straight through it: a 679.96 m bike
 * leg that opens NORTH and loops round to Gate H, a rider who rode SOUTH and
 * then west, `distanceFromRoute` climbing 11 -> 339 m while the projection sat
 * on the leg's first vertex — until the leg's LAST vertex became the nearer of
 * the two. `unaccountedPathM` stood at 419.9 m, so 25 + 2 x 419.9 = 865 m
 * licensed the whole 680 m leg in one tick: progress 0 -> 100 % with the rider
 * 335 m off the line, ground ridden away from the leg paying for the jump
 * along it. The same hole as closed 6.5 (2026-09-01, segment 0 -> 40): its
 * ground budget never had a direction.
 *
 * So, only for a same-leg forward advance onto a winner outside the corridor,
 * the ground that counts is the rider's displacement since the owed ground
 * began, resolved onto the way the projection is moving — the larger of its
 * component toward the winner (held point -> winner) and its component along
 * the winner's own segment. The first is a rider catching up round a corner;
 * the second is a rider on a parallel street beside a leg that opened with a
 * stub they never rode. Same slack, same chord-vs-path factor as the ground
 * budget. Measured on the recordings (margin = licensed - needed):
 *
 *   2026-10-15 21:39:41  680 m  toward 202, along 202, needs 327  -> refused
 *   2026-09-21 16:38:31  282 m  toward 130, along 176, needs 129  -> released
 *   2026-09-19 14:40:29  225 m  toward 609, along 104, needs 100  -> released
 *   2026-09-21 17:36:06   42 m  toward 214, along 214, needs   8  -> released
 *
 * Inside the corridor nothing changes: the rider is on the line and the scalar
 * is the right quantity. And it cannot pin anyone for good: it binds only
 * while the winner is beyond the corridor, so a rider who comes back within
 * MATCH_CORRIDOR_*_M of the leg is judged by the ordinary budget again.
 */
function offCorridorAdvanceUnearned(
  winner: RouteMatchResult,
  winnerLegDistance: number,
  previousMatch: RouteMatchResult,
  legs: Leg[],
  currentPosition: LatLngArray,
  fromFix: LatLngArray
): boolean {
  if (winner.isOnRoute) return false
  if (winner.legIndex !== previousMatch.legIndex) return false
  const advanceM =
    (winner.progressAlongLeg - previousMatch.progressAlongLeg) *
    winnerLegDistance
  if (!(advanceM > MATCH_JUMP_SLACK_MOVED_M)) return false

  // Local metres around the held point; equirectangular is exact to well under
  // a percent over the few hundred metres in question.
  const [lat0] = previousMatch.nearestPoint
  const mPerDegLon = 111320 * Math.cos((lat0 * Math.PI) / 180)
  const toXY = (a: LatLngArray, b: LatLngArray) => [
    (b[0] - a[0]) * 111320,
    (b[1] - a[1]) * mPerDegLon
  ]
  const moved = toXY(fromFix, currentPosition)
  const componentM = (dir: number[]) => {
    const len = Math.hypot(dir[0], dir[1])
    return len > 0
      ? Math.max(0, (moved[0] * dir[0] + moved[1] * dir[1]) / len)
      : 0
  }

  const towardM = componentM(
    toXY(previousMatch.nearestPoint, winner.nearestPoint)
  )
  const polyline = decodeLegGeometry(legs[winner.legIndex])
  const segStart = polyline[winner.segmentIndex]
  const segEnd = polyline[winner.segmentIndex + 1]
  const alongM = segStart && segEnd ? componentM(toXY(segStart, segEnd)) : 0

  return (
    advanceM >
    MATCH_JUMP_SLACK_MOVED_M + MATCH_PATH_FACTOR * Math.max(towardM, alongM)
  )
}

export function matchPositionToRoute(
  currentPosition: LatLngArray,
  legs: Leg[],
  currentLegIndex = 0,
  /**
   * Last tick's match, used only to break near-ties on a shape that doubles
   * back on itself. Optional: without it the behaviour is exactly the old
   * global-minimum search.
   */
  previousMatch?: RouteMatchResult | null,
  /**
   * Fix time and accuracy, used to reject a projection that would have to
   * teleport. Optional: without it the behaviour is exactly the old search.
   */
  gate?: ContinuityGate
): RouteMatchResult | null {
  let bestMatch: RouteMatchResult | null = null
  let minDistance = Infinity
  // Length of the leg the winner was measured on, so a progress delta can be
  // turned back into metres without decoding again.
  let bestLegDistance = 0
  // Every candidate within MATCH_NEAR_TIE_M of the running best, so the
  // continuity preference below has a set to choose from. Only collected when
  // there is a previous match to be continuous with; with none, the search is
  // the plain global minimum it always was, allocation included.
  const nearTies: Array<{ legDistance: number; match: RouteMatchResult }> = []
  // Scaled with this fix's own accuracy: a difference smaller than the
  // instrument's stated error is not a measurement (backlog 21.3). Without a
  // gate there is no accuracy to read and the band is the old fixed 5 m.
  const tieBandM = nearTieBandM(gate?.accuracyM)

  // Search current leg and next 2 legs for best match
  const legsToSearch = Math.min(3, legs.length - currentLegIndex)

  for (let legOffset = 0; legOffset < legsToSearch; legOffset++) {
    const legIndex = currentLegIndex + legOffset
    const leg = legs[legIndex]
    const polyline = decodeLegGeometry(leg)

    if (polyline.length < 2) continue

    const cumulativeDistances = cumulativeDistancesForLeg(leg, polyline)
    const totalLegDistance = cumulativeDistances[cumulativeDistances.length - 1]

    for (let i = 0; i < polyline.length - 1; i++) {
      const start = polyline[i]
      const end = polyline[i + 1]

      const projection = projectPointOntoSegment(currentPosition, start, end)
      const perpDistance = projection.perpDistance

      const isNearTie =
        previousMatch != null && perpDistance <= minDistance + tieBandM
      if (perpDistance < minDistance || isNearTie) {
        // Calculate progress along this segment
        const segmentStartDistance = cumulativeDistances[i]
        const segmentEndDistance = cumulativeDistances[i + 1]
        const segmentLength = segmentEndDistance - segmentStartDistance
        const distanceAlongSegment = segmentLength * projection.alongSegment
        const totalDistanceAlongLeg =
          segmentStartDistance + distanceAlongSegment

        // Calculate nearest point on segment
        const [x1, y1] = start
        const [x2, y2] = end
        const t = projection.alongSegment
        const nearestPoint: LatLngArray = [
          x1 + t * (x2 - x1),
          y1 + t * (y2 - y1)
        ]

        // Use wider threshold for transit legs (sparser polylines)
        const isTransitLeg = leg.mode !== 'WALK' && leg.mode !== 'BICYCLE'
        const onRouteThreshold = isTransitLeg
          ? MATCH_CORRIDOR_TRANSIT_M
          : MATCH_CORRIDOR_ACTIVE_M

        const progressAlongLeg =
          totalLegDistance > 0 ? totalDistanceAlongLeg / totalLegDistance : 0

        const candidate: RouteMatchResult = {
          distanceFromRoute: perpDistance,
          isOnRoute: perpDistance < onRouteThreshold,
          legIndex,
          nearestPoint,
          progressAlongLeg,
          progressAlongSegment: projection.alongSegment,
          segmentIndex: i
        }

        if (perpDistance < minDistance) {
          minDistance = perpDistance
          bestMatch = candidate
          bestLegDistance = totalLegDistance
          // The band moved with the new best; anything it no longer covers is
          // not a tie any more.
          for (let k = nearTies.length - 1; k >= 0; k--) {
            if (nearTies[k].match.distanceFromRoute > minDistance + tieBandM) {
              nearTies.splice(k, 1)
            }
          }
        }
        if (previousMatch != null) {
          nearTies.push({ legDistance: totalLegDistance, match: candidate })
        }
      }
    }
  }

  let winner = bestMatch
  let winnerLegDistance = bestLegDistance
  // Prefer continuity among equals. Never a null: the set always contains the
  // global minimum itself, so this can reorder preferences and nothing else. A
  // null here would read to callers as "no geometry", which is a far worse
  // answer than any projection.
  if (previousMatch != null && winner != null && nearTies.length > 1) {
    let bestGap = Infinity
    for (const tie of nearTies) {
      if (tie.match.distanceFromRoute > minDistance + tieBandM) continue
      const gap = continuityGapM(previousMatch, tie.match, tie.legDistance)
      if (gap < bestGap) {
        bestGap = gap
        winner = tie.match
        winnerLegDistance = tie.legDistance
      }
    }
  }
  if (!gate || !winner) return winner

  // Ground the rider has covered that the projection has not: the running
  // total carried on the held match, plus this fix's own step.
  const stepM = gate.movedSinceFixM
  const hasStep = stepM != null && Number.isFinite(stepM) && stepM >= 0
  const unaccountedM = hasStep
    ? (previousMatch?.unaccountedPathM ?? 0) + (stepM as number)
    : null

  const fixTrusted = fixAccuracyTrusted(gate.accuracyM)

  // RE-SEED, do not release.
  //
  // The gate's release logic is right and is deliberately untouched: a jump it
  // defers is a jump that has to earn its ground. What was wrong is what the
  // gate was HANDED. A leg's opening match is ungated by design — there is no
  // previous projection to be continuous with — so a fix that cannot place the
  // rider inside a city block establishes the projection, and every honest fix
  // afterwards is then measured against that guess at 25 m + 2 x the rider's
  // own step per tick (~23 ticks on 2026-09-17; backlog 12.17, nine sightings).
  //
  // So the first trusted fix after an untrusted seed is treated the way the
  // opening fix would have been if it had been trustworthy: ungated, accepted,
  // and the flag drops with it. This can widen nothing else — the flag is set
  // only where `previousMatch == null`, i.e. exactly where the gate already
  // declines to act — and it fires at most once per seed. A run of untrusted
  // fixes keeps the flag and keeps the ordinary gate; it never opens the gate
  // to a jump measured from a good projection.
  const reseeding = previousMatch?.provisionalSeed === true && fixTrusted

  // Provisional while the projection in hand was born of a fix we do not
  // believe, and only until a fix we do believe arrives.
  const provisionalSeed =
    previousMatch == null
      ? !fixTrusted
      : previousMatch.provisionalSeed === true && !fixTrusted

  // Held verbatim, stamp included: the previous projection is still the best
  // statement about where the rider is, and re-stamping it would reset the
  // budget and pin the rider for good. The path accumulator is the one thing
  // that does advance — it is the evidence that will eventually release the
  // hold, not part of the projection.
  if (
    !reseeding &&
    exceedsJumpBudget(
      winner,
      winnerLegDistance,
      previousMatch,
      legs,
      gate,
      unaccountedM
    )
  ) {
    const held = previousMatch as RouteMatchResult
    return unaccountedM == null
      ? held
      : { ...held, unaccountedPathM: unaccountedM }
  }

  // Held the same way — progress, point and stamp — with one difference: the
  // winner is off the corridor, so its perpendicular is an honest measurement
  // of how far the rider is from this leg, and the deviation check gets that
  // rather than a number frozen on the tick the hold began (12.17's fourth
  // sighting: "the held match freezes distanceFromRoute too"). Skipped when
  // there is no recorded start to the owed ground — no step, or a match from
  // before the field existed — so such callers are bit-for-bit unchanged.
  const fromFix = previousMatch?.unaccountedFromFix
  if (
    !reseeding &&
    unaccountedM != null &&
    previousMatch != null &&
    fromFix != null &&
    offCorridorAdvanceUnearned(
      winner,
      winnerLegDistance,
      previousMatch,
      legs,
      currentPosition,
      fromFix
    )
  ) {
    return {
      ...previousMatch,
      distanceFromRoute: winner.distanceFromRoute,
      isOnRoute: winner.isOnRoute,
      unaccountedPathM: unaccountedM
    }
  }

  // Accepted: whatever ground the projection just covered along the leg is
  // ground it has now accounted for. A projection tracking the rider settles
  // at zero; one that is accepted every tick but barely moves keeps the
  // remainder, which is what stops a stuck-but-locally-best projection from
  // resetting its own evidence and pinning the rider for good.
  //
  // Except across a leg boundary (12.17, 2026-10-29 replay R11). Owed ground is
  // owed along ONE polyline: once the winner is on another leg it has been
  // placed on that leg's geometry where the rider now is, and what the old leg
  // still owed says nothing about progress along the new one. Carried over,
  // the off-corridor check measured the rider's displacement from a start legs
  // behind: orange-0917-2053 released 0.06 -> 0.985 on its closing bike leg,
  // 528 m off it, on 14,455 m of displacement from a leg-0 fix. TRANSITION_LEG
  // clears the same two fields for the re-anchor it makes.
  const accountedM =
    unaccountedM == null ||
    previousMatch == null ||
    winner.legIndex !== previousMatch.legIndex
      ? 0
      : Math.max(
          0,
          unaccountedM -
            continuityGapM(previousMatch, winner, winnerLegDistance)
        )
  // Caught up in full — or nothing was owed to begin with, as on a leg's
  // opening match — and the ground still owed starts from this fix. Otherwise
  // it starts where it did, and stays unrecorded if it never was.
  const owedFrom =
    previousMatch?.unaccountedPathM == null || accountedM === 0
      ? currentPosition
      : previousMatch.unaccountedFromFix
  const withPath = hasStep
    ? owedFrom == null
      ? { ...winner, unaccountedPathM: accountedM }
      : {
          ...winner,
          unaccountedFromFix: owedFrom,
          unaccountedPathM: accountedM
        }
    : winner
  const accepted = provisionalSeed
    ? { ...withPath, provisionalSeed: true }
    : withPath
  return gate.nowMs == null
    ? accepted
    : { ...accepted, matchedAtMs: gate.nowMs }
}

/**
 * Check if the rider has moved on to a later leg.
 *
 * The only evidence taken is the match itself: their position is now nearest to
 * a leg further along the itinerary. Being near the *end* of the current leg is
 * deliberately not enough — waiting at a boarding stop parks you at ~100% of the
 * access leg for as long as the bus takes to arrive, which would advance a rider
 * standing on the curb onto the bus. (Matching only ever searches forward, so
 * that advance is unrecoverable.) Actual boarding is established by the riding
 * state, which wants a vehicle match or real progress along the transit leg.
 *
 * Index order alone is still not enough, because an access leg and the transit
 * leg that follows it SHARE an endpoint: a rider waiting at the boarding stop
 * sits on both polylines at once, so the matcher can honestly return the
 * transit leg while the bus is still hours away. On 2026-08-27 Go Mode started
 * on a trip whose 465 boarded at 20:17Z, and 82ms later — at 18:19Z, with the
 * rider standing at the stop — advanced onto that leg and pushed "Walk to 6th
 * St S & 2nd Ave", a stop 17km away. Since matching only ever searches forward,
 * that advance is unrecoverable without a re-plan.
 *
 * So a transit leg additionally has to be plausibly boardable: the rider is
 * already riding it, or its board time is at hand.
 */
export const TRANSIT_BOARD_EARLY_MS = 5 * 60 * 1000

/**
 * How close to the target transit leg's shape the rider must be for the trip
 * to step onto it.
 *
 * The clock says a bus is due; it says nothing about where the rider is. On
 * 2026-09-01 ride 2 the matcher's own legIndex moved to the Orange Line leg at
 * 10:37:33 while the rider was **810 m** off it, `isOnRoute: false`, cycling —
 * and the board window opened at 10:42:09, so TRANSITION_LEG followed with the
 * rider 1003.7 m away and still `isOnRoute: false`. Everything keyed off the
 * transitioned leg then ran against a bus polyline for someone on a bicycle
 * for the next four and a half minutes (backlog 6.3).
 *
 * Same figure as riding.ts's RIDING_ESTABLISH_MAX_DISTANCE_M and the matcher's
 * own MATCH_CORRIDOR_ACTIVE_M — one metre-count for "the rider is at this
 * line", not three. A rider waiting on the platform measures 20-31 m (ride 1,
 * 08:25:30-08:26:26), so this does not delay the ordinary case by one tick.
 */
export const TRANSIT_BOARD_MAX_DISTANCE_M = MATCH_CORRIDOR_ACTIVE_M

/**
 * How far from the boarding stop the rider may be and still be said to have
 * REACHED it.
 *
 * The board window and the corridor between them say "a bus is due here soon"
 * and "the rider is beside this line" — and on 2026-09-09 both were true of a
 * cyclist who had not arrived. The Hennepin bike trail runs inside the I-35W
 * busway corridor, so at 08:24:55 the rider sat 5.7 m from the Orange Line
 * shape, 59 m from I-35W & 98th St Station — and still 360 m of bike path
 * short of it, because the leg's last stretch is the ramp over the freeway.
 * TRANSITION_LEG fired there; `SET_RIDING` did not come until 08:27:31.
 *
 * Same figure as riding.ts's BOARD_STOP_DWELL_RADIUS_M: one metre-count for
 * "the rider is at this stop", not two. Restated here rather than imported —
 * riding.ts already imports this module, and the cycle is not worth one
 * number.
 */
export const TRANSIT_BOARD_STOP_RADIUS_M = 120

/**
 * The speed above which a rider is still TRAVELLING to the stop rather than
 * standing at it. Walking pace: below riding.ts's
 * RIDING_ESTABLISH_MIN_SPEED_MPS (3), because a rider crossing the platform
 * must still count as arrived.
 *
 * 2026-09-09 ride 1 read 5.9 m/s at the tick that transitioned, and did not
 * drop below this until 08:25:20 — the moment they actually stopped at the
 * platform. 2026-09-09 ride 2 read 5.14 m/s at ITS transition and was right
 * to transition, which is why speed alone cannot decide this: that rider was
 * already aboard a bus pulling out, 99.3 % along their access leg.
 */
export const TRANSIT_BOARD_ARRIVED_MAX_SPEED_MPS = 1.5

/**
 * Access-leg progress at which the leg is finished for this purpose. The
 * ordinary way to reach a boarding stop is to run the access leg out.
 */
export const TRANSIT_BOARD_ACCESS_DONE = 0.95

/**
 * Metres along the TRANSIT leg past which the boarding stop is behind the
 * rider and the question no longer applies — a trip joined mid-route, or a
 * bus already moving. Without this the arrival terms could hold a rider who
 * never had a transition to refuse (Go Mode started aboard, or a stop node
 * that sits well off the platform) on the access leg for good, and
 * `advanceToLeg` is the only place vehicle tracking starts.
 */
export const TRANSIT_BOARD_PAST_STOP_M = 150

/**
 * How close to the stop a ridden transit leg ends at the rider must be before
 * the trip may move past that leg while its bus is still matched (backlog
 * 77.2a, the riding-leg hold in `shouldTransitionToNextLeg`).
 *
 * Measured, not chosen: every go-mode replay fixture was swept on main
 * (ad583a173) for the transitions that left a transit leg while the riding
 * fact named that leg and its bus was still `high`/`confirmed`. The 37
 * ordinary ones — a rider stepping off at their stop — sat 0-88 m from the
 * alight stop (a cluster at 71-76 m where an Orange Line platform node sits
 * off the street the next leg starts on). The five that were not sat 237 m
 * and more out, every one with the rider still moving at bus speed or on a
 * bogus fix: 2026-12-09 12:14:16 (237 m, 14.6 m/s) and 12:35:39 (437 m),
 * 2026-08-31 22:35:57 (263 m), 2026-09-15 15:19:05 (264 m) and 2026-09-30
 * 21:26:25 (793 m, a fix 760 m off the rider's track). 150 m sits between
 * the two with room on both sides, and is the figure the board-side
 * TRANSIT_BOARD_PAST_STOP_M already uses. At Mall of America the 539 stops
 * 115 m from Gate H, and that is inside it.
 */
export const RIDDEN_LEG_GET_OFF_ZONE_M = 150

export type TransitionGate = {
  /**
   * Progress (0-1) along the leg the trip has actually reached, i.e. the
   * access leg the rider is still on. Null when unknown.
   */
  accessLegProgress?: number | null
  /** Live board epoch for the target leg, when one is known. */
  boardEpoch?: number | null
  /** True when the riding state already places the rider on the target leg. */
  isRiding?: boolean
  /**
   * The itinerary's legs, for the legs a transition would leave or skip
   * (77.2). Absent: the riding-leg hold and the unridden-leg rule are off and
   * the gate behaves exactly as before they existed.
   */
  legs?: Leg[] | null
  nowMs?: number
  /**
   * Transit legs the rider is known to have ridden on this plan even though
   * the riding fact no longer names them — a fact the tick cleared, an early
   * alight, a recorded alight. For the unridden-leg rule only.
   */
  riddenLegIndexes?: number[] | null
  /** The rider's own fix, for the distance to the boarding stop. */
  riderPosition?: LatLngArray | null
  /** Reported ground speed at that fix, m/s. Null when the platform gave none. */
  riderSpeedMps?: number | null
  /**
   * The transit leg the riding fact NAMES (riding.ts `ridingTransitLegIndex`,
   * resolved by trip), or -1 / null when there is no fact.
   */
  ridingLegIndex?: number | null
  /**
   * The bus the riding fact names is still matched to the rider
   * (vehicle-company.ts `ridingVehicleStillMatched`).
   */
  ridingVehicleMatched?: boolean
  /**
   * The bus the riding fact names has gone past that leg's alight stop
   * (riding.ts `vehiclePassedLegEnd`).
   */
  ridingVehiclePassedAlight?: boolean
  /** The leg the match wants to move to — itinerary.legs[match.legIndex]. */
  targetLeg?: Leg
}

/**
 * Has the rider REACHED the boarding stop?
 *
 * Only positive evidence refuses. Missing inputs (no fix, no progress, no
 * speed) read as "nothing to say" and leave the older gates to decide, so a
 * caller that supplies none behaves exactly as it did before this term
 * existed.
 */
function hasReachedBoardingStop(
  match: RouteMatchResult,
  gate: TransitionGate
): boolean {
  const { accessLegProgress, riderPosition, riderSpeedMps, targetLeg } = gate

  // The access leg run out is the ordinary way to arrive, and it is what
  // separated 2026-09-09's two rides: 99.3 % (ride 2, aboard) from 71.88 %
  // (ride 1, still on the trail).
  if (
    accessLegProgress != null &&
    accessLegProgress >= TRANSIT_BOARD_ACCESS_DONE
  ) {
    return true
  }

  // Already down the line: the stop is behind them.
  const legDistanceM = Number((targetLeg as any)?.distance)
  if (
    Number.isFinite(legDistanceM) &&
    match.progressAlongLeg * legDistanceM >= TRANSIT_BOARD_PAST_STOP_M
  ) {
    return true
  }

  const stop: any = (targetLeg as any)?.from
  if (
    !riderPosition ||
    stop?.lat == null ||
    stop?.lon == null ||
    !Number.isFinite(Number(stop.lat)) ||
    !Number.isFinite(Number(stop.lon))
  ) {
    return true
  }

  const distanceToStopM = calculateDistance(
    riderPosition[0],
    riderPosition[1],
    Number(stop.lat),
    Number(stop.lon)
  )
  // Measurably short of the stop.
  if (distanceToStopM > TRANSIT_BOARD_STOP_RADIUS_M) return false

  // At the stop, but still moving like someone on their way to it. A speed
  // the platform never reported is not evidence of travel.
  return !(
    riderSpeedMps != null &&
    Number.isFinite(riderSpeedMps) &&
    riderSpeedMps > TRANSIT_BOARD_ARRIVED_MAX_SPEED_MPS
  )
}
/**
 * The riding-leg hold (backlog 77.2a): is the rider still being carried along
 * a transit leg the transition would leave behind?
 *
 * Only positive evidence holds — a riding fact on a transit leg at or after
 * the one the trip has reached and before the one the match nominates, its
 * bus still matched and not yet past the alight stop, and the rider's own fix
 * measurably outside the get-off zone of that stop. Anything missing reads as
 * "nothing to say" and leaves the older gates to decide.
 */
function ridingLegHolds(
  match: RouteMatchResult,
  currentLegIndex: number,
  gate: TransitionGate
): boolean {
  const {
    legs,
    riderPosition,
    ridingLegIndex,
    ridingVehicleMatched,
    ridingVehiclePassedAlight
  } = gate
  if (!legs || ridingLegIndex == null || ridingLegIndex < 0) return false
  if (ridingLegIndex < currentLegIndex || ridingLegIndex >= match.legIndex) {
    return false
  }
  if (!ridingVehicleMatched || ridingVehiclePassedAlight) return false
  const ridden: any = legs[ridingLegIndex]
  if (!ridden || !legIsTransit(ridden)) return false
  const stop: any = ridden.to
  if (
    !riderPosition ||
    stop?.lat == null ||
    stop?.lon == null ||
    !Number.isFinite(Number(stop.lat)) ||
    !Number.isFinite(Number(stop.lon))
  ) {
    return false
  }
  return (
    calculateDistance(
      riderPosition[0],
      riderPosition[1],
      Number(stop.lat),
      Number(stop.lon)
    ) > RIDDEN_LEG_GET_OFF_ZONE_M
  )
}

/**
 * Does the transition skip a transit leg the rider never rode (backlog 77.2,
 * 51.1's leg-jump half)? Every leg strictly between the one the trip has
 * reached and the one the match nominates. The leg the riding fact names
 * counts as ridden, and so does any leg in `riddenLegIndexes` — a bus the
 * rider rode and left while the trip itself lagged behind them.
 */
function skipsUnriddenTransitLeg(
  match: RouteMatchResult,
  currentLegIndex: number,
  gate: TransitionGate
): boolean {
  const { legs, riddenLegIndexes, ridingLegIndex } = gate
  if (!legs) return false
  for (let i = currentLegIndex + 1; i < match.legIndex; i++) {
    const leg = legs[i]
    if (!leg || !legIsTransit(leg) || i === ridingLegIndex) continue
    if (riddenLegIndexes?.includes(i)) continue
    return true
  }
  return false
}

export function shouldTransitionToNextLeg(
  match: RouteMatchResult,
  currentLegIndex: number,
  gate?: TransitionGate
): boolean {
  if (match.legIndex <= currentLegIndex) return false
  if (!gate) return true

  const { boardEpoch, isRiding, nowMs, targetLeg } = gate

  // Still on the bus: a rider being carried along a transit leg, its bus
  // still matched, is not moved past that leg until they reach its get-off
  // stop or the bus goes past it (77.2a). Asked FIRST, because a later leg
  // that happens to lie beside the bus's road — the Blue Line where the 539
  // crosses it on 82nd St, 2026-12-09 12:35:39 — says nothing about the rider
  // having left the bus. The fact on the leg being left is the stronger one.
  if (ridingLegHolds(match, currentLegIndex, gate)) return false

  // Aboard is aboard: the riding state is the stronger fact and outranks the
  // clock, which is what lets a rider who caught an earlier run move on.
  if (isRiding) return true

  // Never step over a bus or train the rider did not ride on position alone
  // (77.2 / 51.1). On 2026-10-13 at 09:55:41 the trip went from the bike leg
  // to Gate C straight to the closing bike leg — past the 539 leg nobody rode —
  // because the rider's unplanned 546 ran down the street that leg starts on.
  // A riding fact on the target leg (above) is the evidence that may do it.
  if (skipsUnriddenTransitLeg(match, currentLegIndex, gate)) return false

  // Callers that supply no clock or no leg keep the old index-order behaviour.
  if (!targetLeg || nowMs == null) return true
  if (!legIsTransit(targetLeg)) return true

  // The clock is not a statement about position. A rider four and a half
  // minutes and 800 m from the stop is not boarding, whatever the timetable
  // says — see TRANSIT_BOARD_MAX_DISTANCE_M.
  if (!match.isOnRoute) return false
  if (match.distanceFromRoute > TRANSIT_BOARD_MAX_DISTANCE_M) return false

  // Prefer the live board time; a bus running late should not pull the rider
  // onto its leg on the strength of the plan alone.
  const board = Number(boardEpoch ?? targetLeg.startTime)
  if (Number.isFinite(board) && nowMs < board - TRANSIT_BOARD_EARLY_MS) {
    return false
  }

  // ...and the clock is not a statement about ARRIVAL either. A rider still
  // travelling at access speed, with their access leg unfinished, has not
  // reached the boarding stop however close the bus is (2026-09-09 08:24:55).
  return hasReachedBoardingStop(match, gate)
}
