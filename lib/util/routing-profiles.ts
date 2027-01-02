/**
 * Routing-preference "levers" and pre-built profiles.
 *
 * These map to OTP2 `plan(...)` arguments. The 5 named levers
 * (bike/walk reluctance + speeds, wheelchair) are already declared in the
 * default planQuery; the rest (waitReluctance, transferPenalty, minTransferTime,
 * walkBoardCost, bikeSpeed) require the extended planQuery to actually take
 * effect — until then OTP ignores them as undeclared variables.
 *
 * Values are always clamped to a sane range before reaching OTP so that a
 * profile, a manual override, or a Claude-generated suggestion can never send a
 * nonsensical value to the routing engine.
 */

import { queryStops, queryStopStays, viaVisitLocations } from './multi-stop'

export interface RoutingPreferences {
  bikeReluctance?: number
  // m/s
  bikeSpeed?: number
  // seconds
  minTransferTime?: number
  // seconds-equivalent cost added per transfer
  transferPenalty?: number
  waitReluctance?: number
  // seconds-equivalent cost of boarding
  walkBoardCost?: number
  walkReluctance?: number
  // m/s
  walkSpeed?: number
}

export type LeverKey = keyof RoutingPreferences

/** Allowed [min, max] for each lever. Values outside are clamped, not rejected. */
export const LEVER_RANGES: Record<LeverKey, readonly [number, number]> = {
  bikeReluctance: [0.1, 10],
  bikeSpeed: [2, 8],
  minTransferTime: [0, 1200],
  transferPenalty: [0, 1800],
  waitReluctance: [0.1, 10],
  walkBoardCost: [0, 1800],
  walkReluctance: [0.1, 25],
  walkSpeed: [0.5, 3]
}

/**
 * What the routing server does today. Recorded here so the rider-facing help
 * text cannot drift away from the engine: all three are `routingDefaults` in
 * otp-minneapolis `{config,data}/router-config.json` —
 * `bicycle.reluctance`, `bicycle.speed` (m/s) and
 * `accessEgress.maxDurationForMode.BIKE`.
 *
 * Only the first of the three is a lever. OTP's `plan` field exposes
 * bikeBoardCost / bikeReluctance / bikeSpeed / bikeSwitchCost / bikeSwitchTime /
 * bikeWalkingReluctance and nothing that caps access duration or distance, so
 * the 120-minute ceiling is server-wide and a rider control can only *show* it.
 * bikeReluctance is a soft cost multiplier — at the shipped 0.5 a 14-mile bike
 * to a trunk route is nearly free, which is the whole complaint; raising it
 * makes long bike legs expensive, never forbidden.
 */
export const SERVER_BIKE_RELUCTANCE = 0.5

/**
 * Backlog 55.1 — the bike reluctance of the one extra "less biking" bike +
 * transit plan a rider's search asks (rider, 2026-10-16, cycle 23 Q1 A). At
 * the server's 0.5 OTP prices 8 km of biking below a 13-minute wait, so a
 * low-bike chain that arrives a few minutes later is dropped as dominated
 * inside the router. Measured serial on production OTP 2026-10-16, the
 * 2026-10-15 21:16 O/D (44.92008,-93.21954 -> 44.816546,-93.30986), bike +
 * transit, 40 itineraries, cap 2000: Blue Line -> 539 (21:21 -> 22:17, 1.5 km
 * of bike) is absent at 0.5 and 0.8, present at 0.9, 1.0 and 2.0. 1.0 is the
 * lowest round value past that edge; warm answers took 1.6-2.4 s at every
 * reluctance.
 */
export const LOW_BIKE_RELUCTANCE = 1
export const SERVER_BIKE_SPEED_MPS = 5
export const BIKE_ACCESS_CEILING_MINUTES = 120

/**
 * OTP2's own default walking speed. Unlike the three above this is NOT in
 * otp-minneapolis `router-config.json` — `routingDefaults` there sets
 * `bicycle.speed` and nothing for walking (verified 2026-09-04), so the engine
 * falls back to its built-in 1.33 m/s (~3.0 mph). Recorded so the Settings
 * screen's walk slider can show the rider where "unset" actually sits instead
 * of parking the handle at an arbitrary end of LEVER_RANGES.walkSpeed.
 */
export const SERVER_WALK_SPEED_MPS = 1.33

/**
 * Ends and granularity of the panel's bike control. The slider reads as
 * *willingness* (right = bike more) because that is the rider's question, while
 * the lever underneath is *reluctance* (higher = bike less). Mirroring the two
 * around the same interval keeps every reachable value inside
 * LEVER_RANGES.bikeReluctance and makes the mapping its own inverse — the same
 * trick trip-form's SLIDER `inverseKey` uses for mode settings.
 *
 * The right-hand end is SERVER_BIKE_RELUCTANCE, so a rider who never touches
 * the slider gets exactly today's behaviour.
 */
