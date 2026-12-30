import { format, utcToZonedTime } from 'date-fns-tz'
import coreUtils from '@opentripplanner/core-utils'
import type { Itinerary } from '@opentripplanner/types'

import { getActiveSearch } from '../util/state'

import { fetchOnboardCandidatePlan, getBasePlanParts } from './apiV2'

/** How long the empty state waits for its leave-now answer. */
export const LEAVE_NOW_PLAN_TIMEOUT_MS = 15000

/**
 * The earliest arrival among a leave-now answer's itineraries, counting only
 * those that leave from now on (the minute in progress included). Null when
 * there is none.
 */
export function earliestArrivalLeavingNow(
  itineraries: Pick<Itinerary, 'endTime' | 'startTime'>[],
  nowMs: number
): number | null {
  const fromMinute = Math.floor(nowMs / 60000) * 60000
  const arrivals = (itineraries || [])
    .filter((itin) => Number(itin?.startTime) >= fromMinute)
    .map((itin) => Number(itin.endTime))
    .filter((endTime) => Number.isFinite(endTime))
  return arrivals.length ? Math.min(...arrivals) : null
}

/**
 * Arrive-by for today found only trips that have already left (backlog 79.1,
 * cycle 40 Q3 = A): ask, in the background, when the rider would get there if
 * they left now, so the empty state can say it.
 *
 * An ISOLATED plan (fetchOnboardCandidatePlan): same from / to, modes and
 * preferences as the search on screen, leaving now. It does not touch the
 * active search, the form or the URL — the rider's one tap on "Leave now" does
 * that. Resolves to the earliest arrival (epoch ms) or null; never rejects.
 */
export function fetchLeaveNowArrival() {
  return async function (dispatch: any, getState: any): Promise<number | null> {
    const state = getState()
    const query =
      (getActiveSearch(state) as any)?.query || state.otp.currentQuery
    if (!query?.from || !query?.to) return null
    const { homeTimezone } = state.otp.config
    const { modes, modeSettings, noTransfers, numItineraries, viaStop } =
      getBasePlanParts(state)
    const nowMs = Date.now()
    const zoned = utcToZonedTime(nowMs, homeTimezone)
    const combo = {
      arriveBy: false,
      date: format(zoned, coreUtils.time.OTP_API_DATE_FORMAT),
      from: query.from,
      // The rider's stops on the way, with their stays (43.1, 58.3).
      intermediatePlaces: query.intermediatePlaces,
      modes,
      modeSettings,
      noTransfers,
      numItineraries,
      routingPreferences:
        query.routingPreferences ?? state.otp.currentQuery?.routingPreferences,
      stopStays: query.stopStays,
      time: format(zoned, 'HH:mm:ss'),
      to: query.to,
      viaStop
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const result = await Promise.race([
      Promise.resolve(dispatch(fetchOnboardCandidatePlan(combo))).catch(
        () => null
      ),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), LEAVE_NOW_PLAN_TIMEOUT_MS)
      })
    ])
    clearTimeout(timer)
    if (!result || result.error) return null
    return earliestArrivalLeavingNow(result.itineraries || [], nowMs)
  }
}
