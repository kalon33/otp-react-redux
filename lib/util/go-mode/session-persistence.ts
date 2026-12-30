import type { GoModeState } from '../../reducers/go-mode'

import {
  captureNotificationLatches,
  NotificationLatches
} from './notification-service'
import { getItem, isPersisted, removeItem, storeItem } from '../safe-storage'
import { hasNextSegment } from '../multi-stop'

import type { AutoState } from './auto-switch'
import type { BoardedEarlierStash } from './false-board-undo'
import type { DepartureOverrideSource } from './types'
import type { NearDestination } from './arrival-dwell'

import type { MultiStopPlan } from '../multi-stop'

import type { ReturnCountdownState, RoundTripPlan } from './round-trip'

/** Local-storage key holding the in-progress Go Mode trip for resume-on-reload. */
const GO_MODE_SESSION_KEY = 'goModeSession'

/**
 * Only resume trips started within this window. A live navigation session that
 * has been sitting around for hours (phone left on the results screen, picked
 * back up the next day) should not silently resurrect — drop it instead.
 */
const MAX_SESSION_AGE_MS = 3 * 60 * 60 * 1000

/**
 * Grace past the itinerary's SCHEDULED end before a trip counts as over. Real
 * trips outlive their schedule constantly (delays, boarding an earlier/later
 * run of the same route) — dropping the saved session the moment scheduled
 * endTime passed stranded a rider who reloaded while still riding.
 */
const END_TIME_GRACE_MS = 45 * 60 * 1000

/**
 * How long after ARRIVAL a saved trip is still worth resuming.
 *
 * A trip whose rider has arrived is over. The two windows above are both about
 * the SCHEDULE — when the trip was meant to start and end — and a trip that
 * ended early, or whose rider stopped 40 m short of a destination the schedule
 * said they would reach at 18:27, sits comfortably inside both. On 2026-08-31
 * that let a finished trip come back as a live one twice in 41 s: the app
 * re-mounted at 18:52 onto a trip that had already arrived, replayed the whole
 * notification stack (including "Board 546" alongside "You have arrived"), and
 * then tracked a stationary rider for 104 minutes — 6,100 position/match/
 * progress triples and 68 reroute plan() calls from a parked phone.
 *
 * Short, because the only thing a resumed arrived trip has left to show is the
 * arrival card: a reload seconds after arriving should still find it, and by
 * five minutes the rider has walked away from it.
 */
const ARRIVED_RESUME_GRACE_MS = 5 * 60 * 1000

/**
 * How long a trip paused at one of the rider's stops (43.1) stays resumable.
 * The stop is an errand of unknown length, and iOS will have suspended the
 * WebView long before it is over; the rider must come back to "Continue to
 * <next stop>", not to an empty planner. Past this they are planning afresh.
 */
const MULTI_STOP_PAUSE_MAX_MS = 4 * 60 * 60 * 1000

/**
 * Why `itinerary` cannot be tracked, or null if it can (75.11).
 *
 * A trip is its legs: the tick matches the rider against them, progress is
 * measured along them, and `startGoModeTracking` iterates them. An itinerary
 * with none — `legs: []`, `legs: null`, a string where the object should be —
 * resumed as `isActive: true` with nothing to track, so GoModeScreen sat on
 * "Starting Trip… / Acquiring GPS signal…" waiting for a `progress` that never
 * comes (null and string shapes also threw `… is not iterable` in
 * startGoModeTracking), and the same screen came back on every launch for up
 * to 3 h. Shape only — whether the legs are still worth riding is the
 * staleness windows' call.
 */
export function untrackableItinerary(itinerary: unknown): string | null {
  if (!itinerary || typeof itinerary !== 'object' || Array.isArray(itinerary))
    return 'itinerary-not-object'
  const { legs } = itinerary as { legs?: unknown }
  if (!Array.isArray(legs) || legs.length === 0) return 'no-legs'
  if (
    !legs.every((leg) => leg && typeof leg === 'object' && !Array.isArray(leg))
  )
    return 'leg-not-object'
  return null
}

/**
 * The durable parts of a Go Mode trip — enough to drop the rider back into live
 * tracking after a reload. GPS-derived state (tracking/progress/simulation) is
 * intentionally omitted; it recomputes once location resumes.
 */
