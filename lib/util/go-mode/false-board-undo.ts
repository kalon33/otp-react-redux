import type { Itinerary, Leg } from '@opentripplanner/types'

import { calculateDistance } from './position-matching'
import { legFinishedBehindRider } from './riding'
import { RIDER_AT_BOARD_STOP_M } from './transit-trust'
import { riderMakesRun } from './replan-acceptance'
import type { HeldRunVehicle, HeldRunVerdict } from './replan-acceptance'
import type { RidingState } from './types'

/**
 * Undoing a wrong boarding (backlog 77.3, cycle 40 Q4 = A: "Put back your trip
 * if it still works, else re-plan").
 *
 * The boarded-earlier swap (`replanFromAboard({reason: 'boarded-earlier'})`)
 * replaces the rider's plan with one whose first leg IS the bus the riding fact
 * names. When that fact is false and is later dropped, the swapped plan is left
 * standing on a trip the rider is not on. On 2026-12-09 (ride `mxgfreod-33mc2s`)
 * a one-second-old Blue Line fact swapped the plan at 12:35:43, the off-route
 * clock dropped it at 12:37:22 — and nothing put the trip back: leg 0 of the
 * swapped plan is a TRANSIT leg with no access leg before it, which the quiet
 * access re-plan refuses by design (`shouldQuietReplanAccessLeg`), so the rider
 * got "Off route · 463m" and then "Your stop · Terminal 2 Station · 2 min"
 * standing at Mall of America.
 *
 * So the swap keeps what it replaced. This module holds the pure parts: what
 * is kept (`buildBoardedEarlierStash`), when it is owed (`falseBoardUndoDue`)
 * and whether the kept plan can still be ridden (`falseBoardRestoreVerdict`).
 * The action layer (`undoFalseBoarding` in actions/go-mode.ts) puts it back
 * or re-plans from the rider's fix.
 */

/**
 * What a boarded-earlier swap replaced, kept on the goMode slice (and saved
 * with the trip session) until the plan changes again.
 */
export interface BoardedEarlierStash {
  /** When the swap was made, on the tick's clock. */
  atMs: number
  /** Index in `itinerary` of the boarding the swap replaced. */
  boardLegIndex: number
  /** The riding fact behind the swap. `setRiding` keeps it across the splice. */
  boardedAt: number
  /**
   * The rest of the replaced plan, from the way to its own boarding (the
   * street legs just before it, when there are any) to the destination.
   */
  itinerary: Itinerary
  /** The replaced plan's live board time for that boarding, if the feed had one. */
  liveBoardEpochMs: number | null
  /** The leg of the swapped-in plan that carries `tripId`. */
  swappedLegIndex: number
  tripId: string
  vehicleId: string | null
}

/**
 * The stash for a boarded-earlier swap, or null when there is nothing to put
 * back: no transit boarding in the replaced plan at `preSwapBoardLegIndex`, or
 * the ridden trip is not in the swapped-in plan.
 *
 * The kept plan starts at the street legs immediately before the boarding the
 * swap replaced, not at the matcher's leg: on 12-09 the app had jumped from
 * the 539 leg straight to the Blue Line leg (77.2), skipping the bike leg to
 * the platform, and a plan put back without it would leave the rider exactly
 * where the swapped one did — on a transit leg with no way to its stop.
 */
export function buildBoardedEarlierStash(input: {
  liveBoardEpochMs: number | null
  nowMs: number
  preSwap: Itinerary | null | undefined
  preSwapBoardLegIndex: number
  riding: Pick<RidingState, 'boardedAt' | 'tripId' | 'vehicleId'> | null
  swappedLegIndex: number
}): BoardedEarlierStash | null {
  const {
    liveBoardEpochMs,
    nowMs,
    preSwap,
    preSwapBoardLegIndex,
    riding,
    swappedLegIndex
  } = input
  const legs = (preSwap?.legs || []) as Leg[]
  const boardLeg: any = legs[preSwapBoardLegIndex]
  if (!preSwap || !boardLeg?.transitLeg) return null
  if (!riding?.tripId || riding.boardedAt == null) return null
  if (swappedLegIndex < 0) return null
  let start = preSwapBoardLegIndex
  while (start > 0 && !(legs[start - 1] as any)?.transitLeg) start--
  return {
    atMs: nowMs,
    boardedAt: riding.boardedAt,
    boardLegIndex: preSwapBoardLegIndex - start,
    itinerary: { ...preSwap, legs: legs.slice(start) },
    liveBoardEpochMs:
      liveBoardEpochMs != null && Number.isFinite(liveBoardEpochMs)
        ? liveBoardEpochMs
        : null,
    swappedLegIndex,
    tripId: riding.tripId,
    vehicleId: riding.vehicleId ?? null
  }
}