export const BIKE_WILLINGNESS_RANGE: readonly [number, number] = [
  SERVER_BIKE_RELUCTANCE,
  8
]
export const BIKE_WILLINGNESS_STEP = 0.5

const METERS_PER_MILE = 1609.344
const MPS_TO_MPH = 2.23693629

function mirrorBikeLever(value: number): number {
  const [low, high] = BIKE_WILLINGNESS_RANGE
  return Math.min(high, Math.max(low, low + high - value))
}

/** Slider position -> the bikeReluctance lever actually sent to OTP. */
export function bikeWillingnessToReluctance(willingness: number): number {
  return mirrorBikeLever(willingness)
}

/**
 * The bikeReluctance lever -> slider position. An unset lever means "whatever
 * the server does", which is the right-hand end.
 */
export function bikeReluctanceToWillingness(reluctance?: number): number {
  if (typeof reluctance !== 'number' || Number.isNaN(reluctance)) {
    return BIKE_WILLINGNESS_RANGE[1]
  }
  return mirrorBikeLever(reluctance)
}

/** The rider's bike speed in m/s, falling back to the server's. */
export function effectiveBikeSpeedMps(bikeSpeedMps?: number): number {
  const [min, max] = LEVER_RANGES.bikeSpeed
  if (typeof bikeSpeedMps !== 'number' || Number.isNaN(bikeSpeedMps)) {
    return SERVER_BIKE_SPEED_MPS
  }
  return Math.min(max, Math.max(min, bikeSpeedMps))
}

/** Same speed in mph, for a label a rider can read. */
export function bikeSpeedMph(bikeSpeedMps?: number): number {
  return effectiveBikeSpeedMps(bikeSpeedMps) * MPS_TO_MPH
}

/** The rider's walking speed in m/s, falling back to the engine's. */
export function effectiveWalkSpeedMps(walkSpeedMps?: number): number {
  const [min, max] = LEVER_RANGES.walkSpeed
  if (typeof walkSpeedMps !== 'number' || Number.isNaN(walkSpeedMps)) {
    return SERVER_WALK_SPEED_MPS
  }
  return Math.min(max, Math.max(min, walkSpeedMps))
}

/** Any m/s figure in mph, for a label a rider can read. */
export function speedMph(mps: number): number {
  return mps * MPS_TO_MPH
}

/**
 * How many miles of biking the server's duration ceiling allows at a given
 * speed. The ceiling is a *duration*, so this number drifts with the bikeSpeed
 * lever — 8.9 mi at that lever's 2 m/s floor against 35.8 mi at its 8 m/s
 * ceiling, a 4x swing — which is exactly why the panel recomputes it from the
 * live lever instead of printing a fixed mileage next to the slider.
 */
export function bikeCeilingMiles(bikeSpeedMps?: number): number {
  return (
    (effectiveBikeSpeedMps(bikeSpeedMps) * BIKE_ACCESS_CEILING_MINUTES * 60) /
    METERS_PER_MILE
  )
}

/**
 * Steps offered by the panel's "how many options" control. The config default
 * (`modes.numItineraries`, 40 on this deployment) is added at render time if it
 * is not one of these, so the control can always show what is in effect.
 */
export const ITINERARY_COUNT_OPTIONS = [10, 20, 40]

export interface RoutingProfile {
  description: string
  id: string
  label: string
  prefs: RoutingPreferences
}

export const DEFAULT_PROFILE_ID = 'fastest'

/**
 * Pre-built profiles. Edit/extend these freely — switching or tuning a profile
 * is a runtime action (it sets currentQuery.routingPreferences), so changing
 * values here is the only part that needs a rebuild.
 */