export interface GoModeSession {
  activeItinerary: any
  // The trip the rider last GOT OFF. Saved for the same reason vehicleMatch is
  // — and it must travel WITH it: restoring a confirmed match without the fact
  // that disproves it is how a reload would re-open the 8/9 hole.
  alightedFrom?: { tripId: string | null; vehicleId: string | null } | null
  // The moment the rider arrived, or null if they have not. The one fact that
  // says this trip is FINISHED, and therefore the one that decides whether it
  // may come back at all — and, when it does, that it comes back quiesced (the
  // post-arrival GPS funnel, the reroute guard and the tick's own quiesce all
  // key off goMode.arrivedAt) instead of as a live trip with everything still
  // to do. Omitted before 2026-08-31, which is exactly how a finished trip
  // re-mounted as a running one.
  arrivedAt?: number | null
  // How late the rider ARRIVED, in seconds — the measurement taken on the
  // arrival tick. Saved WITH `arrivedAt` and for the same reason: the tick
  // holds the delay steady after arrival by carrying the previous tick's
  // `progress.delay` forward, and `progress` is GPS-derived state this session
  // deliberately omits. A re-mount therefore came back with the trip finished
  // but no measurement to hold, re-measured once against the wall clock and
  // froze that instead — 534.7 s against a true 495.99 s on the 2026-09-01
  // ride (mtin0l9c-yieexg), from a re-mount 61 s after the arrival.
  arrivedDelay?: number | null
  /**
   * Auto mode while it is on (65.2): a reload within the trip keeps it, and
   * its switch count and left routes with it. The goMode slice's own object,
   * so an unchanged Auto never defeats sameAsLastSave. restoreAutoState
   * drops the Undo and anything from a finished trip.
   */
  auto?: Partial<AutoState> | null
  // Whether the rider had stepped out to the planner (ReturnToTripBanner
  // showing) — restored so a reload doesn't force the Go Mode screen back.
  backgrounded?: boolean
  // What the last boarded-earlier swap replaced (77.3): the undo needs it if
  // the page reloads before the riding fact behind the swap is dropped.
  boardedEarlierStash?: BoardedEarlierStash | null
  // The debug-log session id this trip has been recording under. Saved so a
  // re-mount can carry on writing under the SAME id instead of minting a new
  // one: ride-watch keys its per-trip state and its two-page budget on the
  // session id, so one ride arriving as two ids is one ride's evidence split
  // in half and one ride's budget spent twice (2026-08-31 18:52,
  // mthw7svy-s4msqc then mthw8o2w-i8z1i6, 41 s apart, same trip).
  //
  // Scoped to the trip on purpose. It is adopted only when a trip is actually
  // restored, so two page loads share an id only when the second is genuinely
  // continuing the first's ride — which is the one case where they should.
  debugSessionId?: string | null
  departureOverride: number | null
  // WHOSE pick that override is. Saved because the two facts that used to
  // carry it — `manualDepartureLock` and `session.lastAutoAnchorMs` — are both
  // trip-session state and so are rebuilt empty by a page load, leaving a
  // restored override belonging to nobody: not the anchor's (it does not equal
  // `lastAutoAnchorMs`, so the anchor leaves it alone) and not the rider's (no
  // lock). `resumeGoModeTrip` reads this back and rebuilds the right one.
  // Backlog 12.15.
  departureOverrideSource?: DepartureOverrideSource | null
  // ...and which RUN it names (29.3), so a restored pick keeps following that
  // bus. Absent on a session saved before 29.3: the bare epoch is the fallback.
  departureOverrideTripId?: string | null
  /**
   * The trip's Calm / Wander mode (76.3), so a reload after OTP had to answer
   * for one re-plan keeps asking the engine. Saved only when it is not Direct:
   * a Direct trip's session is the bytes it always was.
   */
  exploreMode?: 'calm' | 'wander'
  // The leg the trip has actually TRANSITIONED onto — `advanceToLeg`'s guard,
  // which lives on the module-level trip session and so is rebuilt as null by
  // a page load. Without it a re-mount reads `previousLegIndex` as 0
  // (`actions/go-mode.ts:3953`), the first resumed tick sees
  // `routeMatch.legIndex !== null` and dispatches a TRANSITION_LEG for the leg
  // the rider is already riding — a leg change in the record that did not
  // physically happen (6.30). The action is not merely noise: `advanceToLeg`
  // is the only place `startVehicleTracking` runs for a mid-trip transit leg,
  // so `resumeGoModeTrip` restores this AND re-arms vehicle tracking itself.
  lastTransitionedLegIndex?: number | null
  // The rider's stops and which segment is being guided (43.1).
  multiStop?: MultiStopPlan | null
  // When the rider came within 75 m of a bike or walking finish, and which
  // destination that was — the one-minute dwell (12.17). Saved for the reason
  // `arrivedAt` is: a relaunch at the door must not start the minute again.
  nearDestination?: NearDestination | null
  // What the notifier has already said, re-keyed onto leg indexes so it can be
  // rebuilt on the other side of a re-mount. Its three latches live on the leg
  // OBJECT and so die with the page; see notification-service.
  notificationLatches?: NotificationLatches | null
  originalFrom: any | null
  // How far the round-trip countdown had got. Restored for the same reason
  // `sentNotifications` is: a re-mount at the destination that came back with
  // this null would re-fire "leave in 10 min" from the first-evaluation rule
  // the moment it landed inside the window again.
  returnCountdown?: ReturnCountdownState | null
  /**
   * The run the rider picked by hand for the boarding ahead (82.1). Not
   * recoverable from the override above: installing the picked bus's plan nulls
   * that. Trip-session state like the transition guard, handed across the same
   * way, and written only while there is a pick.
   */
  riderPickedTripId?: string | null
  // Sticky "rider is aboard this vehicle" fact — kept across reloads so a
  // mid-ride refresh never re-asks which bus the rider is on.
  riding: any | null
  // The return half of a round trip. Saved not only so the countdown card
  // survives a reload, but because its `leaveByMs` REPLACES all three
  // staleness windows below — see loadGoModeSession.
  roundTrip?: RoundTripPlan | null
  // The ids of every notification already sent, which is the list
  // `wasRecentlySent` suppresses against. Without it a mid-trip re-mount comes
  // back with an empty dedupe list and re-fires every card whose condition
  // still stands — the un-arrived half of the 2026-08-31 18:52 replay, which
  // `arrivedAt` only closed for trips that were already over. Each id carries
  // its own Date.now() suffix, so the windows resume where they left off
  // rather than restarting.
  //
  // `recentNotifications` is deliberately NOT saved with it: it is the toast
  // feed, not a dedupe list (nothing reads it but GoModeNotifications), and
  // restoring it would make the newest already-seen card pop up again on mount
  // — the component's seen-ids set is per-mount (GoModeNotifications.tsx:78).
  sentNotifications?: string[]
  // Set once when the trip starts; preserved across reloads so the freshness
  // window measures the real trip age, not the time since the last save.
  startedAt: number
  vehicleMatch: any | null
}

