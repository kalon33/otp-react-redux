/**
 * The realtime boarding track ("voie") of a transit leg, asked to the
 * live-transit-world (ltw) server rather than to OTP.
 *
 * Why: in the Île-de-France GTFS the rail stop_times (RER, transilien)
 * stop at the parent-station level ("monomodalStopPlace"), so a planned
 * leg boards at a stop whose platformCode is null — OTP cannot name the
 * voie, and no static data can. The assignment exists only in the
 * realtime GTFS-RT (stop_time_properties.assigned_stop_id, filled from
 * SIRI-Lite ExpectedQuayRef), which OTP2 does not consume. The ltw server
 * ingests that feed, resolves the assigned quay against stops.txt's
 * platform_code, and states the result on each departure of its boards:
 * asking ltw's departures board for the leg's boarding stop yields the
 * voie of the leg's trip for departures close in time.
 *
 * Nothing is asked when the config carries no ltw URL, and a leg keeps
 * its static platformCode unless realtime names a quay.
 */
import type { Itinerary, Leg } from '@opentripplanner/types'

/** The per-search realtime voie map: `tripBase|stopId` → platform_code. */
export type BoardPlatforms = Record<string, string>

/** A row of ltw's departures board, as far as the voie lookup reads it. */
export interface LtwDeparture {
  platform_code?: string | null
  trip_id?: string
}

/** One board request: a boarding stop, the trips boarded there, and how far
 *  out the board must reach to cover them. */
export interface BoardLookup {
  stopId: string
  tripBases: string[]
  windowSecs: number
}

type TransitLegLike = Leg & {
  from?: { stop?: { gtfsId?: string; platformCode?: string } } | null
  transitLeg?: boolean
  tripId?: string
}

/**
 * OTP's ids carry the feed prefix ("1:IDFM:TN:SNCF:…"), and the itinerary
 * keys append the internal stop sequence ("…@29979976"). ltw and GTFS name
 * the trip without either ("IDFM:TN:SNCF:…").
 */
export function tripIdBase(tripId?: string): string {
  return stripFeedPrefix((tripId || '').split('@')[0])
}

/** Strip the GraphQL feed prefix ("1:IDFM:…" → "IDFM:…"). */
export function stripFeedPrefix(gtfsId?: string): string {
  const match = /^\d+:(.+)$/.exec(gtfsId || '')
  return match ? match[1] : gtfsId || ''
}

/** The lookup key of a transit leg's boarding: `tripBase|stopId`, or null. */
export function legPlatformKey(leg?: TransitLegLike): string | null {
  if (!leg?.transitLeg) return null
  const stopId = stripFeedPrefix(leg.from?.stop?.gtfsId)
  const base = tripIdBase(leg.tripId)
  return stopId && base ? `${base}|${stopId}` : null
}

/**
 * The voie to state for a leg: the realtime assignment when realtime
 * named one, else the GTFS platformCode the leg already carries. Mutating
 * the caller's copy when it wins (the itinerary body works on its own
 * clone) keeps every existing display site untouched.
 */
export function boardingPlatformOf(
  boardPlatforms: BoardPlatforms | null | undefined,
  leg?: TransitLegLike
): string | undefined {
  const key = legPlatformKey(leg)
  const realtime = key ? boardPlatforms?.[key] : null
  return realtime || leg?.from?.stop?.platformCode || undefined
}

/** The voie of a trip on one board, or undefined when the board has none. */
export function findDeparturePlatform(
  board: LtwDeparture[],
  tripBase: string
): string | undefined {
  const hit = board.find(
    (d) => d && tripIdBase(d.trip_id || '') === tripBase && d.platform_code
  )
  return hit?.platform_code || undefined
}

/** Lowest board window (s): the leg may be boarding right now. */
const MIN_WINDOW_SECS = 900
/** Highest board window (s): ltw's answer grows with it, and the realtime
 *  assignment only exists for trips near departure anyway. */
const MAX_WINDOW_SECS = 4 * 3600

/**
 * The board lookups for a result set: one per distinct boarding stop,
 * each covering every trip boarded there and reaching to the latest
 * boarding time. Legs already gone (> 2 min past their start) do not ask.
 */
export function collectBoardLookups(
  itineraries: Itinerary[],
  nowMs: number
): BoardLookup[] {
  const byStop = new Map<string, BoardLookup>()
  for (const itinerary of itineraries || []) {
    for (const leg of (itinerary?.legs || []) as TransitLegLike[]) {
      const key = legPlatformKey(leg)
      if (!key) continue
      const stopId = stripFeedPrefix(leg.from?.stop?.gtfsId)
      const startMs = Number(leg.startTime)
      if (!Number.isFinite(startMs)) continue
      if (startMs + 120000 < nowMs) continue
      const windowSecs = Math.min(
        MAX_WINDOW_SECS,
        Math.max(MIN_WINDOW_SECS, Math.ceil((startMs - nowMs) / 1000) + 120)
      )
      const existing = byStop.get(stopId)
      if (existing) {
        if (!existing.tripBases.includes(key.split('|')[0])) {
          existing.tripBases.push(key.split('|')[0])
        }
        existing.windowSecs = Math.max(existing.windowSecs, windowSecs)
      } else {
        byStop.set(stopId, {
          stopId,
          tripBases: [key.split('|')[0]],
          windowSecs
        })
      }
    }
  }
  return Array.from(byStop.values())
}

/**
 * Resolve the realtime voie of every transit leg of the result set. Each
 * boarding stop costs ONE board request; a board that fails or answers
 * nothing leaves its legs on their static platformCode. `fetchBoard`
 * returns the parsed board (null on any failure), so tests inject theirs.
 */
export async function resolveBoardPlatforms(
  itineraries: Itinerary[],
  fetchBoard: (lookup: BoardLookup) => Promise<LtwDeparture[] | null>
): Promise<BoardPlatforms> {
  const lookups = collectBoardLookups(itineraries, Date.now())
  const byLeg: BoardPlatforms = {}
  await Promise.all(
    lookups.map(async (lookup) => {
      let board: LtwDeparture[] | null = null
      try {
        board = await fetchBoard(lookup)
      } catch (e) {
        board = null
      }
      if (!board) return
      for (const base of lookup.tripBases) {
        const code = findDeparturePlatform(board, base)
        if (code) byLeg[`${base}|${lookup.stopId}`] = code
      }
    })
  )
  return byLeg
}

/**
 * Stamp the realtime voies onto a leg list the caller already owns (the
 * itinerary body renders a private clone). The PlaceName rows and the leg
 * subheaders then state them through the existing platformCode displays.
 */
export function applyRealtimePlatforms(
  legs: TransitLegLike[] | undefined | null,
  boardPlatforms: BoardPlatforms | null | undefined
): void {
  if (!boardPlatforms) return
  for (const leg of legs || []) {
    const key = legPlatformKey(leg)
    const voie = key ? boardPlatforms[key] : null
    if (!voie || !leg.from?.stop) continue
    leg.from.stop.platformCode = voie
  }
}

/** The departures-board URL of one boarding stop on the ltw server. */
export function ltwBoardUrl(
  baseUrl: string,
  stopId: string,
  windowSecs: number
): string {
  return `${baseUrl.replace(/\/+$/, '')}/api/stops/${encodeURIComponent(
    stopId
  )}/departures?window=${windowSecs}&limit=200`
}