export const ROUTING_PROFILES: RoutingProfile[] = [
  {
    description: 'Balanced — uses the routing engine defaults.',
    id: 'fastest',
    label: 'Fastest',
    prefs: {}
  },
  {
    description: 'Favors itineraries with the least walking.',
    id: 'minimize-walking',
    label: 'Less Walking',
    prefs: { walkReluctance: 8 }
  },
  {
    description:
      'Prefers staying on one vehicle over transferring or waiting at stops.',
    id: 'stay-seated',
    label: 'Fewer Transfers',
    prefs: { transferPenalty: 600, waitReluctance: 4 }
  },
  {
    description: 'Leans on biking; favors bike + transit combinations.',
    id: 'bike-forward',
    label: 'Bike Forward',
    prefs: { bikeReluctance: 0.6, bikeSpeed: 5.5 }
  },
  {
    description: 'Avoids biking in favor of walking and transit.',
    id: 'avoid-biking',
    label: 'Avoid Biking',
    prefs: { bikeReluctance: 8 }
  },
  {
    // "Avoid biking" was the only thing close to this, and it is the wrong
    // instrument: it prices every bike minute high, so it also throws away the
    // access bike that got the rider to transit in the first place. What the
    // rider actually objects to is being put back on the bike BETWEEN
    // vehicles — the 2.3-mile Lake St hop between the 465 and the 94 that OTP
    // inserts because at the default bikeReluctance of 2 a minute of riding
    // costs about a minute of standing at a stop, so filling dead time with
    // miles is free in its arithmetic. Hence the pairing: bikeReluctance high
    // enough that riding is no longer free filler, waitReluctance BELOW 1 so
    // sitting still is the cheap way to spend that time, and a transfer
    // penalty so a vehicle change has to earn itself. Measured on
    // Bloomington -> Oakdale at 13:00: 8.0 bike miles -> 4.4, same 15:03
    // arrival, and the useful 1.4-mile access bike survives.
    description:
      'Bikes to the first stop and from the last, but stays aboard rather ' +
      'than hopping off to ride between vehicles.',
    id: 'stay-aboard',
    label: 'Stay on board',
    prefs: { bikeReluctance: 5, transferPenalty: 600, waitReluctance: 0.6 }
  },
  {
    description:
      'Builds in extra transfer buffer for more reliable connections.',
    id: 'reliable-transfers',
    label: 'Reliable Transfers',
    prefs: { minTransferTime: 300, transferPenalty: 180 }
  },
  {
    // The seventh profile from the original plan, and the only one never built.
    // Not "minimize walking" with a different name: that profile shortens the
    // walk and leaves everything else alone, which still hands someone a
    // four-minute transfer and a brisk pace. This one says the whole trip is
    // slower and every joint in it needs slack — a short walk taken slowly, a
    // transfer with room to make it, and a strong preference for staying put
    // over changing vehicles at all. Every value sits inside LEVER_RANGES.
    description:
      'Short, unhurried walks, generous transfer time, and as few vehicle ' +
      'changes as possible.',
    id: 'accessible',
    label: 'Accessible',
    prefs: {
      minTransferTime: 600,
      transferPenalty: 900,
      walkReluctance: 12,
      walkSpeed: 0.9
    }
  }
]

export function getRoutingProfile(id: string): RoutingProfile | undefined {
  return ROUTING_PROFILES.find((profile) => profile.id === id)
}

/** Return only the defined, numeric levers, each clamped to its allowed range. */
export function clampPreferences(
  prefs?: RoutingPreferences
): RoutingPreferences {
  if (!prefs) return {}
  const out: RoutingPreferences = {}
  const keys = Object.keys(prefs) as LeverKey[]
  keys.forEach((key) => {
    const value = prefs[key]
    if (typeof value !== 'number' || Number.isNaN(value)) return
    const [min, max] = LEVER_RANGES[key]
    out[key] = Math.min(max, Math.max(min, value))
  })
  return out
}

/**
 * OTP's `searchWindow` — how far past the requested departure time Raptor is
 * allowed to look for a departure. It is NOT a routing preference (it does not
 * price anything), so it lives beside the levers rather than inside
 * RoutingPreferences: `clampPreferences` must never see it.
 *
 * Sending nothing lets OTP auto-size the window, which on the rider's 07:23
 * Bloomington -> 3322 Columbus Ave commute is 3000 s — about five Orange Line
 * departures, and nothing else. Measured against the live server on 2026-09-02
 * (TRANSIT+BICYCLE, numItineraries 40, after `itineraryFilters.debug` went off
 * so every returned itinerary is one OTP actually kept):
 *
 *   auto   ->  6 itineraries, 2 distinct route chains
 *   3600   ->  7 itineraries, 2 chains
 *   7200   -> 12 itineraries, 3 chains
 *   14400  -> 20 itineraries, 4 chains
 *
 * 7200 s roughly doubles the usable list for one extra hour of window, which is
 * why it is the default. Note what it does NOT do: the 465 (22 min against the
 * Orange Line's 28-30) does not appear at 07:23 at ANY window below 14400,
 * because its first northbound trip from that origin is 10:15 — at 09:45 it
 * comes back on the auto window with no help from us. The window buys
 * departures and alternates, not that specific route.
 *
 * The GraphQL type is `Long`, not `Int`: declaring `$searchWindow: Int` is
 * rejected by OTP with `VariableTypeMismatch`.
 */
export const SEARCH_WINDOW_RANGE: readonly [number, number] = [600, 21600]