// Stable across saves within one page session; reset on clear. Initialized
// lazily from any already-saved session so reloads keep the original startedAt.
let sessionStartedAt: number | null = null

// The session loadGoModeSession last handed back, remembered so main.js can ask
// what the RESTORED trip was recording under after the reducer has already
// consumed it. Reading storage a second time would not do: loadGoModeSession
// clears a stale session as a side effect, so the second read would see nothing
// and could not tell that from "there was no id".
let lastLoaded: GoModeSession | null = null

// What loadGoModeSession last refused as malformed (75.11), held for main.js to
// put in the record: the refusal happens inside createStore, before anything
// that can report has run. Taken once, and not reset by clearGoModeSession —
// the store subscriber clears on the first non-active change, which would
// otherwise erase it before main.js looks.
let lastRejected: { reason: string; startedAgoMs: number | null } | null = null

// One shared empty list, so a slice with no sent-notifications yet compares
// equal to itself on the next save instead of minting a fresh `[]` each time.
const NO_SENT_NOTIFICATIONS: string[] = []

// What the last SUCCESSFUL save wrote, kept so an unchanged trip is not written
// again (66.7). The store subscriber fires on every change of the goMode slice —
// about five per GPS tick (UPDATE_POSITION, UPDATE_ROUTE_MATCH, UPDATE_PROGRESS,
// UPDATE_VEHICLE_MATCH, ...) — and almost all of those touch only per-tick
// fields that are not in the saved subset, so the session built from them is
// identical and the strip-cycles + parse + stringify + setItem was pure cost
// (2.6 ms for a 158 kB itinerary, 13 ms per tick in node over a recorded ride).
//
// Held as the session object itself plus the serialised notification latches
// (`captureNotificationLatches` returns a fresh object every call, so identity
// cannot be compared; its content is small). Invalidated whenever the stored
// copy is dropped or replaced from outside this save path — see clear/load —
// so the first save after either always writes.
let lastSaved: GoModeSession | null = null
let lastSavedLatchesKey: string | null = null

