/**
 * Ask ltw for each result row's realtime boarding track ("voie"), once per
 * search. Why ltw and not OTP: util/leg-platform.ts. The answer is stored
 * on the search (`searches[searchId].boardPlatforms`), so re-renders,
 * later batches of the same search, and the detail views all read the same
 * map without asking again.
 */
import { createAction } from 'redux-actions'
import type { Itinerary } from '@opentripplanner/types'

import {
  type BoardPlatforms,
  ltwBoardUrl,
  type LtwDeparture,
  resolveBoardPlatforms
} from '../util/leg-platform'

/** How long one board request may take before its legs keep their static
 *  voie (the rider is waiting on a result, not on ltw). */
const BOARD_TIMEOUT_MS = 6000

export type BoardPlatformsStatus = 'done' | 'failed'

export interface BoardPlatformsEntry {
  byLeg: BoardPlatforms
  status: BoardPlatformsStatus
}

export const boardPlatformsReceived = createAction<
  BoardPlatformsEntry & { searchId: string }
>('BOARD_PLATFORMS')

/**
 * The ltw base URL from the config, or null when the deployment does not
 * carry one (the lookup then stays off entirely).
 */
export function ltwBaseUrl(state: any): string | null {
  const url = state?.otp?.config?.api?.liveTransitWorldUrl
  return typeof url === 'string' && url ? url.replace(/\/+$/, '') : null
}

async function fetchBoard(
  baseUrl: string,
  lookup: { stopId: string; windowSecs: number }
): Promise<LtwDeparture[] | null> {
  const timer = new Promise<null>((resolve) =>
    setTimeout(() => resolve(null), BOARD_TIMEOUT_MS)
  )
  try {
    const response = await Promise.race([
      fetch(ltwBoardUrl(baseUrl, lookup.stopId, lookup.windowSecs)),
      timer
    ])
    if (!response || !response.ok) return null
    const board = await response.json()
    return Array.isArray(board) ? board : null
  } catch (e) {
    return null
  }
}

/**
 * Resolve the rows' boarding voies, once per search. Nothing happens
 * while the search is still answering, when the config carries no ltw
 * URL, or for a search already resolved (its later batches keep the
 * first answer: the assignment moves with realtime anyway, and a
 * per-batch refetch would ask the same boards again).
 */
export function fetchBoardPlatforms(rows: Itinerary[]) {
  return async function (dispatch: any, getState: any): Promise<void> {
    const state = getState()
    const otp = state.otp
    const searchId: string | undefined = otp?.activeSearchId
    const search = searchId ? otp.searches?.[searchId] : null
    if (!searchId || !search || search.pending > 0) return
    if (search.boardPlatforms?.status) return
    const baseUrl = ltwBaseUrl(state)
    if (!baseUrl) return
    if (!(rows?.length > 0)) return
    const stillActive = () =>
      getState().otp?.activeSearchId === searchId &&
      !!getState().otp?.searches?.[searchId]
    const byLeg = await resolveBoardPlatforms(rows, (lookup) =>
      fetchBoard(baseUrl, lookup)
    )
    if (!stillActive()) return
    dispatch(
      boardPlatformsReceived({
        byLeg,
        searchId,
        // A board that answered nothing (empty map) is still a resolved
        // lookup: the legs may simply have no realtime assignment yet.
        status: 'done'
      })
    )
  }
}