/** Default window for a rider-initiated plan (seconds). */
export const DEFAULT_SEARCH_WINDOW_SECONDS = 7200

/**
 * Window for Go Mode's background plans (auto-reroute snapshots, the onboard
 * alight optimizer). Deliberately half the planner's: those queries ask "how do
 * I finish this trip now", so a departure two hours out answers a question
 * nobody asked, and each extra departure is response bytes over a cell link on
 * a moving bus — the onboard optimizer fires FIVE of these at once. Measured
 * 2026-09-02 on the 2026-08-31 ride's own onboard queries (98th St -> Home at
 * 17:35, 46th St -> Home at 17:22): auto gave 6 itineraries, 3600 gives 7-8,
 * 7200 gives 13-17. One more departure per candidate stop, not three times the
 * payload — and unlike the auto window it is bounded (the 08-31 run's auto
 * window returned 32).
 */
export const GO_MODE_SEARCH_WINDOW_SECONDS = 3600

/**
 * OTP's `accessEgress.maxStopCount` — how many stops the access/egress street
 * search may collect (per street mode) before the transit search runs. It is
 * the other half of the bike-access budget beside the 120-minute ceiling, and
 * like searchWindow it prices nothing, so it lives here and not in
 * RoutingPreferences.
 *
 * It is a server `routingDefaults` value, and production runs it at 2000 for
 * the 2-vCPU box's sake (otp-minneapolis `deployment/.env`); the desktop runs
 * 20000. Backlog 14.1, measured 2026-09-12 on Lake Elmo Park Reserve ->
 * Hiawatha Church at 08:35, TRANSIT+BICYCLE, searchWindow 7200, best of two
 * runs on 2-CPU containers over the same graph:
 *
 *   2000  ->  2 itineraries (1 transit)   2.2 s
 *   5000  ->  2 (1)                       3.1 s
 *   10000 ->  8 (7 transit, 5 chains)     5.7 s
 *   20000 ->  8 (7, 5)                    6.0 s
 *
 * The rider saw the 2000 row as "one route". So the planner sends its own cap
 * per request (the OTP fork's `plan(maxStopCount:)`, added the same day —
 * OTP's stock schema has no such argument, and a server without it rejects the
 * whole query, which is why the fork must be deployed before this ships).
 * Go Mode's background plans send nothing and take the server value: they run
 * from a rider already on or near transit, and five of them fire at once.
 */
export const STOP_CAP_RANGE: readonly [number, number] = [2000, 20000]

/** What a rider-initiated plan asks for unless the rider or config says otherwise. */
export const DEFAULT_MAX_STOP_COUNT = 10000

/**
 * Backlog 38.3: the cap bike + transit is asked at FIRST, so its answer lands
 * in ~2 s; a second pass at the rider's own cap follows and is merged in
 * (`routingQuery`, actions/apiV2.js). 2000 is the server's own default and the
 * shape 14.2's widen and Go Mode's background plans already use, so it adds no
 * new transfer-cache shape. Measured 2026-10-12 on the Linode, the app's own
 * query, six of the rider's trips: 1.5-3.4 s at 2000 against 7.0-11.4 s at
 * 10000 on the city trips, same best arrival at every cap; 5000 was 5.3-12.9 s
 * and built a fresh transfer cache each time, so it was ruled out.
 */
export const FIRST_PASS_STOP_CAP = 2000

/** Steps offered by the panel's "how far to look for a stop" control. */
export const STOP_CAP_OPTIONS = [2000, 10000, 20000]