/**
 * Whether `session` carries exactly what the last save wrote. Compares every
 * field of the session by `===` — except the notification latches, compared by
 * their serialised content — and iterates the keys of BOTH objects, so a field
 * added to the session later is compared automatically rather than silently
 * ignored.
 */
function sameAsLastSave(
  session: GoModeSession,
  latchesKey: string | null
): boolean {
  if (!lastSaved || latchesKey !== lastSavedLatchesKey) return false
  const next = session as unknown as Record<string, unknown>
  const prev = lastSaved as unknown as Record<string, unknown>
  const keys = Object.keys(next).concat(Object.keys(prev))
  return keys.every(
    (key) => key === 'notificationLatches' || next[key] === prev[key]
  )
}

/**
 * Return a JSON-safe deep copy with any circular references dropped. Real OTP
 * itineraries can contain cycles (enriched leg/route back-references), which
 * make a naive JSON.stringify throw — "cannot serialize cyclic structures" on
 * Safari. Since this serialization runs from the redux store subscriber during
 * dispatch, that throw used to abort trip start entirely (Start Trip appeared to
 * do nothing). Dropping the cyclic edges keeps the durable trip data intact.
 */
function stripCycles<T>(value: T): T {
  const seen = new WeakSet()
  return JSON.parse(
    JSON.stringify(value, (_key, val) => {
      if (val && typeof val === 'object') {
        if (seen.has(val)) return undefined
        seen.add(val)
      }
      return val
    })
  )
}

/**
 * Persist the in-progress trip. No-op unless Go Mode is genuinely active with a
 * locked-in itinerary (the onboard "I'm on the bus" discovery state has no
 * itinerary yet and is not worth resuming).
 */