/**
 * Is the wrong boarding to be undone on this tick?
 *
 * Only once the fact behind the swap is gone — any riding fact still standing
 * (the swap's own, or a new boarding the matcher has made since) is left to the
 * paths that own it — and only while the matcher is still on the leg the swap
 * put the rider on, short of its end. A rider who really rode it and stepped
 * off at its stop has finished that leg (`legFinishedBehindRider`); nothing is
 * undone then. Never over a re-plan already in flight.
 */
export function falseBoardUndoDue(input: {
  arrived: boolean
  currentLegIndex: number | null | undefined
  progress:
    | { currentLegProgress?: number | null; stopsRemaining?: number | null }
    | null
    | undefined
  reRouteStatus: string | null | undefined
  riding: unknown
  stash: BoardedEarlierStash | null | undefined
}): boolean {
  const { arrived, currentLegIndex, progress, reRouteStatus, riding, stash } =
    input
  if (!stash || arrived || riding) return false
  if (currentLegIndex !== stash.swappedLegIndex) return false
  if (legFinishedBehindRider(progress)) return false
  return !reRouteStatus || reRouteStatus === 'idle' || reRouteStatus === 'none'
}

/** Walking pace to a stop when the kept plan has no street leg to time it. */
const WALK_TO_STOP_MPS = 1.35
/** Same, for a chain with a bike leg and no planned pace to read. */
const BIKE_TO_STOP_MPS = 4.5

export interface FalseBoardRestoreVerdict {
  /** What `riderMakesRun` said about the kept boarding, when it was asked. */
  held: HeldRunVerdict | null
  restore: boolean
  why:
    | 'in-time'
    | 'misses-run'
    | 'no-board-leg'
    | 'no-position'
    | 'not-at-stop'
    | 'unmeasured'
}

/**
 * Can the rider still make the kept plan's boarding from where they are?
 *
 * The rider's time to the stop is the straight line at the kept street legs'
 * own pace (the rider's observed pace on a bike chain) — never nearer than the
 * straight line, the same reading `riderSecondsToBoard` gives the re-target.
 * The bus's time is the kept live board time, else the plan's, floored by a
 * fresh record of the run's own vehicle (`riderMakesRun`, which also says
 * `bus-passed` when the record has it past the stop). A kept plan with no
 * street leg before its boarding can only be put back on a rider standing at
 * the stop. Anything unmeasurable is not put back: the caller re-plans.
 */
export function falseBoardRestoreVerdict(input: {
  nowMs: number
  observedBikeMps: number | null | undefined
  rider: [number, number] | null
  stash: BoardedEarlierStash
  vehicle?: HeldRunVehicle | null
}): FalseBoardRestoreVerdict {
  const { nowMs, observedBikeMps, rider, stash, vehicle } = input
  const legs = (stash.itinerary?.legs || []) as Leg[]
  const boardLeg: any = legs[stash.boardLegIndex]
  if (!boardLeg?.transitLeg || boardLeg.from?.lat == null) {
    return { held: null, restore: false, why: 'no-board-leg' }
  }
  if (!rider) return { held: null, restore: false, why: 'no-position' }
  const distanceM = calculateDistance(
    rider[0],
    rider[1],
    boardLeg.from.lat,
    boardLeg.from.lon
  )
  const access = legs.slice(0, stash.boardLegIndex)
  if (!access.length && distanceM > RIDER_AT_BOARD_STOP_M) {
    return { held: null, restore: false, why: 'not-at-stop' }
  }
  const bikes = access.some((l: any) => l?.mode === 'BICYCLE')
  const metres = access.reduce((s, l: any) => s + (Number(l?.distance) || 0), 0)
  const seconds = access.reduce(
    (s, l: any) => s + (Number(l?.duration) || 0),
    0
  )
  const planned = metres > 0 && seconds > 0 ? metres / seconds : null
  const pace =
    (bikes && observedBikeMps != null && observedBikeMps > 0
      ? observedBikeMps
      : null) ??
    planned ??
    (bikes ? BIKE_TO_STOP_MPS : WALK_TO_STOP_MPS)
  const liveBoard = stash.liveBoardEpochMs
  const held = riderMakesRun({
    boardMs: liveBoard != null ? liveBoard : Number(boardLeg.startTime),
    nowMs,
    riderSecondsToStop: distanceM / pace,
    vehicle
  })
  if (held.makes === true) return { held, restore: true, why: 'in-time' }
  return {
    held,
    restore: false,
    why: held.makes === false ? 'misses-run' : 'unmeasured'
  }
}