/** Clamp a stop cap to the allowed range; non-numbers fall back to `fallback`. */
export function clampStopCap(
  value?: number | null,
  fallback: number = DEFAULT_MAX_STOP_COUNT
): number {
  const [min, max] = STOP_CAP_RANGE
  if (typeof value !== 'number' || Number.isNaN(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

/**
 * The cap in effect for a rider-initiated plan: the rider's choice, else the
 * config's (`itinerary.maxStopCount`), else the default — each clamped.
 */
export function effectiveStopCap(
  requested?: number | null,
  configured?: number | null
): number {
  return clampStopCap(requested, clampStopCap(configured))
}

/**
 * The `maxStopCount` plan() variable for a query, or nothing at all for a
 * background plan so OTP keeps its server default there. `enableMaxStopCount`
 * is false on a standard OTP instance (maxStopCount is a fork-only plan()
 * argument; sending it to standard OTP rejects the whole query), so nothing
 * is sent unless the fork is explicitly opted in via config.
 */
export function stopCapVariables(
  requested?: number | null,
  configured?: number | null,
  background = false,
  enableMaxStopCount = false
): { maxStopCount?: number } {
  if (background || !enableMaxStopCount) return {}
  return { maxStopCount: effectiveStopCap(requested, configured) }
}

/**
 * Which label names a cap. The three steps read as speed-vs-reach because that
 * is the trade the rider is making; an off-step value from config or an older
 * build lands on the nearest neighbour rather than on a number.
 */
export function stopCapMessageId(cap: number): string {
  if (cap <= STOP_CAP_OPTIONS[0]) {
    return 'components.BatchSearchScreen.stopCapQuick'
  }
  if (cap >= STOP_CAP_OPTIONS[STOP_CAP_OPTIONS.length - 1]) {
    return 'components.BatchSearchScreen.stopCapThorough'
  }
  return 'components.BatchSearchScreen.stopCapStandard'
}

/** Clamp a searchWindow to the allowed range; non-numbers fall back to `fallback`. */
export function clampSearchWindow(
  seconds?: number | null,
  fallback: number = DEFAULT_SEARCH_WINDOW_SECONDS
): number {
  const [min, max] = SEARCH_WINDOW_RANGE
  const value =
    typeof seconds === 'number' && !Number.isNaN(seconds) ? seconds : fallback
  return Math.round(Math.min(max, Math.max(min, value)))
}

/**
 * Plain-English summary of an active lever, with the raw value(s) kept around
 * for a hover tooltip. Used by the search-form indicator so a rider can see
 * what their description actually changed.
 */
export interface PreferenceSummary {
  // raw lever(s) behind this phrase, e.g. "bikeReluctance 8"
  detail: string
  // human phrase, e.g. "avoiding biking"
  phrase: string
}

/**
 * Per-lever phrasing. `baseline` is the engine's neutral value: above it we use
 * `higher`, below it `lower`. A lever sitting at its baseline is treated as "no
 * change" and omitted. Two levers may share a phrase (e.g. transferPenalty and
 * walkBoardCost both read as "fewer transfers"); summarizePreferences folds
 * their raw details together so the rider sees one chip.
 */
const PREFERENCE_PHRASES: Record<
  LeverKey,
  { baseline: number; higher: string; lower: string }
> = {
  bikeReluctance: {
    baseline: 2,
    higher: 'components.ActiveRoutingPreferences.avoidingBiking',
    lower: 'components.ActiveRoutingPreferences.moreBiking'
  },
  // Speed levers are shown as their own value chips ("Bike 17.9 mph", 69.1),
  // not phrases, so summarizePreferences skips them; the baseline is the
  // server's own so "equals the default" means the same thing everywhere.
  bikeSpeed: {
    baseline: SERVER_BIKE_SPEED_MPS,
    higher: 'components.ActiveRoutingPreferences.fasterBiking',
    lower: 'components.ActiveRoutingPreferences.slowerBiking'
  },
  minTransferTime: {
    baseline: 0,
    higher: 'components.ActiveRoutingPreferences.longerTransferBuffer',
    lower: 'components.ActiveRoutingPreferences.shorterTransferBuffer'
  },
  transferPenalty: {
    baseline: 0,
    higher: 'components.ActiveRoutingPreferences.fewerTransfers',
    lower: 'components.ActiveRoutingPreferences.moreTransfers'
  },
  waitReluctance: {
    baseline: 1,
    higher: 'components.ActiveRoutingPreferences.lessWaiting',
    lower: 'components.ActiveRoutingPreferences.okayWaiting'
  },
  walkBoardCost: {
    baseline: 0,
    higher: 'components.ActiveRoutingPreferences.fewerTransfers',
    lower: 'components.ActiveRoutingPreferences.moreTransfers'
  },
  walkReluctance: {
    baseline: 2,
    higher: 'components.ActiveRoutingPreferences.lessWalking',
    lower: 'components.ActiveRoutingPreferences.moreWalking'
  },
  walkSpeed: {
    baseline: SERVER_WALK_SPEED_MPS,
    higher: 'components.ActiveRoutingPreferences.briskerWalking',
    lower: 'components.ActiveRoutingPreferences.gentlerWalking'
  }
}

/**
 * Turn a set of levers into de-duplicated plain-English chips, each carrying
 * the raw lever value(s) for a tooltip. Returns [] when nothing is customized.
 */
export function summarizePreferences(
  prefs?: RoutingPreferences
): PreferenceSummary[] {
  const clamped = clampPreferences(prefs)
  const out: PreferenceSummary[] = []
  ;(Object.keys(clamped) as LeverKey[]).forEach((key) => {
    if (key === 'bikeSpeed' || key === 'walkSpeed') return
    const value = clamped[key] as number
    const { baseline, higher, lower } = PREFERENCE_PHRASES[key]
    // Skip levers sitting at their neutral baseline — no meaningful change.
    if (Math.abs(value - baseline) < 1e-6) return
    const phrase = value > baseline ? higher : lower
    const detail = `${key} ${value}`
    const existing = out.find((item) => item.phrase === phrase)
    if (existing) {
      existing.detail += `, ${detail}`
    } else {
      out.push({ detail, phrase })
    }
  })
  return out
}

/**
 * A stop the trip must pass through (rider ask 4.9, "specific stop").
 *
 * Stored on the query as the rider picked it — an id plus the name to show —
 * and turned into OTP's `via` argument at query time by
 * planConstraintVariables.
 */
export interface ViaStop {
  /**
   * Every OTP stop id sharing this name, feed-prefixed: the two platforms of
   * "Lake & Chicago Station" are 1:16871 and 1:56796, one per direction. OTP's
   * `stopLocationIds` is satisfied by visiting ONE of the ids listed, so
   * carrying all of them is what makes "must pass through Lake & Chicago" mean
   * the place rather than one bay of it — pinning a single platform would
   * quietly forbid the other direction.
   */
  ids: string[]
  /** What the rider sees: "Lake & Chicago Station". */
  name: string
}

/**
 * "No transfers" as OTP counts them.
 *
 * `plan(maxTransfers:)` is documented on the live schema as "Maximum number of
 * transfers. Default value: 2", and a transfer is a boarding after the first —
 * so 0 means exactly one vehicle. Measured against the live graph 2026-09-02
 * (Bloomington 44.8408,-93.2983 -> Oakdale 45.0000,-92.9600, 12:00,
 * TRANSIT+WALK, numItineraries 8): unset returned 8 itineraries, every one of
 * them 3-5 vehicles; `maxTransfers: 0` returned 0. That empty answer is the
 * honest one for that pair, and it is why this is offered as a toggle the rider
 * turns on deliberately rather than a lever with a slider — and why the
 * bike/direct itineraries the mode fan-out returns alongside still fill the
 * list for a rider who has BICYCLE enabled.
 */
export const NO_TRANSFERS_MAX_TRANSFERS = 0

/** The hard constraints the panel can put on a search, as they sit on the query. */
export interface PlanConstraints {
  /** The rider's stops (backlog 43.1) — see util/multi-stop.ts. */
  intermediatePlaces?: unknown[]
  noTransfers?: boolean
  /** Minutes at each of those stops (backlog 58.3). */
  stopStays?: unknown[]
  viaStop?: ViaStop | null
}

/**
 * Turn the rider's hard constraints into OTP `plan()` variables.
 *
 * Kept apart from clampPreferences because neither one *prices* anything: they
 * forbid, the way searchWindow bounds. Returns only the keys that are actually
 * in effect, so an untouched search sends neither and OTP uses its own defaults
 * (maxTransfers 2, no via).
 *
 * `via` is verified against the live server: `plan(via: [{passThrough:
 * {stopLocationIds: ["1:56796"]}}])` on Bloomington -> downtown 2026-09-02
 * returned three itineraries that all route through Lake & Chicago, against a
 * baseline (same query, no via) whose three itineraries used none of them.
 */
export function planConstraintVariables(
  query?: PlanConstraints
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (query?.noTransfers) out.maxTransfers = NO_TRANSFERS_MAX_TRANSFERS
  // The rider's stops first, in the order they visit them (backlog 43.1):
  // OTP's via list is ordered, and a pass-through stop is a constraint on the
  // ride, not a place the rider is going.
  // Each with the rider's minimum stay there (backlog 58.3).
  //
  // The wire shape is the server's PlanViaLocationInput, introspected on
  // the production instance 2027-01-02: {passThrough, visit} — nothing else.
  // The visit bodies (coordinate/label/minimumWaitTime) ride inside `visit`;
  // a pass-through stop rides inside `passThrough`. Sending the visit body
  // bare was a routing error ("'coordinate' is not defined for input object
  // type 'PlanViaLocationInput'"), reported 2027-01-02.
  const via: unknown[] = viaVisitLocations(
    queryStops(query),
    queryStopStays(query)
  )
  const stopIds = query?.viaStop?.ids?.filter(Boolean)
  if (stopIds?.length) {
    via.push({ passThrough: { stopLocationIds: stopIds } })
  }
  if (via.length) out.via = via
  return out
}

/**
 * Bookkeeping keys we stash in currentQuery (so they round-trip through the
 * query pipeline) but must NOT send to OTP as GraphQL variables.
 */
export const NON_OTP_QUERY_KEYS = [
  'activeProfileId',
  // plan()-era route bias/trip filters: planConnection has no `preferred`,
  // `unpreferred` or `banned` inputs (a route ban travels as bannedRoutes,
  // which query-gen turns into a transitFilter exclude). The sticky-route
  // preference is applied client-side when the itineraries come back.
  'banned',
  'preferred',
  'unpreferred',
  // Re-anchors Go Mode's scoped access re-plan onto an arrive-by deadline
  // (util/go-mode/arrive-on-time.ts). It picks the time a query is asked at;
  // it is not itself an argument OTP takes.
  'arriveOnTimeAccess',
  // Shapes the mode fan-out in routingQuery, not a plan() argument.
  'hideWalkTransitOptions',
  // The rider's stops become `via` visits in planConstraintVariables; the raw
  // array is otp-ui's URL shape, not a plan() argument (backlog 43.1).
  'intermediatePlaces',
  // Both become real plan() arguments via planConstraintVariables, but not
  // under these names — the raw keys would be undeclared variables.
  'noTransfers',
  'routeLock',
  'routingPreferences',
  // The round-trip question is asked of the RESULTS (a second, isolated plan
  // for the way back — actions/round-trip.ts), never of the outbound query.
  'roundTrip',
  'stayMinutes',
  // The stay at each of the rider's stops: it rides in `via` as each visit's
  // minimumWaitTime, never under this name (backlog 58.3).
  'stopStays',
  'viaStop'
]

/**
 * Merge clamped routing preferences onto already-generated GraphQL variables.
 * Called after generateOtp2Query so it can override the 5 levers that helper
 * re-derives from mode settings, and add the new levers. Also strips the
 * bookkeeping keys so OTP only ever sees real routing arguments.
 */
export function applyRoutingPreferences(
  variables: Record<string, unknown>,
  prefs?: RoutingPreferences
): Record<string, unknown> {
  const cleaned: Record<string, unknown> = { ...variables }
  NON_OTP_QUERY_KEYS.forEach((key) => delete cleaned[key])
  return { ...cleaned, ...clampPreferences(prefs) }
}

// Variable declarations for the levers the default core-utils planConnection
// query does not already declare, plus the `preferences` wiring that sends
// them. Anchored on the minified fragments graphql-tag's `print()` always
// emits for the default planConnection query. Verified against OTP's
// planConnection schema: bicycle.speed is Speed, waitReluctance is
// Reluctance, transfer cost is Cost, transfer slack is Duration, walk
// boardCost is Cost, maximumTransfers is Int, searchWindow is Duration.
//
// `maxStopCount` is the OTP *fork's* access/egress cap (backlog 14.1) and is
// NOT part of the standard planConnection schema: declaring it on a standard
// OTP instance rejects the whole query, so it is injected only when the fork
// is in use (the `enableMaxStopCount` config flag). searchWindow and via ARE
// standard planConnection arguments and are always safe to declare.
const FORK_MAX_STOP_COUNT_DECL = '  $maxStopCount: Int\n'
const FORK_MAX_STOP_COUNT_ARG = '    maxStopCount: $maxStopCount\n'
const EXTRA_VAR_DECLS =
  '$walkSpeed: Speed\n' +
  '  $searchWindow: Duration\n' +
  '  $bikeSpeed: Speed\n' +
  '  $waitReluctance: Reluctance\n' +
  '  $transferPenalty: Cost\n' +
  '  $minTransferTime: Duration\n' +
  '  $maxTransfers: Int\n' +
  '  $walkBoardCost: Cost'
const WALK_ANCHOR =
  'walk: {speed: $walkSpeed, reluctance: $walkReluctance}'
const BICYCLE_ANCHOR = 'bicycle: {reluctance: $bikeReluctance}'
const TRANSIT_ANCHOR = 'transit: {filters: $transitFilter'

/**
 * The default core-utils planConnection query declares only walk/bike/car
 * reluctance, walkSpeed, wheelchair and via. Inject the remaining levers'
 * variable declarations and their `preferences` wiring so OTP actually
 * receives them, anchoring on the fragments the printed query always
 * contains. If those anchors are missing (unexpected query shape) the query
 * is returned unchanged, and unset levers are simply passed as null (OTP
 * falls back to its defaults).
 */
export function extendPlanQueryWithLevers(
  query: string,
  { enableMaxStopCount = false }: { enableMaxStopCount?: boolean } = {}
): string {
  if (
    !query.includes('$walkSpeed: Speed') ||
    !query.includes(WALK_ANCHOR) ||
    !query.includes(BICYCLE_ANCHOR) ||
    !query.includes(TRANSIT_ANCHOR)
  ) {
    return query
  }
  const varDecls = enableMaxStopCount
    ? EXTRA_VAR_DECLS.replace(
        '$walkSpeed: Speed\n',
        `$walkSpeed: Speed\n${FORK_MAX_STOP_COUNT_DECL}`
      )
    : EXTRA_VAR_DECLS
  let out = query
    .replace('$walkSpeed: Speed', () => varDecls)
    .replace(
      WALK_ANCHOR,
      () =>
        'walk: {speed: $walkSpeed, reluctance: $walkReluctance, boardCost: $walkBoardCost}'
    )
    .replace(
      BICYCLE_ANCHOR,
      () => 'bicycle: {reluctance: $bikeReluctance, speed: $bikeSpeed}'
    )
    .replace(
      TRANSIT_ANCHOR,
      () =>
        'transit: {board: {waitReluctance: $waitReluctance}, transfer: {cost: $transferPenalty, slack: $minTransferTime, maximumTransfers: $maxTransfers}, filters: $transitFilter'
    )
  // searchWindow is a standard planConnection argument the default query does
  // not wire; attach it (and the fork's maxStopCount when opted in) after the
  // via argument the default query declares.
  const extraArgs = enableMaxStopCount
    ? `    searchWindow: $searchWindow\n${FORK_MAX_STOP_COUNT_ARG}`
    : '    searchWindow: $searchWindow\n'
  out = out.replace('    via: $via\n', `    via: $via\n${extraArgs}`)
  return out
}

/** Path of the login-gated preferences endpoint (same origin, proxied by nginx). */
export const PREFERENCES_API_PATH = '/api/preferences'

/** What the preferences endpoint can tell us about a rider's request. */
export interface PreferencesAnswer {
  preferences: RoutingPreferences
  /**
   * The transit routes the rider asked to ride and nothing else, in their own
   * words and in the order they said them ("18", "Orange Line"). Not ids — the
   * caller resolves them against the OTP route index. Empty when they named no
   * route. A sidecar from before cycle 27 sends only a single `routeQuery`;
   * that arrives here as a list of one.
   */
  routeQueries: string[]
  /**
   * The first of `routeQueries`, kept for callers that only ever held one
   * route. Absent when they named no route.
   */
  routeQuery?: string
}

// Mirrors ROUTE_QUERY_RE in transitnav/preferences_api.py: a plain route name,
// nothing that could be markup or an injected id.
const ROUTE_QUERY_RE = /^[A-Za-z0-9][A-Za-z0-9 .-]*$/
const MAX_ROUTE_QUERY_CHARS = 40
// Mirrors MAX_ROUTE_QUERIES in transitnav/preferences_api.py.
export const MAX_ROUTE_QUERIES = 6

/** Keep a route name only if it still looks like one on this side too. */
function cleanRouteQuery(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_ROUTE_QUERY_CHARS) return undefined
  return ROUTE_QUERY_RE.test(trimmed) ? trimmed : undefined
}

/**
 * The route names in an answer: the `routeQueries` list when the sidecar sends
 * one, else its lone `routeQuery` (the shape every sidecar before cycle 27
 * sends). Each name is re-checked; bad entries are dropped, not fatal; the
 * same name twice ("18", "18 ") counts once; at most MAX_ROUTE_QUERIES.
 */
function cleanRouteQueries(data: any): string[] {
  const raw: unknown[] = Array.isArray(data?.routeQueries)
    ? data.routeQueries
    : [data?.routeQuery]
  const seen = new Set<string>()
  const names: string[] = []
  raw.forEach((value) => {
    const name = cleanRouteQuery(value)
    if (!name || seen.has(name.toLowerCase())) return
    seen.add(name.toLowerCase())
    names.push(name)
  })
  return names.slice(0, MAX_ROUTE_QUERIES)
}

/**
 * POST a plain-language description to the (login-gated) preferences endpoint
 * and return the clamped routing levers, plus any routes the rider asked to be
 * held to. Same-origin fetch, so the nginx Basic Auth credential rides along
 * automatically; both halves are re-validated client-side (defense in depth).
 * Throws when the answer is empty on both counts. Shared by the search-form box
 * and the Go Mode mid-trip re-route.
 */
export async function postPreferences(
  url: string,
  text: string
): Promise<PreferencesAnswer> {
  const response = await fetch(url, {
    body: JSON.stringify({ text }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST'
  })
  if (!response.ok) {
    throw new Error(`Preferences API returned ${response.status}`)
  }
  const data = await response.json()
  const preferences = clampPreferences(data?.preferences)
  const routeQueries = cleanRouteQueries(data)
  if (Object.keys(preferences).length === 0 && routeQueries.length === 0) {
    throw new Error('No usable preferences returned')
  }
  return { preferences, routeQueries, routeQuery: routeQueries[0] }
}