export function saveGoModeSession(
  goMode: GoModeState,
  // Passed in rather than imported: debug-log.js carries an `import.meta` Jest
  // cannot parse, and this module is unit-tested. main.js owns both and hands
  // the id across.
  debugSessionId?: string | null,
  // Likewise for the transition guard: it is a field on the module-level trip
  // session that `actions/go-mode.ts` owns, and importing that here would
  // point the dependency the wrong way round. main.js reads it and hands it
  // across on the same subscriber tick as the id.
  lastTransitionedLegIndex?: number | null,
  // And for the rider's departure pick (82.1). Here null is an answer — the
  // pick is over — and only a caller that says nothing keeps the loaded one.
  riderPickedTripId?: string | null
): void {
  if (!goMode?.isActive || !goMode.activeItinerary) return
  // Never save a trip that could not be resumed (75.11): a reload would come
  // back to the stuck "Starting Trip…" screen. The last good save stays.
  if (untrackableItinerary(goMode.activeItinerary)) return

  if (sessionStartedAt == null) {
    const existing = getItem(GO_MODE_SESSION_KEY, null) as GoModeSession | null
    sessionStartedAt = existing?.startedAt ?? Date.now()
  }
  // Keep the id already saved when this save has none to offer, so a caller
  // that does not pass one cannot erase the link across a re-mount.
  const savedDebugSessionId =
    debugSessionId ?? lastLoaded?.debugSessionId ?? null
  // Same rule for the transition guard, and for the same reason: a caller with
  // nothing to offer must not erase what a previous save recorded.
  const savedTransitionedLegIndex =
    lastTransitionedLegIndex ?? lastLoaded?.lastTransitionedLegIndex ?? null
  const savedRiderPick =
    riderPickedTripId === undefined
      ? lastLoaded?.riderPickedTripId
      : riderPickedTripId

  const session: GoModeSession = {
    activeItinerary: goMode.activeItinerary,
    alightedFrom: goMode.alightedFrom ?? null,
    arrivedAt: goMode.arrivedAt ?? null,
    arrivedDelay: goMode.arrivedDelay ?? null,
    auto: goMode.auto?.on ? goMode.auto : null,
    backgrounded: !!goMode.ui?.backgrounded,
    // Only while there is one: every other trip's session is the bytes it was.
    ...(goMode.boardedEarlierStash
      ? { boardedEarlierStash: goMode.boardedEarlierStash }
      : {}),
    debugSessionId: savedDebugSessionId,
    departureOverride: goMode.departureOverride ?? null,
    departureOverrideSource: goMode.departureOverrideSource ?? null,
    departureOverrideTripId: goMode.departureOverrideTripId ?? null,
    ...(goMode.exploreMode === 'calm' || goMode.exploreMode === 'wander'
      ? { exploreMode: goMode.exploreMode }
      : {}),
    lastTransitionedLegIndex: savedTransitionedLegIndex,
    multiStop: goMode.multiStop ?? null,
    nearDestination: goMode.nearDestination ?? null,
    notificationLatches: captureNotificationLatches(
      goMode.activeItinerary?.legs
    ),
    originalFrom: goMode.originalFrom ?? null,
    returnCountdown: goMode.returnCountdown ?? null,
    ...(savedRiderPick ? { riderPickedTripId: savedRiderPick } : {}),
    riding: goMode.riding ?? null,
    roundTrip: goMode.roundTrip ?? null,
    sentNotifications:
      goMode.notifications?.sentNotifications ?? NO_SENT_NOTIFICATIONS,
    startedAt: sessionStartedAt,
    vehicleMatch: goMode.vehicleMatch?.match ?? null
  }
  // Nothing durable changed since the last write (the usual case: the change
  // was a position/progress/route-match tick). Same bytes, so skip them.
  let latchesKey: string | null = null
  try {
    latchesKey = JSON.stringify(session.notificationLatches)
  } catch {
    // Unserialisable latches cannot be compared; fall through and write.
  }
  // Skip only while the stored copy is still there (75.12 (b)). `lastSaved`
  // is this page's memory of the write, not the store: when the OS evicts
  // WebView storage mid-trip — the chaos run's `localStorage.clear()` — every
  // later save compared equal and skipped, the store stayed empty through 30 s
  // of live ticks, and a reload dropped the trip. A missing key makes this
  // save write.
  if (
    latchesKey != null &&
    sameAsLastSave(session, latchesKey) &&
    isPersisted(GO_MODE_SESSION_KEY)
  )
    return
  // Persistence is best-effort and runs from the store subscriber mid-dispatch:
  // it must NEVER throw, or it would abort the action that started the trip.
  try {
    // Forget the last write first: if the save throws part-way the stored copy
    // is unknown, and the next save must not be skipped on its account.
    lastSaved = null
    lastSavedLatchesKey = null
    // A refused write (storage full or blocked) does not throw any more
    // (util/safe-storage, 75.12) — it reports false and holds the copy in
    // memory, which a reload cannot see. So it is not a save, and the next
    // change tries again.
    if (!storeItem(GO_MODE_SESSION_KEY, stripCycles(session))) return
    lastSaved = session
    lastSavedLatchesKey = latchesKey
  } catch {
    // Resume-on-reload is a nicety; a save failure must not disrupt the live trip.
  }
}

/**
 * Read a resumable trip, or null if none / stale. A trip is stale if it started
 * more than MAX_SESSION_AGE_MS ago or has already ended. Stale sessions are
 * cleared as a side effect so they don't linger.
 */
