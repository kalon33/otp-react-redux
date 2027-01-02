import type { Leg } from '@opentripplanner/types'

import {
  getLegRouteId,
  getRouteDepartures,
  legBoardingDirection
} from './departure-anchor'
import { tripIdsMatch } from './trip-id'

/**
 * When the rider checked into the run they are ACTUALLY on, not the one the
 * itinerary planned. The check-in services resolve a leg by searching the
 * departures board around the leg's scheduled startTime — but in Go Mode the
 * rider may ride a later live run of the same route (rider report
 * 2027-01-02: the itinerary's scheduled bus left BUCAILLE at 07:06, the
 * rider boarded the live 11:40, and Träwelling recorded the 07:06 trip).
 *
 * The run in force is the one the riding fact names (tripId), else the one
 * the rider picked (departureOverrideTripId), else the rider's bare pick.
 * Each is matched against the boarding stop's departures — the same
 * stop-times the boarding card holds, keyed by stop id in the transit
 * index — and resolved to that run's own (live when published) departure.
 * Null when nothing identifies a run: the caller keeps the planned time.
 */
export function liveRunStartMs(args: {
  departureOverride?: number | null
  departureOverrideTripId?: string | null
  leg?: Leg | null
  ridingTripId?: string | null
  transitStops?: Record<string, any> | null
}): number | null {
  const leg = args.leg
  if (!leg) return null
  const stopId =
    (leg as any).from?.stop?.gtfsId ?? (leg as any).from?.stopId ?? null
  const stopData = stopId ? (args.transitStops ?? {})[stopId] : null
  const departures = getRouteDepartures(
    stopData,
    getLegRouteId(leg),
    legBoardingDirection(leg)
  )
  if (departures.length === 0) return null
  if (args.ridingTripId) {
    const run = departures.find((d) =>
      tripIdsMatch(d.tripId, args.ridingTripId)
    )
    if (run) return run.depMs
  }
  if (args.departureOverrideTripId) {
    const run = departures.find((d) =>
      tripIdsMatch(d.tripId, args.departureOverrideTripId)
    )
    if (run) return run.depMs
  }
  return args.departureOverride ?? null
}