export function loadGoModeSession(): GoModeSession | null {
  const session = getItem(GO_MODE_SESSION_KEY, null) as GoModeSession | null
  if (!session) return null

  const now = Date.now()

  // A saved trip that cannot be tracked is discarded, not resumed (75.11):
  // resuming it is the stuck "Starting Trip…" screen, and leaving it stored is
  // that screen again on every launch. The rider lands on the planner.
  const rejected =
    typeof session !== 'object'
      ? 'session-not-object'
      : untrackableItinerary(session.activeItinerary)
  if (rejected) {
    clearGoModeSession()
    lastRejected = {
      reason: rejected,
      startedAgoMs:
        typeof session?.startedAt === 'number' ? now - session.startedAt : null
    }
    return null
  }

  // A ROUND TRIP measures its own life against the RETURN departure, and none
  // of the three windows below.
  //
  // All three were written for a one-way trip, where arriving is the end of the
  // story — and every one of them would throw a round trip away in the middle
  // of it. The dwell at the destination is the point of the feature and is
  // routinely hours: `MAX_SESSION_AGE_MS` (3 h from the START of the outbound
  // leg) expires during a matinee, `END_TIME_GRACE_MS` measured off the
  // OUTBOUND itinerary's endTime expires 45 minutes after the rider walks in
  // the door, and `ARRIVED_RESUME_GRACE_MS` — five minutes, deliberately short
  // because "the only thing a resumed arrived trip has left to show is the
  // arrival card" — is wrong by construction here: what a resumed arrived
  // ROUND trip has left to show is the countdown to the return, which is the
  // whole reason the session must survive.
  //
  // So one window replaces all three: the return departure plus the same 45
  // minutes of grace the outbound end gets. Past that the rider has missed the
  // return by three quarters of an hour and is planning afresh anyway.
  const returnLeaveByMs = session.roundTrip?.leaveByMs
  const isRoundTrip =
    typeof returnLeaveByMs === 'number' && Number.isFinite(returnLeaveByMs)

  // Paused at a stop of a multi-stop trip: the arrival there is a pause, not
  // the end, and the segment's own end time is long gone by design.
  const pausedAtStop =
    hasNextSegment(session.multiStop) && typeof session.arrivedAt === 'number'

  const stale = pausedAtStop
    ? now - (session.arrivedAt as number) > MULTI_STOP_PAUSE_MAX_MS
    : isRoundTrip
    ? now > (returnLeaveByMs as number) + END_TIME_GRACE_MS
    : (() => {
        const tooOld =
          typeof session.startedAt !== 'number' ||
          now - session.startedAt > MAX_SESSION_AGE_MS
        const endTime = session.activeItinerary.endTime
        const alreadyEnded =
          typeof endTime === 'number' && endTime + END_TIME_GRACE_MS < now
        // A trip the rider has already finished. Resumable only for the few
        // minutes in which the arrival card is still what they expect to see;
        // after that it is not a trip any more and must not be resurrected as
        // one.
        const alreadyArrived =
          typeof session.arrivedAt === 'number' &&
          now - session.arrivedAt > ARRIVED_RESUME_GRACE_MS
        return tooOld || alreadyEnded || alreadyArrived
      })()

  if (stale) {
    clearGoModeSession()
    return null
  }

  // Adopt the restored start so subsequent saves this session keep it.
  sessionStartedAt = session.startedAt
  lastLoaded = session
  lastSaved = null
  lastSavedLatchesKey = null
  return session
}

/**
 * The saved trip the last load refused as malformed (75.11), or null — once:
 * reading it hands it over. main.js records it after the store is built.
 */
export function takeRejectedGoModeSession(): {
  reason: string
  startedAgoMs: number | null
} | null {
  const rejected = lastRejected
  lastRejected = null
  return rejected
}

/**
 * The debug-log session id the RESTORED trip was recording under, or null if
 * nothing was restored on this load (or the saved trip predates the field).
 *
 * Only ever non-null after loadGoModeSession accepted a session, which is the
 * whole point: an id is reused exactly when this page load is continuing a
 * ride, never merely because one was left in storage.
 */
export function resumedDebugSessionId(): string | null {
  return lastLoaded?.debugSessionId ?? null
}

/**
 * The leg the RESTORED trip had already transitioned onto, or null if nothing
 * was restored (or the saved trip predates the field, in which case a resume
 * behaves exactly as it did before).
 *
 * Same accessor pattern, and for the same reason as the id above: the reducer
 * has consumed the session by the time `resumeGoModeTrip` runs, and reading
 * storage again would not do — `loadGoModeSession` clears a stale session as a
 * side effect, so a second read cannot tell "nothing saved" from "already
 * consumed".
 */
export function resumedDepartureOverride(): {
  ms: number
  source: DepartureOverrideSource
} | null {
  const ms = lastLoaded?.departureOverride
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null
  // A session saved before 12.15 carries a value and no source. Treated as the
  // ANCHOR's, which is the reading that changes least: the anchor may go on
  // chasing an earlier same-route departure, where calling it the rider's would
  // lock auto-anchoring off for a boarding nobody ever chose by hand.
  const source = lastLoaded?.departureOverrideSource
  return { ms, source: source === 'rider' ? 'rider' : 'anchor' }
}

export function resumedTransitionedLegIndex(): number | null {
  const index = lastLoaded?.lastTransitionedLegIndex
  return typeof index === 'number' && Number.isInteger(index) && index >= 0
    ? index
    : null
}

/** The run the rider had picked by hand on the RESTORED trip (82.1), or null. */
export function resumedRiderPickedTripId(): string | null {
  return lastLoaded?.riderPickedTripId || null
}

/** Drop the saved trip (explicit exit or completion) so it never resurrects. */
export function clearGoModeSession(): void {
  sessionStartedAt = null
  lastLoaded = null
  lastSaved = null
  lastSavedLatchesKey = null
  removeItem(GO_MODE_SESSION_KEY)
}
