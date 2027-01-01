/* eslint-disable sort-imports-es6-autofix/sort-imports-es6 -- the autofixer is
   non-convergent for this file's mix of value + type relative imports (it keeps
   hoisting a type import above sibling value imports); order is hand-maintained. */
import { createAction } from 'redux-actions'
import { format, utcToZonedTime } from 'date-fns-tz'
import { createIntl, createIntlCache } from 'react-intl'
import coreUtils from '@opentripplanner/core-utils'
import polyline from '@mapbox/polyline'
import type { Itinerary, LatLngArray, Leg } from '@opentripplanner/types'

import {
  ABOARD_CHECK_MAX_CONCURRENT,
  ABOARD_CHECK_SETTLE_MS,
  aboardLegEndsAtRider,
  builtAlightStop,
  dropStopsUnderfoot,
  findStopTimeIndex,
  getDownstreamStops,
  hasLiveArrival,
  journeySignature,
  markStaleLegTimes,
  mergeLiveTimePoint,
  ONBOARD_CANDIDATE_SETTLE_MS,
  onboardBoardIndex,
  onwardRouteOfItinerary,
  paceCandidatePlans,
  pickSameRouteAlight,
  rankAlightOptions,
  scoreAlightOption,
  selectCandidateStops,
  settleCandidatePlans
} from '../util/go-mode/alight-optimizer'
import type {
  AlightCandidateResult,
  DownstreamStop
} from '../util/go-mode/alight-optimizer'
import {
  accessSecondsToBoardStop,
  calculateTripProgress,
  hasArrivedAtDestination,
  smoothRiderPace
} from '../util/go-mode/progress-calculator'
import {
  nearDestinationApplies,
  nearDestinationDelayMs,
  nearDestinationDwellDone,
  nextNearDestination
} from '../util/go-mode/arrival-dwell'
import type { NearDestination } from '../util/go-mode/arrival-dwell'
import {
  aboardBeforeLegStart,
  accessBoardEstablished,
  ACCESS_BOARD_MIN_SPEED_MPS,
  BOARD_AUTO_CONFIRM_MIN_CONSECUTIVE,
  decideRiding,
  onboardConfirmRidingFact,
  riderLeftRiddenLeg,
  riderStopOnLeg,
  ridingFactIsEvidenced,
  ridingFactStaleReason,
  ridingTransitLegIndex,
  trackAccessBoard,
  trackBoardStopDwell,
  trackEarlyAlight,
  vehiclePassedLegEnd,
  vehiclePassedRiderStop,
  vehicleReachedBoardStop
} from '../util/go-mode/riding'
import {
  ONBOARD_CONFIRM_FIX_MAX_AGE_MS,
  onboardConfirmRecheck,
  pickRecheckedAlight,
  recheckChangedTrip
} from '../util/go-mode/onboard-confirm'
import type { OnboardConfirmCheck } from '../util/go-mode/onboard-confirm'
import { stopOriginAboard } from '../util/go-mode/stop-origin'
import { registerGoModeClock } from '../util/go-mode/clock'
import type { EarlyAlightRecord } from '../util/go-mode/riding'
import {
  buildBoardedEarlierStash,
  falseBoardRestoreVerdict,
  falseBoardUndoDue
} from '../util/go-mode/false-board-undo'
import type { BoardedEarlierStash } from '../util/go-mode/false-board-undo'
import {
  estimateBikeSpeedMps,
  recordRiderSpeedAnchorSample,
  recordRiderSpeedSample,
  withObservedBikeSpeed
} from '../util/go-mode/rider-speed'
import {
  destinationReachMeasure,
  destinationStalled,
  noteDestinationDistance,
  noteReplanAttempt
} from '../util/go-mode/destination-progress'
import {
  latchStopsRemaining,
  getNextStopOnRide
} from '../util/go-mode/next-stop'
import {
  TURN_CUE_STORAGE_KEY,
  turnCuesEnabledForLeg
} from '../util/go-mode/turn-cue-settings'
import {
  aboardUndoExpiresAt,
  AUTO_OFF,
  AUTO_SWITCH_NOTICE_ID,
  autoHeadline,
  autoUndoLive,
  decideAboardAutoSwitch,
  decideOffBusAutoSwitch,
  loadAutoPreset,
  offBusUndoExpiresAt,
  saveAutoPreset
} from '../util/go-mode/auto-switch'
import { CLEAR_AUTO_ARM, saveArm } from '../util/go-mode/auto-arm'
import {
  armGpsActive,
  releaseArmGps,
  stopArmGps
} from '../util/go-mode/auto-arm-gps'
import {
  autoPresetVerdict,
  changesOf,
  rankAlightForPreset
} from '../util/go-mode/auto-priority'
import type {
  AutoDecision,
  AutoState,
  AutoUndo
} from '../util/go-mode/auto-switch'
import type {
  AutoAlightScore,
  AutoPreset,
  AutoScore
} from '../util/go-mode/auto-priority'
import {
  buildAutoSwitchNotice,
  buildFasterRouteNotice,
  buildMissedBusOutcomeNotice,
  checkBoardVehicleApproach,
  checkDestinationUnreachable,
  checkForNotifications,
  checkMissedBus,
  checkTripComplete,
  classifyMissedBus,
  deviationThresholdM,
  findBoardLegIndex,
  generateNotificationId,
  itineraryArrivalMs,
  lastBoardMinutesPushAtMs,
  liveBoardEpochFor,
  nextDeviationHandledAtMs,
  resetDelayAlerts,
  resetLegAnnouncements,
  resetTurnAnnouncements,
  showNotification
} from '../util/go-mode/notification-service'
import {
  findNearbyVehicles,
  matchUserToVehicle,
  shouldShowBoardingPrompt,
  speedAdjustedRadius
} from '../util/go-mode/vehicle-matching'
import {
  assessRiderGpsTrust,
  findRidingVehicle,
  findVehicleById,
  findVehicleForTrip,
  RIDER_AT_BOARD_STOP_M,
  isCoarseFix,
  isVehicleRecordFresh,
  matchFollowsRoute,
  matchProvesAboard,
  refreshConfirmedMatch,
  shouldRebindRidingTrip,
  shouldReplanBoardedEarlier,
  stopsAheadFromNextStopId,
  tripStopIdsInOrder,
  VEHICLE_RECORD_STALE_SEC,
  vehiclePassedStopOnTrip,
  vehicleProgressOnLeg
} from '../util/go-mode/transit-trust'
import {
  getRoutingProfile,
  LOW_BIKE_RELUCTANCE
} from '../util/routing-profiles'
import {
  calculateDistance,
  matchPositionToRoute,
  shouldTransitionToNextLeg
} from '../util/go-mode/position-matching'
import {
  extractItineraryTimedPoints,
  findClosestPolylineIndex,
  sliceTripGeometryForLeg
} from '../util/go-mode/geometry'
import {
  assessMatchTrust,
  legGeometryUsable
} from '../util/go-mode/geometry-trust'
import type { TimedSimulationPoint } from '../util/go-mode/geometry'
import {
  resumedDepartureOverride,
  resumedRiderPickedTripId,
  resumedTransitionedLegIndex
} from '../util/go-mode/session-persistence'
import { storeItem } from '../util/safe-storage'
import { createTripSession } from '../util/go-mode/trip-session'
import {
  pushRiderFix,
  ridingHeldByVehicle,
  ridingVehicleStillMatched,
  trackRidingCompany
} from '../util/go-mode/vehicle-company'
import {
  LIVE_BOARD_TIMER_MS,
  shouldTimerPollLiveBoard
} from '../util/go-mode/live-board-timer'
import type { TripSession } from '../util/go-mode/trip-session'
import type {
  DepartureOverrideSource,
  LiveLegTime,
  RidingState
} from '../util/go-mode/types'
import {
  dropDegenerateAccessLeg,
  spliceAccessOntoItinerary
} from '../util/go-mode/access-splice'
import { legAlight } from '../util/go-mode/live-itinerary'
import {
  buildBannedRoutes,
  ROUTE_LOCK_MODES,
  routeLockIds,
  withRouteLockPrefs
} from '../util/route-lock'
import {
  anchorGraftedTail,
  legTripId,
  mergeAdjacentSameTripLegs,
  normalizeGoModeItinerary,
  polylineLength,
  reanchorAccessChain,
  repairLegTimeInversions,
  retargetTransitLegToRun
} from '../util/go-mode/leg-merge'
import type { AdoptedRun } from '../util/go-mode/leg-merge'
import {
  getOnCandidates,
  legStopIndexes,
  spliceGetOn
} from '../util/other-stops-lookup'
import {
  collectRerouteCandidates,
  itinerarySignature,
  onwardTransitRouteId
} from '../util/go-mode/reroute-candidates'
import { liveTimesPlanStillCurrent } from '../util/go-mode/live-times-plan'
import {
  getActiveItinerary,
  pickAccessReplanCandidate,
  pickSameRouteReroute
} from '../util/state'
import type {
  AlightContext,
  NotificationEvent,
  NotificationType
} from '../util/go-mode/notification-service'
import type { RouteMatchResult } from '../util/go-mode/position-matching'
import type { TripProgress } from '../util/go-mode/progress-calculator'
import {
  beginReplay,
  endReplay,
  isReplayActive,
  setReplayClock
} from '../util/go-mode/replay/replay-engine'
import {
  pendingReplaySwaps,
  replaySwapVerdict,
  transitPlanKey
} from '../util/go-mode/replay/replay-swaps'
import type {
  RecordedSwap,
  SwapSkipReason
} from '../util/go-mode/replay/replay-swaps'
import {
  acceptAutoReplan,
  accessBoardOverrunMs,
  accessPlanDeadByDeviation,
  AUTO_REPLAN_ACCESS_BOARD_SLACK_MS,
  liveBoardForCandidate,
  nextDeviatedSince,
  originGapMeters,
  pickHopFreeSibling,
  firstBoardStopMeasure,
  planRunLeftBeforeRider,
  riderAtFirstBoardStop,
  riderMakesRun,
  riderSecondsToBoard,
  startOriginIsStale
} from '../util/go-mode/replan-acceptance'
import type {
  HeldRunVehicle,
  HeldRunVerdict
} from '../util/go-mode/replan-acceptance'
import { accessArriveByTarget } from '../util/go-mode/arrive-on-time'
import { apiUrl } from '../util/api-base'
import {
  BIKE_EXPLORE_API_PATH,
  ExploreMode,
  fetchBikeExplore
} from '../util/bike-explore'
import {
  EXPLORE_REPLAN_REASON,
  EXPLORE_REPLAN_TIMEOUT_MS,
  exploreBoardEpochMs,
  exploreReplanAccess,
  ExploreReplanAnswer,
  exploreReplanRecord,
  exploreReplanRequest,
  exploreShortOnTime,
  GO_MODE_EXPLORE_REPLAN,
  goModeExploreMode,
  isExploreAccessLeg,
  withExploreShortfall
} from '../util/go-mode/explore-replan'
import { notifyIntl } from '../util/go-mode/notify-i18n'
import {
  boardingDenialHolds,
  knownAboardVehicle,
  ridingSuppressedByRider
} from '../util/go-mode/boarding-confirmation'
import { isTripRecordingEnabled, recordSessionEvent } from '../util/debug-log'
import {
  ABOARD_CHECK_INTERVAL_MS,
  ABOARD_OFFER_LEAD_MS,
  aboardCheckWindow,
  aboardOfferFromVerdict,
  backgroundCheckSkip,
  FASTER_ROUTE_NOTICE_ID,
  offerExpired,
  offerFromVerdict,
  offerKeyOf,
  offerSubKind,
  recorderSettledAboard,
  remainingBikeMeters,
  routeLabelOf,
  shouldAskLowBike
} from '../util/go-mode/faster-route-offer'
import {
  aboardPlanDeadWhy,
  bikeSpeedOf,
  classifyFasterRoute,
  compareAlightOffer,
  latchAllows,
  latchRecordOffer,
  plannedOnwardOf,
  remainingTransitLegs,
  routeSetOf
} from '../util/go-mode/faster-route'
import type {
  AlightOfferInput,
  AlightOfferVerdict,
  FasterRouteInput,
  FasterRouteVerdict
} from '../util/go-mode/faster-route'
import type { FasterRouteOffer } from '../util/go-mode/faster-route-offer'
import {
  beginGoModeQuietPeriod,
  noteGoModeActivity
} from '../util/native-updates'
import { fetchOnboardContext } from '../util/go-mode/onboard-discovery'
import {
  hasNativeGps,
  nativeGpsDistanceFilter,
  restartNativeGps,
  setNativeGpsDistanceFilter,
  startNativeGps,
  stopNativeGps
} from '../util/go-mode/native-gps'
import {
  stopLiveActivity,
  syncLiveActivity
} from '../util/go-mode/live-activity'
import {
  isUsableFix,
  POSITION_SOURCE_REPLAY,
  POSITION_SOURCE_SIM,
  TaggedPosition,
  tagBrowserPosition
} from '../util/go-mode/position-source'
import {
  nativeGpsDistanceFilterFor,
  shouldRestartNativeWatcher,
  shouldSeedProgressFromLastFix
} from '../util/go-mode/tracking-gates'
import {
  anchorBoardingStopId,
  boardingStopToPoll,
  evaluateDepartureAnchor,
  getRouteDepartures,
  legBoardingDirection,
  legServiceDate,
  overrideDepartureForTick
} from '../util/go-mode/departure-anchor'
import {
  boardSourcesDisagree,
  demoteSpentBoardPoint,
  publishedBoardSource,
  realtimeBoardIsSpent,
  resolveBoardDeparture,
  tripQueryAlightPoint,
  tripQueryBoardPoint
} from '../util/go-mode/board-departure'
import { tripGtfsId, tripIdsMatch } from '../util/go-mode/trip-id'
import {
  MISSED_BUS_NOTICE_ID,
  TURN_CARD_NOTIFICATION_ID,
  cancelPush,
  ensureNativeNotifyPermission,
  hasNativeNotify,
  sendPush
} from '../util/go-mode/native-notify'
import {
  PACING_CARD_NOTIFICATION_ID,
  evaluatePacingCard
} from '../util/go-mode/pacing-card'
import {
  RETURN_LEAVE_NOW_NOTIFICATION_ID,
  RETURN_LEAVE_SOON_MIN,
  RETURN_LEAVE_SOON_NOTIFICATION_ID,
  evaluateReturnCountdown,
  pickRefreshedReturn,
  pickReturnItinerary,
  routeSequence,
  shouldRefreshReturnPlan,
  withReturnItinerary
} from '../util/go-mode/round-trip'
import type {
  ReturnCountdownState,
  RoundTripPlan
} from '../util/go-mode/round-trip'
import {
  hasNextSegment,
  pickNextSegment,
  segmentStreetMode
} from '../util/multi-stop'
import type { MultiStopPlan } from '../util/multi-stop'
import {
  itineraryVisitsStops,
  onboardMultiStopStart,
  onboardStopsFromQuery,
  onboardStopsKey,
  onboardStopsVia,
  passedOnboardStops
} from '../util/go-mode/onboard-stops'
import type { OnboardStop } from '../util/go-mode/onboard-stops'
import { evaluateTurnCard } from '../util/go-mode/turn-card'
import { evaluateMissedBusRecovery } from '../util/go-mode/missed-bus-recovery'
import {
  noteReplanFollowed,
  quietReplanAdmitted,
  remainingAccessDistanceM,
  shouldQuietReplanAccessLeg,
  smoothDistanceFromRoute,
  trackTransitPace,
  transitPaceHoldsAccessReplan,
  trimQuietReplanHistory,
  willQuietReplanAccessLeg
} from '../util/go-mode/deviation'
import {
  blendReplanLatencyMs,
  pickReplanOriginFix,
  projectReplanOrigin,
  REPLAN_ORIGIN_MAX_AGE_MS
} from '../util/go-mode/replan-origin'
import type {
  ProjectedOrigin,
  ReplanOriginPick
} from '../util/go-mode/replan-origin'
import { inheritItineraryModes } from '../util/go-mode/replan-modes'
import { evaluateDepartureDrift } from '../util/go-mode/departure-drift'
import type { DepartureBaselineState } from '../util/go-mode/departure-drift'
import type { PacingCardState } from '../util/go-mode/pacing-card'

import {
  fetchOnboardCandidatePlan,
  convertPlanResponseItineraries,
  fetchRerouteSnapshotPlan,
  findRoutesNearby,
  findStopTimesForStop,
  findTrip,
  getBasePlanParts,
  getVehiclePositionsForRoute,
  onboardGraphQLQuery
} from './apiV2'
import { MobileScreens } from './ui-constants'
import { routingRequest, routingResponse } from './api'
import {
  routeTo,
  setMainPanelContent,
  setMobileScreen,
  setViewedStop
} from './ui'
import { setQueryParam } from './form'

const intlCache = createIntlCache()

// Translation key for "Current location" to be used in place names
const CURRENT_LOCATION_NAME = '(Current Location)'

// The mutable state of the trip in progress. One object, one lifetime: created
// here for the first trip of the page, replaced wholesale by endGoMode. See
// util/go-mode/trip-session.ts for why it is not 21 loose `let`s any more.
let session: TripSession = createTripSession()

// Native fix-staleness watchdog. iOS occasionally wedges a background
// location watcher without erroring (7/29: minutes of silence mid-ride while
// the trip state aged in place); the only recovery is tearing the watcher
// down and starting a new one. Wall-clock, because the whole point is
// detecting that the position stream — the app's heartbeat — has died.
let lastFixAtMs = 0
// 45s of silence on a ~1/s stream before restarting — never churns a healthy
// watcher, still recovers within one missed traffic light.
const GPS_WATCHDOG_MS = 45000
// How often the watchdog looks. Cheap check, no dispatch on the happy path.
// 15s, not 30: the check interval is pure latency on top of the budget, and on
// 2026-08-31 that made a 45s rule fire at exactly 60s of dead navigation.
const GPS_WATCHDOG_POLL_MS = 15000
// A restart is not proof of a fix. While one is still unproven the budget
// shortens to this, for GPS_WATCHDOG_MAX_FAST_RETRIES tries, and then backs off
// to GPS_WATCHDOG_MS — a radio that is genuinely dead must not be torn down and
// rebuilt every 20 seconds for the rest of the trip. On 2026-08-31 the first
// restart delivered one 1615m cell-tower fix and wedged again, and the rider
// waited a second full 60s window for the restart that actually worked.
const GPS_WATCHDOG_RETRY_MS = 20000
const GPS_WATCHDOG_MAX_FAST_RETRIES = 2
// Restarts since the last fix actually arrived. Reset by handlePositionUpdate,
// which is the only proof the stream is alive.
let nativeGpsRestartsSinceLastFix = 0
// How old the last fix may be and still be worth re-running to fill the boot
// card left by a mid-trip replan. Two minutes: long enough to cover the GPS
// wedge that produced the 2026-08-31 blank screen, short enough that it can
// never place the rider at a previous trip's position.
const SEED_PROGRESS_MAX_AGE_MS = 120000

// Fixes handlePositionUpdate has turned away as unusable this page load
// (75.1). Counted so the day file can say whether any producer ever emits
// one — no ride has shown it yet — without logging every one of a 1 Hz run.
let rejectedFixCount = 0

function noteRejectedFix(position: GeolocationPosition) {
  rejectedFixCount += 1
  // The first, then one per minute of a 1 Hz stream of them.
  if (rejectedFixCount !== 1 && rejectedFixCount % 60 !== 0) return
  const c: any = position?.coords
  // Stringified: NaN and Infinity become null in the JSON the log ships.
  recordSessionEvent('position-rejected', {
    accuracy: String(c?.accuracy),
    count: rejectedFixCount,
    latitude: String(c?.latitude),
    longitude: String(c?.longitude),
    source: (position as TaggedPosition)?.source ?? null
  })
}

// Fixes handlePositionUpdate stored but held the trip still on (80.1:
// accuracy above COARSE_FIX_HOLD_M). Same cadence as noteRejectedFix, so a
// Precise-Location-off phone's 1 Hz run of them costs one line a minute.
let heldCoarseFixCount = 0

function noteHeldCoarseFix(position: GeolocationPosition) {
  heldCoarseFixCount += 1
  if (heldCoarseFixCount !== 1 && heldCoarseFixCount % 60 !== 0) return
  recordSessionEvent('position-held-coarse', {
    accuracy: position.coords.accuracy,
    count: heldCoarseFixCount,
    source: (position as TaggedPosition)?.source ?? null
  })
}

function stopGpsWatchdog() {
  if (session.gpsWatchdogIntervalId) {
    clearInterval(session.gpsWatchdogIntervalId)
    session.gpsWatchdogIntervalId = null
  }
}

/**
 * Poll the feeds the boarding board is built from: the trip query for every
 * upcoming transit leg (refreshLiveLegTimes), the boarding route's vehicles
 * while the rider is on foot or bike toward it, and the boarding stop's
 * departures (backlog 38.2). The CALLER owns the throttle — the tick and the
 * live board timer both claim `session.lastLiveLegTimesAt` before calling, so
 * the two can never both poll inside one LIVE_LEG_TIMES_INTERVAL_MS.
 *
 * Reads only what it is handed plus `earlyAlight`, so the timer can run it off
 * the store (the last tick's route match and progress) when no fix is coming.
 */
function pollBoardingFeeds(
  dispatch: any,
  getState: any,
  {
    itinerary,
    legIndex,
    nowMs,
    waitingAtBoardingStop
  }: {
    itinerary: Itinerary
    legIndex: number
    /** The tick's clock (simulated in a simulation), for the service date. */
    nowMs: number
    waitingAtBoardingStop: boolean | undefined
  }
): void {
  dispatch(refreshLiveLegTimes())

  // While the rider is on an access leg nothing else polls the boarding
  // route's vehicles — startVehicleTracking runs only on transit legs —
  // so the board-vehicle alert would starve without its own poll.
  // Same 20s cadence as the rest of this block; the api layer's URL
  // throttle absorbs any overlap. Read-only: no vehicle MATCHING happens
  // while walking, this only fills the store the alert reads from.
  //
  // A rider who got off EARLY at an on-route stop (8.11) is in exactly the
  // position this poll was written for — on foot, heading for their next
  // bus — but the matcher is still on the transit leg they stepped off, so
  // neither the WALK/BICYCLE test nor findBoardLegIndex from that index
  // would name the right leg. `goMode.earlyAlight` is how this path is
  // entered from there, and it is why the search starts one leg on: the
  // leg the matcher favours IS a transit leg, and it is the one they just
  // left.
  const accessLegNow: any = itinerary.legs[legIndex]
  const alightedEarlyHere =
    getState().otp?.goMode?.earlyAlight?.legIndex === legIndex
  if (
    accessLegNow?.mode === 'WALK' ||
    accessLegNow?.mode === 'BICYCLE' ||
    alightedEarlyHere
  ) {
    const pollBoardLegIndex = findBoardLegIndex(
      itinerary.legs,
      alightedEarlyHere ? legIndex + 1 : legIndex
    )
    const pollBoardRouteId =
      pollBoardLegIndex >= 0
        ? getLegRouteId(itinerary.legs[pollBoardLegIndex])
        : null
    if (pollBoardRouteId) {
      dispatch(getVehiclePositionsForRoute(pollBoardRouteId))
    }
  }

  // Re-poll the boarding stop's departures — the trip-start snapshot goes
  // stale, and an earlier bus only ever shows up here. The poll runs through
  // the platform wait as well, after the trip has stepped onto the bus leg
  // (26.1: on 09-22 it stopped at 08:19:05 and the board time fell back to
  // the trip query's schedule at 08:22:09). The departure ANCHOR keeps its
  // own, narrower gate in the tick — see boardingStopToPoll.
  const pollStopId = boardingStopToPoll(
    itinerary.legs[legIndex],
    itinerary.legs[legIndex + 1],
    waitingAtBoardingStop
  )
  if (pollStopId) {
    // The departures this poll is for are the boarding leg's, so it asks for
    // that leg's service day, not the clock's (75.2) — between midnight and
    // 03:30 the clock's is yesterday's, which lists the same trip id at the
    // same time a day early.
    const pollLeg = [
      itinerary.legs[legIndex + 1],
      itinerary.legs[legIndex]
    ].find((l: any) => l?.transitLeg && l.from?.stop?.gtfsId === pollStopId)
    try {
      dispatch(
        findStopTimesForStop({
          date: legServiceDate(
            pollLeg,
            nowMs,
            getState().otp.config.homeTimezone
          ),
          forceFetch: true,
          stopId: pollStopId
        })
      )
    } catch {
      // Best-effort; the anchor uses whatever is in the store.
    }
  }
}

function stopLiveBoardTimer() {
  if (session.liveBoardTimerId) {
    clearInterval(session.liveBoardTimerId)
    session.liveBoardTimerId = null
  }
}

/**
 * The live board timer (backlog 38.2). The board polls above used to run only
 * inside handlePositionUpdate, so on 2026-09-30 (`muomy26h-g1zujp`) the stop
 * poll went from every ~20 s to 17:07:03 and 17:08:03 once fixes stopped
 * under the station canopy — each riding a GPS watchdog restart's forced fix.
 * This keeps the cadence when the fixes stop; while they flow it stands
 * aside (shouldTimerPollLiveBoard), because the tick also runs the departure
 * anchor off the same answer.
 *
 * ONE per trip, and it must not outlive it — 2026-08-28 burned 88 minutes
 * past arrival on an interval that lived outside the tick. So: replaced
 * (never stacked) on every startGoModeTracking, cleared by endGoMode and by
 * the arrival quiesce, and on any tick that finds the trip inactive, arrived,
 * or the session no longer holding THIS interval it clears itself.
 */
function startLiveBoardTimer(dispatch: any, getState: any) {
  stopLiveBoardTimer()
  const id: ReturnType<typeof setInterval> = setInterval(() => {
    const goMode = getState().otp?.goMode
    if (
      session.liveBoardTimerId !== id ||
      !goMode?.isActive ||
      goMode.arrivedAt != null
    ) {
      clearInterval(id)
      if (session.liveBoardTimerId === id) session.liveBoardTimerId = null
      return
    }
    const itinerary = goMode.activeItinerary
    const legIndex = goMode.routeMatch?.legIndex
    const nowMs = Date.now()
    if (
      !shouldTimerPollLiveBoard({
        arrived: false,
        isActive: true,
        lastPollAtMs: session.lastLiveLegTimesAt,
        lastPositionAtMs: session.lastPositionTickAt,
        legIndex,
        legs: itinerary?.legs,
        nowMs,
        pollIntervalMs: LIVE_LEG_TIMES_INTERVAL_MS,
        replay: isReplayActive(),
        simulation: session.simulationActive
      })
    ) {
      return
    }
    session.lastLiveLegTimesAt = nowMs
    pollBoardingFeeds(dispatch, getState, {
      itinerary,
      legIndex: legIndex as number,
      nowMs,
      waitingAtBoardingStop: goMode.progress?.waitingAtBoardingStop
    })
  }, LIVE_BOARD_TIMER_MS)
  session.liveBoardTimerId = id
}

// Reroute-snapshot capture interval (recording only). Periodically records the
// "alternatives to finish the trip" as a request/response pair so a replay can
// surface them by timestamp for debugging. See captureRerouteSnapshot.
// How often to capture; each tick is a real isolated plan() call.
const REROUTE_SNAPSHOT_INTERVAL_MS = 90000

// ...and how often while the rider is settled: verifiably aboard a vehicle,
// with the match confirmed and the position on the route's own shape.
//
// The snapshot is a RECORDING, not a probe — nothing consumes REROUTE_SNAPSHOT
// and no reducer handles it — but recording is not free: every tick is a real
// isolated plan() call from a phone on cellular, plus a 200-580 KB debug-log
// payload. On 2026-09-01's third ride 14 fired in 21 minutes, seven of them
// while the rider was CONFIRM_VEHICLE-confirmed aboard a moving bus on I-35W,
// against ONE real reroute all ride. Alternatives-to-finish-the-trip is the
// least interesting question that can be asked of a rider who is sitting on
// their bus and on their line; the onboard alight snapshots cover what is
// interesting there. So the cadence stretches rather than stopping — the
// record stays continuous, at a quarter of the cost.
const REROUTE_SNAPSHOT_RIDING_INTERVAL_MS = 360000

// Wall-clock throttle for re-polling live transit leg times off GTFS-realtime.
// handlePositionUpdate fires on every GPS/simulation tick (as fast as ~1s), but
// re-fetching each upcoming trip's schedule that often is wasteful — 20s keeps
// the overview current without hammering OTP. Reset to 0 per trip so the first
// tick fetches immediately.
const LIVE_LEG_TIMES_INTERVAL_MS = 20000

/**
 * The live-times / boarding-feed poll's throttle: the clock to stamp the poll
 * with when one is due, else null.
 *
 * Live, the wall clock — shared with the live board timer. In a replay the SIM
 * clock (75.32): every read the poll makes (the trip queries, the boarding
 * route's vehicles, the boarding stop's departures) is answered from the
 * fixture at the sim clock, so 20 s of sim time is the phone's cadence at any
 * replay speed. In a replay a stamp ahead of the sim clock (a wall-clock
 * stamp met by the replay of an earlier day) is spent, not a wait; live, the
 * rule is the one it always was.
 */
function liveLegTimesPollDue(tickNowMs: number): number | null {
  const replaying = isReplayActive()
  const nowMs = replaying ? tickNowMs : Date.now()
  const since = nowMs - session.lastLiveLegTimesAt
  return since > LIVE_LEG_TIMES_INTERVAL_MS || (replaying && since < 0)
    ? nowMs
    : null
}

// Radius base for a picker the RIDER reads — the boarding prompt and the
// onboard flow's discovery. Deliberately far wider than the matcher's 80/200 m:
// a picker offers candidates for a person to recognise, so a bus listed in
// error costs a glance, while one omitted is the failure the rider reported on
// 2026-09-13 (train 76 m away, "No buses detected nearby"). GTFS-RT frames also
// arrive well behind the vehicle — the 11:36 Green Line frames were stamped
// 60-70 s old, beyond what speedAdjustedRadius's lag term covers.
const PICKER_RADIUS_METERS = 750

// Quiet access-leg replans that keep coming back empty (fetch failed, or the
// never-force-a-route-change picker rejected everything) are counted but
// settle silently: the ROUTE_DEVIATION notification already fired and the
// ever-present TripSheet ("View trip & other ways") is the rider's escape
// hatch — prompting again would be redundant. The streak (scoped AND fallback
// both came up empty) is kept as bookkeeping for the debug log.

// The scoped access replan (GPS → boarding stop, single mode) is a
// point-to-stop query — OTP rarely returns more than 2 distinct paths and the
// picker takes the fastest anyway, so 3 keeps the fetch light.
const ACCESS_REPLAN_NUM_ITINERARIES = 3

/**
 * The time format every NOW-anchored Go Mode plan request uses. Backlog 18.4.
 *
 * `coreUtils.time.OTP_API_TIME_FORMAT` is `"HH:mm"`, so a re-plan issued at
 * 18:26:55.685 asked OTP for `time: "18:26"` and OTP — answering the question
 * it was asked — returned an itinerary starting at 18:26:00. The plan was 0-59
 * s stale before it was rendered, and `determineTripStatus` / `computeCurrentDelay`
 * faithfully reported the rider as `behind` by exactly the flooring: +55.707 s
 * on that one, +49.105 s on ride 2's 21:35:51 swap. All 35 `REROUTE_SNAPSHOT`s
 * on that ride and all 17 on the other show the same 1:1 with no exception.
 *
 * OTP is innocent and accepts seconds. Measured twice, both read-only and
 * serial:
 *
 *   desktop OTP 127.0.0.1:8090 (2026-09-18) — "18:26" -> 18:26:00,
 *     "18:26:55" -> 18:26:55, "18:26:30" -> 18:26:30
 *   PRODUCTION https://api.transit-nav.com:9966/otp/gtfs/v1 (2026-09-22),
 *     bike-only, numItineraries 1, 44.82517,-93.290862 -> 44.816546,-93.30986 —
 *     `time: "14:26"` -> startTime 14:26:00, `time: "14:26:55"` -> 14:26:55
 *
 * Used ONLY where the anchor is the present instant. A query anchored to a
 * FUTURE bus arrival (the riding branch of `currentPositionOrigin`, the
 * arrive-by target, the onboard alight candidates) keeps `OTP_API_TIME_FORMAT`:
 * flooring is conservative there, and the rider's own minute picker in
 * `plan.js` is a minute by construction.
 *
 * Do NOT "fix" this by editing `node_modules/@opentripplanner/core-utils`.
 */
const GO_MODE_API_TIME_FORMAT = 'HH:mm:ss'

// A single wild GPS fix (urban multipath) can put the matched distance
// kilometers off-route for one tick — 5836 m mid-ride on 7/22, while riding
// the bus dead on its line. Deviation handling only sees a distance that
// exceeded reality on the PREVIOUS tick too, so one-tick glitches vanish and
// sustained drift passes through one tick late.

// Auto-anchor bookkeeping (see the throttled block in handlePositionUpdate).
// The rider's explicit departure pick (or "Reset to planned") must never be
// fought by the auto-anchor, so a manual selectDeparture locks auto-anchoring
// off for the current boarding. session.lastAutoAnchorMs lets the anchor keep chasing
// the live feed while the current override is its own.

// The boarded-earlier replan retries per boarding (spaced, capped) rather than
// one-shot: a single lost fetch used to strand the whole ride on the planned
// bus's times. Success ends the loop naturally — the applied itinerary boards
// the actual trip, so the trigger condition itself disappears.
const EARLY_BOARD_REPLAN_RETRY_MS = 60000
const EARLY_BOARD_REPLAN_MAX_ATTEMPTS = 3

// Identity (leg + cue index) of the turn currently on the sticky card, so it is
// re-posted only when the turn itself changes — once per turn, not once per GPS
// tick. Null when no card is showing.

// What the sticky pacing card last showed (see pacing-card.ts). Null when no
// card is showing.

// The boarding being watched for departure jumps, and what the rider was last
// told about it (see departure-drift.ts). Module state for the same reason
// session.lastPacingCard is: it must survive a tick but never a trip.

// A leg transition is side-effectful (vehicle tracking, GPS interval restart,
// departure-override reset), so it must run once per leg. The route match is
// recomputed from raw position on every tick and cannot carry that fact.

// How long the rider must stay off-route before the sticky "riding" fact is
// dropped. GPS noise and tunnels produce transient off-route ticks; only a
// sustained departure means the rider genuinely left the vehicle.
const RIDING_OFFROUTE_CLEAR_MS = 90000

// A reroute fetch must always settle: a fetch killed by a WebView suspension
// (app backgrounded mid-flight) can otherwise pin reRoute.status at
// 'searching' forever, silently blocking every future missed-bus auto-update
// (this stranded the 7/13 trip for two hours).
const REROUTE_FETCH_TIMEOUT_MS = 45000
// Wall-clock age past which a 'searching' reroute is declared stuck and
// cleared by the position tick — covers the timeout timer itself being lost
// to a suspension.
const REROUTE_STUCK_MS = 90000

// Minimum progress along a transit leg before GPS alone establishes
// aboard-ness. isOnRoute is true within 250m of the leg — including while
// still waiting at the boarding stop — so require clear movement along the

// A single recorded GPS fix from a replay fixture (see build-fixture.js).
interface ReplayGpsFix {
  accuracy?: number | null
  heading?: number | null
  lat: number
  lon: number
  speed?: number | null
  tMs: number
}

let simulationSpeedMultiplier = 1

// Trip replay: the transit route currently being tracked. During replay the
// wall-clock 15s vehicle poll is disabled; vehicle snapshots are instead
// refreshed from this route on each simulated GPS tick (see
// scheduleNextSimulationPoint) so the series stays aligned to the sim clock.
let replayTrackedRouteId: string | null = null

// Trip replay: the recorded itinerary swaps still ahead of the sim clock,
// oldest first (75.30). Set by replayTrip, drained by the GPS scheduler at
// each swap's own time — see applyReplaySwap.
let replaySwapQueue: RecordedSwap[] = []

/**
 * Get the current time for Go Mode calculations.
 * During simulation, returns the simulated clock time (accumulated from schedule delays).
 * During live GPS tracking, returns real wall-clock time.
 */
function getCurrentTime(): Date {
  if (session.simulationActive && session.simulatedTimeMs > 0) {
    return new Date(session.simulatedTimeMs)
  }
  return new Date()
}

/**
 * The tick's clock, for display code that must agree with it. Real ride: the
 * wall clock. GPS simulation / `__advanceSimulatedTime`: the simulated clock,
 * so a countdown rendered from this cannot disagree with the stage the tick
 * stored (backlog 10.4). Read-only; nothing here is dispatched.
 *
 * `getCurrentTime()` in milliseconds, with the wall reading taken from
 * `Date.now()`: the same instant on a ride, and the read the notification
 * dedupe and the card used before they moved onto this clock (75.29), so a
 * suite that pins `Date.now` still pins them.
 */
export function goModeNowMs(): number {
  if (session.simulationActive && session.simulatedTimeMs > 0) {
    return session.simulatedTimeMs
  }
  return Date.now()
}

// The same clock for modules that cannot import this one (apiV2 70.3, the
// notification ids and dedupe, the reducer's eviction and dismissal — 75.29).
registerGoModeClock(goModeNowMs)

/**
 * The rider's own measured cycling speed for a plan query, or null when there
 * is not enough evidence to improve on the profile / engine default.
 *
 * One reading, shared by every re-plan builder, so two plans issued seconds
 * apart cannot time the same bike leg differently. The samples themselves are
 * collected on the tick (handlePositionUpdate) and only while the rider is
 * actually on a bike leg — see rider-speed.ts for why this is a rolling median
 * of moving fixes and not `position.coords.speed`.
 *
 * Both series go in. The five-minute median leads; `riderSpeedAnchor` — the
 * ride's own cruising pace — keeps it from falling below 0.7x of that when the
 * rider is merely stuck, which on 2026-09-15 had every downtown re-plan timed
 * for a 2 m/s cyclist (backlog 16.1).
 */
function observedBikeSpeedMps(): number | null {
  return estimateBikeSpeedMps(
    session.riderSpeedSamples,
    getCurrentTime().getTime(),
    session.riderSpeedAnchor
  )
}

const { randId } = coreUtils.storage

// Action types
export const ADD_NOTIFICATION = 'ADD_NOTIFICATION'
// Recording only, like REROUTE_SNAPSHOT below: no reducer consumes it. It
// exists so the daemon can see the current-leg card and the tick pipeline
// disagreeing about which departure the rider is travelling to — see 16.3.
export const CARD_DEPARTURE_MISMATCH = 'CARD_DEPARTURE_MISMATCH'
// Recording only, like CARD_DEPARTURE_MISMATCH: no reducer consumes it. It
// exists so the OTP-side question behind 21.1 — why trip.stoptimesForDate and
// stop.stoptimesForPatterns publish different realtime moments for the same
// (stop, trip) in the same second — can be measured on the next ride instead
// of inferred from a screenshot.
export const BOARD_TIME_SOURCE_DISAGREEMENT = 'BOARD_TIME_SOURCE_DISAGREEMENT'
export const CLEAR_RIDING = 'CLEAR_RIDING'
/**
 * Recording only, like BOARD_TIME_SOURCE_DISAGREEMENT: no reducer consumes it.
 * The riding fact started (`on: true`) or stopped being held by its bus while
 * the rider was off the leg's shape — a road detour with the rider aboard
 * (backlog 47.1). Emitted on the edge only, so the stream shows when the hold
 * engaged, what the time-aligned distance was, and why it let go.
 */
export const RIDING_VEHICLE_HOLD = 'RIDING_VEHICLE_HOLD'
export const CLEAR_VEHICLE_MATCH = 'CLEAR_VEHICLE_MATCH'
export const CONFIRM_VEHICLE = 'CONFIRM_VEHICLE'
export const DISMISS_BOARDING_PROMPT = 'DISMISS_BOARDING_PROMPT'
/**
 * Recording only — no reducer consumes it, and it is deliberately absent from
 * create-otp-reducer's goMode delegation list (the trap where a new goMode
 * type is silently dropped does not apply to a type no reducer handles; same
 * as RESUME_GO_MODE and CARD_DEPARTURE_MISMATCH).
 *
 * It exists because "clicking does nothing" was unfalsifiable (17.11). On
 * 2026-09-15 15:53:50 the rider reported exactly that and the stream held
 * nothing between a LOCATION_CHANGE at 15:53:41 and a SET_MOBILE_SCREEN at
 * 15:53:54 — no record that a tap had happened at all, so the most likely
 * explanation (a 20 s FIND_FEEDS timeout in flight across that window) stayed
 * inference. One entry per tap on a control Go Mode owns, carrying the
 * control's name; every payload here is a handful of scalars.
 */
export const GO_MODE_CONTROL_TAP = 'GO_MODE_CONTROL_TAP'
// Recording only, like REROUTE_SNAPSHOT: no reducer consumes either, they
// exist to put a request/response pair in the debug stream for build-fixture.
export const ONBOARD_CANDIDATE_SNAPSHOT = 'ONBOARD_CANDIDATE_SNAPSHOT'
/**
 * Recording only, like GO_MODE_CONTROL_TAP: no reducer consumes it, and the
 * whole payload is scalars so the debug-log middleware keeps it verbatim
 * without the full-capture whitelist (and therefore on every ride, recorded or
 * not).
 *
 * It exists because the storm counter cannot see the app's own re-plans.
 * `ride-watch`'s `reroute-storm` rule counts `START_REROUTE` records with
 * `autoApply: true` (ride_watch.py:5685) — and the quiet access-leg re-plan,
 * which is the busiest automatic re-plan there is, never dispatches one: it
 * fetches in an isolated thunk and goes straight to `beginGoMode`. On
 * 2026-09-21 that made three automatic re-plans in 61 s completely invisible
 * to the daemon (backlog 24.3 / 17.9d): the 16:36-16:40 window contains ZERO
 * `START_REROUTE` of any reason, only three `ONBOARD_CANDIDATE_SNAPSHOT
 * {reason: quiet-replan-full}` + `START_GO_MODE` pairs — and even those are
 * gated on trip recording being switched on.
 *
 * One entry per AUTOMATIC re-plan verdict, accepted or refused, naming the
 * reason. The rider's own re-plans keep their existing `START_REROUTE
 * {autoApply: false}`, so the two remain distinguishable. They never reach
 * this record: `replanFromAboard` judges a splice here only on its
 * `options.autoApply` branch, and the rider's two callers (`rider-reroute`,
 * `rider-picked-bus`) take the explicit branch, which hands the choice to the
 * onboard panel instead (pinned by onboard-flow.ts; backlog 25.6).
 */
export const AUTO_REPLAN = 'AUTO_REPLAN'
/**
 * Recording-only: one entry per `retargetPlanToDeparture` call, at EVERY exit,
 * so a ride shows whether the card's bus and the itinerary's bus were
 * reconciled (backlog 43.2, the evidence 23.3 is scored on). Its verdicts used
 * to go to `console.log`, which the debug sink does not carry (it wraps only
 * `warn` and `error`, `debug-log.js`), so on 2026-10-08 `muzyhpwb-smc0nt` the
 * stream held no record of the two re-targets that did not happen.
 *
 * No reducer reads it — the debug-log middleware records every plain action
 * before any reducer sees it, the same as AUTO_REPLAN. Scalars only. Its rate
 * is bounded by its callers: the anchor's (inside the 20 s live-poll throttle,
 * one per `SET_DEPARTURE_OVERRIDE {source: anchor}`) and the rider's tap.
 *
 * `verdict`: `reset` (no departure to follow), `inactive` (no live trip or no
 * legs), `aboard` (23.2), `no-stop` (not walking into a boarding), `no-run`
 * (the stop feed names no run for it), `no-candidate` (the splice declined —
 * e.g. already on that run), `refused-overrun` (16.2, the access leg ends
 * after the bus), `applied`.
 */
export const PLAN_RETARGET = 'PLAN_RETARGET'
// Recording only, like PLAN_RETARGET: whether the rider makes the held run
// (riderMakesRun, 23.3 + 53.2a) and each later stop of it tried (53.2b).
export const HELD_RUN_VERDICT = 'HELD_RUN_VERDICT'
export const HELD_RUN_LATER_STOP = 'HELD_RUN_LATER_STOP'
// Recording only (scalars, no reducer): what one aboard get-off check
// concluded — `why` is compareAlightOffer's or `plan-dead:<reason>` — with how
// many of its plans answered and whether the planned stop's did (56.1,
// 2026-10-19: four verifies had to infer `no-baseline` from timeouts).
export const ABOARD_CHECK_VERDICT = 'ABOARD_CHECK_VERDICT'
/**
 * Recording only, like AUTO_REPLAN: no reducer consumes it, so it is
 * deliberately absent from create-otp-reducer's goMode delegation list, and
 * its payload is scalars. An automatic re-plan that had no fix good enough to
 * start from (51.3: within `FIX_ACCURACY_MAX_M` and `REPLAN_ORIGIN_MAX_AGE_MS`)
 * waits instead of planning from a bad one. One record when the wait begins
 * (`phase: 'wait'`, with the accuracy of the fix it refused) and one when a
 * usable fix ends it (`phase: 'resume'`, with how long it waited and the fix
 * it took) — never one per tick. For `missed-bus` and `quiet-replan` the
 * resume is the re-plan going out; for `stale-plan-origin` it is the start
 * check being answered, which may well find the plan is fine.
 */
export const REPLAN_ORIGIN_WAIT = 'REPLAN_ORIGIN_WAIT'
export const PAUSE_GPS_SIMULATION = 'PAUSE_GPS_SIMULATION'
export const REROUTE_SNAPSHOT = 'REROUTE_SNAPSHOT'
/**
 * The faster-route card (56.1, cycle 25 B2): SET puts an offer up (or updates
 * the one up in place, same `offerId`), CLEAR takes it down. Both are handled
 * by the goMode reducer and so are in create-otp-reducer's delegation list.
 */
export const SET_FASTER_ROUTE_OFFER = 'SET_FASTER_ROUTE_OFFER'
export const CLEAR_FASTER_ROUTE_OFFER = 'CLEAR_FASTER_ROUTE_OFFER'
/**
 * Recording only, like AUTO_REPLAN: no reducer consumes it, so it is
 * deliberately absent from create-otp-reducer's goMode delegation list, and
 * its payload is scalars so the debug-log middleware keeps it on every ride,
 * recorded or not. One entry per change in an offer's life:
 *
 *   outcome   offered | switched | kept | expired
 *   why       (expired) board-time | not-seen | replaced | plan-changed |
 *             arrived | trip-ended
 *   kind      faster | lessBike | aboard
 *   savingMin, bikeSavedKm, addedBikeKm, laterMin, route, routeSet, source
 *   push      (offered) sent | replaced | none — `replaced` is a push sent
 *             over an earlier one on the same native id
 *   offers, pushes   the ride's running totals after this entry
 *
 * The ride-watch report reads these (B3); a switch that then arrives later is
 * what its storm rule looks for.
 */
export const FASTER_ROUTE_OFFER = 'FASTER_ROUTE_OFFER'
/**
 * Auto mode (65.2, cycle 36 B2), all three handled by the goMode reducer and
 * so in create-otp-reducer's delegation list:
 *
 *   SET_AUTO_MODE  the rider's chip / preset sheet: { on, preset, source }
 *   AUTO_SWITCH    one entry per no-tap decision that had a pick — scalars,
 *                  so the debug log keeps it on every ride:
 *     outcome   switched | undone | held
 *     why       (held) confirming | weak-bar | cap | switch-back;
 *               (undone) rider
 *     preset, aboard, fromRouteSet, toRouteSet, route, stop, savingMin,
 *     bikeSavedKm, changesSaved, switches, push (sent | none), undoUntilMs,
 *     switchId
 *   SET_AUTO_UNDO  the Undo on the card ({ undo }), or its lapse
 *                  ({ undo: null, switchId })
 */
export const SET_AUTO_MODE = 'SET_AUTO_MODE'
export const AUTO_SWITCH = 'AUTO_SWITCH'
export const SET_AUTO_UNDO = 'SET_AUTO_UNDO'
export const REPAIR_LEG_GEOMETRY = 'REPAIR_LEG_GEOMETRY'
export const RESUME_GO_MODE = 'RESUME_GO_MODE'
export const RESUME_GPS_SIMULATION = 'RESUME_GPS_SIMULATION'
export const SET_ARRIVED = 'SET_ARRIVED'
export const SET_DEPARTURE_OVERRIDE = 'SET_DEPARTURE_OVERRIDE'
export const SET_EARLY_ALIGHT = 'SET_EARLY_ALIGHT'
/**
 * What a boarded-earlier swap replaced (77.3), or null — see
 * util/go-mode/false-board-undo. Reduced (create-otp-reducer delegates it).
 */
export const SET_BOARDED_EARLIER_STASH = 'SET_BOARDED_EARLIER_STASH'
export const SET_GO_MODE_ACTIVE_LEG = 'SET_GO_MODE_ACTIVE_LEG'
export const SET_GO_MODE_BACKGROUNDED = 'SET_GO_MODE_BACKGROUNDED'
export const SET_MAP_FOLLOW = 'SET_MAP_FOLLOW'
/**
 * The near-destination dwell started or stopped (12.17): payload is the
 * NearDestination the minute is counting from, or null. Dispatched only on a
 * change, so a ride shows one at 75 m and at most one when it ends.
 */
export const SET_NEAR_DESTINATION = 'SET_NEAR_DESTINATION'
/**
 * Recording only, like GO_MODE_CONTROL_TAP: no reducer consumes it, so it is
 * deliberately absent from create-otp-reducer's goMode delegation list, and
 * its payload is scalars so the debug-log middleware keeps it verbatim on
 * every ride. One entry per touch gesture that moved the Go Mode map while it
 * was following: which camera handler fired (drag / rotate / zoom), the
 * fingers down then and at most, the zoom change, and whether following
 * survived. It exists because a pinch that cancelled follow (48.1) could not
 * be told from a drag in the stream.
 */
export const MAP_FOLLOW_GESTURE = 'MAP_FOLLOW_GESTURE'
/**
 * Recording only (59.1): the map's render loop caught a throwing frame and
 * kept drawing (lib/util/go-mode/map-render-guard.ts). Before the guard, one
 * such throw froze the map for the rest of the session. At most one per 60 s;
 * `suppressed` counts the recoveries in between.
 */
export const MAP_RENDER_RECOVERED = 'MAP_RENDER_RECOVERED'
export const SET_BOARDING_SEARCHING = 'SET_BOARDING_SEARCHING'
// Whether the last vehicle search for the picker FAILED, as opposed to
// honestly finding nothing. Must also appear in create-otp-reducer's explicit
// goMode case list or it is silently dropped.
export const SET_BOARDING_SEARCH_FAILED = 'SET_BOARDING_SEARCH_FAILED'
// "On a different bus?" (51.1): the boarding sheet opened from the waiting or
// access card to name a bus the plan does not hold, and the sheet's own error
// line. Both MUST also appear in create-otp-reducer's explicit goMode case
// list or they are silently dropped.
export const OPEN_CHOOSE_BUS = 'OPEN_CHOOSE_BUS'
export const SET_CHOOSE_BUS_ERROR = 'SET_CHOOSE_BUS_ERROR'
export const SET_RIDING = 'SET_RIDING'
export const SET_PLAN_STOP_OFFER = 'SET_PLAN_STOP_OFFER'
export const SET_LIVE_LEG_TIMES = 'SET_LIVE_LEG_TIMES'
export const SET_NOTIFICATION_CONFIG = 'SET_NOTIFICATION_CONFIG'
export const SET_TRACKING_ERROR = 'SET_TRACKING_ERROR'
export const SET_TRANSIT_LEG_ENTERED = 'SET_TRANSIT_LEG_ENTERED'
export const SET_LEG_TURN_CUES = 'SET_LEG_TURN_CUES'
export const SET_TURN_CUE_DEFAULT = 'SET_TURN_CUE_DEFAULT'
export const SHOW_BOARDING_PROMPT = 'SHOW_BOARDING_PROMPT'
export const START_GO_MODE = 'START_GO_MODE'
export const START_GPS_SIMULATION = 'START_GPS_SIMULATION'
export const STOP_GO_MODE = 'STOP_GO_MODE'
export const STOP_GPS_SIMULATION = 'STOP_GPS_SIMULATION'
export const TOGGLE_MAP_FOLLOW = 'TOGGLE_MAP_FOLLOW'
export const TRANSITION_LEG = 'TRANSITION_LEG'
export const UPDATE_NEARBY_VEHICLES = 'UPDATE_NEARBY_VEHICLES'
export const UPDATE_POSITION = 'UPDATE_POSITION'
export const UPDATE_PROGRESS = 'UPDATE_PROGRESS'
export const UPDATE_ROUTE_MATCH = 'UPDATE_ROUTE_MATCH'
export const UPDATE_SIMULATION_PROGRESS = 'UPDATE_SIMULATION_PROGRESS'
export const UPDATE_TRACKING_INTERVAL = 'UPDATE_TRACKING_INTERVAL'
export const UPDATE_VEHICLE_MATCH = 'UPDATE_VEHICLE_MATCH'

// Live re-route action types
export const CLEAR_REROUTE = 'CLEAR_REROUTE'
export const SET_REROUTE_RESULT = 'SET_REROUTE_RESULT'

// Round trip (see util/go-mode/round-trip.ts). Both MUST also appear in
// create-otp-reducer's explicit goMode case list or they are silently dropped.
export const SET_RETURN_COUNTDOWN = 'SET_RETURN_COUNTDOWN'
export const SET_ROUND_TRIP = 'SET_ROUND_TRIP'
export const START_REROUTE = 'START_REROUTE'

// "I'm already on the bus" onboard-flow action types. Both preview types MUST
// also appear in create-otp-reducer's explicit goMode case list or they are
// silently dropped (the reducer's `default` leaves state untouched).
export const BEGIN_ONBOARD_FLOW = 'BEGIN_ONBOARD_FLOW'
export const CLEAR_ONBOARD = 'CLEAR_ONBOARD'
export const CLOSE_ONBOARD_PREVIEW = 'CLOSE_ONBOARD_PREVIEW'
export const OPEN_ONBOARD_PREVIEW = 'OPEN_ONBOARD_PREVIEW'
export const SET_ONBOARD_CONFIRMING = 'SET_ONBOARD_CONFIRMING'
export const SET_ONBOARD_STOP_CHOICE = 'SET_ONBOARD_STOP_CHOICE'
export const ANSWER_ONBOARD_STOP_CHOICE = 'ANSWER_ONBOARD_STOP_CHOICE'
export const SET_ONBOARD_RESULT = 'SET_ONBOARD_RESULT'
export const SET_ONBOARD_STATUS = 'SET_ONBOARD_STATUS'
export const SET_ONBOARD_TRIP = 'SET_ONBOARD_TRIP'
export const SET_ONBOARD_VEHICLE = 'SET_ONBOARD_VEHICLE'
export const START_ONBOARD_OPTIMIZE = 'START_ONBOARD_OPTIMIZE'

// Simple action creators
// Types moved to util/go-mode/types.ts; re-exported so existing imports of
// `LiveLegTime` / `RidingState` from this module keep working.
export type {
  DepartureOverrideSource,
  LiveLegTime,
  RidingState
} from '../util/go-mode/types'

export const clearVehicleMatch = createAction(CLEAR_VEHICLE_MATCH)
export const dismissBoardingPrompt = createAction(DISMISS_BOARDING_PROMPT)
export const setBoardingSearching = createAction<boolean>(
  SET_BOARDING_SEARCHING
)
export const setBoardingSearchFailed = createAction<boolean>(
  SET_BOARDING_SEARCH_FAILED
)
export const showBoardingPromptAction = createAction(SHOW_BOARDING_PROMPT)
export const openChooseBusAction = createAction(OPEN_CHOOSE_BUS)
/** Why the last "On a different bus?" pick could not be resolved, and for
 * which route the rider named; null clears it. */
export const setChooseBusError = createAction<{
  kind: 'no-route' | 'no-trip'
  route: string
} | null>(SET_CHOOSE_BUS_ERROR)
export const startGoMode = createAction<{
  itinerary: Itinerary
  /** The rider's stops, when this is one segment of a multi-stop trip (43.1). */
  multiStop?: MultiStopPlan | null
  /** The rider started this trip (Start Trip), not a swap within one (65.2). */
  newTrip?: boolean
  /** Clock for the reducer's riding-fact age check (tests); Date.now otherwise. */
  nowMs?: number
  originalFrom?: any
  /** The return half, when this trip is the outbound leg of a round trip. */
  roundTrip?: RoundTripPlan | null
  units?: 'imperial' | 'metric'
}>(START_GO_MODE)
export const stopGoMode = createAction(STOP_GO_MODE)
/**
 * A trip picked up again after the page went away and came back — the marker a
 * RESUMED ride begins with, and the only record that it did.
 *
 * It changes no state: create-otp-reducer has already rebuilt the trip from
 * storage by the time this is dispatched, so there is nothing left to set (and
 * so, deliberately, nothing in goModeReducer and nothing in that reducer's
 * delegation list — the trap where a new goMode type is silently dropped does
 * not apply to a type no reducer handles).
 *
 * What it is FOR is the record. A resumed ride emitted no START_GO_MODE, so
 * build-fixture.js could not find where it began: the 2026-08-31 18:52 session
 * ran 104 minutes and was unreplayable, and it is the session that turned out
 * to matter most. The payload therefore carries the itinerary, exactly as
 * START_GO_MODE does, so the same builder can bracket a resumed ride from it —
 * and `arrivedAt`, because whether the trip it resumed was already OVER is the
 * first thing anyone reading that log needs to know.
 */
export const resumeGoMode = createAction<{
  arrivedAt: number | null
  itinerary: Itinerary
  resumed: true
}>(RESUME_GO_MODE)
export const updatePosition = createAction<GeolocationPosition>(UPDATE_POSITION)
export const updateRouteMatch = createAction<RouteMatchResult | null>(
  UPDATE_ROUTE_MATCH
)
export const updateProgress = createAction<TripProgress>(UPDATE_PROGRESS)

/**
 * The card's headline departure is not the one the tick's wait math is using.
 *
 * Recording only. Both numbers are defensible — the card resolves the soonest
 * departure the rider can catch at the boarding stop and then HOLDS it
 * (resolveCardDeparture), while the tick takes the override, else the planned
 * trip's live board epoch, else the plan — and on 2026-09-15 they parted
 * company for nine minutes with nothing to show for it: the card read 10:09
 * while UPDATE_PROGRESS carried effectiveDepartureMs 09:54:02 and
 * timeUntilNextDeparture 534.9 s. Silently picking one would have hidden that.
 */
export const recordCardDepartureMismatch = (info: {
  cardDepartureMs: number | null
  heldTripId: string | null
  reason: string
  tickDepartureMs: number | null
  /** The run the tick is on (38.1) — beside heldTripId. */
  tickTripId?: string | null
}) => ({
  payload: { ...info, tMs: getCurrentTime().getTime() },
  type: CARD_DEPARTURE_MISMATCH
})

/**
 * OTP's two live answers for the same boarding moment parted company.
 *
 * Recording only. 2026-09-21 08:26:24 (session mub9m39o-9pmdbh): for stop
 * `1:56831` and trip `1:1346052`, `trip.stoptimesForDate` said
 * `realtimeArrival == scheduledArrival == 08:26:00` under
 * `realtimeState: UPDATED`, while `stop.stoptimesForPatterns` in the same
 * second said `realtimeDeparture 08:31:27, departureDelay 327` — also UPDATED.
 * The client now prefers the stop-level value (backlog 21.1), but WHY the
 * server disagrees with itself is unmeasured, and a client that silently
 * picked one would have buried the evidence for a second time.
 *
 * One entry per refresh poll per leg whose two sources are more than
 * BOARD_SOURCE_DISAGREEMENT_MS apart; scalars only.
 */
export const recordBoardTimeDisagreement = (info: {
  deltaMs: number
  legIndex: number
  stopEpoch: number | null
  stopId: string | null
  tripEpoch: number | null
  tripId: string | null
}) => ({
  payload: { ...info, tMs: getCurrentTime().getTime() },
  type: BOARD_TIME_SOURCE_DISAGREEMENT
})
/**
 * The controls Go Mode owns, as a closed set: the stream (and the daemon rule
 * behind 17.11) matches on these names, so they must not be free-form.
 */
export type GoModeControl =
  | 'auto-arm'
  | 'auto-arm-cancel'
  | 'auto-arm-preset'
  | 'auto-ok'
  | 'auto-off'
  | 'auto-on'
  | 'auto-preset'
  | 'auto-undo'
  | 'choose-bus-open'
  | 'choose-bus-pick'
  | 'faster-route-keep'
  | 'faster-route-switch'
  | 'faster-route-view'
  | 'onboard-option-row'
  | 'onboard-preview-back'
  | 'onboard-preview-confirm'
  | 'onboard-stop-keep'
  | 'onboard-stop-skip'
  | 'onboard-variant-open'
  | 'pick-another-stop'

/**
 * "The rider touched this." Recording only (GO_MODE_CONTROL_TAP); the payload
 * is scalars, one entry per tap, so it is cheap enough to sit on every control
 * without thickening the stream.
 */
export const recordGoModeControlTap = (
  control: GoModeControl,
  fields: Record<string, boolean | number | string | null> = {}
) => ({
  payload: { ...fields, control, tMs: getCurrentTime().getTime() },
  type: GO_MODE_CONTROL_TAP
})

/**
 * Open the preview screen for one onboard alight option — the rider LOOKING at
 * it, which is what a tap on a row has always meant and never did (17.1).
 *
 * Changes nothing but `onboard.preview`: the list, the trip, the vehicle and
 * the candidate answers all stand, so `closeOnboardAlightPreview` returns to
 * the same options with no re-plan and no refetch.
 *
 * The dispatched payload names the option (index + stop id) instead of
 * carrying it — the reducer resolves it out of the live list — so the tap's
 * debug-stream entry is a handful of scalars rather than an itinerary.
 */
export function openOnboardAlightPreview(
  option: any,
  control: 'row' | 'variant' = 'row'
) {
  return function (dispatch: any, getState: any) {
    if (!option) return
    const options = getState().otp?.goMode?.onboard?.alightOptions || []
    const index = options.indexOf(option)
    const stopId = option.stopId ?? null
    dispatch(
      recordGoModeControlTap(
        control === 'variant' ? 'onboard-variant-open' : 'onboard-option-row',
        {
          index,
          optionCount: options.length,
          stopId,
          stopName: option.alightStopName || option.stopName || null
        }
      )
    )
    dispatch({
      payload: {
        control,
        index,
        stopId,
        tMs: getCurrentTime().getTime()
      },
      type: OPEN_ONBOARD_PREVIEW
    })
  }
}

/** "Back to options": drop the preview and nothing else. */
export function closeOnboardAlightPreview() {
  return function (dispatch: any, getState: any) {
    const onboard = getState().otp?.goMode?.onboard
    dispatch(
      recordGoModeControlTap('onboard-preview-back', {
        optionCount: (onboard?.alightOptions || []).length,
        stopId: onboard?.preview?.option?.stopId ?? null
      })
    )
    dispatch({ type: CLOSE_ONBOARD_PREVIEW })
  }
}

export const transitionLeg = createAction<{ legIndex: number }>(TRANSITION_LEG)

export const setLiveLegTimes =
  createAction<Record<number, LiveLegTime>>(SET_LIVE_LEG_TIMES)

// Replace one leg's missing/degenerate polyline with a slice of its trip's
// real shape, once the trip fetch that failed at itinerary-build time finally
// lands. Only ever an improvement: the dispatcher (refreshLiveLegTimes) fires
// it solely for a leg whose current geometry is unusable for matching.
export const repairLegGeometry = createAction<{
  legGeometry: { length: number; points: string }
  legIndex: number
}>(REPAIR_LEG_GEOMETRY)

// Epoch ms of the moment trip progress first read "completed" — the rider is
// at their destination and Go Mode shows the arrival card until they dismiss.
export const setArrived = createAction<number>(SET_ARRIVED)

/**
 * Replace the round-trip plan — after a live refresh adopted a later run of
 * the rider's own return, or (with null) when the trip stops being a round
 * trip. Never dispatched on a one-way trip.
 */
export const setRoundTrip = createAction<RoundTripPlan | null>(SET_ROUND_TRIP)

/** What the destination countdown has already said. See runReturnCountdown. */
export const setReturnCountdown = createAction<ReturnCountdownState | null>(
  SET_RETURN_COUNTDOWN
)

export const setRiding = createAction<RidingState>(SET_RIDING)
export const clearRiding = createAction(CLEAR_RIDING)
export const setPlanStopOffer = createAction<{ tripId: string } | null>(
  SET_PLAN_STOP_OFFER
)
/**
 * The rider got off early, at a stop still on the route (8.11). Drops the
 * riding fact AND records where they stepped off, which is what re-anchors the
 * next boarding — see the reducer case and handlePositionUpdate.
 */
export const setEarlyAlight = createAction<EarlyAlightRecord>(SET_EARLY_ALIGHT)
export const setBoardedEarlierStash = createAction<BoardedEarlierStash | null>(
  SET_BOARDED_EARLIER_STASH
)
export const addNotification = createAction<NotificationEvent>(ADD_NOTIFICATION)
export const setTrackingError = createAction<GeolocationPositionError | null>(
  SET_TRACKING_ERROR
)
export const toggleMapFollow = createAction(TOGGLE_MAP_FOLLOW)
// Idempotent "set" alongside the toggle: auto-disengage (map drag/rotate)
// must never race the follow button — dispatching false twice stays false.
export const setMapFollow = createAction<boolean>(SET_MAP_FOLLOW)
export const setNearDestination = createAction<NearDestination | null>(
  SET_NEAR_DESTINATION
)
// Recording only (MAP_FOLLOW_GESTURE), 48.1.
export const recordMapFollowGesture = createAction<{
  followKept: boolean
  handler: 'drag' | 'rotate' | 'zoom'
  maxTouches: number
  touches: number
  zoomDelta: number
}>(MAP_FOLLOW_GESTURE)
// Recording only (MAP_RENDER_RECOVERED), 59.1.
export const recordMapRenderRecovered = createAction<{
  message: string
  suppressed: number
}>(MAP_RENDER_RECOVERED)
export const setGoModeBackgrounded = createAction<boolean>(
  SET_GO_MODE_BACKGROUNDED
)

/**
 * The leg the rider tapped in the trip sheet, mirroring the planner's
 * activeLeg: the Go Mode map zooms to it and draws it as selected. null means
 * "no selection" — the map is back to the whole trip.
 */
export const setGoModeActiveLeg = createAction<number | null>(
  SET_GO_MODE_ACTIVE_LEG
)

const setTurnCueDefaultAction = createAction<boolean>(SET_TURN_CUE_DEFAULT)

/**
 * The rider's global turn-by-turn switch, from the Settings screen. Off is the
 * shipped default (rider ask 2026-09-01: *"turn off turn by turn unless it's
 * requested on a specific leg"*), so this is persisted under its OWN key —
 * inside `routingProfile` it would be wiped by any reset to the default profile
 * (actions/routing-profiles.ts), which is not what "reset my routing
 * preferences" should mean.
 */
export function setTurnCueDefault(enabled: boolean) {
  return function (dispatch: any): void {
    dispatch(setTurnCueDefaultAction(enabled))
    storeItem(TURN_CUE_STORAGE_KEY, { enabledByDefault: enabled })
  }
}

/**
 * Turn cues on (or off) for ONE leg of the running trip, from the trip sheet.
 * Wins over the global default in both directions. Deliberately not persisted:
 * it is scoped to this trip's leg indexes, and those stop meaning anything the
 * moment the itinerary changes.
 */
export const setLegTurnCues = createAction<{
  enabled: boolean
  legIndex: number
}>(SET_LEG_TURN_CUES)
export const updateTrackingInterval = createAction<{ interval: number }>(
  UPDATE_TRACKING_INTERVAL
)
/**
 * A bare epoch (or null) is the AUTO-ANCHOR's voice — the shape every caller
 * used before 12.15, and the reducer still reads it that way. `{ ms, source }`
 * says whose pick it is, which is the half that could not be reconstructed
 * after a resume.
 */
export const setDepartureOverride = createAction<
  | number
  | null
  | {
      ms: number | null
      source: DepartureOverrideSource
      /** The run the pick names, when known (29.3). */
      tripId?: string | null
    }
>(SET_DEPARTURE_OVERRIDE)

/**
 * The rider explicitly picked a departure (or reset to planned). Routes
 * through the same SET_DEPARTURE_OVERRIDE, but locks the auto-anchor off for
 * this boarding so it never fights the rider's choice.
 *
 * The lock is trip-session state and dies with the page, so the pick is also
 * stamped `source: 'rider'` in the store, where the session save can see it —
 * that stamp is what lets `resumeGoModeTrip` put this very lock back (12.15).
 */
export function selectDeparture(
  epochMs: number | null,
  tripId: string | null = null
) {
  return async function (dispatch: any) {
    session.manualDepartureLock = true
    // Which run that lock is for (82.1). A reset names none: the lock then
    // stands for the plan as it is, and goes with it.
    session.riderPickedTripId = epochMs == null ? null : tripGtfsId(tripId)
    dispatch(
      setDepartureOverride({
        ms: epochMs,
        source: 'rider',
        // A tap picks a BUS, not a minute (29.3): the departure row the tap
        // came from names its run, and the card and the tick follow that run's
        // live time from here on instead of freezing the tapped epoch.
        tripId: epochMs == null ? null : tripId
      })
    )
    // The rider's own pick moves the whole plan too, not just the headline
    // (23.3). A reset (`null`) moves nothing: it hands them back the plan's
    // own bus, which is where the itinerary already is.
    await dispatch(retargetPlanToDeparture(epochMs, 'rider', tripId))
  }
}

/**
 * The run a plan boards next: its first transit leg after `afterLegIndex`,
 * passing over any the trip has already ridden (82.1). A plan re-timed
 * part-way through a trip still carries the legs behind the rider.
 */
function nextBoardingTripId(
  legs: Leg[] | undefined,
  afterLegIndex = -1,
  riddenTripIds: Array<string | null> = []
): string | null {
  const next = (legs || []).find((leg, i) => {
    if (i <= afterLegIndex || !leg?.transitLeg) return false
    const { tripId } = legBoardingDirection(leg)
    return !riddenTripIds.some((ridden) => tripIdsMatch(ridden, tripId))
  })
  return next ? tripGtfsId(legBoardingDirection(next).tripId) : null
}

/**
 * The run a plan about to replace the live one boards next (82.1). Must be
 * asked before startGoModeTracking, which forgets the leg the trip had reached.
 */
function nextBoardingOnSwap(itinerary: Itinerary, live: any): string | null {
  const reached = session.lastTransitionedLegIndex ?? 0
  const ridden = (live?.activeItinerary?.legs || [])
    .slice(0, reached)
    .filter((leg: any) => leg?.transitLeg)
    .map((leg: any) => legBoardingDirection(leg).tripId ?? null)
  return nextBoardingTripId(itinerary?.legs, -1, ridden)
}

/**
 * The run's own vehicle, read the way `riderMakesRun` wants it (23.3, 53.2a):
 * the polled record of THIS trip (tripId-exact, never another bus of the
 * route), its distance to the boarding stop, whether its own run has it past
 * that stop, and the time the position was taken. Null when the feed has no
 * record of the trip.
 */
function heldRunVehicle(
  state: any,
  tripId: string | null,
  routeId: string | null,
  boardPlace: any,
  nowMs: number
): HeldRunVehicle | null {
  if (!tripId) return null
  const record = findVehicleForTrip(
    state.otp?.transitIndex?.routes?.[routeId ?? '']?.vehicles,
    tripId,
    nowMs
  )
  if (!record) return null
  const v: any = record.vehicle
  const seconds = Number(v.seconds)
  return {
    ageSec: record.ageSec,
    distanceToBoardStopM:
      boardPlace?.lat != null &&
      boardPlace?.lon != null &&
      v.lat != null &&
      v.lon != null
        ? calculateDistance(v.lat, v.lon, boardPlace.lat, boardPlace.lon)
        : null,
    passedBoardStop: vehiclePassedStopOnTrip(
      tripStopIdsInOrder(state.otp?.transitIndex?.trips?.[tripId] ?? null),
      boardPlace?.stop?.gtfsId ?? boardPlace?.stopId ?? null,
      v.nextStopId ?? null
    ),
    recordMs: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null
  }
}

/** The rider's fix as [lat, lon], or null. */
function riderLatLon(state: any): [number, number] | null {
  const coords = state.otp?.goMode?.tracking?.lastPosition?.coords
  return coords?.latitude != null && coords?.longitude != null
    ? [coords.latitude, coords.longitude]
    : null
}

/** Recording only, like PLAN_RETARGET: what `riderMakesRun` said, and why. */
function recordHeldRunVerdict(
  dispatch: any,
  at: string,
  tripId: string | null,
  verdict: HeldRunVerdict,
  vehicle: HeldRunVehicle | null,
  extra: Record<string, unknown> = {}
): void {
  dispatch({
    payload: {
      at,
      busMs: verdict.busMs,
      makes: verdict.makes,
      overrunMs: verdict.overrunMs,
      riderEtaMs: verdict.riderEtaMs,
      tMs: getCurrentTime().getTime(),
      tripId,
      vehicleAgeSec: vehicle?.ageSec ?? null,
      vehicleDistanceM:
        vehicle?.distanceToBoardStopM != null
          ? Math.round(vehicle.distanceToBoardStopM)
          : null,
      vehiclePassed: vehicle?.passedBoardStop ?? null,
      why: verdict.why,
      ...extra
    },
    type: HELD_RUN_VERDICT
  })
}

/**
 * How much earlier than the bus a rider has to be measured reaching a LATER
 * stop of the held run before it is offered (53.2b). The bus's time there is
 * the timetable's running time from where its own record last put it, which
 * is an estimate: on 2026-10-15 it said 17:58:36 for I-35W & 98th St Gate C,
 * and SL-60152 was there at about 17:57:58.
 */
const LATER_STOP_MARGIN_MS = 60000
/**
 * An unmeasured re-target moves the access chain back to now only when OTP
 * had it starting more than this far ahead — the 18:14:14 leg fetched at
 * 17:51:04 was 21.5 min ahead; a plan fetched a second before the anchor ran
 * (09:03:00 for 09:02:59, 0921) is not "moved up".
 */
const RETARGET_ACCESS_SHIFT_MIN_MS = 60000
/** Later stops asked about per miss: the "Other stops" get-on count (49.1). */
const LATER_STOP_MAX = 3

/**
 * The held run, caught further along its line (backlog 53.2b).
 *
 * Called once the held bus is really out of reach at the boarding stop. On
 * 2026-10-15 the rider was told nothing and re-planned three times onto the
 * NEXT run from the same stop (18:18 from Penn, 1162 m back west at 17:57:03)
 * while they rode on east, waited at Fremont/Dupont and caught the same
 * `1:897704` there at about 17:57. 49.1 already builds "same run, another
 * stop" itineraries for the result list (`getOnCandidates` / `spliceGetOn`);
 * this asks the same question automatically:
 *
 *  - where the bus is: past the boarding stop, its own record's next stop at
 *    the record's time; otherwise the boarding stop at the run's bus time;
 *  - which stops: the trip's stops after that and before the get-off stop
 *    whose bus time is at least LATER_STOP_MARGIN_MS away, the
 *    LATER_STOP_MAX nearest the rider;
 *  - for each, a scoped street plan from the rider (the access re-plan's own
 *    question, to that stop), measured at the rider's own pace
 *    (`riderSecondsToBoard`) and re-anchored to now;
 *  - the first stop in trip order the rider reaches LATER_STOP_MARGIN_MS
 *    before the bus.
 *
 * Returns the spliced itinerary, null when no stop works or the trip record is
 * not loaded, undefined when the trip stopped being re-plannable while the
 * plans were out.
 */
async function catchHeldRunAtLaterStop(
  dispatch: any,
  getState: any,
  ctx: {
    accessMode: string
    boardLegIndex: number
    busAtBoardMs: number | null
    comboTo: (to: { lat: number; lon: number; name: string }) => any
    itinerary: Itinerary
    stillReplannable: () => boolean
  }
): Promise<Itinerary | null | undefined> {
  const state = getState()
  const nowMs = getCurrentTime().getTime()
  const leg: any = ctx.itinerary.legs[ctx.boardLegIndex]
  const tripId = tripGtfsId(leg?.trip?.gtfsId ?? leg?.tripId ?? null)
  const trip: any = tripId ? state.otp?.transitIndex?.trips?.[tripId] : null
  const rider = riderLatLon(state)
  if (!leg || !tripId || !(trip?.stopTimes?.length > 0) || !rider) return null
  const { boardIdx } = legStopIndexes(trip, leg)
  if (boardIdx < 0) return null
  const stopIds = tripStopIdsInOrder(trip) || []

  // Where the bus is, as an index on its run and a time it is there by.
  let anchorIdx = boardIdx
  let anchorMs = ctx.busAtBoardMs ?? Number(leg.startTime)
  const record = findVehicleForTrip(
    state.otp?.transitIndex?.routes?.[getLegRouteId(leg) ?? '']?.vehicles,
    tripId,
    nowMs
  )
  const nextIdx = record?.vehicle?.nextStopId
    ? stopIds.indexOf(record.vehicle.nextStopId)
    : -1
  const seconds = Number(record?.vehicle?.seconds)
  if (isVehicleRecordFresh(record) && nextIdx > boardIdx) {
    anchorIdx = nextIdx
    anchorMs = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : nowMs
  }
  if (!Number.isFinite(anchorMs)) return null
  const anchorStop = trip.stopTimes[anchorIdx]?.stop
  const anchoredLeg = {
    ...leg,
    from: {
      lat: anchorStop?.lat,
      lon: anchorStop?.lon,
      name: anchorStop?.name,
      stop: { gtfsId: anchorStop?.id },
      stopId: anchorStop?.id
    },
    startTime: anchorMs
  }
  const near = (c: any) =>
    calculateDistance(rider[0], rider[1], c.stop.lat, c.stop.lon)
  const candidates = getOnCandidates(
    trip,
    anchoredLeg,
    { lat: rider[0], lon: rider[1] },
    trip.stopTimes.length
  )
    .filter(
      (c) =>
        c.stopIndexInTrip > anchorIdx &&
        c.busEpoch >= nowMs + LATER_STOP_MARGIN_MS
    )
    .sort((a, b) => near(a) - near(b))
    .slice(0, LATER_STOP_MAX)
    .sort((a, b) => a.stopIndexInTrip - b.stopIndexInTrip)
  if (!candidates.length) return null

  const answers = await Promise.all(
    candidates.map(async (c) => {
      const combo = ctx.comboTo({
        lat: c.stop.lat,
        lon: c.stop.lon,
        name: c.stop.name
      })
      const { error, itineraries, query, response, variables } = await dispatch(
        fetchOnboardCandidatePlan(combo, { reason: 'quiet-replan-later-stop' })
      )
      recordQuietReplanPlan(dispatch, 'quiet-replan-later-stop', combo, {
        query,
        response,
        variables
      })
      return error || !itineraries?.length
        ? null
        : pickAccessReplanCandidate(itineraries, {
            accessMode: ctx.accessMode,
            nextTransitRouteId: null
          })
    })
  )
  if (!ctx.stillReplannable()) return undefined

  const at = getCurrentTime().getTime()
  const observed = observedBikeSpeedMps()
  const representative = {
    ...ctx.itinerary,
    legs: ctx.itinerary.legs.slice(ctx.boardLegIndex)
  } as Itinerary
  for (let i = 0; i < candidates.length; i++) {
    const access = answers[i]
    const c = candidates[i]
    if (!access?.legs?.length) continue
    const seconds = riderSecondsToBoard(
      access.legs,
      0,
      0,
      observed,
      riderLatLon(getState()),
      c.stop
    )
    if (seconds == null) continue
    const arriveMs = at + seconds * 1000
    const verdict = {
      busMs: c.busEpoch,
      riderEtaMs: arriveMs,
      stopId: c.stop.id
    }
    if (arriveMs + LATER_STOP_MARGIN_MS > c.busEpoch) {
      dispatch({
        payload: { ...verdict, accepted: false, tMs: at, tripId },
        type: HELD_RUN_LATER_STOP
      })
      continue
    }
    const spliced: any = spliceGetOn(
      representative,
      trip,
      c,
      reanchorAccessChain(access, 0, access.legs.length, at, arriveMs)
    )
    if (!spliced) continue
    // Not an "Other stops" row: drop that marker, keep our own.
    delete spliced.otherStopsLookup
    spliced.heldRunLaterStop = { stopId: c.stop.id, tripId }
    dispatch({
      payload: { ...verdict, accepted: true, tMs: at, tripId },
      type: HELD_RUN_LATER_STOP
    })
    return spliced as Itinerary
  }
  return null
}

/**
 * The runs of a later transit leg's route, in its direction, leaving its own
 * boarding stop — from the stop-times answer in the store (beginGoMode
 * pre-fetches one for every boarding stop of the plan). Null when the store
 * has nothing for that stop or route (backlog 56.1).
 */
export function onwardRunsFromStore(state: any, leg: Leg): AdoptedRun[] | null {
  const stopId = (leg as any)?.from?.stop?.gtfsId
  const stopData = stopId ? state.otp?.transitIndex?.stops?.[stopId] : null
  if (!stopData) return null
  const runs = getRouteDepartures(
    stopData,
    getLegRouteId(leg),
    legBoardingDirection(leg)
  )
    .map((d) => ({
      departureMs: d.depMs,
      headsign: d.headsign ?? null,
      realtime: d.realtime,
      tripId: tripGtfsId(d.tripId) as string
    }))
    .filter((r) => !!r.tripId)
  return runs.length ? runs : null
}

/**
 * Put the ITINERARY on the run the card has moved to.
 *
 * Backlog 23.3. Rider, 2026-09-21 16:03 (board Q4): *"Yes override? Why are we
 * on a bus an hour away?"*, and at 16:30 (Q7), asked plainly whether the whole
 * plan should switch: *"YES duh!!"*.
 *
 * On the 09:02 ride the anchor was RIGHT about the bus — it moved the card to
 * the 09:15 (`SET_DEPARTURE_OVERRIDE {source: anchor}` at 09:02:05, ms
 * 09:15:27) and the 09:15 is the one that came — and wrong about what it
 * changed: `departureOverride` is a display value, so `trip.gtfsId`,
 * `liveLegTimes`, the trip sheet's wait and the vehicle matcher's gate all
 * stayed on the 10:12. At 09:23:01 the rider had three surfaces naming three
 * buses: *"The list does not agree with the top banner. The states are majorly
 * screwed up"*.
 *
 * Three refusals, each measured rather than guessed:
 *
 *  - **aboard.** A rider with a riding fact that names a trip is on a bus, and
 *    23.2's rule is that the riding fact wins. Re-targeting their plan onto
 *    some other run at a stop behind them is the 09:20:59 / 09:21:19 mistake
 *    (the anchor chasing Lake St departures while the rider did 28 m/s down
 *    I-35W) with the itinerary attached.
 *  - **not walking into a boarding.** `anchorBoardingStopId` is the same gate
 *    the anchor itself uses: an access leg, and the next leg its transit one.
 *  - **the access leg would not make it.** `accessBoardOverrunMs` is the
 *    2026-09-15 rule (16.2) — two splices whose bike leg ended 3m05s and 49 s
 *    after their bus stood in front of the rider for ten minutes. A run the
 *    rider's own access leg finishes after is not a run to re-plan onto.
 */
export function retargetPlanToDeparture(
  departureMs: number | null,
  source: DepartureOverrideSource,
  runTripId: string | null = null
) {
  return async function (dispatch: any, getState: any) {
    // 43.2: every exit says which one it was. `tripId` is the run's GTFS id
    // once the feed has named it, before that the id the pick came with.
    const record = (
      verdict: string,
      extra: {
        boardLegIndex?: number
        busMs?: number | null
        overrunMs?: number | null
        riderEtaMs?: number | null
        runDepartureMs?: number
        tripId?: string | null
        why?: string | null
      } = {}
    ) =>
      dispatch({
        payload: {
          boardLegIndex: extra.boardLegIndex ?? null,
          // 23.3: what the rider test measured — null when it did not run.
          busMs: extra.busMs ?? null,
          departureMs: Number.isFinite(departureMs) ? departureMs : null,
          overrunMs: extra.overrunMs ?? null,
          riderEtaMs: extra.riderEtaMs ?? null,
          runDepartureMs: extra.runDepartureMs ?? null,
          source,
          tripId: extra.tripId ?? tripGtfsId(runTripId) ?? null,
          verdict,
          why: extra.why ?? null
        },
        type: PLAN_RETARGET
      })

    if (departureMs == null || !Number.isFinite(departureMs)) {
      record('reset')
      return
    }
    const state = getState()
    const goMode = state.otp?.goMode
    const itinerary: Itinerary | null = goMode?.activeItinerary ?? null
    if (!goMode?.isActive || !itinerary?.legs?.length) {
      record('inactive')
      return
    }

    // 23.2: a rider who is aboard is not re-targeted.
    if (goMode.riding?.tripId) {
      record('aboard')
      return
    }

    const legIndex = goMode.routeMatch?.legIndex ?? 0
    const boardLegIndex = legIndex + 1
    const accessLeg = itinerary.legs[legIndex]
    const boardLeg = itinerary.legs[boardLegIndex]
    const stopId = anchorBoardingStopId(accessLeg, boardLeg)
    if (!stopId) {
      record('no-stop', { boardLegIndex })
      return
    }

    const routeId = getLegRouteId(boardLeg)
    const departures = getRouteDepartures(
      state.otp?.transitIndex?.stops?.[stopId],
      routeId,
      legBoardingDirection(boardLeg)
    )
    // By run when the pick named one (29.3): its time may have moved since the
    // row was drawn, and an epoch match would then miss the very bus tapped.
    const run = runTripId
      ? departures.find((d) => tripIdsMatch(d.tripId, runTripId))
      : departures.find((d) => d.depMs === departureMs)
    const tripId = tripGtfsId(run?.tripId)
    if (!run || !tripId) {
      record('no-run', { boardLegIndex })
      return
    }

    // 23.3 (failed in production 2026-10-15 17:52:42): does the RIDER make
    // this run? Measured from the rider — where the matcher has them on the
    // access chain, at their own pace, never nearer than the straight line —
    // against the bus's own time (the feed's, floored by its fresh record).
    // The old test read the kept access leg's endTime, and that leg was OTP's
    // time-shifted 18:14:14 -> 18:18:24 for an 18:18 bus: 1,554,000 ms "late"
    // for a 17:52:30 run the rider caught. Only once the matcher has measured
    // them on this chain (progress is set by a tick): before that there is
    // nothing of the rider's to measure, and the plan's own times stand.
    const nowMs = getCurrentTime().getTime()
    const progressPct = goMode.progress?.currentLegProgress
    const measured = Number.isFinite(progressPct as number)
    const vehicle = measured
      ? heldRunVehicle(state, tripId, routeId, boardLeg?.from, nowMs)
      : null
    const verdict: HeldRunVerdict | null = measured
      ? riderMakesRun({
          boardMs: run.depMs,
          nowMs,
          riderSecondsToStop: riderSecondsToBoard(
            itinerary.legs,
            legIndex,
            progressPct,
            observedBikeSpeedMps(),
            riderLatLon(state),
            boardLeg?.from
          ),
          vehicle
        })
      : null
    // The bus leg goes on at the bus's own time: a frozen prediction already
    // in the past (17:52:30 read at 17:52:42) gives way to the record's floor.
    const legDepartureMs =
      verdict?.busMs != null ? Math.max(run.depMs, verdict.busMs) : run.depMs

    // 56.1 (2026-10-19 08:48:29): a later transit leg goes on a real run from
    // its own stop — the departures beginGoMode pre-fetched for every
    // boarding stop of the plan — never on the old run's trip id moved by the
    // boarding leg's delta.
    let unresolvedLegIndex: number | null = null
    let candidate = retargetTransitLegToRun(
      itinerary,
      boardLegIndex,
      {
        departureMs: legDepartureMs,
        headsign: run.headsign ?? null,
        realtime: run.realtime,
        tripId
      },
      {
        onUnresolved: (i) => {
          unresolvedLegIndex = i
        },
        onwardRuns: (leg) => onwardRunsFromStore(state, leg)
      }
    )
    if (!candidate && unresolvedLegIndex != null) {
      record('onward-unresolved', {
        boardLegIndex,
        runDepartureMs: run.depMs,
        tripId,
        why: `leg ${unresolvedLegIndex}`
      })
      return
    }
    if (!candidate) {
      record('no-candidate', {
        boardLegIndex,
        runDepartureMs: run.depMs,
        tripId
      })
      return
    }

    // The access legs are the rider's from NOW (no time inversion): measured,
    // they end when the rider is measured to get there (no later than the
    // bus, which is the deadline they are riding to); unmeasured, a chain OTP
    // moved up against a later bus is moved back to start now.
    const accessStart = Number(itinerary.legs[legIndex]?.startTime)
    const accessEnd = Number(itinerary.legs[boardLegIndex - 1]?.endTime)
    if (verdict?.makes === true && verdict.riderEtaMs != null) {
      candidate = reanchorAccessChain(
        candidate,
        legIndex,
        boardLegIndex,
        nowMs,
        Math.max(nowMs, Math.min(verdict.riderEtaMs, legDepartureMs))
      )
    } else if (
      !verdict &&
      Number.isFinite(accessStart) &&
      Number.isFinite(accessEnd) &&
      accessStart > nowMs + RETARGET_ACCESS_SHIFT_MIN_MS
    ) {
      candidate = reanchorAccessChain(
        candidate,
        legIndex,
        boardLegIndex,
        nowMs,
        nowMs + (accessEnd - accessStart)
      )
    }

    const overrun =
      verdict?.makes != null
        ? verdict.overrunMs
        : accessBoardOverrunMs(candidate)
    const facts = {
      boardLegIndex,
      busMs: verdict?.busMs ?? null,
      overrunMs: overrun,
      riderEtaMs: verdict?.riderEtaMs ?? null,
      runDepartureMs: run.depMs,
      tripId,
      why: verdict?.why ?? null
    }
    if (
      verdict?.makes === false ||
      (verdict?.makes == null &&
        overrun != null &&
        overrun > AUTO_REPLAN_ACCESS_BOARD_SLACK_MS)
    ) {
      record('refused-overrun', facts)
      // eslint-disable-next-line no-console
      console.log(
        `[go-mode] plan re-target to ${tripId} refused: rider reaches the ` +
          `stop ${Math.round((overrun ?? 0) / 1000)}s after it ` +
          `(${verdict?.why ?? 'access leg'}, 23.3)`
      )
      return
    }

    // Recorded BEFORE the START_GO_MODE it causes, so the stream reads cause
    // then effect.
    record('applied', facts)
    // eslint-disable-next-line no-console
    console.log(
      `[go-mode] plan follows the card (${source}): leg ${boardLegIndex} -> ` +
        `trip ${tripId} at ${new Date(run.depMs).toISOString()} (23.3)`
    )
    // The plan is now the rider's bus, and the anchor must not move it again
    // behind them. Told to beginGoMode rather than put back after it: starting
    // the plan runs its first tick, and the anchor with it (82.1).
    await dispatch(
      beginGoMode(candidate, {
        originUnchanged: true,
        riderPick: source === 'rider' ? { tripId } : undefined
      })
    )
  }
}
export const setNotificationConfig = createAction<{
  enabled?: boolean
  soundEnabled?: boolean
  vibrationEnabled?: boolean
}>(SET_NOTIFICATION_CONFIG)

export const startReroute = createAction<{
  autoApply?: boolean
  keepRouteId?: string | null
  reason?: string
  searchId: string
  startedAtMs?: number
}>(START_REROUTE)
// Accepts the full list of alternatives (preferred), or a single itinerary /
// null for the legacy "best candidate only" callers. The reducer normalizes.
export const setRerouteResult = createAction<Itinerary[] | Itinerary | null>(
  SET_REROUTE_RESULT
)
export const clearReroute = createAction(CLEAR_REROUTE)

export const beginOnboardFlowAction = createAction<{
  /** The route the rider already chose for the leg after this bus. The reducer
   * reads this (it is what ranks the rider's own route up in the alight
   * options); the type simply never said so. */
  keepRouteId?: string | null
  originalFrom?: any
  /** The search's added stops, with their stays (63.1). */
  stops?: OnboardStop[]
}>(BEGIN_ONBOARD_FLOW)
export const clearOnboard = createAction(CLEAR_ONBOARD)
export const setOnboardStatus = createAction<string>(SET_ONBOARD_STATUS)
export const setOnboardVehicle = createAction<{
  label: string | null
  nextStopId: string | null
  routeId: string | null
  tripId: string | null
  vehicleId: string
} | null>(SET_ONBOARD_VEHICLE)
export const setOnboardTrip = createAction<any>(SET_ONBOARD_TRIP)
export const startOnboardOptimize = createAction<{
  candidates: Array<{
    busArrivalEpoch: number
    realtime: boolean
    stopId: string
    stopName: string
  }>
}>(START_ONBOARD_OPTIMIZE)
export const setOnboardResult = createAction<any>(SET_ONBOARD_RESULT)
export const setOnboardConfirming = createAction<number | null>(
  SET_ONBOARD_CONFIRMING
)
/** The added-stop card goes up (63.1). */
export const setOnboardStopChoice = createAction<{
  passedStops: OnboardStop[]
  stopChoiceFor: 'confirm' | 'list'
}>(SET_ONBOARD_STOP_CHOICE)

/**
 * Derive the GTFS route id from an itinerary leg.
 * OTP2 returns the route as an object (leg.route.id, aliased to gtfsId);
 * legacy responses use a top-level leg.routeId. Mirrors lib/util/itinerary.tsx.
 */
function getLegRouteId(leg: Leg | undefined): string | null {
  if (!leg) return null
  const route = (leg as any).route
  if (route && typeof route === 'object') return route.id ?? null
  return (leg as any).routeId ?? null
}

/**
 * Determine appropriate GPS tracking interval based on current leg mode
 */
function getTrackingIntervalForLeg(leg: Leg | undefined): number {
  if (!leg) return 8000

  switch (leg.mode) {
    case 'WALK':
      return 5000
    case 'BICYCLE':
      return 4000
    case 'BUS':
    case 'RAIL':
      // Check if we're likely waiting at stop (leg just started)
      return 10000
    default:
      return 8000
  }
}

/**
 * GPS cadence once the rider has arrived, replacing the per-leg value above.
 *
 * Nothing behind the static arrival card is time-critical any more — no
 * matching, no notifications, no reroutes (the tick quiesces; see setArrived
 * below) — so the only thing left for a fix to do is keep the blue dot roughly
 * where the rider is. Twice a minute does that, and is the same order as the
 * GPS watchdog's own poll. 30 s rather than "stop entirely" because the trip is
 * only over when the rider says so: they may still be walking the last block,
 * and Go Mode has to keep drawing them.
 */
const ARRIVED_TRACKING_INTERVAL_MS = 30000

/**
 * How long an arrived trip sits on screen before it ends itself.
 *
 * Rider ask, 2026-09-09 09:03:42: *"We should finish a trip on auto if within x
 * distance for x time"*. That morning `SET_ARRIVED` fired at 08:57:48 (87 m
 * from the door, overallProgress 99.52%) and the only exit was the rider's own
 * Done tap at 09:03:47 — 5m59s of a finished trip held the screen, the wake
 * lock and the reload warning.
 *
 * The "within x distance" half is already spent by the time this matters: the
 * arrival latch itself is the distance test (ARRIVAL_RADIUS_M / the >= 99.5%
 * branch of hasArrivedAtDestination), and it is one-way, so `arrivedAt` means
 * "the rider reached the destination and has been treated as there ever
 * since". This is the second half — the dwell.
 *
 * Three minutes: long enough that the arrival card is read rather than
 * snatched away (the 09-09 rider took six), short enough that a pocketed phone
 * is not still running a trip a quarter of an hour later.
 *
 * Measured by a WALL-CLOCK timer armed at `SET_ARRIVED` (armAutoEndTimer), not
 * by the arrived tick. The 2026-09-11 build checked it in the tick and it did
 * not fire on 2026-09-17: the rider went indoors, the phone stopped answering
 * `POSITION_FETCHING` at 21:42:43, and a trip that arrived at 21:41:31 was
 * still open when the session ended 7m24s later. A dwell is a statement about
 * time passing, and time passes whether or not a fix arrives.
 *
 * A ROUND TRIP never auto-ends: its arrival is a pause with the return
 * countdown still to run (see the tick's arrived branch and runReturnCountdown).
 */
const AUTO_END_AFTER_ARRIVAL_MS = 3 * 60 * 1000

/**
 * The token-hop thresholds, from config where the deployment sets them. Same
 * two keys the results list reads (narrative-itineraries), so the rule the
 * rider sees applied to the list is the rule applied to an automatic swap.
 * Undefined falls through to the defaults in util/itinerary.
 */
function tokenHopMeters(state: any): number | undefined {
  return state?.otp?.config?.itinerary?.tokenTransitHopMeters
}

function tokenHopToleranceMs(state: any): number | undefined {
  const minutes = state?.otp?.config?.itinerary?.tokenTransitHopToleranceMinutes
  return minutes != null ? minutes * 60000 : undefined
}

/**
 * Put a quiet access re-plan's request/response pair in the debug stream.
 *
 * The onboard alight optimizer has recorded its five candidate plans since
 * 2026-08-10 (ONBOARD_CANDIDATE_SNAPSHOT); the quiet access re-plan, which
 * uses the SAME isolated fetch, recorded nothing. `fetchOnboardCandidatePlan`
 * resolves through a local promise instead of dispatching ROUTING_RESPONSE, so
 * the recorder never sees one unless a caller hands it over — and neither call
 * site here did. The cost of that was measured on 2026-09-15 (backlog 13.8,
 * second sighting): the ride installed NINE itinerary swaps, every one of them
 * from this thunk, and the fixture's `onboardCandidatePlans` held zero of
 * their requests. What OTP offered just before the 09:43:37 backwards splice
 * (16.2) is therefore unknowable, and the daemon's `replan-not-converging`
 * rule counts an event nothing emits.
 *
 * Same action type as the optimizer's, so the recorder whitelist, the size
 * ladder and the fixture builder all already handle it. The `reason` tag is
 * what tells them apart: build-fixture routes a tagged record to
 * `quietReplanPlans` and leaves `onboardCandidatePlans` to the optimizer,
 * whose replay keys on `request.stopId` — a field a quiet re-plan has no
 * meaning for.
 *
 * Gated on `isTripRecordingEnabled()` exactly like the optimizer's, because
 * these are full-capture payloads (up to 1 MB each) uploaded from a phone on
 * cellular, and a quiet re-plan is far more frequent than an optimize.
 */
function recordQuietReplanPlan(
  dispatch: any,
  reason:
    | 'quiet-replan-full'
    | 'quiet-replan-later-stop'
    | 'quiet-replan-scoped',
  combo: any,
  result: { query?: any; response?: any; variables?: any }
): void {
  if (!isTripRecordingEnabled() || !result?.response) return
  dispatch({
    payload: {
      request: {
        arriveBy: !!combo?.arriveBy,
        from: combo?.from,
        modes: combo?.modes,
        query: result.query,
        reason,
        to: combo?.to,
        variables: result.variables
      },
      response: result.response,
      tMs: getCurrentTime().getTime()
    },
    type: ONBOARD_CANDIDATE_SNAPSHOT
  })
}

/**
 * The one place an AUTOMATIC itinerary replacement is judged against the plan
 * it would replace — arrival, and whether it starts where the rider is. Every
 * auto-apply path funnels through here before its `beginGoMode`; the rules and
 * the evidence behind them live in util/go-mode/replan-acceptance.
 *
 * Returns true when the swap must NOT happen. Callers settle their own
 * bookkeeping (setRerouteResult / the quiet-replan miss streak) exactly as they
 * do when a plan comes back empty, so retry semantics are unchanged: refusing a
 * worse plan is the same outcome as finding no plan, not an error.
 */
type AutoReplanOptions = {
  currentPlanIsDead?: boolean
  /** 35.2 — waives only the arrival test; see AutoReplanContext. */
  currentPlanLeftByRider?: boolean
  /**
   * 46.1 — the scoped answer for the held plan was just refused
   * `access-misses-board`: from where the rider is, the held bus is gone.
   * Waives only the arrival test, exactly as 35.2 does; the candidate's own
   * access leg is still held to its own bus (16.2).
   */
  heldBoardMissed?: boolean
  /** What the origin was advanced by, when the caller projected it. */
  projected?: ProjectedOrigin | null
  reason?: string | null
}

function autoReplanRejected(
  dispatch: any,
  state: any,
  candidate: Itinerary,
  options: AutoReplanOptions = {}
): boolean {
  return autoReplanRefusal(dispatch, state, candidate, options) != null
}

/**
 * `autoReplanRejected`, naming the refusal: null when the swap may happen,
 * otherwise the verdict's reason. For the caller whose next move depends on
 * WHY (the scoped quiet re-plan, 46.1).
 */
function autoReplanRefusal(
  dispatch: any,
  state: any,
  candidate: Itinerary,
  options: AutoReplanOptions = {}
): string | null {
  const goMode = state?.otp?.goMode
  // Judged against the fix the re-plan was asked from (51.3): the freshest one
  // good enough to plan from, else the latest. Measuring a plan drawn from the
  // 14 m fix against a 1,414 m one would refuse it for starting "behind" a
  // rider who is not where that fix says.
  const coords = (
    replanOriginPick(state)?.position ?? goMode?.tracking?.lastPosition
  )?.coords
  const position = coords
    ? ([coords.latitude, coords.longitude] as [number, number])
    : null
  // 29.1: the gate measures the access leg against the board time the card is
  // showing, not the plan-time prediction frozen in the leg's startTime.
  const liveBoard = liveBoardForCandidate(
    candidate,
    goMode?.activeItinerary,
    goMode?.liveLegTimes
  )
  const verdict = acceptAutoReplan(candidate, goMode?.activeItinerary, {
    currentPlanIsDead: !!options.currentPlanIsDead,
    currentPlanLeftByRider:
      !!options.currentPlanLeftByRider || !!options.heldBoardMissed,
    headingDeg: coords?.heading ?? null,
    liveBoardEpochMs: liveBoard?.epochMs ?? null,
    liveBoardTripId: liveBoard?.tripId ?? null,
    position,
    riding: !!goMode?.riding?.tripId,
    speedMps: coords?.speed ?? null,
    tokenHopMaxMeters: tokenHopMeters(state),
    tokenHopToleranceMs: tokenHopToleranceMs(state)
  })
  // The daemon's storm counter cannot see a quiet re-plan any other way — see
  // AUTO_REPLAN. Scalars only, so this is recorded on every ride.
  dispatch({
    payload: {
      accepted: verdict.accept,
      autoApply: true,
      // 46.1: the arrival test was waived because the held bus was missed.
      heldBoardMissed: !!options.heldBoardMissed,

      originGapM: position ? originGapMeters(candidate, position) : null,
      // 35.2: the arrival test was waived because the rider had left the plan.
      planLeftByRider: !!options.currentPlanLeftByRider,
      projectedAtMs: options.projected?.metres ? options.projected.atMs : null,
      projectedM: options.projected?.metres ?? 0,
      reason: options.reason || 'unknown',
      refusedBecause: verdict.accept ? null : verdict.reason,
      tMs: getCurrentTime().getTime()
    },
    type: AUTO_REPLAN
  })
  if (verdict.accept) return null
  // A plan refused for beginning where the rider ISN'T is the same evidence as
  // one they rode away from: the planner is answering slower than they are
  // moving. Both arm the same backoff, so the app stops asking a question it
  // cannot get a usable answer to. Only the origin reasons — `arrives-later`
  // and the feasibility refusals say nothing about the rider's motion, and the
  // direction test is inert below PROJECTION_MIN_SPEED_MPS, so a rider
  // standing still can never reach this line.
  if (
    verdict.reason === 'origin-behind-heading' ||
    verdict.reason === 'origin-behind-rider'
  ) {
    session.lastQuietReplanAppliedAt = null
    session.quietReplanIgnoredStreak += 1
  }
  // eslint-disable-next-line no-console
  console.log(
    `[go-mode] auto replan (${options.reason || 'unknown'}) refused: ${
      verdict.reason
    }`
  )
  return verdict.reason || 'refused'
}

/**
 * Put the trip on the lock screen — the rider's 2026-09-01 ask, backlog 8.10.
 *
 * Fire-and-forget on purpose. `syncLiveActivity` throttles itself (ActivityKit
 * rate-limits, so a per-tick cadence would burn the budget in the first mile),
 * swallows its own failures, and is a no-op in every shell without the native
 * plugin — a browser, Android, and any iOS build older than the one that
 * carries it. Nothing about a trip may depend on a lock-screen card, so nothing
 * here is awaited and nothing here can reject.
 */
function pushLiveActivity(getState: any, nowMs: number): void {
  const goMode = getState()?.otp?.goMode
  if (!goMode?.isActive || session.liveActivityTripId == null) return
  syncLiveActivity(
    {
      activeItinerary: goMode.activeItinerary ?? null,
      arrivedAt: goMode.arrivedAt ?? null,
      departureOverride: goMode.departureOverride ?? null,
      liveLegTimes: goMode.liveLegTimes || {},
      progress: goMode.progress ?? null,
      riding: goMode.riding ?? null,
      roundTrip: goMode.roundTrip ?? null,
      tripId: session.liveActivityTripId
    },
    nowMs
  )
}

/**
 * Start Go Mode tracking for an itinerary.
 *
 * `options.roundTrip` is the ONLY way a trip becomes a round trip: the planner
 * builds the plan (util/go-mode/round-trip.ts) and hands it in here. It is
 * deliberately not sticky — every internal caller (auto-reroute, quiet access
 * replan, onboard confirm, session restore, the retry button) still calls with
 * one argument, and each of those re-enters START_GO_MODE with no plan, which
 * clears it. The one caller that must NOT lose it is a mid-trip auto-update of
 * an outbound round trip, so that plan is read back off the store and passed
 * through below.
 */
export function beginGoMode(
  rawItinerary: Itinerary,
  options: {
    /**
     * Start this trip with Auto ON in this preset — the armed start ("Start
     * when I leave", 65.2 B4), where turning Auto on was the rider's own tap
     * on the arm card. Absent: Auto as `newTrip` leaves it.
     */
    autoPreset?: AutoPreset
    /**
     * A trip through the rider's stops (43.1): `itinerary` is the segment
     * `multiStop.index`. Sticky the same way `roundTrip` is — absent keeps the
     * live trip's plan (every internal re-plan of the segment calls with no
     * options), an explicit null clears it.
     */
    multiStop?: MultiStopPlan | null
    /**
     * The rider started this trip — Start Trip on a route, including one
     * that replaces a live trip — rather than a swap within one. Auto mode
     * (65.2) is per trip: it goes off here. A trip started with Go Mode off is
     * new whatever this says.
     */
    newTrip?: boolean
    /**
     * This plan re-uses the access legs the trip is already running on, so its
     * origin is exactly as old as it was a tick ago and the 12.13 stale-origin
     * question has already been answered for it. Set by the 23.3 re-target,
     * which changes WHICH BUS the plan takes and nothing about the way to it:
     * arming the check there would re-plan the whole trip from the rider's
     * position the moment they were more than START_ORIGIN_MAX_M along their
     * own bike leg, which is most of any ride.
     */
    originUnchanged?: boolean
    /**
     * This plan IS the rider's own departure pick (82.1): the anchor is locked
     * off it before its first tick. Absent, an earlier pick holds only if this
     * plan still boards the picked run next.
     */
    riderPick?: { tripId: string | null }
    roundTrip?: RoundTripPlan | null
    /**
     * Distance units for turn-by-turn cue distances. Absent reads the
     * config (imperial by default), as internal re-plan callers pass no
     * options.
     */
    units?: 'imperial' | 'metric'
  } = {}
) {
  return async function (dispatch: any, getState: any) {
    // The one choke point every itinerary entering Go Mode passes through —
    // onboard confirm, aboard replan, auto-reroute, quiet access replan, the
    // explicit reroute apply, session restore and the normal start. Returns
    // the input reference when nothing merges, so a clean itinerary stays
    // object-identical and spliceAccessOntoItinerary's same-objects promise
    // (the 7/29 "only reroute the bike leg" fix) still holds.
    const itinerary = normalizeGoModeItinerary(rawItinerary) as Itinerary
    // Set state and navigate to Go Mode screen synchronously first,
    // before any async work, to avoid race with the GoModeScreen useEffect
    // that redirects away when isActive is false.
    // Capture the origin so it can be restored on exit if a mid-trip re-route
    // replaces it with the rider's GPS position. When switching itineraries
    // mid-trip (rider switch or missed-bus auto-update), currentQuery.from is
    // already the re-route's GPS point — keep the origin from trip start.
    const { currentQuery, goMode: priorGoMode } = getState().otp
    const originalFrom =
      (priorGoMode?.isActive && priorGoMode?.originalFrom) ||
      currentQuery?.from ||
      null
    // A mid-trip swap of a LIVE round trip keeps the plan (the return is still
    // the return; only the way there changed). An explicit `roundTrip` always
    // wins, including an explicit null — that is how startReturnTrip's own
    // beginGoMode enters as an ordinary one-way trip.
    const roundTrip =
      options.roundTrip !== undefined
        ? options.roundTrip
        : (priorGoMode?.isActive && priorGoMode?.roundTrip) || null
    const units =
      (options.units as 'imperial' | 'metric') ||
      getState().otp.config?.units ||
      'imperial'
    const multiStop =
      options.multiStop !== undefined
        ? options.multiStop
        : (priorGoMode?.isActive && priorGoMode?.multiStop) || null
    // A RESTART carries a kept riding fact only while it is current (54.1).
    // The reducer checks its age itself; the feed and trip-end checks need
    // the transit index, so they are asked here, before the fact can be
    // re-anchored and re-confirmed below.
    if (!priorGoMode?.isActive) dropStaleRidingFact(dispatch, getState)
    // A faster-route card compares against the plan being replaced (56.1):
    // it goes with it, push and all. The rider's own Switch has already taken
    // it down as `switched`, so this is only ever another path's swap.
    if (priorGoMode?.isActive && priorGoMode?.fasterRoute) {
      endFasterRouteOffer(
        dispatch,
        priorGoMode.fasterRoute,
        'expired',
        'plan-changed'
      )
    }
    // Auto's pending confirmations belong to the trip; a new one starts clean.
    if (options.newTrip || !priorGoMode?.isActive) {
      session.autoPending = null
      session.autoAboardPending = null
      clearAutoUndoTimer()
    }
    // "Start when I leave" (65.2 B4): a trip started any other way — Start
    // Trip tapped while armed — replaces the armed one. The armed start
    // clears its own arm before it gets here. Either way the arm watcher's
    // GPS is let go now and is gone before this trip's tracking starts below
    // (one native watcher per page, see auto-arm-gps.ts).
    const priorArm = priorGoMode?.arm ?? null
    if (priorArm) {
      dispatch({
        payload: { id: priorArm.id, why: 'manual-start' },
        type: CLEAR_AUTO_ARM
      })
      saveArm(null)
    }
    // Only awaited when it was running: an ordinary start stays synchronous
    // up to its tracking, as every other caller expects.
    const armGpsStopped = armGpsActive() ? stopArmGps() : null
    dispatch(
      startGoMode({
        itinerary,
        multiStop,
        newTrip: options.newTrip || undefined,
        originalFrom,
        roundTrip,
        units
      })
    )
    // The armed start's Auto: on, in the arm card's preset (B4).
    if (options.autoPreset) {
      dispatch({
        payload: { on: true, preset: options.autoPreset, source: 'arm' },
        type: SET_AUTO_MODE
      })
    }
    // A plan has been installed, so its origin is owed a look (12.13). Armed
    // here rather than asked on every tick because "the plan starts somewhere
    // the rider is not" is only a defect at INSTALLATION: a rider three
    // quarters of the way along their own access leg is a long way from that
    // leg's start by the ordinary operation of walking.
    session.staleStartOriginPending = options.originUnchanged
      ? null
      : itinerarySignature(itinerary)
    // START_GO_MODE nulls `departureOverride` (12.14), and the two session
    // facts that describe one have to go with it or the anchor is left holding
    // a lock for a boarding that no longer exists: `manualDepartureLock` would
    // keep auto-anchoring switched off for the whole of the new plan's first
    // boarding, and `lastAutoAnchorMs` would let a coincidentally equal
    // departure on the new plan read as the anchor's own. `advanceToLeg`
    // already does exactly this at a leg change, for exactly this reason.
    //
    // Unless the boarding still exists (82.1): the rider picked this run, or
    // picked it earlier and this plan (a new way to the same bus) still boards
    // it next. Settled HERE because startGoModeTracking below runs the plan's
    // first tick, where the anchor would move an unlocked plan straight back —
    // twelve "Use this" taps out of twelve on 2026-12-22. A new trip starts
    // without the last one's pick, and a bus the rider is on is not ahead.
    if (options.riderPick) {
      session.riderPickedTripId = options.riderPick.tripId
      session.manualDepartureLock = true
    } else {
      const pick = session.riderPickedTripId
      const pickHolds =
        pick != null &&
        !options.newTrip &&
        !!priorGoMode?.isActive &&
        !tripIdsMatch(priorGoMode.riding?.tripId, pick) &&
        tripIdsMatch(nextBoardingOnSwap(itinerary, priorGoMode), pick)
      if (!pickHolds) session.riderPickedTripId = null
      session.manualDepartureLock = pickHolds
    }
    session.lastAutoAnchorMs = null
    // START_GO_MODE does NOT rebuild the session, so an arrival dwell armed on
    // the trip before this one would fire over the new trip — startReturnTrip
    // enters here straight off a round trip's arrival (backlog 13.5).
    clearAutoEndTimer()
    // The near-destination minute survives a swap only onto a plan with the
    // SAME destination (a quiet re-plan at the door); onto any other it is
    // cleared here rather than left to fire over the new trip (12.17).
    syncNearArrivalTimer(dispatch, getState)
    if (roundTrip) {
      // eslint-disable-next-line no-console
      console.log(
        `[go-mode] round trip: stay=${roundTrip.stayMinutes}min ` +
          `leaveBy=${new Date(roundTrip.leaveByMs).toISOString()} ` +
          `return=${routeSequence(roundTrip.returnItinerary) || 'walk'}`
      )
    }
    // Stop the live-update plugin from installing a queued bundle the next
    // time the phone is pocketed: `installNext()` runs on every background and
    // knows nothing about a trip. Also cancels any quiet timer left over from
    // the trip before this one. See util/native-updates.
    noteGoModeActivity({ onHoldChange: recordSessionEvent })
    // While the trip is backgrounded (rider browsing the planner), an
    // auto-update swapping the itinerary through here must not yank the
    // screen back to Go Mode — explicit returns go through returnToGoMode.
    if (!priorGoMode?.ui?.backgrounded) {
      dispatch(setMobileScreen(MobileScreens.GO_MODE))
    }

    if (armGpsStopped) await armGpsStopped
    await dispatch(startGoModeTracking(itinerary))

    // If the rider is already aboard a known vehicle (sticky riding state —
    // e.g. this trip was started from a mid-ride search), keep the vehicle
    // match locked so matching never re-runs or re-prompts.
    const { goMode } = getState().otp
    const riding: RidingState | null = goMode?.riding ?? null
    if (
      riding?.vehicleId &&
      goMode?.vehicleMatch?.match?.confidence !== 'confirmed'
    ) {
      dispatch({
        payload: {
          confidence: 'confirmed' as const,
          distanceMeters: null,
          label: riding.routeShortName || riding.vehicleId,
          lastSeen: getCurrentTime().getTime(),
          routeId: riding.routeId,
          tripId: riding.tripId,
          vehicleId: riding.vehicleId
        },
        type: CONFIRM_VEHICLE
      })
    }

    // Last: does the plan now installed even start where the rider is? Every
    // AUTOMATIC path answered that before it got here (acceptAutoReplan's
    // 75 m origin gate); the rider's own tap answered nothing at all — 12.13.
    //
    // Awaited, and last for that reason: nothing below it waits, and in the
    // ordinary case (a plan that starts underfoot) it returns without doing
    // anything at all. Only a plan that needs recovering makes the caller's
    // own await outlive a plan fetch, which is the honest reading — the trip
    // is not started until its plan has been checked.
    await dispatch(recoverStaleStartOrigin())
  }
}

/**
 * Re-plan a trip whose installed plan begins somewhere the rider is not.
 *
 * 2026-09-08 10:40:15 (backlog 12.13): the rider, standing at I-35W & Lake St
 * Station, tapped an itinerary out of the result list they had left open since
 * 10:25 at 66th St, and `START_GO_MODE` took it whole — `legs[0].from` 7,409 m
 * behind them, `startTime` 10:25:00, a 9.2 km bike leg. The measurements were
 * all honest (100 % progress, 1,022 m to go, `status: deviated`); the plan was
 * not. See `START_ORIGIN_MAX_M` for the numbers and why the threshold is what
 * it is.
 *
 * It RECOVERS rather than asks. Two of the rider's standing rules decide the
 * shape: do not ask them to confirm what the app already knows (their position
 * and the plan's origin are both in hand, so there is nothing to put to them),
 * and an automatic update keeps the route they chose. So this re-plans from
 * where they are to the same destination with `keepRouteId` pinned to the
 * tapped plan's own first transit route — the missed-bus machinery, reused
 * whole: `reRouteFromCurrentPosition` reads the destination off the installed
 * plan's last leg and `applyAutoReroute` takes only a candidate that boards
 * that same route. When nothing does, it settles and the rider keeps the trip
 * they asked for; no other route and no other mode is ever substituted.
 *
 * `currentPlanIsDead` is what applyAutoReroute already passes, and it is the
 * truth here: a plan whose origin is kilometres behind the rider cannot be
 * flown, so its arrival time is not an arrival to defend. Without it the
 * replacement would be refused for arriving later than a plan that was never
 * going to happen.
 *
 * No loop is possible: the replacement is planned from the rider's own fix and
 * has to pass the 75 m origin gate to be applied at all, so it cannot itself
 * be stale. The per-plan latch below is belt-and-braces, and is keyed on the
 * plan so a SECOND stale tap is still recovered.
 *
 * Called from `beginGoMode`, where the plan is installed, AND from the position
 * tick — beginGoMode may arrive before any fix exists, and the arming is spent
 * only once a fix has actually answered the question, so exactly one of the two
 * answers it and later ticks return on the first line.
 */
export function recoverStaleStartOrigin() {
  return async function (dispatch: any, getState: any) {
    const goMode = getState().otp?.goMode
    const itinerary: Itinerary | null = goMode?.activeItinerary ?? null
    if (!goMode?.isActive || !itinerary) return

    // Only a plan `beginGoMode` has just installed is owed this question, and
    // only once. Anything else — an ordinary tick, a trip already underway — is
    // a rider who has legitimately travelled away from their own plan's start.
    if (session.staleStartOriginPending !== itinerarySignature(itinerary))
      return

    // Only the fix `reRouteFromCurrentPosition` itself would start from will
    // do: recovering off a fix it cannot see would announce a re-plan it then
    // declines to make. Since 51.3 that is the freshest fix within
    // FIX_ACCURACY_MAX_M (pickReplanOriginFix), never a kilometre-wide one: on
    // 2026-10-13 09:30:42 this re-plan ran from a 1,414 m fix. On a brand-new
    // trip there can be none yet when beginGoMode reaches here (the first fix
    // landed 69 ms after START_GO_MODE on the 09-08 ride, but nothing awaits
    // it), or only a poor one, so the question is left UNANSWERED — no latch —
    // and the first position tick with a usable fix, which calls this too,
    // answers it.
    const tracked: GeolocationPosition | null =
      goMode?.tracking?.lastPosition ?? null
    const fix: GeolocationPosition | null =
      replanOriginPick(getState())?.position ?? null
    if (!fix) {
      if (tracked?.coords) {
        noteReplanOriginWait(dispatch, getState(), 'stale-plan-origin')
        // ...but not for ever. The question is about the plan as it was
        // installed; a rider who has been moving for a minute since may have
        // ridden its access leg, and asking then would re-plan a trip that is
        // going fine (the false positive the latch exists to prevent). So a
        // wait past REPLAN_ORIGIN_MAX_AGE_MS spends the latch unanswered.
        // On the tick's clock, as noteReplanOriginWait stamps `since` (75.29):
        // at the nightly's ~12x a wall-clock minute held the question open
        // for twelve sim-minutes.
        const since = session.replanOriginWaitSince['stale-plan-origin']
        if (
          since != null &&
          getCurrentTime().getTime() - since > REPLAN_ORIGIN_MAX_AGE_MS
        ) {
          session.staleStartOriginPending = null
          noteReplanOriginResume(
            dispatch,
            getState(),
            'stale-plan-origin',
            true
          )
        }
      }
      return
    }
    const coords: any = fix.coords
    if (coords?.latitude == null || coords?.longitude == null) return
    const position: [number, number] = [coords.latitude, coords.longitude]

    session.staleStartOriginPending = null
    noteReplanOriginResume(dispatch, getState(), 'stale-plan-origin')

    if (
      !startOriginIsStale({
        accuracyM: coords.accuracy ?? null,
        itinerary,
        position,
        riding: !!goMode.riding
      })
    ) {
      return
    }

    // 47.2: a stale ACCESS leg is not a stale plan when the rider is already
    // standing at the first board stop in time for its run — re-planning there
    // threw away the bus at the platform (2026-10-12 16:17:15). Keep the plan;
    // the matcher's leg transition moves them onto the transit leg. The latch
    // is already spent above, exactly as on the re-plan path.
    //
    // On the tick's clock (75.29), the one the plan's board epoch is measured
    // against in a simulation or replay; the wall clock there is days or
    // weeks after the recorded board time, so the guard could never hold.
    const nowMs = getCurrentTime().getTime()
    if (
      riderAtFirstBoardStop({
        accuracyM: coords.accuracy ?? null,
        itinerary,
        liveLegTimes: goMode.liveLegTimes,
        nowMs,
        position
      })
    ) {
      const at = firstBoardStopMeasure({
        itinerary,
        liveLegTimes: goMode.liveLegTimes,
        position
      })
      // eslint-disable-next-line no-console
      console.log(
        `[go-mode] plan origin stale but rider ${Math.round(
          at?.distanceM ?? 0
        )}m from the first board stop, board in ${Math.round(
          ((at?.boardMs ?? nowMs) - nowMs) / 1000
        )}s — keeping the plan (47.2)`
      )
      return
    }

    const gap = originGapMeters(itinerary, position)
    // eslint-disable-next-line no-console
    console.log(
      `[go-mode] plan origin ${Math.round(
        gap ?? 0
      )}m from the rider — re-planning from here (12.13)`
    )
    if (isReplayActive()) return

    await dispatch(
      reRouteFromCurrentPosition({
        autoApply: true,
        keepRouteId: firstTransitLegRouteId(itinerary),
        reason: 'stale-plan-origin'
      })
    )
  }
}

/** The route id of an itinerary's first transit leg, or null when it has none. */
function firstTransitLegRouteId(itinerary: Itinerary): string | null {
  const leg = (itinerary.legs || []).find((l: any) => l.transitLeg)
  return leg ? getLegRouteId(leg) : null
}

/**
 * Step out of the Go Mode screen into the normal trip planner WITHOUT ending
 * the trip: tracking, notifications, and auto-updates keep running, and the
 * ReturnToTripBanner stays visible as the way back. Lands the rider on their
 * own last search results (or the search form when there are none).
 */
export function backgroundGoMode() {
  return function (dispatch: any, getState: any) {
    const { activeSearchId, goMode, searches } = getState().otp
    if (!goMode?.isActive || !goMode.activeItinerary) return
    dispatch(setGoModeBackgrounded(true))
    dispatch(
      setMobileScreen(
        activeSearchId && searches?.[activeSearchId]
          ? MobileScreens.RESULTS_SUMMARY
          : MobileScreens.SEARCH_FORM
      )
    )
  }
}

/**
 * Return from the planner to the active trip's Go Mode screen (banner tap or
 * after explicitly adopting an alternate itinerary).
 */
export function returnToGoMode() {
  return function (dispatch: any, getState: any) {
    // The mobile shell renders mainPanelContent (route/nearby/trip viewers) and
    // a viewed stop AHEAD of the mobile screen, so a rider who reached one of
    // those from the app menu would tap the banner, be back in Go Mode by every
    // measure of state, and still be looking at the viewer.
    const state = getState()
    const { ui } = state.otp
    if (ui.mainPanelContent !== null) dispatch(setMainPanelContent(null))
    if (ui.viewedStop) dispatch(setViewedStop(null))
    // ...and the ROUTE, which is a layer above all of that. `/feedback` and
    // `/settings` are real routes in the top-level Switch (webapp-routes,
    // responsive-webapp) — they render INSTEAD of the web app, so the whole
    // mobile-screen tree the three dispatches above address is unmounted and
    // the banner tap changes nothing the rider can see. On 2026-09-09 the
    // rider tapped it four times from `/feedback` (08:33:43-51: backgrounded
    // false + mobile screen GO_MODE each time, and no LOCATION_CHANGE in the
    // stream) and only escaped with the back gesture, 4m18s after the first
    // visit. routeTo carries the query string over, so the trip's URL state
    // survives the hop back.
    if (state.router?.location?.pathname !== '/') dispatch(routeTo('/'))
    dispatch(setGoModeBackgrounded(false))
    dispatch(setMobileScreen(MobileScreens.GO_MODE))
  }
}

/**
 * Start the live-tracking machinery for an already-active Go Mode trip: stop-time
 * prefetch, dev GPS-simulation hooks, vehicle tracking, and GPS polling. Split out
 * of beginGoMode so a trip restored from storage on reload (see
 * session-persistence) can resume tracking without resetting the restored state.
 */
export function startGoModeTracking(
  itinerary: Itinerary,
  options: { replay?: boolean } = {}
) {
  return async function (dispatch: any, getState: any) {
    // A replay is a replay through every door, not only the one replayTrip
    // opens (75.29): a swap mid-replay — a quiet re-plan, a missed-bus or
    // boarded-earlier auto-update — re-enters here through beginGoMode with
    // no options, and used to arm the LIVE machinery under the replay: the
    // live board timer, the 90 s wall-clock background interval (1026-1214:
    // REROUTE_SNAPSHOT every 9.75 sim-min at 6.5x, every 5.3 at 3.6x;
    // ride-1020-0907: an aboard check that ran only at speed 4) and the
    // browser's GPS poll, which took over when the track ended and pushed
    // "432m from the route" stamped with the wall clock (startPositionTracking
    // now refuses a replay itself). None is armed under replay, as on the
    // start path: a check whose cadence is set by the harness's speed is not
    // a recording of the ride.
    const replay = !!options.replay || isReplayActive()

    // Every door into a live trip passes through here — a fresh start, a
    // replan, a reroute, and the resume from storage — so this is the one
    // place that guarantees the updater is held for the whole of it. A
    // redundant call writes nothing.
    noteGoModeActivity({ onHoldChange: recordSessionEvent })

    // The lock-screen card, for the same reason and in the same place: this is
    // the only door a resumed trip comes through as well as a started one, and
    // the rider asked for a widget that stays up "when in go mode" (8.10), not
    // one that only appears on trips begun by hand.
    //
    // ONE card per Go Mode SESSION, not per itinerary. Every mid-trip re-plan
    // re-enters here — auto-reroute, onboard confirm, the aboard replan, the
    // quiet access replan — and minting a fresh id each time would tear the
    // card down and put a new one up on each of them; 2026-09-01's third ride
    // re-planned 14 times in 21 minutes. The id is module state, cleared with
    // the rest of TripSession by endGoMode, so a RESUMED page mints a new one
    // and the plugin sweeps whatever orphan the previous page left running.
    if (session.liveActivityTripId == null) {
      session.liveActivityTripId = `ga-${Date.now()}`
    }
    // Immediately, not on the first GPS fix: starting a trip is the moment the
    // phone goes in a pocket.
    pushLiveActivity(getState, Date.now())

    // A trip that had ALREADY ARRIVED when the page came back. Everything below
    // that starts a repeating job — the boarding stop-time prefetch, live
    // vehicle polling, the reroute-snapshot capture, and the GPS poll's own
    // cadence — exists to serve a trip with something left to do, and this one
    // has nothing. Restoring `arrivedAt` (cb453726) made the arrival visible
    // here; this is what acts on it, and it is the difference between a resumed
    // arrival card and the 2026-08-31 18:52 mount, which came back and armed
    // the whole live-trip machine over a rider standing 41 m from their door.
    //
    // Position tracking still starts: the map and the arrival card stay honest,
    // and handlePositionUpdate's post-arrival funnel holds the work to one fix
    // per ARRIVED_TRACKING_INTERVAL_MS.
    const resumedArrived = getState().otp?.goMode?.arrivedAt != null

    // The live board timer (38.2): the board keeps polling when fixes stop.
    // This is every door into a live trip, so it is armed here — replaced,
    // never stacked. Not for a trip that has already arrived (nothing left to
    // board) and not under replay (it reproduces recorded polls).
    if (resumedArrived || replay) stopLiveBoardTimer()
    else startLiveBoardTimer(dispatch, getState)

    // A reroute or missed-bus auto-update swaps the itinerary without going
    // through endGoMode, so clear the per-leg transition guard here too.
    session.lastTransitionedLegIndex = null
    // ...and the live-times throttle: the old plan's poll claimed it, and the
    // refresh it started is dropped by the swap (72.1), so without this the
    // new plan shows no live times until the 20 s window runs out — on
    // 2026-10-26 its first came 24 s after the swap.
    session.lastLiveLegTimesAt = 0
    // ...and the deviation smoother's memory. smoothDistanceFromRoute takes the
    // MINIMUM of this tick and the last, so a distance measured against the old
    // geometry damps the first tick against the new — the one tick where the
    // rider's relationship to the route has genuinely just changed. It was
    // cleared only in endGoMode, so every swap carried a stale number across.
    session.prevDistanceFromRoute = null
    // A deviated streak measured against the old geometry is not evidence
    // against the new one (35.2).
    session.deviatedSince = null
    // Damping ONE tick is not enough for the alert: on 2026-08-27 the off-route
    // push landed 0.9 s after this swap's START_GO_MODE (13:14:04) and 1.25 s
    // after a leg transition (13:16:20, "5464m from the planned route"). Give
    // the rider the convergence window before accusing them of drifting off a
    // line they have only just been handed.
    session.geometryChangedAtMs = getCurrentTime().getTime()
    // ...and the faster-route check's quiet minute (56.1): a plan that has
    // just been made from the rider's position is not compared with anything
    // until FASTER_ROUTE_SWAP_QUIET_MS has passed.
    session.planInstalledAtMs = getCurrentTime().getTime()

    // Pre-fetch stop times for all transit boarding stops — each for the
    // service day its own leg departs on (75.2), not the clock's.
    const prefetchNowMs = getCurrentTime().getTime()
    const { homeTimezone } = getState().otp.config
    for (const leg of resumedArrived ? [] : itinerary.legs) {
      const stopId = (leg as any).from?.stop?.gtfsId
      if (leg.transitLeg && stopId) {
        try {
          dispatch(
            findStopTimesForStop({
              date: legServiceDate(leg, prefetchNowMs, homeTimezone),
              stopId
            })
          )
        } catch {
          // Silently ignore — departure display degrades gracefully
        }
      }
    }

    // Expose GPS simulation on window for dev console access
    const w = window as any
    w.__startGpsSimulation = (speedMultiplier?: number) => {
      dispatch(startGpsSimulation(speedMultiplier))
    }
    w.__stopGpsSimulation = () => {
      dispatch(stopGpsSimulation())
    }
    w.__pauseGpsSimulation = () => {
      dispatch(pauseGpsSimulation())
    }
    w.__resumeGpsSimulation = () => {
      dispatch(resumeGpsSimulation())
    }
    // Test-only time control: jump the simulated clock forward (e.g. past a
    // departure) and re-run a position tick at the last fix without moving.
    // Together these make a "rider stands still through the departure"
    // scenario reproducible in seconds.
    w.__advanceSimulatedTime = (ms: number) => {
      if (session.simulationActive && session.simulatedTimeMs > 0) {
        session.simulatedTimeMs += ms
      }
    }
    w.__pingPosition = () => {
      const last = getState().otp?.goMode?.tracking?.lastPosition
      if (last) dispatch(handlePositionUpdate(last))
    }

    // Set initial tracking interval based on first leg — except on a trip that
    // is already over, which resumes at the post-arrival cadence rather than
    // at leg 0's. On 2026-08-31 both mounts dispatched `interval: 10000` for a
    // finished trip's first leg and then streamed at 1 Hz for 104 minutes.
    const interval = resumedArrived
      ? ARRIVED_TRACKING_INTERVAL_MS
      : getTrackingIntervalForLeg(itinerary.legs[0])
    dispatch(updateTrackingInterval({ interval }))

    // Start vehicle tracking if first leg is transit. Never on a resumed
    // arrival: there is no bus left to match, and this poll is the one that
    // outlives the tick — it has no arrival guard of its own. Arming it here
    // for a FINISHED trip whose leg 0 happened to be the bus is what produced
    // 392 vehicle-position responses over the 104 minutes of the 2026-08-31
    // 18:52 mount.
    const firstLeg = itinerary.legs[0]
    const firstLegRouteId = getLegRouteId(firstLeg)
    if (!resumedArrived && firstLeg?.transitLeg && firstLegRouteId) {
      dispatch(startVehicleTracking(firstLegRouteId))
    }

    // Trip replay drives position from the recorded GPS track (startTrackReplay),
    // not the device — skip the geolocation permission check and live polling.
    if (options.replay) {
      return
    }

    // The background route interval (56.1): ONE timer, ONE plan() per tick,
    // serving two consumers. Off the bus it is the faster-route check, on every
    // ride, recording or not; with trip recording on, the same answer is also
    // recorded as a REROUTE_SNAPSHOT ("alternatives to finish the trip") for
    // replay. backgroundRouteCheck decides per tick whether either wants it.
    // Never for a trip that has already arrived: a probe on a finished trip is
    // a real plan() call with nothing to plan toward. The tick stops the
    // interval on arrival, which bounds the damage at one probe and 90 s; not
    // arming it is the honest version, and it is what the ×4 in the 18:52
    // session was. Nor under a replay (above).
    if (!resumedArrived && !replay) {
      startRerouteSnapshotCapture(dispatch)
    }

    // Fill the boot card, when there is an honest way to fill it.
    //
    // START_GO_MODE nulls `progress` (reducers/go-mode.ts:696) and GoModeScreen
    // renders "Starting Trip… / Acquiring GPS signal…" while it is null. On a
    // fresh trip that is the truth. On a mid-trip replan it is not: the rider
    // is moving, the app knows where they are, and the screen goes blank until
    // the next fix happens to land. On 2026-08-31 the auto-applied
    // "boarded-earlier" replan re-dispatched START_GO_MODE at 17:15:01 and the
    // native watcher wedged on the same second; the next position arrived at
    // 17:16:01. The rider spent that minute on a bus platform looking at a boot
    // screen — "What's going on / Why don't you answer me" — with the 17:15:01
    // fix sitting in the store the whole time.
    //
    // Re-running that fix through the pipeline recomputes progress against the
    // NEW itinerary, which is exactly what the screen is waiting for. Age-gated:
    // a fix older than SEED_PROGRESS_MAX_AGE_MS would put the rider where they
    // are not, and the honest card is better than that.
    if (!session.simulationActive) {
      const seedState = getState().otp?.goMode
      const lastFix = seedState?.tracking?.lastPosition
      if (
        shouldSeedProgressFromLastFix({
          hasProgress: seedState?.progress != null,
          lastPositionMs: lastFix?.timestamp,
          maxAgeMs: SEED_PROGRESS_MAX_AGE_MS,
          nowMs: Date.now()
        })
      ) {
        dispatch(handlePositionUpdate(lastFix))
      }
    }

    // Start tracking whatever the browser's geolocation permission says
    // (75.10). This used to ask `navigator.permissions` first and, on
    // 'denied', simply not start: no tracking error, so GoModeScreen sat on
    // "Starting Trip… / Acquiring GPS signal…" for good with its own
    // "Location permission denied" card and Retry unreachable, and granting
    // permission later changed nothing because nothing asked again (chaos
    // C20: unchanged at +20 s, and 25 s after the grant). Asking anyway fixes
    // both — a denied browser answers the poll at once with PERMISSION_DENIED,
    // which is that card, and the same poll picks the trip up on its next
    // tick once the rider allows location, exactly as it already did for a
    // rider who refused the prompt itself. Inside the native shell the check
    // never meant anything: the watcher asks the OS and reports a refusal
    // (native-gps.ts). Simulation is unaffected — the poll stands aside while
    // it runs, and its first fix clears the card.
    dispatch(startPositionTracking())
  }
}

/**
 * The leg the trip has actually TRANSITIONED onto, for the session save.
 *
 * `session` is module-private and rebuilt by every page load, so this field
 * cannot ride in the store and cannot be read from `session-persistence`
 * either — that would point the dependency the wrong way round. `main.js`
 * already owns both sides of the save (it hands across the debug session id
 * for the same reason), so it reads it here and passes it in. See 6.30.
 */
export function currentTransitionedLegIndex(): number | null {
  return session.lastTransitionedLegIndex
}

/**
 * The run the rider picked by hand for the boarding ahead, or null, for the
 * session save (82.1) — read by main.js for the reason above.
 */
export function currentRiderPickedTripId(): string | null {
  return session.riderPickedTripId
}

/**
 * Pick a saved trip back up after the page went away and came back.
 *
 * create-otp-reducer has already rebuilt the trip from storage by the time this
 * runs; all that is left is to say so in the record and re-arm tracking. It
 * exists as its own entry point, rather than a bare startGoModeTracking call in
 * main.js, for one reason: a resumed ride had no beginning anyone could find.
 * `beginGoMode` dispatches START_GO_MODE and the resume path did not, so
 * build-fixture.js — which brackets a ride from START_GO_MODE to trip end —
 * could not build one at all. The 2026-08-31 18:52 session is the case: 104
 * minutes, 6,100 position/match/progress triples, and no way to replay a second
 * of it.
 */
export function resumeGoModeTrip() {
  return async function (dispatch: any, getState: any) {
    const goMode = getState().otp?.goMode
    if (!goMode?.isActive || !goMode.activeItinerary) return
    // The rider's departure pick (82.1), before anything can tick or save: its
    // plan is installed, so there is no override left below to say whose it is.
    const resumedPick = resumedRiderPickedTripId()
    if (resumedPick) {
      session.riderPickedTripId = resumedPick
      session.manualDepartureLock = true
    }
    dispatch(
      resumeGoMode({
        arrivedAt: goMode.arrivedAt ?? null,
        itinerary: goMode.activeItinerary,
        resumed: true
      })
    )
    await dispatch(startGoModeTracking(goMode.activeItinerary))

    // A trip that came back ALREADY ARRIVED still owes the rider an ending, and
    // the position stream is exactly what cannot be relied on to deliver it —
    // that is the whole of 13.5. Arm the dwell off the store's restored
    // `arrivedAt`, not off a fix; already spent means it ends on the next
    // macrotask. No-op for a round trip and in replay.
    armAutoEndTimer(dispatch, getState)
    // ...and a trip that came back NEAR the door picks the minute up where the
    // saved session left it, fix or no fix (12.17).
    syncNearArrivalTimer(dispatch, getState)

    // Put the departure pick's OWNER back (12.15). create-otp-reducer has
    // restored the value; whose it is lives in two module-level trip-session
    // flags that a page load rebuilds empty, and without them a restored
    // override belonged to nobody: `evaluateDepartureAnchor` refuses to
    // overwrite an override that does not equal `lastAutoAnchorMs` (so not the
    // anchor's), and `manualLock` was false (so not the rider's). A REACHABLE
    // restored pick was therefore held as though the anchor owned it, and the
    // rider's real one was equally unprotected. On 2026-09-08 the restored pick
    // happened to be unreachable, so the failure showed as 12.3 instead.
    const resumedOverride = resumedDepartureOverride()
    if (resumedOverride?.source === 'rider') {
      // Their choice, and it outranks the anchor for this boarding — exactly
      // what selectDeparture set before the page went away.
      session.manualDepartureLock = true
    } else if (resumedOverride) {
      // The anchor's own, so let it go on chasing an earlier same-route
      // departure rather than treating its own pick as untouchable.
      session.lastAutoAnchorMs = resumedOverride.ms
    }

    // Put the transition guard back — AFTER startGoModeTracking, which clears
    // it (it is the itinerary-swap reset, and a resume comes through the same
    // door). Left at null, `previousLegIndex` reads 0 on the first resumed
    // tick, `routeMatch.legIndex !== null` is trivially true, and the trip
    // announces a TRANSITION_LEG onto the leg the rider is already on: a leg
    // change in the record that never physically happened, and one ride-watch
    // reads as real (6.30).
    //
    // Suppressing the dispatch would have been the wrong fix. `advanceToLeg`
    // is the ONLY place `startVehicleTracking` runs for a mid-trip transit
    // leg, and `startGoModeTracking` arms it for leg 0 alone — so a resume
    // that merely stopped transitioning would come back with no vehicle
    // polling at all for the bus the rider is sitting on. Restore the guard
    // and do that leg's arming explicitly.
    const resumedLegIndex = resumedTransitionedLegIndex()
    const legs = goMode.activeItinerary.legs || []
    if (resumedLegIndex == null || !legs[resumedLegIndex]) return
    session.lastTransitionedLegIndex = resumedLegIndex

    // Never on a resumed ARRIVAL: there is no bus left to match, and this poll
    // outlives the tick — arming it for a finished trip is what produced the
    // 392 vehicle-position responses of the 2026-08-31 18:52 mount. Leg 0 is
    // excluded because startGoModeTracking has already handled it, and
    // re-arming would re-stamp transitLegEnteredAt for no reason.
    const resumedLeg: any = legs[resumedLegIndex]
    const resumedRouteId = getLegRouteId(resumedLeg)
    if (
      getState().otp?.goMode?.arrivedAt == null &&
      resumedLegIndex > 0 &&
      resumedLeg?.transitLeg &&
      resumedRouteId
    ) {
      dispatch(startVehicleTracking(resumedRouteId))
    }
  }
}

/**
 * Stop Go Mode and clean up
 */
export function endGoMode() {
  return function (dispatch: any, getState: any) {
    // Capture origin state before stopGoMode wipes the goMode slice.
    const { currentQuery, goMode } = getState().otp
    const originalFrom = goMode?.originalFrom
    const currentFrom = currentQuery?.from
    // ...and decide where a Current Location start goes, while the riding
    // fact, the route match and the session's simulation flag still exist.
    const stopFrom = stopOriginFor(getState(), originalFrom)

    // Everything the session HOLDS ON TO outside itself has to be released
    // before the session goes: timers keep firing, the listener keeps the
    // handler alive, and the two sticky cards live on the rider's phone (and
    // their watch) until they are cancelled.
    if (session.gpsPollingIntervalId)
      clearInterval(session.gpsPollingIntervalId)
    if (session.vehiclePositionIntervalId) {
      clearInterval(session.vehiclePositionIntervalId)
    }
    if (session.gpsSimulationTimeoutId) {
      clearTimeout(session.gpsSimulationTimeoutId)
    }
    // The arrival dwell (13.5). Reached by the rider's Stop, by their Done tap
    // (handleArrivedDone -> finishArrivedTrip -> endGoMode) and by the auto-end
    // itself, so a trip cannot be ended twice and no timer outlives it.
    clearAutoEndTimer()
    // ...and the near-destination dwell (12.17): a Stop inside the minute must
    // not be followed by an "Arrived" on a trip that no longer exists.
    clearNearArrivalTimer()
    stopLiveBoardTimer()
    if (session.visibilityChangeHandler) {
      document.removeEventListener(
        'visibilitychange',
        session.visibilityChangeHandler
      )
    }
    stopGpsWatchdog()
    stopRerouteSnapshotCapture()
    // The faster-route card (56.1): its lapse timer, and the push if one went
    // out — an offer for a trip the rider has ended is not one.
    clearFasterRouteExpiry()
    if (session.fasterRouteLatch.pushes > 0) cancelPush(FASTER_ROUTE_NOTICE_ID)
    if (goMode?.fasterRoute) {
      recordFasterRouteOffer(dispatch, goMode.fasterRoute, 'expired', {
        why: 'trip-ended'
      })
    }
    // Auto (65.2): the Undo's lapse timer, and its push if one went out.
    clearAutoUndoTimer()
    if (session.autoPushSent) cancelPush(AUTO_SWITCH_NOTICE_ID)
    // ...and the updater's clock starts. NOT a release: "Stop" is routinely a
    // step inside a ride — the rider taps it to re-run "I'm on the bus" — and
    // releasing here installed a queued bundle 18 ms later on 2026-09-13,
    // destroying the JS context five seconds before their next onboard flow
    // (backlog 15.6). The hold comes off after a quiet period instead, and
    // every further stop refreshes it. See util/native-updates.
    beginGoModeQuietPeriod({
      isTripActive: () => getState().otp?.goMode?.isActive === true,
      onHoldChange: recordSessionEvent
    })
    // Stop the native background-location stream (iOS shell) — ends the blue
    // location indicator and the battery draw between trips. Its watchdog is
    // already down, so it can't restart the stream it just lost.
    stopNativeGps()
    // ...and the lock-screen card, immediately: the rider ended the trip by
    // hand, so nothing on it is worth reading. An ARRIVAL ends it differently —
    // with a final state that lingers a couple of minutes (see the arrival
    // latch in handlePositionUpdate).
    stopLiveActivity()
    if (session.lastTurnCardKey !== null) cancelPush(TURN_CARD_NOTIFICATION_ID)
    if (session.lastPacingCard !== null) cancelPush(PACING_CARD_NOTIFICATION_ID)
    // ...and the two round-trip return alerts, which are the only pushes in Go
    // Mode that can be sitting in the OS's queue DATED INTO THE FUTURE. Nothing
    // else here would take them back: the trip session is about to be replaced,
    // and with it every record that they were ever armed. Unconditional,
    // because a plan may have been armed and then refreshed away, and
    // cancelling an id that was never scheduled is a no-op.
    cancelPush(RETURN_LEAVE_SOON_NOTIFICATION_ID)
    cancelPush(RETURN_LEAVE_NOW_NOTIFICATION_ID)
    // The per-leg turn-announcement latch lives in notification-service, keyed
    // on the leg OBJECT, and is permanent for that object's life — which
    // assumes a new trip brings new legs. False on the retry path, where
    // handleRetry re-enters beginGoMode with the same itinerary and
    // normalizeGoModeItinerary hands back the same legs; without this reset
    // every cue already announced stays silent for the whole retried trip.
    // Here and not in beginGoMode: a quiet access replan re-enters there
    // mid-trip with the transit legs deliberately object-identical, and
    // re-arming then is the 7/31 notification storm again.
    resetTurnAnnouncements()
    // The leg-entry latch is keyed the same way and makes the same assumption,
    // so it is re-armed in the same place and for the same retry-path reason.
    resetLegAnnouncements()
    // Same story for the warned-lateness baseline: keyed on the leg object, so
    // a retry that reuses the legs would inherit what the previous attempt had
    // already said and swallow the retried trip's first delay alert.
    resetDelayAlerts()

    // ...and then the trip's state goes in one line. Anything added to
    // TripSession is cleared by this automatically — which is the point.
    session = createTripSession()

    // Remove console simulation helpers
    const w = window as any
    delete w.__startGpsSimulation
    delete w.__stopGpsSimulation
    delete w.__pauseGpsSimulation
    delete w.__resumeGpsSimulation
    delete w.__advanceSimulatedTime
    delete w.__pingPosition

    dispatch(stopGoMode())

    // A Current Location start never comes back by the coordinates it was
    // captured at (51.2): on 2026-10-17 Stop at 17:50:57 restored the 17:25
    // start point, 5.4 km behind a rider on the Orange Line. It comes back
    // where the rider is now — or, clearly aboard, as the bus's next stop.
    if (stopFrom) {
      dispatch(setQueryParam({ from: stopFrom }))
      return
    }

    // If a mid-trip search replaced the origin with the rider's GPS position,
    // restore the origin they started with so the trip planner isn't left
    // showing "Current location". Automatic re-routes are isolated plans and
    // never touch currentQuery, but browseFromCurrentPosition deliberately
    // does — it IS a real search — so this restore is load-bearing.
    if (
      originalFrom &&
      currentFrom &&
      (currentFrom.lat !== originalFrom.lat ||
        currentFrom.lon !== originalFrom.lon)
    ) {
      dispatch(setQueryParam({ from: originalFrom }))
    }
  }
}

/**
 * The search origin Stop leaves behind when the trip started from "Current
 * Location" (51.2, cycle 24 Q1 = C: "GPS, but the next stop if I'm clearly
 * riding"). Null for a typed address or saved place — those are restored as
 * they always were.
 *
 * - Clearly riding (`stopOriginAboard`) → the bus's next stop, as a plain
 *   named place WITHOUT the CURRENT_LOCATION category: with it, the Plan tap's
 *   syncCurrentLocationOrigin would move the point back to raw GPS under the
 *   stop's name.
 * - Otherwise → the start's own label and category at the freshest fix:
 *   the re-plan origin pick, else Go Mode's latest fix, else the planner's.
 *   The label comes from `originalFrom`, not the current `from`, which a
 *   remount may have renamed after a stop.
 * - No fix at all → the start as it was; it keeps its category, so the next
 *   search's sync still moves it to GPS.
 *
 * Must run before stopGoMode() and before the trip session is replaced.
 */
function stopOriginFor(state: any, originalFrom: any): any | null {
  if (originalFrom?.category !== 'CURRENT_LOCATION') return null
  const goMode = state?.otp?.goMode
  const lastPosition: GeolocationPosition | null =
    goMode?.tracking?.lastPosition ?? null
  const simulated = session.simulationActive || isReplayActive()
  const nowMs =
    simulated && lastPosition?.timestamp != null
      ? Number(lastPosition.timestamp)
      : Date.now()
  const aboard = stopOriginAboard(state, nowMs)
  if (aboard) return aboard
  const coords =
    replanOriginPick(state)?.position?.coords ??
    lastPosition?.coords ??
    state?.otp?.location?.currentPosition?.coords ??
    null
  if (
    coords &&
    Number.isFinite(coords.latitude) &&
    Number.isFinite(coords.longitude)
  ) {
    return { ...originalFrom, lat: coords.latitude, lon: coords.longitude }
  }
  return { ...originalFrom }
}

/**
 * Put a FINISHED trip away: end Go Mode and land on the search form, never on a
 * stale results list.
 *
 * The one place that happens, because there are now two callers and they must
 * not drift: the rider's own "Done" on the arrival card (GoModeScreen's
 * handleArrivedDone) and the dwell timer's auto-end after
 * AUTO_END_AFTER_ARRIVAL_MS (armAutoEndTimer).
 * Both dispatches go out together, so the screen swaps before GoModeScreen's
 * inactive-redirect effect can route to RESULTS_SUMMARY.
 */
export function finishArrivedTrip() {
  return function (dispatch: any) {
    dispatch(endGoMode())
    dispatch(setMobileScreen(MobileScreens.SEARCH_FORM))
  }
}

/**
 * Disarm the arrival dwell. Called from every exit a trip has — endGoMode (so
 * the rider's Stop, the Done tap through finishArrivedTrip, and the auto-end
 * itself), and beginGoMode, which installs a new itinerary WITHOUT rebuilding
 * the session, so a timer armed on the previous arrival would otherwise be
 * left running over the next trip. `session = createTripSession()` nulls the
 * field but does not stop the timer, which is the whole reason this exists.
 */
function clearAutoEndTimer(): void {
  if (session.autoEndTimeoutId) {
    clearTimeout(session.autoEndTimeoutId)
    session.autoEndTimeoutId = null
  }
}

/**
 * Arm the one-way arrival dwell on the WALL CLOCK.
 *
 * The 2026-09-11 build put the AUTO_END_AFTER_ARRIVAL_MS check in the arrived
 * branch of handlePositionUpdate, so it was only ever evaluated when a fix
 * arrived. On 2026-09-17 (`mu69yw00-bo98a0`) `SET_ARRIVED` fired at 21:41:31,
 * two stale `POSITION_RESPONSE`s followed, and then thirteen `POSITION_FETCHING`
 * with no response at all from 21:42:43 to 21:48:55 — the rider had gone
 * indoors. No tick, no check, no end: 7m24s of a finished trip and counting
 * (backlog 13.5). A dwell needs a clock, not a tick.
 *
 * Idempotent, so the tick may call it as a safety net for a trip that came back
 * from persistence already arrived without a fresh `SET_ARRIVED`.
 *
 * NOT armed when:
 *  - a ROUND TRIP is live. Its arrival is a pause with the return countdown
 *    still to run; runReturnCountdown owns that case and keeps running.
 *  - GPS simulation or replay is driving the trip. Both run on the simulated
 *    clock (getCurrentTime / session.simulatedTimeMs), which advances in jumps
 *    of whatever the fixture says and is scaled by simulationSpeedMultiplier;
 *    a wall-clock timeout would fire at a moment that has no meaning in the
 *    reproduced ride. A replayed trip is not put away on a real-time timer.
 */
function armAutoEndTimer(dispatch: any, getState: any): void {
  if (session.autoEndTimeoutId) return
  if (session.simulationActive || isReplayActive()) return
  const goMode = getState().otp?.goMode
  if (!goMode?.isActive || goMode.arrivedAt == null) return
  if (goMode.roundTrip) return
  // At a STOP of a multi-stop trip the rider is running an errand; the trip
  // goes on when they continue (43.1). Only the destination auto-ends.
  if (hasNextSegment(goMode.multiStop)) return

  const arrivedAt: number = goMode.arrivedAt
  // A trip resumed inside the dwell window (session-persistence refuses a
  // resume more than ARRIVED_RESUME_GRACE_MS old, so 3-5 min) is already past
  // the threshold and ends on the next macrotask. Capped at the dwell itself:
  // `arrivedAt` and `Date.now()` can disagree by more than the dwell — a device
  // clock correction, or a test that spies `Date.now` while the tick stamped
  // the arrival off the real one — and an uncapped delay is either days of a
  // trip left open or, past 2^31 ms, a setTimeout that fires immediately.
  const delay = Math.min(
    AUTO_END_AFTER_ARRIVAL_MS,
    Math.max(0, arrivedAt + AUTO_END_AFTER_ARRIVAL_MS - Date.now())
  )
  session.autoEndTimeoutId = setTimeout(() => {
    session.autoEndTimeoutId = null
    // Everything that could have changed in three minutes: the rider tapped
    // Done, tapped Stop, started another trip, or a round trip was installed.
    const current = getState().otp?.goMode
    if (!current?.isActive || current.arrivedAt == null) return
    if (current.roundTrip) return
    if (hasNextSegment(current.multiStop)) return
    // `warn`, not `log`: the debug sink carries only warn and error, and a
    // verify should not have to infer the auto-end from arithmetic (13.5).
    // eslint-disable-next-line no-console
    console.warn(
      '[go-mode] auto-end: arrived ' +
        `${Math.round((Date.now() - current.arrivedAt) / 1000)}s ago, ` +
        'ending the trip'
    )
    // The rider's Done tap ends through this same action, so the two cannot
    // drift.
    dispatch(finishArrivedTrip())
  }, delay)
}

/**
 * The one-way arrival latch, and everything that has to go with it.
 *
 * Lifted out of handlePositionUpdate (2026-10-20, 12.17) because it now has a
 * second caller: the near-destination dwell's wall-clock timer, which arrives a
 * rider who has stayed within ARRIVAL_RADIUS_M of a bike or walking finish for
 * ARRIVAL_DWELL_MS even when no further fix comes. A copy would drift, and
 * every line below is here because an arrival once went out without it.
 *
 * `why` is what the tick measured on the arriving fix — logged, never decided
 * on. `byDwell` says the minute fired it rather than the distance or the
 * scalar.
 */
function latchArrival(
  dispatch: any,
  getState: any,
  nowMs: number,
  why: {
    byDwell: boolean
    distanceToDestination?: number | null
    finalLegProgress?: number | null
    overallProgress: number
  }
): void {
  const goMode = getState().otp?.goMode
  if (!goMode) return
  // The dwell's own timer is spent either way: the distance got there first,
  // or this is the dwell.
  clearNearArrivalTimer()
  // Say which condition fired. The daemon reads this stream and had no way
  // to tell an arrival from a trip that simply stopped reporting, and a
  // one-way latch deserves a reason in the record.
  // eslint-disable-next-line no-console
  console.log(
    `[go-mode] arrived${
      why.byDwell ? ' (dwell)' : ''
    }: progress=${why.overallProgress.toFixed(2)}% ` +
      `finalLegProgress=${
        why.finalLegProgress == null
          ? 'n/a'
          : `${why.finalLegProgress.toFixed(2)}%`
      } ` +
      `distanceToDestination=${
        why.distanceToDestination == null
          ? 'unknown'
          : `${Math.round(why.distanceToDestination)}m`
      }`
  )
  dispatch(setArrived(nowMs))
  if (hasNextSegment(goMode.multiStop)) {
    // `warn` so the debug sink carries it: the daemon has to be able to
    // tell a pause at a stop from a trip that never ended (13.5).
    // eslint-disable-next-line no-console
    console.warn(
      `[go-mode] multi-stop: arrived at stop ${goMode.multiStop.index + 1} of ${
        goMode.multiStop.segments.length - 1
      } ` +
        `(${goMode.multiStop.stopNames[goMode.multiStop.index] || '?'}); ` +
        'no auto-end, waiting for the rider to continue'
    )
  }
  // ...and the dwell starts ticking on the wall clock from here, whether or
  // not another fix ever arrives (backlog 13.5). A round trip is refused
  // inside armAutoEndTimer — its arrival is a pause.
  armAutoEndTimer(dispatch, getState)
  // Take the card down with the arrival on it. Every later tick returns at
  // the `hasArrived` guard in handlePositionUpdate, so this is the only
  // chance to say so.
  pushLiveActivity(getState, nowMs)
  // On a ROUND TRIP the arrival is a pause, not an ending: hand the two
  // return alerts to the OS now, while the JS layer is certainly alive.
  // The tick-driven countdown below is the primary path, but the rider is
  // about to pocket the phone for hours and iOS will suspend this WebView
  // long before the departure. Same stable ids either way, so at worst one
  // replaces the other.
  if (goMode.roundTrip) {
    armReturnPushes(goMode.roundTrip, nowMs)
    // eslint-disable-next-line no-console
    console.log(
      '[go-mode] round trip: countdown armed leaveBy=' +
        `${new Date(goMode.roundTrip.leaveByMs).toISOString()} ` +
        `remaining=${Math.round(
          (goMode.roundTrip.leaveByMs - nowMs) / 60000
        )}min`
    )
  }
  // The tick's quiesce only governs what handlePositionUpdate does; the two
  // subsystems that live outside the tick have to be told separately, and
  // on 2026-08-28 neither was. The trip was over at 22:08:37 and the rider
  // ended it by hand at 23:37:04 — 48% of that ride's telemetry (16,740 of
  // 34,784 actions) was recorded in between.
  stopRerouteSnapshotCapture()
  stopVehiclePolling()
  stopLiveBoardTimer()
  dispatch(updateTrackingInterval({ interval: ARRIVED_TRACKING_INTERVAL_MS }))
  // Resize the running poll in place, the way advanceToLeg does: the store
  // value is read once, when the interval is armed, so a dispatch on its
  // own never reaches the setInterval already ticking. Replay drives
  // positions from the recorded track and simulation from its own timer —
  // neither has a poll to resize, and starting one would put a live GPS
  // stream underneath a reproduced trip.
  if (!session.simulationActive && !isReplayActive()) {
    if (session.gpsPollingIntervalId) {
      clearInterval(session.gpsPollingIntervalId)
      session.gpsPollingIntervalId = null
    }
    dispatch(startPositionTracking())
  }
}

/** Disarm the near-destination dwell's timer. Idempotent. */
function clearNearArrivalTimer(): void {
  if (session.nearArrivalTimeout) {
    clearTimeout(session.nearArrivalTimeout.id)
    session.nearArrivalTimeout = null
  }
}

/**
 * Bring the near-destination dwell's WALL-CLOCK timer in line with the store
 * (backlog 12.17, Q4 "also count it once I've been within 75 m for a minute").
 *
 * The tick decides the dwell on every fix, but a decision that waits for a fix
 * is the 13.5 failure again: a rider who locks the bike 60 m from the pin and
 * walks indoors stops producing fixes, and a minute measured by fixes never
 * ends. So the minute is ALSO a timer, armed off `goMode.nearDestination`:
 *  - armed when the store holds a dwell that applies to this itinerary and
 *    none is armed for that `sinceMs`;
 *  - cleared when the store holds none (a fix beyond ARRIVAL_RADIUS_M, the
 *    trip arriving, STOP_GO_MODE, a new itinerary with another destination);
 *  - never armed during simulation or replay (the armAutoEndTimer rule —
 *    those run on the simulated clock, and the tick decides there).
 *
 * Called from the tick, from resumeGoModeTrip (so a relaunch at the door picks
 * up the minute where the saved session left it), from beginGoMode, and,
 * clearing, from endGoMode.
 */
function syncNearArrivalTimer(dispatch: any, getState: any): void {
  const goMode = getState().otp?.goMode
  const near: NearDestination | null = goMode?.nearDestination ?? null
  const applies =
    !!goMode?.isActive &&
    goMode.arrivedAt == null &&
    nearDestinationApplies(near, goMode.activeItinerary?.legs)
  if (!applies || !near || session.simulationActive || isReplayActive()) {
    clearNearArrivalTimer()
    return
  }
  if (session.nearArrivalTimeout?.sinceMs === near.sinceMs) return
  clearNearArrivalTimer()
  const sinceMs = near.sinceMs
  session.nearArrivalTimeout = {
    id: setTimeout(() => {
      session.nearArrivalTimeout = null
      fireNearArrival(dispatch, getState, sinceMs)
    }, nearDestinationDelayMs(near, Date.now())),
    sinceMs
  }
}

/**
 * The dwell's timer has run out: arrive through the same latch a distance
 * arrival uses, and say so the way that tick would have.
 *
 * Everything that could have changed in a minute is checked again, from the
 * store rather than from the closure: the rider tapped Stop, the trip arrived
 * on distance in the meantime, a fix beyond 75 m cleared the dwell, a re-plan
 * or the next multi-stop segment moved the destination, or this timer was
 * armed for a minute that has since been replaced.
 */
function fireNearArrival(dispatch: any, getState: any, sinceMs: number): void {
  const goMode = getState().otp?.goMode
  if (!goMode?.isActive || goMode.arrivedAt != null) return
  const near: NearDestination | null = goMode.nearDestination ?? null
  if (!near || near.sinceMs !== sinceMs) return
  const legs = goMode.activeItinerary?.legs
  const nowMs = Date.now()
  if (!nearDestinationDwellDone(near, legs, nowMs)) {
    // Early (a clock step): try again for what is left of the minute.
    if (nearDestinationApplies(near, legs))
      syncNearArrivalTimer(dispatch, getState)
    return
  }
  // `warn` so the debug sink carries it, like the auto-end's own line.
  // eslint-disable-next-line no-console
  console.warn(
    `[go-mode] arrival dwell: within 75 m for ${Math.round(
      (nowMs - near.sinceMs) / 1000
    )}s, arriving`
  )
  // The status the arrival tick would have shown, so the card, the store and
  // the notification check read the same thing it would have.
  const prev = goMode.progress
  const completed = prev ? { ...prev, status: 'completed' as const } : null
  if (completed) dispatch(updateProgress(completed))
  latchArrival(dispatch, getState, nowMs, {
    byDwell: true,
    distanceToDestination: prev?.distanceToDestination ?? null,
    finalLegProgress: prev?.finalLegProgress ?? null,
    overallProgress: prev?.overallProgress ?? 0
  })
  // The tick's notification pass is what says "Arrived" on a distance arrival;
  // there is no tick here, so ask the same check the same question.
  if (completed) {
    const done = checkTripComplete(
      completed,
      getState().otp?.goMode?.notifications?.sentNotifications || []
    )
    if (done) emitNotification(dispatch, done, goMode.notifications)
  }
  // ...and take the two sticky wrist cards down, as the arrival tick does.
  if (session.lastTurnCardKey !== null) {
    cancelPush(TURN_CARD_NOTIFICATION_ID)
    session.lastTurnCardKey = null
  }
  if (session.lastPacingCard !== null) {
    cancelPush(PACING_CARD_NOTIFICATION_ID)
    session.lastPacingCard = null
  }
}

/**
 * The fix an automatic re-plan may start from (51.3) — see
 * `pickReplanOriginFix`. Simulation and replay fixes carry the simulated clock
 * in `timestamp`, so there the newest fix's own time is "now" (the same
 * forcing transit trust's fix age uses) and recorded rides replay the same.
 */
function replanOriginPick(state: any): ReplanOriginPick | null {
  const goMode = state?.otp?.goMode
  const lastPosition: GeolocationPosition | null =
    goMode?.tracking?.lastPosition ?? null
  const simulated = session.simulationActive || isReplayActive()
  const nowMs =
    simulated && lastPosition?.timestamp != null
      ? Number(lastPosition.timestamp)
      : Date.now()
  return pickReplanOriginFix({
    goModeFix: lastPosition,
    lastTrustedFix: goMode?.tracking?.lastTrustedPosition ?? null,
    nowMs,
    plannerFix: state?.otp?.location?.currentPosition ?? null
  })
}

/**
 * Record that an automatic re-plan is waiting for a usable origin fix (51.3).
 * Writes `REPLAN_ORIGIN_WAIT {phase: 'wait'}` once per wait, not per tick.
 */
function noteReplanOriginWait(dispatch: any, state: any, reason: string) {
  if (session.replanOriginWaitSince[reason] != null) return
  const nowMs = getCurrentTime().getTime()
  session.replanOriginWaitSince = {
    ...session.replanOriginWaitSince,
    [reason]: nowMs
  }
  const coords = state?.otp?.goMode?.tracking?.lastPosition?.coords
  dispatch({
    payload: {
      fixAccuracyM:
        coords?.accuracy != null ? Math.round(coords.accuracy) : null,
      phase: 'wait',
      reason,
      tMs: getCurrentTime().getTime()
    },
    type: REPLAN_ORIGIN_WAIT
  })
}

/**
 * The other end of `noteReplanOriginWait`: a usable fix has ended the wait for
 * `reason` (see REPLAN_ORIGIN_WAIT). Silent when it never waited.
 */
function noteReplanOriginResume(
  dispatch: any,
  state: any,
  reason: string,
  gaveUp = false
) {
  const since = session.replanOriginWaitSince[reason]
  if (since == null) return
  const rest = { ...session.replanOriginWaitSince }
  delete rest[reason]
  session.replanOriginWaitSince = rest
  const pick = replanOriginPick(state)
  dispatch({
    payload: {
      fixAccuracyM:
        pick?.position?.coords?.accuracy != null
          ? Math.round(pick.position.coords.accuracy)
          : null,
      fixAgeMs: pick ? Math.round(pick.ageMs) : null,
      fixSource: pick?.source ?? null,
      // The wait ended without a usable fix (stale-plan-origin only).
      gaveUp,
      phase: 'resume',
      reason,
      tMs: getCurrentTime().getTime(),
      waitedMs: getCurrentTime().getTime() - since
    },
    type: REPLAN_ORIGIN_WAIT
  })
}

/**
 * Where a mid-trip search should start FROM. Aboard a bus, "current position"
 * is a moving mid-street point the rider can't act on, so plan from the next
 * stop ahead on their line, anchored to when the bus gets there. Otherwise plan
 * from the GPS fix, now. Shared by the isolated auto-reroute and the rider's
 * own "Search from here" so the two never disagree about where they are.
 */
function currentPositionOrigin(
  state: any,
  options: { trustedOnly?: boolean } = {}
): {
  date: string
  from: any
  time: string
} | null {
  const goMode = state.otp.goMode
  const lastPosition: GeolocationPosition | null =
    goMode?.tracking?.lastPosition
  if (!lastPosition) return null
  const { homeTimezone } = state.otp.config

  const riding = goMode?.riding
  // The tick's clock, as stop-origin.ts already passes (75.29): the default is
  // the wall clock, which in a replay stamped the aboard re-plan with today's
  // date and, off the corridor, picked the leg's LAST stop as "not yet
  // reached" because every recorded arrival lies before it.
  const nextStop = riding
    ? getNextStopOnRide(state, getCurrentTime().getTime())
    : null
  if (riding && nextStop) {
    const zoned = utcToZonedTime(nextStop.arrivalEpoch, homeTimezone)
    return {
      date: format(zoned, coreUtils.time.OTP_API_DATE_FORMAT),
      from: { lat: nextStop.lat, lon: nextStop.lon, name: nextStop.name },
      time: format(zoned, coreUtils.time.OTP_API_TIME_FORMAT)
    }
  }
  // Off a bus, the freshest fix good enough to plan from (51.3) — never a
  // kilometre-wide one. An automatic re-plan (`trustedOnly`) gets null when
  // there is none, and its caller waits for one; the rider's own search falls
  // back to the latest fix, because they asked and a plan from roughly here
  // beats no plan.
  const fix =
    replanOriginPick(state)?.position ??
    (options.trustedOnly ? null : lastPosition)
  if (!fix) return null
  // Anchored to NOW, so it asks for the second it is actually at (18.4).
  // `coreUtils.time.getCurrentTime` is `format(now, OTP_API_TIME_FORMAT)` and
  // would floor this request to the minute it started in.
  const nowZoned = utcToZonedTime(getCurrentTime().getTime(), homeTimezone)
  return {
    date: coreUtils.time.getCurrentDate(homeTimezone),
    from: {
      category: 'CURRENT_LOCATION',
      lat: fix.coords.latitude,
      lon: fix.coords.longitude,
      name: CURRENT_LOCATION_NAME
    },
    time: format(nowZoned, GO_MODE_API_TIME_FORMAT)
  }
}

/**
 * The rider's own "show me other ways from here": run a REAL search — origin at
 * their actual position (or the next stop ahead when aboard), destination
 * unchanged — and hand them the normal trip-planner results screen, which
 * already has the expand-map/list toggle, tap-a-leg-to-zoom, and a "Switch to
 * this trip" button on every itinerary (metro-itinerary renders it whenever
 * goMode.isActive). The trip keeps running behind the ReturnToTripBanner.
 *
 * Unlike reRouteFromCurrentPosition this deliberately DOES touch currentQuery
 * and the active search — that is what makes the planner render it. The
 * isolation rule applies to AUTOMATIC re-routes (which must never disturb a
 * planner the rider is reading), not to a search the rider just asked for.
 * endGoMode restores goMode.originalFrom afterwards.
 *
 * VERIFIABLY ABOARD a known bus (sticky riding fact with a tripId), the
 * question "other ways from here" really means "where should I get off THIS
 * bus" — a point-to-point plan from a mid-street moving position can invent
 * itineraries that require boarding a bus the rider is already on (or worse,
 * getting off it). Those requests hand off to replanFromAboard's explicit
 * path, which drives the existing onboard alight-stop UI. One gate here
 * covers all three TripSheet entries (profile chips, "Search from here", the
 * NL box). A route-only riding fact (no tripId) keeps today's planner search,
 * and so does a rider who has stepped off at the leg's alight stop while the
 * fact waits for the next bus (`riderLeftRiddenLeg`, 70.3).
 */
export function browseFromCurrentPosition(
  options: { preferences?: any; profileId?: string } = {}
) {
  return function (dispatch: any, getState: any) {
    const state = getState()
    const goMode = state.otp.goMode
    const itinerary: Itinerary | null = goMode?.activeItinerary
    const legs = itinerary?.legs || []
    const destLeg = legs[legs.length - 1]
    const origin = currentPositionOrigin(state)
    // At a transfer stop the riding fact still names the bus just left (it
    // clears only on TRANSITION_LEG, held while the next bus is > 5 min out).
    // A rider standing at the alight stop while that bus has moved on is not
    // aboard: no get-off list, no stay-seated levers (70.3). The fact itself
    // is left alone.
    const leftRiddenLeg = riderLeftRiddenLeg(state, getCurrentTime().getTime())

    if (goMode?.riding?.tripId && itinerary && !leftRiddenLeg) {
      dispatch(
        replanFromAboard({
          autoApply: false,
          preferences: options.preferences,
          profileId: options.profileId,
          reason: 'rider-reroute'
        })
      )
      return
    }

    // No fix or no destination yet: fall back to the plain step-out rather than
    // dead-ending the button. The rider still lands in the planner.
    if (!itinerary || !destLeg || !origin) {
      dispatch(backgroundGoMode())
      return
    }

    // Same preference ladder as the auto-reroute: an explicit profile wins,
    // then caller-supplied levers, then (mid-ride) stay-seated so transfers
    // away from the boarded bus cost extra.
    const profile = options.profileId
      ? getRoutingProfile(options.profileId)
      : undefined
    const riding = leftRiddenLeg ? null : goMode?.riding
    const nextStop = riding
      ? getNextStopOnRide(state, getCurrentTime().getTime())
      : null
    const routingPreferences =
      profile?.prefs ??
      options.preferences ??
      (riding && nextStop ? getRoutingProfile('stay-seated')?.prefs : undefined)

    dispatch(
      setQueryParam(
        {
          activeProfileId: profile?.id,
          date: origin.date,
          // Force depart-at: an earlier arrive-by search must not carry over
          // into "leave from here, now".
          departArrive: 'DEPART',
          from: origin.from,
          // The destination below is the end of the segment being guided — a
          // multi-stop trip's next stop — so the planner's stops must not be
          // routed through on the way to it (43.1).
          intermediatePlaces: [],
          routingPreferences,
          time: origin.time,
          to: {
            lat: destLeg.to.lat,
            lon: destLeg.to.lon,
            name: destLeg.to.name
          }
        },
        // A searchId makes setQueryParam fire the real routingQuery, which
        // already biases toward goMode.riding.routeId ("stay on this bus"
        // ranks first) and suppresses recents while Go Mode is active.
        randId()
      )
    )

    dispatch(setGoModeBackgrounded(true))
    dispatch(setMobileScreen(MobileScreens.RESULTS_SUMMARY))
  }
}

/**
 * Put alternatives the app has ALREADY fetched in front of the rider, in the
 * planner they know — without running a second search.
 *
 * browseFromCurrentPosition is the rider-initiated twin of this and differs in
 * exactly one thing: it hands setQueryParam a searchId, which makes the real
 * routingQuery run. Here the itineraries are in hand — an isolated re-plan
 * already paid for them — so the query is written WITHOUT a searchId (currentQuery
 * only, no fetch) and the results are seeded straight into state.otp.searches
 * through the same two actions routingQuery would dispatch. Re-issuing the query
 * would spend a second round trip to be told something the rider has already
 * been pushed the numbers for, and a search window that has moved on can answer
 * differently — the screen must show what the notification talked about.
 *
 * From there it is an ordinary results screen: the expand-map/list toggle, the
 * per-leg zoom, and the "Switch to this trip" button metro-itinerary renders
 * whenever goMode.isActive. Nothing is applied. Switching is the rider's tap,
 * which is the entire point for an ambiguous missed bus — the app is not sure
 * the bus is gone, so it must not change their route on a guess.
 *
 * Backgrounds the trip so the ReturnToTripBanner is there to go back with, the
 * same as a browse; endGoMode restores goMode.originalFrom on exit, since the
 * origin is now the rider's GPS position either way.
 *
 * Returns false, having done nothing, when there is no position, no destination
 * or nothing to show — the caller keeps its own bookkeeping honest by that.
 */
export function showRerouteCandidates(candidates: Itinerary[]) {
  return function (dispatch: any, getState: any): boolean {
    const state = getState()
    const itinerary: Itinerary | null = state.otp?.goMode?.activeItinerary
    const legs = itinerary?.legs || []
    const destLeg = legs[legs.length - 1]
    const origin = currentPositionOrigin(state)
    if (!candidates?.length || !itinerary || !destLeg || !origin) return false

    dispatch(
      setQueryParam({
        date: origin.date,
        // Force depart-at, for the same reason a browse does: an earlier
        // arrive-by search must not carry into "leave from here, now".
        departArrive: 'DEPART',
        from: origin.from,
        intermediatePlaces: [],
        time: origin.time,
        to: {
          lat: destLeg.to.lat,
          lon: destLeg.to.lon,
          name: destLeg.to.name
        }
      })
    )

    const searchId = randId()
    dispatch(
      routingRequest({
        activeItinerary: null,
        pending: 1,
        routingType: 'ITINERARY',
        searchId,
        updateSearchInReducer: false
      })
    )
    dispatch(
      routingResponse({
        // No `index`: the reducer then appends the response, which is the
        // shape a single non-mode-combination request produces.
        response: {
          plan: {
            // Shallow-cloned because the ROUTING_RESPONSE reducer runs
            // applyRouteModeOverrides over the itineraries IN PLACE, and these
            // objects are still live in goMode.reRoute.candidates.
            itineraries: candidates.map((i) => ({
              ...i,
              legs: (i.legs || []).map((l) => ({ ...l }))
            })),
            routingErrors: []
          },
          requestId: searchId
        },
        searchId
      })
    )

    dispatch(setGoModeBackgrounded(true))
    dispatch(setMobileScreen(MobileScreens.RESULTS_SUMMARY))
    return true
  }
}

/**
 * Re-plan from the rider's current GPS position to the trip destination as an
 * ISOLATED background plan (real OTP results — no fabricated data): no shared
 * currentQuery, no URL change, no active-search churn, so the trip planner the
 * rider may be browsing in the foreground is never disturbed. Results resolve
 * here in the thunk (screen-independent) into goMode.reRoute and are
 * auto-apply-or-discard: applyAutoReroute swaps in a same-route result, and
 * anything else settles into goMode.reRoute (status AND, since 2026-09-03, the
 * itineraries themselves). eb74a9d8 replaced the Switch/Keep card with the
 * planner, so no screen renders that slice on its own; the two things that read
 * it back out are the rider's own browse (browseFromCurrentPosition, a fresh
 * search) and the AMBIGUOUS missed-bus branch of handlePositionUpdate, which
 * hands these very candidates to the planner via showRerouteCandidates rather
 * than discarding them. Optionally applies a routing profile.
 */
export function reRouteFromCurrentPosition(
  options: {
    // Apply the best result automatically — used when the current itinerary
    // is definitively dead (missed bus) and there is nothing for the rider to
    // decide. Without it, results only settle reRoute bookkeeping.
    autoApply?: boolean
    // Restrict an auto-applied result to itineraries boarding this route (the
    // one the rider already chose). Never force a different route on them.
    keepRouteId?: string | null
    preferences?: any
    profileId?: string
    reason?: string
  } = {}
) {
  return async function (dispatch: any, getState: any) {
    const state = getState()
    const goMode = state.otp.goMode
    const itinerary: Itinerary | null = goMode?.activeItinerary
    const lastPosition: GeolocationPosition | null =
      goMode?.tracking?.lastPosition
    const legs = itinerary?.legs || []
    const destLeg = legs[legs.length - 1]
    // Aboard a bus this resolves to the next stop ahead at the time the bus
    // gets there, else the freshest trustworthy GPS fix — see
    // currentPositionOrigin. Every caller is automatic, and each waits before
    // calling when there is no such fix (51.3); this is the backstop.
    const origin = currentPositionOrigin(state, { trustedOnly: true })

    // Need a real position and destination — never fabricate either.
    if (!itinerary || !lastPosition || !destLeg || !origin) {
      dispatch(setRerouteResult(null))
      return
    }

    // Not a searches[] key anymore — a stale-response token: only the newest
    // in-flight reroute may resolve into goMode.reRoute.
    const searchId = randId()
    dispatch(
      startReroute({
        autoApply: !!options.autoApply,
        keepRouteId: options.keepRouteId ?? null,
        reason: options.reason,
        searchId,
        startedAtMs: Date.now()
      })
    )

    const { modes, modeSettings, numItineraries } = getBasePlanParts(state)
    const payload: any = {
      arriveBy: false,
      date: origin.date,
      from: origin.from,
      // 75.15: an answer installed without asking keeps the trip's own modes —
      // a walk trip's missed bus is not a reason to put the rider on a bike.
      // An ambiguous miss (no autoApply) lists its candidates for the rider to
      // choose from, so it keeps the search's full set.
      modes: options.autoApply
        ? inheritItineraryModes(modes, itinerary)
        : modes,
      modeSettings,
      numItineraries,
      time: origin.time,
      to: {
        lat: destLeg.to.lat,
        lon: destLeg.to.lon,
        name: destLeg.to.name
      }
    }

    // Aboard a bus, prefer the rider's current route so "stay on this bus"
    // surfaces as the default choice. (The origin/time anchor for that case is
    // already applied above by currentPositionOrigin.)
    //
    // Soft, and deliberately so. The hard expression of "keep me on this bus"
    // is a splice from riding.tripId, which is what the AUTOMATIC aboard paths
    // now do (replanFromAboard, and the missed-bus branch of the position
    // tick). Banning the complement the way route-lock does is the wrong tool
    // here: route-lock means "ride this route and bike the rest", so it can ban
    // everything else, whereas a rider mid-ride usually still needs the
    // transfer that comes after this bus — banning it would return no plan at
    // all. What reaches this line is a route-only riding fact (no tripId, so
    // nothing to splice from), where a preference is the strongest honest
    // statement available.
    const riding = goMode?.riding
    const nextStop = riding
      ? getNextStopOnRide(state, getCurrentTime().getTime())
      : null
    if (riding && nextStop && riding.routeId) {
      payload.preferred = {
        otherThanPreferredRoutesPenalty: 900,
        routes: riding.routeId
      }
    }

    // Keeping the rider's chosen route (missed-bus auto-update): bias the
    // search toward it so its next departure is in the result set.
    if (options.keepRouteId && !payload.preferred) {
      payload.preferred = {
        otherThanPreferredRoutesPenalty: 900,
        routes: options.keepRouteId
      }
    }

    const profile = options.profileId
      ? getRoutingProfile(options.profileId)
      : undefined
    if (profile) {
      payload.routingPreferences = profile.prefs
    } else if (options.preferences) {
      payload.routingPreferences = options.preferences
    } else if (riding && nextStop) {
      // No caller-specified preferences: default a mid-ride re-plan to the
      // stay-seated profile so transfers away from the boarded bus cost extra.
      payload.routingPreferences = getRoutingProfile('stay-seated')?.prefs
    }

    // Time the bike legs at the pace this rider is actually keeping. The
    // ladder above still decides everything else, and a bikeSpeed the rider
    // chose (bike-forward, or their own levers) is left alone — see
    // withObservedBikeSpeed. Routed through routingPreferences because that is
    // the channel applyRoutingPreferences merges AFTER generateOtp2Query, which
    // is the only way a lever the default planQuery does not declare survives.
    payload.routingPreferences = withObservedBikeSpeed(
      payload.routingPreferences,
      observedBikeSpeedMps()
    )

    // A named route outlives the search it was named in.
    //
    // "Only take the 18" was a search-time setting only: Go Mode re-routes build
    // an isolated payload and deliberately never touch currentQuery, so the ban
    // did not ride along and the lock silently evaporated the first time the app
    // re-planned mid-trip — the rider ended up on whatever came, having asked
    // for one route by name. If they said it, it holds until they clear it.
    //
    // Rebuilt from the live route index rather than reusing currentQuery.banned:
    // the index is the authority on which routes exist, and a ban list is only
    // correct if it is the complete complement of the kept route.
    //
    // Only a whole-trip lock is a ban. A "starting route" (#45) names the
    // vehicle the rider boards FIRST, and a mid-trip re-plan is not a first
    // boarding — banning the complement here would forbid exactly the
    // connections the rider deliberately left free.
    const routeLock = state.otp?.currentQuery?.routeLock
    const lockedRouteIds = routeLockIds(routeLock)
    if (lockedRouteIds.length && routeLock?.scope !== 'starting') {
      const banned = buildBannedRoutes(
        state.otp?.transitIndex?.routes,
        lockedRouteIds
      )
      if (banned) {
        payload.banned = { routes: banned }
        // Bike both ends: naming routes only makes sense with a personal
        // vehicle filling the gaps (see util/route-lock).
        payload.modes = ROUTE_LOCK_MODES
        payload.routingPreferences = withRouteLockPrefs(
          payload.routingPreferences
        )
        // The stay-seated/preferred bias is about keeping the rider on the bus
        // they are on. Under a lock the named routes already decide that, and a
        // preference for a now-banned route is just noise in the query.
        if (!lockedRouteIds.includes(payload.preferred?.routes as string)) {
          delete payload.preferred
        }
      }
    }

    // The plan fetch is written to never reject, but a WebView suspension can
    // kill it without ever settling — race a timeout (and catch, belt and
    // braces) so this thunk ALWAYS resolves reRoute.status. Left at
    // 'searching', every future missed-bus auto-update is silently blocked.
    let fetchTimeoutId: ReturnType<typeof setTimeout> | undefined
    const { error, itineraries } = await Promise.race([
      Promise.resolve(dispatch(fetchOnboardCandidatePlan(payload))).catch(
        () => ({ error: true, itineraries: [] })
      ),
      new Promise<{ error: boolean; itineraries: Itinerary[] }>((resolve) => {
        fetchTimeoutId = setTimeout(
          () => resolve({ error: true, itineraries: [] }),
          REROUTE_FETCH_TIMEOUT_MS
        )
      })
    ])
    clearTimeout(fetchTimeoutId)

    // Re-check state after the async plan: the rider may have exited Go Mode,
    // cleared the card, or fired a newer reroute while this one was in flight.
    const after = getState().otp?.goMode
    if (
      !after?.isActive ||
      after.reRoute?.searchId !== searchId ||
      after.reRoute?.status !== 'searching'
    ) {
      return
    }

    if (error || !itineraries?.length) {
      dispatch(setRerouteResult(null))
      return
    }

    const display = collectRerouteCandidates(itineraries)
    if (after.reRoute.autoApply) {
      dispatch(applyAutoReroute(itineraries, display))
    } else {
      dispatch(setRerouteResult(display))
    }
  }
}

/**
 * "Trip updated · {route} · in {n} min · {stop}" for a plan installed without
 * asking: the new boarding is the fact the rider needs. Null for a plan with
 * no boarding to name. Shared by applyAutoReroute and the wrong-boarding undo
 * (77.3).
 */
function boardTripUpdatedNotification(
  itinerary: Itinerary
): NotificationEvent | null {
  const firstTransitLeg = (itinerary.legs || []).find((l: any) => l.transitLeg)
  if (!firstTransitLeg) return null
  const departsInMin = Math.max(
    0,
    Math.round(
      (Number(firstTransitLeg.startTime) - getCurrentTime().getTime()) / 60000
    )
  )
  const intl = notifyIntl()
  const message = intl.formatMessage(
    {
      defaultMessage: '{routeName} · in {minutes} min · {stopName}',
      id: 'components.GoMode.notify.tripUpdatedBoard'
    },
    {
      minutes: departsInMin,
      routeName:
        firstTransitLeg.routeShortName ||
        firstTransitLeg.routeLongName ||
        intl.formatMessage({
          defaultMessage: 'your bus',
          id: 'components.GoMode.notify.yourBus'
        }),
      stopName:
        firstTransitLeg.from?.name ||
        intl.formatMessage({
          defaultMessage: 'the stop',
          id: 'components.GoMode.notify.theStop'
        })
    }
  )
  return {
    id: `TRIP_UPDATED_auto_${getCurrentTime().getTime()}`,
    message,
    priority: 'high',
    timestamp: new Date(),
    title: intl.formatMessage({
      defaultMessage: 'Trip updated',
      id: 'components.GoMode.notify.tripUpdatedTitle'
    }),
    type: 'TRIP_UPDATED'
  }
}

/**
 * Apply a re-route candidate without asking (missed-bus auto-update: the old
 * itinerary is dead, so there is no decision to put to the rider) — but ONLY
 * one that keeps the rider on the route they chose (same route, next
 * departure). Auto-updating must never force a different route or mode; when
 * nothing boards the same route, the attempt settles via setRerouteResult
 * (the 'none'-settle retry semantics are load-bearing for missed-bus retries).
 * This is the DEFINITIVE-miss path only; an ambiguous miss never reaches here,
 * because it never sets autoApply. Manual alternatives live in the planner via
 * browseFromCurrentPosition, behind the explicit "Find another way" button.
 */
export function applyAutoReroute(
  allItineraries: Itinerary[],
  displayCandidates?: Itinerary[]
) {
  return function (dispatch: any, getState: any) {
    const state = getState()
    const goMode = state.otp?.goMode
    if (!goMode?.isActive || !goMode.reRoute?.autoApply) return

    // Search the FULL result set (the display list is capped at 5 by
    // duration, which is exactly the ranking that buried the next bus under
    // bike-the-whole-way options)... then take the hop-free version of
    // whatever the picker chose, if the same set carries one: keeping the
    // rider's route is the rule, keeping a 602 m ride between two bike legs is
    // not (2026-08-31, util/go-mode/replan-acceptance#pickHopFreeSibling).
    const rerouteCandidates = collectRerouteCandidates(allItineraries, 50)
    const keepRouteId = goMode.reRoute?.keepRouteId ?? null
    // With no route to keep, "keep the rider's route" has nothing to say and
    // `pickSameRouteReroute` answers null by contract. That is the right answer
    // for a MISSED BUS, whose keepRouteId is always the boarding leg's own
    // route — and the wrong one for the only other auto-apply caller, the
    // stale-start-origin recovery (12.13), whose 09-08 case was an all-bike
    // plan with no transit leg at all. There the analogue of the route rule is
    // the MODE rule, and `pickAccessReplanCandidate` is the picker that states
    // it: fastest access-only itinerary, and never a silent downgrade from
    // cycling to a long walk.
    const picked = pickHopFreeSibling(
      keepRouteId
        ? pickSameRouteReroute(rerouteCandidates, keepRouteId)
        : pickAccessReplanCandidate(rerouteCandidates, {
            accessMode: (goMode.activeItinerary?.legs || []).some(
              (l: any) => l.mode === 'BICYCLE'
            )
              ? 'BICYCLE'
              : 'WALK',
            nextTransitRouteId: null
          }),
      rerouteCandidates,
      {
        maxHopMeters: tokenHopMeters(state),
        requireRouteId: keepRouteId,
        toleranceMs: tokenHopToleranceMs(state)
      }
    )
    // A rider who is already at the stop does not get a leg to walk to it.
    // The 2026-09-21 missed-bus replan opened on a 3.33 m, one-second bike
    // ride to a platform the rider had been standing on since 16:57.
    const best = picked ? dropDegenerateAccessLeg(picked) : picked
    if (!best) {
      // No same-route option (last run of the day, outside the search
      // window...): settle the attempt instead of auto-swapping — 'found'
      // keeps a later definitive miss from re-firing instantly, 'none' stays
      // retryable. The missed-bus push already told the rider.
      dispatch(
        setRerouteResult(displayCandidates?.length ? displayCandidates : null)
      )
      return
    }

    // A swap that changes nothing is not an update. Settling as 'none' keeps
    // it retryable; what it does not do is buzz the rider. See the note on
    // the same guard in replanFromAboard.
    if (
      itinerarySignature(best) === itinerarySignature(goMode.activeItinerary)
    ) {
      dispatch(setRerouteResult(null))
      return
    }

    // The missed-bus plan is the one case where a LATER arrival is the honest
    // answer — the itinerary being replaced cannot happen at all — so only the
    // origin half of the gate applies here.
    if (
      autoReplanRejected(dispatch, state, best, {
        currentPlanIsDead: true,
        reason: goMode.reRoute?.reason ?? 'auto-reroute'
      })
    ) {
      dispatch(setRerouteResult(null))
      return
    }

    dispatch(beginGoMode(best))

    // Confirm what changed — the new boarding is the fact the rider needs.
    // Copy is the rider's standing notification rule: middot-separated facts,
    // and the wait in MINUTES rather than the clock time this used to quote.
    //
    // An all-access replacement has no boarding to name, so there is no such
    // fact and no card: the only caller that can produce one is the
    // stale-origin recovery (12.13), where the swap corrects the plan's own
    // starting point and the rider's guidance simply becomes true. Buzzing
    // them with "your bus · in 0 min · the stop" would be worse than silence.
    const notification = boardTripUpdatedNotification(best)
    if (!notification) return
    // After beginGoMode so the fresh trip's notification state keeps it.
    dispatch(addNotification(notification))
    if (!isReplayActive()) {
      showNotification(notification, getState().otp.goMode.notifications)
      sendPush({
        message: notification.message,
        priority: 1,
        title: notification.title
      })
    }
  }
}

/**
 * Undoing a wrong boarding (77.3; cycle 40 Q4 = A, "Put back your trip if it
 * still works, else re-plan"). Dispatched by the position tick once
 * `falseBoardUndoDue` says the riding fact behind a boarded-earlier swap has
 * been dropped while the matcher is still on the swapped-in transit leg.
 *
 * The swapped plan's first leg is a bus or train the rider is not on, with no
 * street leg before it, so nothing else will ever repair it: the quiet access
 * re-plan refuses transit legs by design, and the deviation card is all the
 * rider gets (2026-12-09 12:37:22, then "Your stop · Terminal 2 Station · 2
 * min" to a rider standing at Mall of America).
 *
 *  - The plan the swap replaced, from the street legs to its boarding, goes
 *    back in when the rider can still make that boarding from where they are
 *    (`falseBoardRestoreVerdict`): AUTO_REPLAN `false-board-restore`, then
 *    "Trip updated" naming the boarding.
 *  - Otherwise a re-plan from the rider's fix, applied without asking and held
 *    to the replaced plan's route (`reRouteFromCurrentPosition`, the missed-bus
 *    path's own; AUTO_REPLAN `false-board`), which posts its own "Trip updated".
 *
 * Both need a fix good enough to plan from (51.3); without one the stash is
 * kept and the next tick asks again.
 */
export function undoFalseBoarding() {
  return async function (dispatch: any, getState: any) {
    const state = getState()
    const goMode = state.otp?.goMode
    const stash: BoardedEarlierStash | null =
      goMode?.boardedEarlierStash ?? null
    if (!goMode?.isActive || !stash) return
    const fix: GeolocationPosition | null =
      replanOriginPick(state)?.position ?? null
    if (fix?.coords?.latitude == null || fix?.coords?.longitude == null) {
      noteReplanOriginWait(dispatch, state, 'false-board')
      // ...but not for ever: while it waits, the tick holds back the deviation
      // card and the missed-bus check for the swapped leg. Past
      // REPLAN_ORIGIN_MAX_AGE_MS the undo is given up and those come back.
      const since = session.replanOriginWaitSince['false-board']
      if (
        since != null &&
        getCurrentTime().getTime() - since > REPLAN_ORIGIN_MAX_AGE_MS
      ) {
        dispatch(setBoardedEarlierStash(null))
        noteReplanOriginResume(dispatch, getState(), 'false-board', true)
      }
      return
    }
    noteReplanOriginResume(dispatch, state, 'false-board')
    // Single shot: whichever way it goes, this boarding is undone once.
    dispatch(setBoardedEarlierStash(null))

    const nowMs = getCurrentTime().getTime()
    const rider: [number, number] = [fix.coords.latitude, fix.coords.longitude]
    const boardLeg = (stash.itinerary?.legs || [])[stash.boardLegIndex] as
      | Leg
      | undefined
    const routeId = boardLeg ? getLegRouteId(boardLeg) : null
    const tripId = boardLeg ? tripGtfsId(legTripId(boardLeg)) : null
    const vehicle = boardLeg
      ? heldRunVehicle(state, tripId, routeId, boardLeg.from, nowMs)
      : null
    const verdict = falseBoardRestoreVerdict({
      nowMs,
      observedBikeMps: observedBikeSpeedMps(),
      rider,
      stash,
      vehicle
    })
    if (verdict.held) {
      recordHeldRunVerdict(
        dispatch,
        'false-board-restore',
        tripId,
        verdict.held,
        vehicle
      )
    }
    // eslint-disable-next-line no-console
    console.log(
      `[go-mode] riding fact behind the ${new Date(
        stash.atMs
      ).toISOString()} boarded-earlier swap dropped (${stash.tripId}) — ` +
        (verdict.restore
          ? 'putting the replaced plan back (77.3)'
          : `re-planning from here: ${verdict.why} (77.3)`)
    )

    if (verdict.restore) {
      dispatch({
        payload: {
          accepted: true,
          autoApply: true,
          heldBoardMissed: false,
          originGapM: originGapMeters(stash.itinerary, rider),
          planLeftByRider: false,
          projectedAtMs: null,
          projectedM: 0,
          reason: 'false-board-restore',
          refusedBecause: null,
          tMs: nowMs
        },
        type: AUTO_REPLAN
      })
      await dispatch(beginGoMode(stash.itinerary))
      const notification = boardTripUpdatedNotification(stash.itinerary)
      if (!notification) return
      dispatch(addNotification(notification))
      if (!isReplayActive()) {
        showNotification(notification, getState().otp.goMode.notifications)
        sendPush({
          message: notification.message,
          priority: 1,
          title: notification.title
        })
      }
      return
    }

    await dispatch(
      reRouteFromCurrentPosition({
        autoApply: true,
        keepRouteId: routeId,
        reason: 'false-board'
      })
    )
  }
}

/**
 * 76.3: a Calm / Wander trip's bike leg is re-planned by the engine that
 * planned it, before OTP is asked. One candidate — the boarding stop, the bus
 * time the gate trusts — from the same projected origin the scoped OTP query
 * uses, at the speed that query is sent. The answer becomes an access
 * itinerary for the SAME splice and the SAME acceptance gate as OTP's.
 *
 * Returns the spliced plan to install, `'gone'` when Go Mode stopped or a
 * reroute started while the engine was out (the caller returns, exactly as
 * the OTP path does), or null to ask OTP exactly as before: engine
 * unreachable, nothing feasible, no leg, or refused by the gate.
 */
async function exploreReplanFirst(
  dispatch: any,
  getState: any,
  input: {
    boardLegIndex: number
    from: any
    itinerary: Itinerary
    mode: ExploreMode
    projected: ProjectedOrigin
    riderAsked: boolean
    speed: number | null
    stillReplannable: () => boolean
  }
): Promise<Itinerary | 'gone' | null> {
  const {
    boardLegIndex,
    from,
    itinerary,
    mode,
    projected,
    riderAsked,
    speed,
    stillReplannable
  } = input
  const state = getState()
  const boardLeg = (itinerary.legs || [])[boardLegIndex] as Leg
  const boardPlace = boardLeg?.from
  // The ride starts where and when the projected origin says: the OTP
  // depart-now question is anchored to the same instant (24.3, 18.4).
  const startMs = projected.atMs
  const body = exploreReplanRequest({
    boardEpochMs: exploreBoardEpochMs(
      boardLeg,
      state.otp?.goMode?.liveLegTimes?.[boardLegIndex]
    ),
    boardPlace,
    mode,
    nowMs: startMs,
    origin: { lat: projected.lat, lon: projected.lon },
    speed
  })
  const departS: number | null = body?.candidates?.[0]?.depart_s ?? null
  const sentAtMs = getCurrentTime().getTime()
  const record = (
    outcome: Parameters<typeof exploreReplanRecord>[0]['outcome'],
    answer: ExploreReplanAnswer | null,
    extra: { refusedBecause?: string | null; shortOnTime?: boolean } = {}
  ) =>
    dispatch({
      payload: exploreReplanRecord({
        answer,
        departS,
        elapsedMs: getCurrentTime().getTime() - sentAtMs,
        mode,
        outcome,
        riderAsked,
        speed,
        tMs: getCurrentTime().getTime(),
        ...extra
      }),
      type: GO_MODE_EXPLORE_REPLAN
    })
  if (!body) {
    record('not-asked', null)
    return null
  }
  const config = state.otp?.config || {}
  const response = await fetchBikeExplore(
    config.bikeExploreApiUrl || apiUrl(BIKE_EXPLORE_API_PATH),
    body,
    { timeoutMs: EXPLORE_REPLAN_TIMEOUT_MS }
  )
  const answer = exploreReplanAccess({
    boardPlace,
    from,
    mode,
    response,
    startMs,
    stopId: body.candidates[0].id
  })
  if (!stillReplannable()) {
    record('gone', answer)
    return 'gone'
  }
  if (!answer.itinerary) {
    record(answer.miss, answer)
    return null
  }
  const shortOnTime = exploreShortOnTime({
    departS,
    directDurationS: answer.result.direct?.duration_s,
    mode,
    preference: answer.result.preference,
    timeLimited: (answer.result as any).time_limited
  })
  const spliced = spliceAccessOntoItinerary(
    itinerary,
    withExploreShortfall(
      answer.itinerary,
      shortOnTime,
      answer.result.preference
    ),
    boardLegIndex
  )
  // A refusal falls through to OTP, which must then run exactly as it does
  // today. The gate's wrapper arms the ignored-re-plan backoff on an origin
  // refusal; the OTP candidate is judged right after and arms it itself if it
  // deserves to, so this one verdict must not arm it a second time.
  const ignoredStreak = session.quietReplanIgnoredStreak
  const appliedAt = session.lastQuietReplanAppliedAt
  const refusedBecause = autoReplanRefusal(dispatch, getState(), spliced, {
    projected,
    reason: EXPLORE_REPLAN_REASON
  })
  if (refusedBecause != null) {
    session.quietReplanIgnoredStreak = ignoredStreak
    session.lastQuietReplanAppliedAt = appliedAt
    record('refused', answer, { refusedBecause })
    return null
  }
  record('applied', answer, { shortOnTime })
  return spliced
}

/**
 * Quietly re-plan the current WALK/BICYCLE access leg when the rider has
 * drifted off it (chosen their own way, car-GPS style). With a transit
 * boarding still ahead the replan is SCOPED to the access chain: plan current
 * GPS → the boarding stop in the access mode only, then splice the result
 * onto the byte-identical transit suffix (spliceAccessOntoItinerary) — the
 * 7/29 ride's ask: "only reroute the bike leg, don't switch my bus routes".
 * Only when the scoped plan comes back empty (or nothing qualifies) does it
 * fall back to the full-trip replan, whose picker still pins the next transit
 * route. Both fetches are ISOLATED background requests (no currentQuery / URL
 * / active-search side effects, so the mobile shell never yanks the rider off
 * the Go Mode screen) and swap the itinerary in without asking. Selection
 * never forces a route change (pickAccessReplanCandidate); when nothing
 * qualifies the trip is left untouched — the explicit reroute button remains
 * the rider's escape hatch.
 */
export function quietReplanAccessLeg(
  options: {
    /**
     * The rider asked for this re-plan (the in-ride Direct / Calm / Wander
     * switch, 76.3): it is not held off by the deviation cooldown, which
     * paces re-plans the app starts on its own. Every other guard — aboard,
     * transit pace, the stalled destination, the fix, a reroute in flight —
     * still applies.
     */
    riderAsked?: boolean
  } = {}
) {
  const riderAsked = !!options.riderAsked
  return async function (dispatch: any, getState: any) {
    const state = getState()
    const goMode = state.otp?.goMode
    const itinerary: Itinerary | null = goMode?.activeItinerary
    const lastPosition: GeolocationPosition | null =
      goMode?.tracking?.lastPosition
    const legs = itinerary?.legs || []
    const destLeg = legs[legs.length - 1]
    if (!goMode?.isActive || !itinerary || !lastPosition || !destLeg) return
    const nowMs = getCurrentTime().getTime()

    // Verifiably aboard a known trip? Then the rider is on a bus, whatever the
    // leg index says, and there is no access leg to re-plan. This matters
    // because the two facts disagree: the route matcher advances
    // routeMatch.legIndex on geometry alone and has run as much as four
    // minutes ahead of the boarding it describes (2026-09-01 ride 2), so a
    // rider still sitting on the bus can be "on" the bike leg after it, off
    // its geometry by construction, and drifting further every second. The
    // full-trip fallback below would then answer with an all-BICYCLE plan —
    // pickAccessReplanCandidate accepts only non-transit itineraries once no
    // boarding remains ahead — and swap the rider off the bus they are sitting
    // on, silently. The rider's rule is that an automatic update keeps their
    // route; getting off the vehicle is the largest possible change to it.
    //
    // Keyed on riding.tripId rather than the bare riding fact: a trip id is
    // evidence of a specific vehicle, and a route-only fact is exactly the
    // shape a false board leaves behind (6.1), which must not be able to
    // silence a real access re-plan.
    if (goMode.riding?.tripId) return

    const currentLegIndex = goMode.routeMatch?.legIndex ?? 0

    // ...and the same answer when the trip id has not landed YET (26.6). On
    // 2026-09-22 09:33 the rider was aboard Orange Line 8148 for eighteen
    // seconds before the riding fact existed, because 8148's feed record was
    // 52 s stale and there was nothing to establish on; this re-plan filled
    // the gap with a 284 m bike leg for a rider doing 15.2 m/s and pushed
    // "Board METRO Orange Line" to someone already on it. Transit pace, held,
    // on the next transit leg's own shape is a bus by any measure but a
    // vehicle id — the same evidence the boarded-earlier swap that repaired
    // it five seconds later stood on — and it asks nothing of the feed.
    if (transitPaceHoldsAccessReplan(session.transitPace, currentLegIndex)) {
      return
    }
    const currentLeg = legs[currentLegIndex]
    // Index-preserving find (not a slice): the suffix from this index is what
    // the scoped splice below must keep byte-identical.
    const boardLegIndex = legs.findIndex(
      (l: Leg, i: number) => i >= currentLegIndex && l.transitLeg
    )
    const nextTransitLeg = boardLegIndex >= 0 ? legs[boardLegIndex] : undefined
    // Bike plans include their own walk segments, so one mode suffices; the
    // chain the scoped path re-plans is what the mode has to describe.
    const accessMode = legs
      .slice(currentLegIndex, boardLegIndex >= 0 ? boardLegIndex : legs.length)
      .some((l: Leg) => l.mode === 'BICYCLE')
      ? 'BICYCLE'
      : 'WALK'

    // Re-planning that is not getting the rider any closer does not get to keep
    // going. Three attempts with no net reduction in distance to the
    // destination and this mode is retired for the trip  on 2026-08-28 the
    // afternoon ride spent 32 minutes re-planning into a venue interior the
    // street graph does not reach, never getting inside 454 m, and told the
    // rider nothing. Detection and the stop live here; what the rider is told
    // is one notification through the existing machinery, no new surface.
    if (destinationStalled(session.destinationProgress, accessMode)) {
      const sent = goMode.notifications?.sentNotifications || []
      const stalledNote = checkDestinationUnreachable(
        sent,
        // The straight line to the door, not the path measure: since 09-15 the
        // stall arithmetic can be running on distance-to-the-boarding-stop plus
        // the tail, and "23,433m from 2345 Old Shakopee Road West" would be a
        // sentence about the itinerary's length, not about the destination.
        session.destinationProgress?.bestDestinationM,
        destLeg.to?.name
      )
      if (stalledNote) {
        dispatch(addNotification(stalledNote))
        if (!isReplayActive()) {
          showNotification(
            stalledNote,
            goMode.notifications || {
              enabled: true,
              soundEnabled: false,
              vibrationEnabled: true
            }
          )
          sendPush({
            message: stalledNote.message,
            priority: 1,
            title: stalledNote.title
          })
        }
      }
      return
    }

    // 51.3: never re-plan from a fix too poor to say where the rider is. The
    // freshest fix within FIX_ACCURACY_MAX_M and a minute old is the origin;
    // with none, wait — before admission, so the wait spends no cooldown.
    const originPick = replanOriginPick(state)
    if (!originPick) {
      noteReplanOriginWait(dispatch, state, 'quiet-replan')
      return
    }
    const originFix = originPick.position

    // 76.3: a re-plan the rider asked for (the in-ride switch) is not paced by
    // the deviation cooldown; only a reroute in flight holds it, the same
    // status test quietReplanAdmitted starts with.
    const reRouteStatusNow = goMode.reRoute?.status || 'idle'
    if (
      riderAsked
        ? reRouteStatusNow !== 'idle' && reRouteStatusNow !== 'none'
        : !quietReplanAdmitted({
            // A re-plan the rider rode away from buys a long silence — see
            // ignoredReplanBackoffMs. This is the brake the 16:38 loop needed: its
            // scaled cooldown was 25-38 s because each swap made the leg shorter,
            // and three in five minutes is exactly QUIET_REPLAN_BURST_MAX.
            ignoredStreak: session.quietReplanIgnoredStreak,
            lastReplanAtMs: session.lastQuietReplanAt,
            nowMs,
            recentReplanAtMs: session.quietReplanHistory,
            // How much access leg is actually left. A rider two blocks from the
            // boarding stop should not wait the same minute as one with 3 km to go
            // — 8/28's 670 m leg went 122 m wrong within 55 s and got no retry for
            // nearly three minutes.
            remainingAccessMeters: remainingAccessDistanceM(
              legs,
              currentLegIndex,
              goMode.routeMatch?.progressAlongLeg
            ),
            reRouteStatus: goMode.reRoute?.status || 'idle'
          })
    ) {
      return
    }
    noteReplanOriginResume(dispatch, state, 'quiet-replan')
    session.lastQuietReplanAt = nowMs
    session.quietReplanHistory = [
      ...trimQuietReplanHistory(session.quietReplanHistory, nowMs),
      nowMs
    ]
    // What this attempt proves about the destination is settled by its ANSWER,
    // not by its issue. The count used to happen right here, one line after the
    // cooldown admitted the re-plan and before any request had gone out; on
    // 2026-09-09 the third of three counted "re-plans" was a fetch that aborted
    // 11.8 s later on the 12 s Go Mode timeout (api.js GO_MODE_FETCH_TIMEOUT_MS),
    // and neither the empty-result path nor the rejection path below rolled it
    // back. So: remember where the rider was when the question went out, and
    // record the attempt once, when a fetch resolves.
    const attemptPoint: [number, number] = [
      originFix.coords.latitude,
      originFix.coords.longitude
    ]
    let attemptRecorded = false
    const recordReplanAttempt = (returned: boolean) => {
      if (attemptRecorded) return
      attemptRecorded = true
      // Read fresh: ticks keep folding distances in while the request is out,
      // and a gain that landed meanwhile has already cleared the count.
      session.destinationProgress = noteReplanAttempt(
        session.destinationProgress,
        accessMode,
        { point: attemptPoint, returned }
      )
    }

    const { homeTimezone } = state.otp.config
    const { modes, modeSettings, numItineraries } = getBasePlanParts(state)
    // 2026-08-28: every access re-plan re-derived the bike leg at OTP's default
    // speed while the rider was measurably doing 5.6-7.8 m/s, which is what
    // produced the backwards trip sheets  the spliced transit suffix was
    // sequenced for an arrival at the boarding stop the rider beat every time.
    const routingPreferences = withObservedBikeSpeed(
      state.otp.currentQuery?.routingPreferences,
      observedBikeSpeedMps()
    )
    // WHERE the rider will be when this answer lands, not where they were when
    // it was asked. The full-trip fetch measures 9.1-10.3 s on this rider's
    // phone (replan-origin.ts quotes all eighteen samples), which at their
    // 6-7 m/s is 60-72 m of road — the whole of 24.3. The scoped fetch
    // measures 0.13-0.21 s and so projects essentially nothing, which is why
    // the estimate is kept per shape.
    //
    // The projected instant rides along with the projected point: an origin
    // the rider reaches at T+latency, time-anchored to T, describes a journey
    // that began before they got there. The format is the other half and is
    // now fixed too: `GO_MODE_API_TIME_FORMAT` asks for the second (18.4),
    // where `OTP_API_TIME_FORMAT` floored the projected instant back to the
    // minute it fell in — which is why 2 of the 5 measured 09-21 re-plans
    // still opened 41.1 s and 42.7 s `behind` with only the projection in.
    const projectAt = (latencyMs: number): ProjectedOrigin =>
      projectReplanOrigin({
        accuracyM: originFix.coords.accuracy,
        headingDeg: originFix.coords.heading,
        lat: originFix.coords.latitude,
        latencyMs,
        lon: originFix.coords.longitude,
        nowMs,
        speedMps: originFix.coords.speed
      })
    const originFrom = (projected: ProjectedOrigin) => ({
      category: 'CURRENT_LOCATION',
      lat: projected.lat,
      lon: projected.lon,
      name: 'Current location'
    })
    const originWhen = (projected: ProjectedOrigin) => {
      const z = utcToZonedTime(projected.atMs, homeTimezone)
      return {
        date: format(z, coreUtils.time.OTP_API_DATE_FORMAT),
        // To the SECOND (18.4). 24.3 moved this anchor forward to where the
        // rider will be when the answer lands; flooring it to the minute threw
        // the projection away again whenever it did not cross a boundary.
        time: format(z, GO_MODE_API_TIME_FORMAT)
      }
    }
    const scopedProjection = projectAt(session.replanLatencyMs.scoped)
    const fullProjection = projectAt(session.replanLatencyMs.full)
    // Blend what this fetch actually cost back into the estimate. A
    // non-positive sample is dropped (replay and the unit harness resolve
    // inside one simulated millisecond) — see blendReplanLatencyMs.
    const noteLatency = (shape: 'full' | 'scoped', sentAtMs: number) => {
      session.replanLatencyMs = {
        ...session.replanLatencyMs,
        [shape]: blendReplanLatencyMs(
          session.replanLatencyMs[shape],
          getCurrentTime().getTime() - sentAtMs
        )
      }
    }

    // 46.1: set when the scoped answer for the held plan misses its bus — the
    // full-trip fallback then looks for the same route's next departure.
    let heldBoardMissed = false

    // Rider exited Go Mode / a reroute started while a request was in flight?
    const stillReplannable = () => {
      const after = getState().otp?.goMode
      const statusAfter = after?.reRoute?.status || 'idle'
      return !!(
        after?.isActive &&
        (statusAfter === 'idle' || statusAfter === 'none')
      )
    }

    // (GPS → boarding stop, single mode) and keep every transit leg as-is.
    if (boardLegIndex >= 0 && nextTransitLeg) {
      const boardPlace = nextTransitLeg.from
      // "Arrive on time" (rider ask 6.10b, opt-in): aim the access query a few
      // minutes ahead of the boarding instead of as-fast-as-possible. The
      // boarding time is the feed's when the feed is genuinely predicting it —
      // a board epoch that is NOT realtime is a moment already gone, flagged
      // a floor by markStaleLegTimes, and would set a deadline in the past —
      // and the plan's own leg start otherwise. Null target = the ordinary
      // depart-now query, unchanged.
      const liveBoardForReplan = goMode.liveLegTimes?.[boardLegIndex]
      const arriveTarget = accessArriveByTarget({
        boardEpochMs:
          liveBoardForReplan?.boardRealtime &&
          liveBoardForReplan.boardEpoch != null
            ? liveBoardForReplan.boardEpoch
            : Number(nextTransitLeg.startTime),
        enabled: !!state.otp.currentQuery?.arriveOnTimeAccess,
        nowMs
      })
      const targetZoned =
        arriveTarget != null ? utcToZonedTime(arriveTarget, homeTimezone) : null
      // An arrive-by query is anchored to the BUS, not to the rider, so only
      // the depart-now branch takes the projected instant. The origin is
      // projected either way: where the rider will be is the same question.
      const scopedWhen = originWhen(scopedProjection)
      const scopedAt = (target: number | null) => ({
        arriveBy: target != null,
        date:
          target != null && targetZoned
            ? format(targetZoned, coreUtils.time.OTP_API_DATE_FORMAT)
            : scopedWhen.date,
        from: originFrom(scopedProjection),
        modes: [{ mode: accessMode }],
        modeSettings,
        numItineraries: ACCESS_REPLAN_NUM_ITINERARIES,
        routingPreferences,
        time:
          target != null && targetZoned
            ? format(targetZoned, coreUtils.time.OTP_API_TIME_FORMAT)
            : scopedWhen.time,
        to: {
          lat: boardPlace.lat,
          lon: boardPlace.lon,
          name: boardPlace.name
        }
      })
      // nextTransitRouteId null: a mode-restricted query cannot return
      // transit, and the picker still refuses to downgrade a biking rider to
      // walk-only.
      const runScoped = async (target: number | null) => {
        const scopedCombo = scopedAt(target)
        const sentAtMs = getCurrentTime().getTime()
        const { error, itineraries, query, response, variables } =
          await dispatch(
            fetchOnboardCandidatePlan(scopedCombo, {
              reason: 'quiet-replan-scoped'
            })
          )
        noteLatency('scoped', sentAtMs)
        recordQuietReplanPlan(dispatch, 'quiet-replan-scoped', scopedCombo, {
          query,
          response,
          variables
        })
        if (!stillReplannable()) {
          recordReplanAttempt(!error)
          return undefined
        }
        const pick =
          error || !itineraries?.length
            ? null
            : pickAccessReplanCandidate(itineraries, {
                accessMode,
                nextTransitRouteId: null
              })
        // A usable answer is recorded once the gate below has judged it
        // (46.1): what it proves depends on whether it reaches the bus.
        if (!pick) recordReplanAttempt(!error)
        return pick
      }
      // 76.3: a Calm / Wander trip asks the engine that planned its ride
      // first. Direct (the old version) never reaches this: nothing new runs.
      const exploreMode = goModeExploreMode(goMode)
      if (
        exploreMode !== 'direct' &&
        isExploreAccessLeg(legs, currentLegIndex, boardLegIndex)
      ) {
        const explored = await exploreReplanFirst(dispatch, getState, {
          boardLegIndex,
          from: originFrom(scopedProjection),
          itinerary,
          mode: exploreMode,
          projected: scopedProjection,
          riderAsked,
          speed: routingPreferences?.bikeSpeed ?? null,
          stillReplannable
        })
        if (explored === 'gone') {
          recordReplanAttempt(false)
          return
        }
        if (explored) {
          recordReplanAttempt(true)
          session.quietReplanMissStreak = 0
          session.lastQuietReplanAppliedAt = getCurrentTime().getTime()
          dispatch(beginGoMode(explored))
          return
        }
      }
      let best = await runScoped(arriveTarget)
      if (best === undefined) return
      // An arrive-by query that comes back with nothing must not cost the
      // rider the scoped re-plan itself: the alternative is the full-trip
      // fallback below, which is where all three of 2026-09-01's unwanted
      // swaps came from (6.12). Ask the ordinary depart-now question before
      // giving up on the access chain.
      if (!best && arriveTarget != null) {
        best = await runScoped(null)
        if (best === undefined) return
      }
      if (best) {
        const spliced = spliceAccessOntoItinerary(
          itinerary,
          best,
          boardLegIndex
        )
        const refusedBecause = autoReplanRefusal(
          dispatch,
          getState(),
          spliced,
          {
            projected: scopedProjection,
            reason: 'quiet-replan-scoped'
          }
        )
        if (refusedBecause === 'access-misses-board') {
          // 46.1 (2026-10-12, `mv5buy9q-g8hr46`): the quickest way from where
          // the rider is to the boarding stop gets there after the held bus
          // leaves — 09:33:51 and 09:33:41 for a 09:25:53 departure. That is
          // evidence the held BUS is gone, not that the DESTINATION is out of
          // reach, so it is no strike against the destination; both refusals
          // counted on the day, and with the accepted 09:14:18 re-plan they
          // made the three that posted "Routing stops here" at 09:18:20 while
          // the next Orange Line (09:43:32) still reached the door at 10:18.
          // Ask the full-trip question instead: its picker keeps the rider's
          // route (keepRouteId), so the answer is the same route's next
          // departure — the rider's rule — or nothing, never another route.
          // Without a route id to pin, that picker would take any bike-only
          // answer, so then the trip settles here instead.
          if (getLegRouteId(nextTransitLeg as Leg) == null) {
            recordReplanAttempt(false)
            session.quietReplanMissStreak += 1
            return
          }
          // 53.2a (2026-10-15 17:51:02): the refusal measured OTP's arrival
          // (17:55:22, 4 m/s) against a frozen 17:52:30 while the bus's own
          // record had it 1.7 km short of the stop; it came at ~17:54:35 and
          // the rider caught it. The miss is the RIDER's test, not the access
          // plan's: their own pace against the bus's own time.
          const heldTripId = tripGtfsId(
            (nextTransitLeg as any).trip?.gtfsId ??
              (nextTransitLeg as any).tripId ??
              null
          )
          const heldVehicle = heldRunVehicle(
            getState(),
            heldTripId,
            getLegRouteId(nextTransitLeg as Leg),
            boardPlace,
            getCurrentTime().getTime()
          )
          const heldVerdict = riderMakesRun({
            boardMs:
              liveBoardForCandidate(spliced, itinerary, goMode.liveLegTimes)
                ?.epochMs ?? Number(nextTransitLeg.startTime),
            nowMs: getCurrentTime().getTime(),
            riderSecondsToStop: riderSecondsToBoard(
              best.legs,
              0,
              0,
              observedBikeSpeedMps(),
              riderLatLon(getState()),
              boardPlace
            ),
            vehicle: heldVehicle
          })
          recordHeldRunVerdict(
            dispatch,
            'quiet-replan',
            heldTripId,
            heldVerdict,
            heldVehicle
          )
          if (heldVerdict.makes === true) {
            // The held plan is still the rider's: keep it, and no strike — this
            // says nothing against the destination.
            recordReplanAttempt(false)
            return
          }
          heldBoardMissed = true
          // 53.2b: before the next run from the same stop, the same run
          // further along its line.
          const later = await catchHeldRunAtLaterStop(dispatch, getState, {
            accessMode,
            boardLegIndex,
            busAtBoardMs: heldVerdict.busMs,
            comboTo: (to) => ({ ...scopedAt(null), to }),
            itinerary,
            stillReplannable
          })
          if (later === undefined) {
            recordReplanAttempt(false)
            return
          }
          if (
            later &&
            !autoReplanRefusal(dispatch, getState(), later, {
              heldBoardMissed: true,
              projected: scopedProjection,
              reason: 'quiet-replan-later-stop'
            })
          ) {
            recordReplanAttempt(false)
            session.quietReplanMissStreak = 0
            session.lastQuietReplanAppliedAt = getCurrentTime().getTime()
            dispatch(beginGoMode(later))
            return
          }
        } else if (refusedBecause != null) {
          recordReplanAttempt(true)
          session.quietReplanMissStreak += 1
          return
        } else {
          recordReplanAttempt(true)
          session.quietReplanMissStreak = 0
          // Opens the join window: the next 30 s of ticks decide whether this
          // plan was ridden or ridden away from (noteReplanFollowed).
          session.lastQuietReplanAppliedAt = getCurrentTime().getTime()
          dispatch(beginGoMode(spliced))
          return
        }
      }
      // Scoped plan found nothing usable, or nothing that still makes the
      // held bus — fall through to the full-trip replan below (fallback, not
      // default).
    }

    const fullWhen = originWhen(fullProjection)
    const combo = {
      arriveBy: false,
      date: fullWhen.date,
      from: originFrom(fullProjection),
      // 75.15: swapped in without asking, so the trip's own modes only — a
      // walking rider's fallback must not come back as a bike trip (the
      // no-transit picker takes the FASTEST access-only answer).
      modes: inheritItineraryModes(modes, itinerary),
      modeSettings,
      numItineraries,
      routingPreferences,
      time: fullWhen.time,
      to: {
        lat: destLeg.to.lat,
        lon: destLeg.to.lon,
        name: destLeg.to.name
      }
    }

    const fullSentAtMs = getCurrentTime().getTime()
    const { error, itineraries, query, response, variables } = await dispatch(
      fetchOnboardCandidatePlan(combo, { reason: 'quiet-replan-full' })
    )
    noteLatency('full', fullSentAtMs)
    recordQuietReplanPlan(dispatch, 'quiet-replan-full', combo, {
      query,
      response,
      variables
    })
    // After a missed-bus refusal (46.1) the attempt is recorded by what this
    // answer turns out to be: the same route's next departure is no strike,
    // nothing usable is one, as any returned re-plan is.
    if (!heldBoardMissed) recordReplanAttempt(!error)

    // Re-check state after the async plan: the rider may have exited Go Mode
    // or a reroute may have started while the request was in flight.
    if (!stillReplannable()) {
      recordReplanAttempt(false)
      return
    }

    const keepRouteId = nextTransitLeg
      ? getLegRouteId(nextTransitLeg as Leg)
      : null
    const best =
      error || !itineraries?.length
        ? null
        : pickHopFreeSibling(
            pickAccessReplanCandidate(itineraries, {
              accessMode: currentLeg?.mode,
              nextTransitRouteId: keepRouteId
            }),
            itineraries,
            {
              maxHopMeters: tokenHopMeters(getState()),
              requireRouteId: keepRouteId,
              toleranceMs: tokenHopToleranceMs(getState())
            }
          )
    if (!best) {
      // Empty fetches or nothing qualifying under the
      // never-force-a-route-change rule. Settle silently: the ROUTE_DEVIATION
      // notification already fired and the TripSheet is the rider's escape
      // hatch — the old miss-streak escalation dispatched a non-autoApply
      // reroute whose Switch/Keep card no UI has rendered since eb74a9d8, so
      // it only burned a fetch and blocked later auto-updates. The streak
      // stays as bookkeeping.
      recordReplanAttempt(!error)
      session.quietReplanMissStreak += 1
      return
    }

    // 35.2: a rider who has been off this plan's access leg for the whole
    // deviation window AND has not closed on the destination meanwhile is not
    // on the trip whose arrival `arrives-later` defends. Read at the answer,
    // not the ask: the streak may have closed (rider rejoined) while the
    // request was out.
    const answeredGoMode = getState().otp?.goMode
    const planLeftByRider = accessPlanDeadByDeviation({
      destinationM: answeredGoMode?.progress?.distanceToDestination,
      nowMs: getCurrentTime().getTime(),
      riding: !!answeredGoMode?.riding?.tripId,
      streak: session.deviatedSince
    })
    if (
      autoReplanRejected(dispatch, getState(), best, {
        currentPlanLeftByRider: planLeftByRider,
        // 46.1: the held plan's arrival is not the rider's to lose once its
        // bus is out of reach, so a later departure is not "arrives later".
        heldBoardMissed,
        projected: fullProjection,
        reason: 'quiet-replan-full'
      })
    ) {
      // Same settle as an empty fetch: the rider keeps the plan they have, the
      // TripSheet is still their escape hatch, and the streak records that this
      // attempt changed nothing.
      recordReplanAttempt(true)
      session.quietReplanMissStreak += 1
      return
    }

    recordReplanAttempt(false)
    session.quietReplanMissStreak = 0
    session.lastQuietReplanAppliedAt = getCurrentTime().getTime()
    dispatch(beginGoMode(best))
  }
}

/**
 * Record the current "alternatives to finish the trip" as a self-contained
 * request/response pair, on demand (the dev console's
 * `__captureRerouteSnapshot`, and tests). The same tick the interval runs,
 * with the recorder forced on and the faster-route check off — see
 * backgroundRouteTick.
 */
export function captureRerouteSnapshot() {
  return backgroundRouteTick({ manual: true })
}

/**
 * The background route interval's tick (backlog 56.1, cycle 25 B2): ONE
 * isolated plan() from the rider's position to the destination, serving two
 * consumers.
 *
 * - The faster-route CHECK, off the bus, on every ride whether or not it is
 *   recorded: the answer goes through `classifyFasterRoute` (B1) and may put
 *   up the "6 min faster · 14" card, and — phone locked — one push. Never an
 *   automatic change of route: the rider taps Switch or nothing changes.
 * - The RECORDER, with trip recording on: the same answer is dispatched as
 *   REROUTE_SNAPSHOT so a replay can serve it by timestamp, as before.
 *
 * Before 56.1 the request existed only while recording and nothing read its
 * answer. The two consumers do not ask different questions, so they share the
 * request rather than doubling the load; a tick neither wants sends nothing.
 */
export function backgroundRouteCheck() {
  return backgroundRouteTick({ manual: false })
}

/** Raw OTP2 plan payload -> the app's itinerary shape, never throwing. */
function backgroundAnswerItineraries(
  state: any,
  response: any,
  combo: any
): Itinerary[] | null {
  if (!response?.data?.plan) return null
  try {
    return convertPlanResponseItineraries(response, {
      combo,
      config: state.otp?.config || {},
      query: {},
      strictModes: false,
      validModeCombinations: null
    }) as Itinerary[]
  } catch (e) {
    console.warn('[Go Mode] 75.38: itinerary conversion failed', e)
    return (response.data.plan.itineraries || []) as Itinerary[]
  }
}

function backgroundRouteTick(options: { manual: boolean }) {
  return async function (dispatch: any, getState: any) {
    const state = getState()
    const goMode = state.otp?.goMode
    const itinerary: Itinerary | null = goMode?.activeItinerary
    const lastPosition: GeolocationPosition | null =
      goMode?.tracking?.lastPosition
    const legs = itinerary?.legs || []
    const destLeg = legs[legs.length - 1]
    // Need a real position and destination — never fabricate either.
    if (!itinerary || !lastPosition || !destLeg) return
    // A rider who has arrived has no rest-of-trip to find alternatives for.
    // Guarded here as well as stopped on the arrival tick because the 90 s
    // interval is SESSION state that outlives any single dispatch path: on
    // 2026-08-28 it went on firing for the 88 minutes between the arrival card
    // and the rider ending the trip by hand — 58 real plan() calls from a
    // parked phone, the last at 23:35:52.
    if (goMode?.arrivedAt != null) {
      stopRerouteSnapshotCapture()
      if (goMode?.fasterRoute) {
        endFasterRouteOffer(dispatch, goMode.fasterRoute, 'expired', 'arrived')
      }
      return
    }
    const nowMs = getCurrentTime().getTime()
    // The card's boarding has gone: it lapses whatever this tick does next.
    if (offerExpired(goMode?.fasterRoute, nowMs)) {
      endFasterRouteOffer(dispatch, goMode.fasterRoute, 'expired', 'board-time')
    }
    // One request at a time: a tick that lands while the last answer (and its
    // less-biking follow-up) is still out does nothing.
    if (session.backgroundCheckInFlight) return

    // The RECORDER's question. Settled aboard, it stretches its cadence to
    // REROUTE_SNAPSHOT_RIDING_INTERVAL_MS. "Settled" (56.2) is the sticky
    // riding fact naming a trip, the route match keeping the rider on the
    // shape, and a vehicle match of `high` or `confirmed` — `confirmed` alone
    // never engaged on 2026-10-17, whose match stayed `high` all ride. A rider
    // whose bus has diverted, or who never really boarded, keeps the
    // full-rate record a diagnosis of exactly that would need.
    const settledAboard = recorderSettledAboard({
      confidence: goMode?.vehicleMatch?.match?.confidence,
      isOnRoute: goMode?.routeMatch?.isOnRoute,
      ridingTripId: goMode?.riding?.tripId
    })
    const sinceLastMs = nowMs - session.lastRerouteSnapshotAt
    const recorderDue = !(
      settledAboard &&
      session.lastRerouteSnapshotAt > 0 &&
      sinceLastMs < REROUTE_SNAPSHOT_RIDING_INTERVAL_MS
    )
    const record = (options.manual || isTripRecordingEnabled()) && recorderDue

    // The CHECK's question: off the bus, nothing else in charge of the trip.
    const currentLegIndex: number | null =
      goMode?.progress?.currentLegIndex ?? null
    const skip = options.manual
      ? 'manual'
      : backgroundCheckSkip({
          arrived: false,
          backgrounded: !!goMode?.ui?.backgrounded,
          hasPlan:
            remainingTransitLegs(itinerary, nowMs, currentLegIndex).length > 0,
          isActive: !!goMode?.isActive,
          nowMs,
          onboardOpen: (goMode?.onboard?.status ?? 'idle') !== 'idle',
          planInstalledAtMs: session.planInstalledAtMs,
          rerouteSearching: goMode?.reRoute?.status === 'searching',
          riding: goMode?.riding?.tripId != null
        })
    const check = skip == null
    if (!record && !check) return
    if (record) session.lastRerouteSnapshotAt = nowMs

    const { homeTimezone } = state.otp.config
    const { modes, modeSettings, numItineraries } = getBasePlanParts(state)
    // Same levers a real re-plan would carry, observed bike speed included —
    // a snapshot that queries differently from the path it exists to reproduce
    // is not a recording of anything. (The check corrects for the observed
    // pace itself: referenceBikeSpeedMps below.)
    const routingPreferences = withObservedBikeSpeed(
      state.otp.currentQuery?.routingPreferences,
      observedBikeSpeedMps()
    )
    const zoned = utcToZonedTime(nowMs, homeTimezone)
    const from = {
      category: 'CURRENT_LOCATION',
      lat: lastPosition.coords.latitude,
      lon: lastPosition.coords.longitude,
      name: CURRENT_LOCATION_NAME
    }
    const to = {
      lat: destLeg.to.lat,
      lon: destLeg.to.lon,
      name: destLeg.to.name
    }
    const combo = {
      arriveBy: false,
      date: format(zoned, coreUtils.time.OTP_API_DATE_FORMAT),
      from,
      modes,
      modeSettings,
      numItineraries,
      routingPreferences,
      // Anchored to `getCurrentTime()` above, so it asks to the second (18.4).
      // This is the query REROUTE_SNAPSHOT records: it has to be IDENTICAL to
      // the live path it exists to reproduce, or the recording answers a
      // different question from the one the rider got.
      time: format(zoned, GO_MODE_API_TIME_FORMAT),
      to
    }
    // What the check judges feasibility against: the fix the request was
    // planned FROM, not the one the rider has reached when the answer lands
    // 3-12 s later (B1, 2026-10-18).
    const sent = {
      fix: lastPosition,
      nowMs,
      planSig: itinerarySignature(itinerary)
    }

    session.backgroundCheckInFlight = true
    try {
      let answer: Itinerary[] | null = null
      try {
        const { query, response, variables } = await dispatch(
          fetchRerouteSnapshotPlan(combo)
        )
        if (record) {
          dispatch({
            payload: {
              // Whether this same answer also fed the faster-route check.
              fasterRouteCheck: check,
              // Says what this record IS, because the row that asked for the
              // field read one of these as the request behind a swap. It is
              // not: the capture is periodic (REROUTE_SNAPSHOT_INTERVAL_MS) and
              // it never changes the trip. Automatic re-plans announce
              // themselves with AUTO_REPLAN; a faster-route offer with
              // FASTER_ROUTE_OFFER.
              reason: 'periodic',
              request: {
                departArrive: 'NOW',
                from,
                modes,
                query,
                to,
                variables
              },
              response,
              tMs: getCurrentTime().getTime()
            },
            type: REROUTE_SNAPSHOT
          })
        }
        answer = backgroundAnswerItineraries(getState(), response, combo)
      } catch (e) {
        // best-effort — never disrupt the trip
        console.warn('[Go Mode] 75.38: faster-route snapshot failed', e)
      }
      if (!check || !answer) return

      // The less-biking question (55.1's second query at LOW_BIKE_RELUCTANCE):
      // once per leg, and only with a kilometre of biking left (B1: 0 new
      // offers in 20 real re-issued requests, so not every 90 s).
      const legKey = `${sent.planSig}#${currentLegIndex ?? -1}`
      let lowBike: Itinerary[] = []
      if (
        shouldAskLowBike({
          bikeInModes: (modes || []).some((m: any) => m?.mode === 'BICYCLE'),
          lastLegKey: session.fasterRouteLowBikeLegKey,
          legKey,
          lowBikeReluctance: LOW_BIKE_RELUCTANCE,
          remainingBikeM: remainingBikeMeters(itinerary, currentLegIndex),
          riderBikeReluctance: routingPreferences?.bikeReluctance
        })
      ) {
        session.fasterRouteLowBikeLegKey = legKey
        try {
          const lowCombo = {
            ...combo,
            routingPreferences: {
              ...(routingPreferences || {}),
              bikeReluctance: LOW_BIKE_RELUCTANCE
            }
          }
          const { response } = await dispatch(
            fetchRerouteSnapshotPlan(lowCombo)
          )
          lowBike =
            backgroundAnswerItineraries(getState(), response, lowCombo) || []
        } catch (e) {
          // best-effort
          console.warn('[Go Mode] 75.38: less-biking query failed', e)
        }
      }
      await settleFasterRouteCheck(dispatch, getState, {
        answer,
        lowBike,
        sent
      })
    } finally {
      session.backgroundCheckInFlight = false
    }
  }
}

/** The held plan's next boarding as the card times it (live, when it is). */
function heldLiveBoard(
  goMode: any,
  currentLegIndex: number | null
): { epochMs: number; tripId: string } | null {
  const held: Itinerary | null = goMode?.activeItinerary ?? null
  if (!held) return null
  const from =
    currentLegIndex != null && currentLegIndex >= 0 ? currentLegIndex : 0
  return liveBoardForCandidate(
    { ...held, legs: (held.legs || []).slice(from) } as Itinerary,
    held,
    goMode?.liveLegTimes
  )
}

/**
 * Judge one background answer and put the card up, update it in place, or
 * take it down. Runs at the ANSWER, against the trip as it is now — a swap,
 * an arrival, the onboard flow or a planner browse that happened while the
 * request was out makes the answer moot — but with feasibility measured at
 * the fix the request was sent from.
 */
function settleFasterRouteCheck(
  dispatch: any,
  getState: any,
  ctx: {
    answer: Itinerary[]
    lowBike: Itinerary[]
    sent: { fix: GeolocationPosition; nowMs: number; planSig: string }
  }
): Promise<void> | void {
  const goMode = getState().otp?.goMode
  const held: Itinerary | null = goMode?.activeItinerary ?? null
  const nowMs = getCurrentTime().getTime()
  if (!held || itinerarySignature(held) !== ctx.sent.planSig) return
  const currentLegIndex: number | null =
    goMode?.progress?.currentLegIndex ?? null
  if (
    backgroundCheckSkip({
      arrived: goMode?.arrivedAt != null,
      backgrounded: !!goMode?.ui?.backgrounded,
      hasPlan: true,
      isActive: !!goMode?.isActive,
      nowMs,
      onboardOpen: (goMode?.onboard?.status ?? 'idle') !== 'idle',
      planInstalledAtMs: null,
      rerouteSearching: goMode?.reRoute?.status === 'searching',
      riding: goMode?.riding?.tripId != null
    })
  ) {
    return
  }
  const coords: any = ctx.sent.fix?.coords
  const liveBoard = heldLiveBoard(goMode, currentLegIndex)
  const input: FasterRouteInput = {
    answer: ctx.answer.concat(ctx.lowBike),
    current: held,
    currentLegIndex,
    headingDeg: coords?.heading ?? null,
    liveBoardEpochMs: liveBoard?.epochMs ?? null,
    liveBoardTripId: liveBoard?.tripId ?? null,
    // Plan-dead suppression (B1): an offer measured against a bus the rider
    // is not going to catch is the missed-bus path's business, not this one's.
    missedBusRecoveryActive:
      session.missedBusRerouteAttempt != null ||
      (goMode?.reRoute?.reason === 'missed-bus' &&
        goMode?.reRoute?.status !== 'idle'),
    nowMs,
    position:
      coords?.latitude != null && coords?.longitude != null
        ? [coords.latitude, coords.longitude]
        : null,
    // The held plan's own bike pace (B1): the query rides at the OBSERVED
    // pace, which a stop-and-wait leg drags down — without this, 7 of B1's
    // fixture offers were fake savings on the rider's own closing bike leg.
    referenceBikeSpeedMps: bikeSpeedOf(held),
    riding: goMode?.riding?.tripId != null,
    speedMps: coords?.speed ?? null
  }
  // Auto (65.2 B2): with Auto on and a preset that changes routes, this same
  // answer may switch the trip without a tap. With Auto off — or on Stay on my
  // route — nothing below changes: the card offers, the rider taps.
  const auto: AutoState = goMode?.auto ?? AUTO_OFF
  const autoRoutes = auto.on && auto.preset !== 'stayOnRoute'
  if (autoRoutes) {
    const switching = autoSwitchOffBus(dispatch, getState, input, auto)
    if (switching) return switching
  }
  const verdict = classifyFasterRoute(input)
  const lowSet = new Set(ctx.lowBike)
  const offerOf = (v: FasterRouteVerdict, offerId: string) =>
    offerFromVerdict(v, {
      nowMs,
      offerId,
      source: v.candidate && lowSet.has(v.candidate) ? 'low-bike' : 'ordinary'
    })
  const shown: FasterRouteOffer | null = goMode?.fasterRoute ?? null

  if (verdict.why === 'offer') {
    // The card up already names this route: update it in place.
    if (shown && shown.routeSet === verdict.routeSet) {
      updateFasterRouteOffer(
        dispatch,
        getState,
        offerOf(verdict, shown.offerId),
        shown
      )
      return
    }
    const fresh = offerOf(verdict, `fr-${++session.fasterRouteOfferSeq}`)
    if (fresh) {
      const gate = latchAllows(session.fasterRouteLatch, offerKeyOf(fresh))
      if (gate.allow) {
        // With Auto switching, the push is for the switch, not the card.
        raiseFasterRouteOffer(
          dispatch,
          getState,
          fresh,
          gate.push && !autoRoutes,
          shown
        )
        return
      }
    }
    // A different route wins this answer but may not be raised (the latch).
    // The card up stands if the answer still offers ITS route.
    if (shown) {
      const without = (input.answer || []).filter(
        (it) => routeSetOf(it) !== verdict.routeSet
      )
      const again = classifyFasterRoute({ ...input, answer: without })
      if (again.why === 'offer' && again.routeSet === shown.routeSet) {
        updateFasterRouteOffer(
          dispatch,
          getState,
          offerOf(again, shown.offerId),
          shown
        )
        return
      }
    }
  }
  // A later check no longer sees the offer on screen.
  if (shown && shown.kind !== 'aboard') {
    endFasterRouteOffer(dispatch, shown, 'expired', 'not-seen')
  }
}

/** The scalar record of one step in an offer's life (FASTER_ROUTE_OFFER). */
function recordFasterRouteOffer(
  dispatch: any,
  offer: FasterRouteOffer,
  outcome: 'expired' | 'kept' | 'offered' | 'switched',
  extra: { push?: 'none' | 'replaced' | 'sent'; why?: string } = {}
): void {
  const latch = session.fasterRouteLatch
  dispatch({
    payload: {
      // Aboard (B4): faster | lessBike, and the stop the offer gets off at.
      aboardKind: offer.kind === 'aboard' ? offerSubKind(offer) : null,

      addedBikeKm: Math.round(offer.addedBikeM / 100) / 10,
      bikeSavedKm: Math.round(offer.bikeSavedM / 100) / 10,
      kind: offer.kind,
      laterMin: Math.round(offer.laterMs / 6000) / 10,
      offerId: offer.offerId,
      offers: latch.offers,
      outcome,
      push: extra.push ?? null,
      pushes: latch.pushes,
      route: offer.routeLabel || 'bike',
      routeSet: offer.routeSet,
      savingMin: Math.round(offer.savingMs / 6000) / 10,
      source: offer.source,
      stop: offer.kind === 'aboard' ? offer.stopName ?? null : null,
      tMs: getCurrentTime().getTime(),
      why: extra.why ?? null
    },
    type: FASTER_ROUTE_OFFER
  })
}

function clearFasterRouteExpiry(): void {
  if (session.fasterRouteExpiryTimerId) {
    clearTimeout(session.fasterRouteExpiryTimerId)
    session.fasterRouteExpiryTimerId = null
  }
}

/** Lapse the card at its boarding time, to the second, between checks. */
function armFasterRouteExpiry(
  dispatch: any,
  getState: any,
  offer: FasterRouteOffer
): void {
  clearFasterRouteExpiry()
  if (offer.expiresAtMs == null) return
  const delay = Math.max(0, offer.expiresAtMs - getCurrentTime().getTime())
  session.fasterRouteExpiryTimerId = setTimeout(() => {
    session.fasterRouteExpiryTimerId = null
    const cur: FasterRouteOffer | null =
      getState().otp?.goMode?.fasterRoute ?? null
    if (
      cur?.offerId === offer.offerId &&
      offerExpired(cur, getCurrentTime().getTime())
    ) {
      endFasterRouteOffer(dispatch, cur, 'expired', 'board-time')
    }
  }, delay)
}

/** Put a NEW offer up (replacing any card already up). */
function raiseFasterRouteOffer(
  dispatch: any,
  getState: any,
  offer: FasterRouteOffer,
  pushAllowed: boolean,
  shown: FasterRouteOffer | null
): void {
  // The push is for a phone that is not showing the app; on screen, the card
  // is the whole of it.
  const hidden =
    typeof document !== 'undefined' && document.visibilityState !== 'visible'
  const push = pushAllowed && hidden && !isReplayActive()
  const pushedBefore = session.fasterRouteLatch.pushes > 0
  if (shown) endFasterRouteOffer(dispatch, shown, 'expired', 'replaced', true)
  session.fasterRouteLatch = latchRecordOffer(
    session.fasterRouteLatch,
    offerKeyOf(offer),
    push
  )
  dispatch({ payload: offer, type: SET_FASTER_ROUTE_OFFER })
  armFasterRouteExpiry(dispatch, getState, offer)
  if (push) sendPush(buildFasterRouteNotice(offer))
  recordFasterRouteOffer(dispatch, offer, 'offered', {
    push: push ? (pushedBefore ? 'replaced' : 'sent') : 'none'
  })
}

/** Refresh the card up in place: same offer, this answer's numbers. */
function updateFasterRouteOffer(
  dispatch: any,
  getState: any,
  offer: FasterRouteOffer | null,
  shown: FasterRouteOffer
): void {
  if (!offer) return
  const next = {
    ...offer,
    offerId: shown.offerId,
    raisedAtMs: shown.raisedAtMs
  }
  dispatch({ payload: next, type: SET_FASTER_ROUTE_OFFER })
  armFasterRouteExpiry(dispatch, getState, next)
}

/**
 * Take the card down — the rider answered it, or it lapsed — and the push
 * with it. `keepPush` when a new offer is about to replace both on the same id.
 */
function endFasterRouteOffer(
  dispatch: any,
  offer: FasterRouteOffer,
  outcome: 'expired' | 'kept' | 'switched',
  why: string | null = null,
  keepPush = false
): void {
  clearFasterRouteExpiry()
  dispatch({
    payload: { offerId: offer.offerId },
    type: CLEAR_FASTER_ROUTE_OFFER
  })
  if (!keepPush && session.fasterRouteLatch.pushes > 0) {
    cancelPush(FASTER_ROUTE_NOTICE_ID)
  }
  recordFasterRouteOffer(dispatch, offer, outcome, why ? { why } : {})
}

/**
 * The rider's "Switch" on the faster-route card: start Go Mode on the offered
 * itinerary. The ONLY way an offer changes the trip. Recorded as an
 * AUTO_REPLAN with `autoApply: false` — the rider's choice, not the app's —
 * so the stream shows the swap and why, and the storm counter (which counts
 * `autoApply: true`) does not.
 */
export function acceptFasterRoute() {
  return async function (dispatch: any, getState: any) {
    const goMode = getState().otp?.goMode
    const offer: FasterRouteOffer | null = goMode?.fasterRoute ?? null
    if (!goMode?.isActive || !offer) return
    dispatch(
      recordGoModeControlTap('faster-route-switch', {
        kind: offer.kind,
        routeSet: offer.routeSet
      })
    )
    // The aboard get-off offer switches differently (B4): a splice of the bus
    // the rider is on, not a fresh plan from where they stand.
    if (offer.kind === 'aboard') {
      await acceptAboardFasterRoute(dispatch, getState, offer)
      return
    }
    // Its boarding has gone while the card was up: nothing to switch to.
    if (offerExpired(offer, getCurrentTime().getTime())) {
      endFasterRouteOffer(dispatch, offer, 'expired', 'board-time')
      return
    }
    const coords = goMode?.tracking?.lastPosition?.coords
    dispatch({
      payload: {
        accepted: true,
        autoApply: false,
        heldBoardMissed: false,
        originGapM: coords
          ? originGapMeters(offer.candidate, [
              coords.latitude,
              coords.longitude
            ])
          : null,
        planLeftByRider: false,
        projectedAtMs: null,
        projectedM: 0,
        reason: 'faster-route',
        refusedBecause: null,
        tMs: getCurrentTime().getTime()
      },
      type: AUTO_REPLAN
    })
    endFasterRouteOffer(dispatch, offer, 'switched')
    await dispatch(beginGoMode(offer.candidate))
  }
}

/**
 * The rider's "Keep mine": the card goes, the rider's route stays, and the
 * latch holds the offer they turned down — nothing is raised again this ride
 * unless it beats it by another 3 min or 1 km (B1's latch).
 */
export function keepCurrentRoute() {
  return function (dispatch: any, getState: any) {
    const offer: FasterRouteOffer | null =
      getState().otp?.goMode?.fasterRoute ?? null
    if (!offer) return
    dispatch(
      recordGoModeControlTap('faster-route-keep', {
        kind: offer.kind,
        routeSet: offer.routeSet
      })
    )
    session.fasterRouteLatch = {
      ...session.fasterRouteLatch,
      held: offerKeyOf(offer)
    }
    endFasterRouteOffer(dispatch, offer, 'kept')
  }
}

/**
 * A tap on the card's words: look at the offer next to the rider's own route
 * in the planner (showRerouteCandidates), the trip running underneath. The
 * card stays up — looking is not answering.
 */
export function viewFasterRoute() {
  return function (dispatch: any, getState: any): boolean {
    const offer: FasterRouteOffer | null =
      getState().otp?.goMode?.fasterRoute ?? null
    if (!offer || offer.kind === 'aboard') return false
    dispatch(
      recordGoModeControlTap('faster-route-view', {
        kind: offer.kind,
        routeSet: offer.routeSet
      })
    )
    return dispatch(
      showRerouteCandidates(
        [offer.candidate, offer.baseline].filter(Boolean) as Itinerary[]
      )
    )
  }
}

/* ------------------------------------------------------------------------ */
/* Auto mode: switch by the rider's preset (65.2, cycle 36 B2)              */
/* ------------------------------------------------------------------------ */

/** The scalar record of one Auto decision (AUTO_SWITCH). */
function recordAutoSwitch(
  dispatch: any,
  fields: {
    aboard: boolean
    bikeSavedM?: number
    changesSaved?: number
    fromRouteSet?: string | null
    outcome: 'held' | 'switched' | 'undone'
    preset: AutoPreset
    push?: 'none' | 'sent'
    route?: string
    savingMs?: number
    stop?: string | null
    switchId?: string | null
    /** The trip's running total once this entry is applied. */
    switches: number
    toRouteSet?: string | null
    undoUntilMs?: number | null
    why?: string | null
  }
): void {
  dispatch({
    payload: {
      aboard: fields.aboard,
      bikeSavedKm:
        fields.bikeSavedM != null
          ? Math.round(fields.bikeSavedM / 100) / 10
          : null,
      changesSaved: fields.changesSaved ?? null,
      fromRouteSet: fields.fromRouteSet ?? null,
      outcome: fields.outcome,
      preset: fields.preset,
      push: fields.push ?? null,
      route: fields.route ?? null,
      savingMin:
        fields.savingMs != null
          ? Math.round(fields.savingMs / 6000) / 10
          : null,
      stop: fields.stop ?? null,
      switches: fields.switches,
      switchId: fields.switchId ?? null,
      tMs: getCurrentTime().getTime(),
      toRouteSet: fields.toRouteSet ?? null,
      undoUntilMs: fields.undoUntilMs ?? null,
      why: fields.why ?? null
    },
    type: AUTO_SWITCH
  })
}

/** A pick Auto would have taken but may not (yet): one scalar record. */
function recordAutoHeld(
  dispatch: any,
  auto: AutoState,
  d: AutoDecision<any>,
  aboard: boolean
): void {
  if (!d.pick || d.why === 'switch') return
  const itin: Itinerary = aboard ? d.pick.option.itinerary : d.pick.itinerary
  recordAutoSwitch(dispatch, {
    aboard,
    bikeSavedM: d.pick.bikeSavedM,
    outcome: 'held',
    preset: auto.preset,
    route: routeLabelOf(itin) || 'bike',
    savingMs: d.pick.savingMs,
    stop: aboard ? d.pick.option.stopName ?? null : null,
    switches: auto.switches,
    toRouteSet: routeSetOf(itin),
    why: d.why
  })
}

function clearAutoUndoTimer(): void {
  if (session.autoUndoTimerId) {
    clearTimeout(session.autoUndoTimerId)
    session.autoUndoTimerId = null
  }
}

/** Lapse the Undo at its time, to the second. */
function armAutoUndoExpiry(dispatch: any, undo: AutoUndo): void {
  clearAutoUndoTimer()
  const delay = Math.max(0, undo.expiresAtMs - getCurrentTime().getTime())
  session.autoUndoTimerId = setTimeout(() => {
    session.autoUndoTimerId = null
    dispatch({
      payload: { switchId: undo.switchId, undo: null },
      type: SET_AUTO_UNDO
    })
  }, delay)
}

/** The push for a switch, only while the app is not on screen. */
function sendAutoSwitchPush(undo: AutoUndo): 'none' | 'sent' {
  const hidden =
    typeof document !== 'undefined' && document.visibilityState !== 'visible'
  if (!hidden || isReplayActive()) return 'none'
  sendPush(buildAutoSwitchNotice(undo))
  session.autoPushSent = true
  return 'sent'
}

/**
 * Off the bus: decide on this answer and, when Auto may, switch. Returns the
 * switch in progress, or null (the caller goes on to today's card logic).
 */
function autoSwitchOffBus(
  dispatch: any,
  getState: any,
  input: FasterRouteInput,
  auto: AutoState
): Promise<void> | null {
  const verdict = autoPresetVerdict(input, auto.preset)
  const d = decideOffBusAutoSwitch(verdict, auto, session.autoPending)
  session.autoPending = d.pending
  if (d.why !== 'switch' || !d.pick || !verdict.pool) {
    recordAutoHeld(dispatch, auto, d, false)
    return null
  }
  const pick: AutoScore = d.pick
  const pool = verdict.pool
  const held = input.current as Itinerary
  const nowMs = input.nowMs
  const next = pool.remaining[0]
  const oldBoardMs =
    input.liveBoardEpochMs != null &&
    input.liveBoardTripId &&
    next &&
    tripIdsMatch(legTripId(next), input.liveBoardTripId)
      ? Number(input.liveBoardEpochMs)
      : Number(next?.startTime)
  const changesSaved = Math.max(0, changesOf(pool.bar) - pick.changes)
  const undo: AutoUndo = {
    aboard: false,
    addedBikeM: Math.max(0, Math.round(-pick.bikeSavedM)),
    bikeSavedM: Math.max(0, Math.round(pick.bikeSavedM)),
    changesSaved,
    expiresAtMs: offBusUndoExpiresAt(nowMs, oldBoardMs),
    fromItinerary: held,
    fromRouteSet: pool.heldSet,
    headline: autoHeadline(auto.preset, {
      bikeSavedM: pick.bikeSavedM,
      changesSaved,
      savingMs: pick.savingMs
    }),
    laterMs: Math.max(0, -pick.savingMs),
    preset: auto.preset,
    routeLabel: routeLabelOf(pick.itinerary),
    savingMs: pick.savingMs,
    switchId: `as-${++session.autoSwitchSeq}`,
    toRouteSet: routeSetOf(pick.itinerary)
  }
  return (async () => {
    const coords = getState().otp?.goMode?.tracking?.lastPosition?.coords
    dispatch({
      payload: {
        accepted: true,
        // The app's choice, on the rider's standing instruction (Auto on).
        autoApply: true,
        heldBoardMissed: false,
        originGapM: coords
          ? originGapMeters(pick.itinerary, [coords.latitude, coords.longitude])
          : null,
        planLeftByRider: false,
        projectedAtMs: null,
        projectedM: 0,
        reason: 'auto-switch',
        refusedBecause: null,
        tMs: getCurrentTime().getTime()
      },
      type: AUTO_REPLAN
    })
    await dispatch(beginGoMode(pick.itinerary))
    finishAutoSwitch(dispatch, getState, undo)
  })()
}

/** After the swap: the record, the push, the Undo on the card. */
function finishAutoSwitch(dispatch: any, getState: any, undo: AutoUndo): void {
  const push = sendAutoSwitchPush(undo)
  recordAutoSwitch(dispatch, {
    aboard: undo.aboard,
    bikeSavedM: undo.bikeSavedM - undo.addedBikeM,
    changesSaved: undo.changesSaved,
    fromRouteSet: undo.fromRouteSet,
    outcome: 'switched',
    preset: undo.preset,
    push,
    route: undo.routeLabel || 'bike',
    savingMs: undo.savingMs,
    stop: undo.stopName ?? null,
    switches: (getState().otp?.goMode?.auto?.switches ?? 0) + 1,
    switchId: undo.switchId,
    toRouteSet: undo.toRouteSet,
    undoUntilMs: undo.expiresAtMs
  })
  dispatch({ payload: { undo }, type: SET_AUTO_UNDO })
  armAutoUndoExpiry(dispatch, undo)
}

/**
 * The chip, off: one tap turns Auto on with the preset last picked on this
 * device (Fastest on first use).
 */
export function turnAutoOn() {
  return function (dispatch: any) {
    const preset = loadAutoPreset()
    dispatch(recordGoModeControlTap('auto-on', { preset }))
    session.autoPending = null
    session.autoAboardPending = null
    dispatch({
      payload: { on: true, preset, source: 'chip' },
      type: SET_AUTO_MODE
    })
  }
}

/**
 * A preset picked in the sheet: Auto on with it, and it becomes the device's
 * remembered preset for the next trip's one-tap on.
 */
export function setAutoPreset(preset: AutoPreset) {
  return function (dispatch: any) {
    saveAutoPreset(preset)
    dispatch(recordGoModeControlTap('auto-preset', { preset }))
    session.autoPending = null
    session.autoAboardPending = null
    dispatch({
      payload: { on: true, preset, source: 'sheet' },
      type: SET_AUTO_MODE
    })
  }
}

/** The sheet's "Turn off": tap cards only, as before; the preset stays. */
export function turnAutoOff() {
  return function (dispatch: any, getState: any) {
    const auto: AutoState = getState().otp?.goMode?.auto ?? AUTO_OFF
    dispatch(recordGoModeControlTap('auto-off', { preset: auto.preset }))
    session.autoPending = null
    session.autoAboardPending = null
    clearAutoUndoTimer()
    dispatch({
      payload: { on: false, preset: auto.preset, source: 'sheet' },
      type: SET_AUTO_MODE
    })
  }
}

/** OK on the Undo card: the switch stands, the card goes. */
export function dismissAutoUndo() {
  return function (dispatch: any, getState: any) {
    const undo: AutoUndo | null = getState().otp?.goMode?.auto?.undo ?? null
    if (!undo) return
    dispatch(recordGoModeControlTap('auto-ok', { preset: undo.preset }))
    clearAutoUndoTimer()
    dispatch({
      payload: { switchId: undo.switchId, undo: null },
      type: SET_AUTO_UNDO
    })
  }
}

/**
 * Undo on the card: back to the plan Auto left, exactly as it was. Auto stays
 * on (65.2 Q2) and never switches to the undone route again this trip.
 */
export function undoAutoSwitch() {
  return async function (dispatch: any, getState: any) {
    const goMode = getState().otp?.goMode
    const undo: AutoUndo | null = goMode?.auto?.undo ?? null
    if (!goMode?.isActive || !undo) return
    dispatch(
      recordGoModeControlTap('auto-undo', {
        preset: undo.preset,
        routeSet: undo.toRouteSet
      })
    )
    clearAutoUndoTimer()
    const nowMs = getCurrentTime().getTime()
    const riding: RidingState | null = goMode?.riding ?? null
    const lapsed =
      !autoUndoLive(undo, nowMs) ||
      (undo.aboard &&
        !(riding?.tripId && tripIdsMatch(riding.tripId, undo.tripId)))
    if (lapsed) {
      dispatch({
        payload: { switchId: undo.switchId, undo: null },
        type: SET_AUTO_UNDO
      })
      return
    }
    if (session.autoPushSent) cancelPush(AUTO_SWITCH_NOTICE_ID)
    session.autoPending = null
    session.autoAboardPending = null
    recordAutoSwitch(dispatch, {
      aboard: undo.aboard,
      fromRouteSet: undo.fromRouteSet,
      outcome: 'undone',
      preset: undo.preset,
      route: undo.routeLabel || 'bike',
      stop: undo.stopName ?? null,
      switches: goMode?.auto?.switches ?? 0,
      switchId: undo.switchId,
      toRouteSet: undo.toRouteSet,
      why: 'rider'
    })
    dispatch({
      payload: {
        accepted: true,
        autoApply: false,
        heldBoardMissed: false,
        originGapM: null,
        planLeftByRider: false,
        projectedAtMs: null,
        projectedM: 0,
        reason: 'auto-switch-undo',
        refusedBecause: null,
        tMs: nowMs
      },
      type: AUTO_REPLAN
    })
    if (undo.aboard && riding?.tripId) {
      const state = getState()
      const vehicle = aboardVehicleContext(state, riding, riding.tripId)
      await dispatch(beginGoMode(undo.fromItinerary))
      await reassertAboardAfterSplice(
        dispatch,
        getState,
        undo.fromItinerary,
        riding,
        vehicle
      )
      return
    }
    await dispatch(beginGoMode(undo.fromItinerary))
  }
}

/* ------------------------------------------------------------------------ */
/* Aboard: "4 min faster · off at 30th Ave" (56.1, cycle 25 B4)              */
/* ------------------------------------------------------------------------ */

/** Missed-bus recovery is running: the plan in hand is already dead. */
function missedBusRecoveryActive(goMode: any): boolean {
  return (
    session.missedBusRerouteAttempt != null ||
    (goMode?.reRoute?.reason === 'missed-bus' &&
      goMode?.reRoute?.status !== 'idle')
  )
}

/** The held plan's leg for the bus the rider is riding (by trip), or -1. */
function aboardLegIndexOf(itinerary: Itinerary | null, tripId: string): number {
  return ((itinerary?.legs || []) as Leg[]).findIndex(
    (leg) => leg.transitLeg && tripIdsMatch(legTripId(leg), tripId)
  )
}

const placeStopId = (place: any): string | null =>
  place?.stop?.gtfsId ?? place?.stopId ?? place?.stop?.id ?? null

/**
 * Where on the boarded trip the rider is, for the aboard window: the boarding
 * stop, the bus's next stop (the optimizer's own anchor) and the planned
 * alight stop, by index into the trip's stop times — and the bus's arrival at
 * the planned stop.
 */
function aboardWindowFor(
  trip: any,
  vehicle: any,
  leg: any,
  ctx: {
    boardedAtMs: number | null
    lastPosition: any
    nowMs: number
    to: { lat: number; lon: number }
  }
): {
  downstream: DownstreamStop[]
  why: ReturnType<typeof aboardCheckWindow>
} {
  const stopTimes = trip?.stopTimes || []
  const downstream = getDownstreamStops(
    trip,
    vehicle,
    // With its accuracy and age, so only a sharp, current fix can overrule
    // the feed's next stop (77.1).
    anchorFixOf(ctx.lastPosition),
    ctx.to,
    ctx.nowMs
  )
  const plannedIdx = findStopTimeIndex(
    stopTimes,
    placeStopId(leg?.to),
    leg?.to?.name
  )
  const boardIdx = findStopTimeIndex(
    stopTimes,
    placeStopId(leg?.from),
    leg?.from?.name
  )
  const planned = downstream.find((d) => d.stopIndexInTrip === plannedIdx)
  return {
    downstream,
    why: aboardCheckWindow({
      anchorIdx: downstream.length ? downstream[0].stopIndexInTrip : null,
      boardedAtMs: ctx.boardedAtMs,
      boardIdx,
      nowMs: ctx.nowMs,
      plannedArrivalMs: planned?.busArrivalEpoch ?? null,
      plannedIdx
    })
  }
}

/**
 * The aboard get-off check (backlog 56.1, rider Q4, cycle 25 B4): on the bus,
 * is there a stop to get off at and continue that gets the rider in 3+ min
 * sooner, or about as soon (±2 min) with 1 km+ less biking? If so ONE card —
 * "4 min faster · off at 30th Ave" — and, phone locked, one push. Never an
 * automatic change: the rider taps Switch or nothing changes.
 *
 * The question is the onboard optimizer's (optimizeAlightFromTrip), asked
 * read-only: no onboard UI state (`updateOnboardState` off — a non-idle
 * onboard status would put the chooser over the live trip), no reroute
 * bookkeeping (no startReroute: this is not a re-plan, and reRoute's gating
 * must not see one). The answer is judged by B1's compareAlightOffer, whose
 * baseline is "off at the planned stop, onto the planned onward trip" in the
 * same answer — and not at all when that connection is already lost
 * (aboardPlanDeadWhy).
 *
 * Cost per check: one trip read (findTrip) plus one onward plan per candidate
 * stop — the sampled five plus the planned stop and the three before it, 6-9.
 * So it asks every ABOARD_CHECK_INTERVAL_MS (360 s), only from two stops after
 * boarding, and stops with two stops or four minutes to go. Out of that window
 * on the trip already held it sends nothing at all.
 *
 * Run on the background route interval's timer, beside backgroundRouteCheck;
 * exported for tests.
 */
export function aboardRouteCheck() {
  return async function (dispatch: any, getState: any): Promise<void> {
    const state = getState()
    const goMode = state.otp?.goMode
    const riding: RidingState | null = goMode?.riding ?? null
    const shown: FasterRouteOffer | null = goMode?.fasterRoute ?? null
    // An aboard offer is about one bus: off it, or on another, it is gone.
    if (
      shown?.kind === 'aboard' &&
      !(riding?.tripId && tripIdsMatch(riding.tripId, shown.aboard?.tripId))
    ) {
      endFasterRouteOffer(dispatch, shown, 'expired', 'not-aboard')
    }
    if (!goMode?.isActive || !riding?.tripId || goMode?.arrivedAt != null) {
      return
    }
    if (session.aboardCheckInFlight) return
    const nowMs = getCurrentTime().getTime()
    if (
      backgroundCheckSkip({
        arrived: false,
        backgrounded: !!goMode?.ui?.backgrounded,
        hasPlan: true,
        isActive: true,
        nowMs,
        onboardOpen: (goMode?.onboard?.status ?? 'idle') !== 'idle',
        planInstalledAtMs: session.planInstalledAtMs,
        rerouteSearching: goMode?.reRoute?.status === 'searching',
        riding: false
      })
    ) {
      return
    }
    // The plan is already dead: the missed-bus path has it. Nothing is asked.
    if (missedBusRecoveryActive(goMode)) return
    const tripId = riding.tripId
    if (
      session.aboardCheckTripId != null &&
      tripIdsMatch(session.aboardCheckTripId, tripId) &&
      nowMs - session.aboardCheckLastAtMs < ABOARD_CHECK_INTERVAL_MS
    ) {
      return
    }
    const itinerary: Itinerary | null = goMode?.activeItinerary ?? null
    const legs = (itinerary?.legs || []) as Leg[]
    // The plan has to be riding THIS bus. When it is not (an earlier or later
    // run than planned), the boarded-earlier re-plan owns the trip.
    const aboardLegIndex = aboardLegIndexOf(itinerary, tripId)
    const leg: any = legs[aboardLegIndex]
    const destLeg: any = legs[legs.length - 1]
    if (aboardLegIndex < 0 || !placeStopId(leg?.to) || !destLeg?.to) return
    const to = {
      lat: destLeg.to.lat,
      lon: destLeg.to.lon,
      name: destLeg.to.name
    }
    const windowCtx = () => ({
      boardedAtMs: riding.boardedAt ?? null,
      lastPosition: getState().otp?.goMode?.tracking?.lastPosition ?? null,
      // The tick's clock, the one `boardedAtMs` is stamped on (75.29): on the
      // wall clock "ridden long enough" (ABOARD_MIN_RIDDEN_MS) compared two
      // clocks, and a sped-up simulation read every boarding as still in the
      // future. Live ride: the same clock. Replay: the recorded stop times
      // are on it too. (The optimizer keeps the wall clock for the plans it
      // fetches — see optimizeAlightFromTrip.)
      nowMs: getCurrentTime().getTime(),
      to
    })
    // Out of the window on the stop times already held: ask nothing, and do
    // not spend the cadence slot.
    const held = state.otp?.transitIndex?.trips?.[tripId]
    if (held?.stopTimes?.length) {
      const pre = aboardWindowFor(
        held,
        aboardVehicleContext(state, riding, tripId),
        leg,
        windowCtx()
      )
      if (pre.why) return
    }

    session.aboardCheckInFlight = true
    session.aboardCheckLastAtMs = nowMs
    session.aboardCheckTripId = tripId
    const sentSig = itinerarySignature(itinerary as Itinerary)
    try {
      try {
        await dispatch(findTrip({ tripId }))
      } catch {
        // the held read, if any, is used below
      }
      const trip = getState().otp?.transitIndex?.trips?.[tripId]
      if (!trip?.stopTimes?.length) return
      const vehicle = aboardVehicleContext(getState(), riding, tripId)
      if (aboardWindowFor(trip, vehicle, leg, windowCtx()).why) return

      // The planned stop and the three before it, always (53.1's reason: the
      // even five-stop sample can step over the one stop that makes a
      // connection).
      const stopTimes = trip.stopTimes || []
      const plannedIdx = findStopTimeIndex(
        stopTimes,
        placeStopId(leg.to),
        leg.to?.name
      )
      const alsoAskStopIds =
        plannedIdx >= 0
          ? stopTimes
              .slice(Math.max(0, plannedIdx - 3), plannedIdx + 1)
              .map((st: any) => st?.stop?.id ?? st?.stop?.gtfsId)
              .filter(Boolean)
          : []
      let settled: {
        downstream: DownstreamStop[]
        nowMs: number
        results: AlightCandidateResult[]
      } | null = null
      await dispatch(
        optimizeAlightFromTrip({
          alsoAskStopIds,
          keepRouteId: onwardTransitRouteId(itinerary as Itinerary, {
            afterLegIndex: aboardLegIndex
          }),
          limit: 50,
          onSettled: (results, downstream, at) => {
            settled = { downstream, nowMs: at, results }
          },
          // 56.1 (2026-10-19): the planned stop's plan is the baseline — ask
          // it alone first, then the rest two at a time. All at once, 3-7 of
          // 7-8 plans timed out every check and the planned stop with them.
          paced: { firstStopId: placeStopId(leg.to) ?? null },
          to,
          trip,
          // Read-only: never the onboard UI, never reRoute.
          updateOnboardState: false,
          vehicle
        })
      )
      if (!settled) return
      await settleAboardCheck(dispatch, getState, {
        aboardLegIndex,
        sentSig,
        settled,
        trip,
        tripId,
        vehicle
      })
    } finally {
      session.aboardCheckInFlight = false
    }
  }
}

/**
 * Judge one aboard check's answers and put the card up, update it in place, or
 * take it down — against the trip as it is NOW: a swap, a new bus, the onboard
 * flow or a reroute that happened while the plans were out makes them moot.
 */
function settleAboardCheck(
  dispatch: any,
  getState: any,
  ctx: {
    aboardLegIndex: number
    sentSig: string
    settled: {
      downstream: DownstreamStop[]
      nowMs: number
      results: AlightCandidateResult[]
    }
    trip: any
    tripId: string
    vehicle: any
  }
): Promise<void> | void {
  const goMode = getState().otp?.goMode
  const held: Itinerary | null = goMode?.activeItinerary ?? null
  const nowMs = getCurrentTime().getTime()
  if (!held || itinerarySignature(held) !== ctx.sentSig) return
  if (
    !goMode?.riding?.tripId ||
    !tripIdsMatch(goMode.riding.tripId, ctx.tripId)
  )
    return
  if (
    goMode?.arrivedAt != null ||
    backgroundCheckSkip({
      arrived: false,
      backgrounded: !!goMode?.ui?.backgrounded,
      hasPlan: true,
      isActive: !!goMode?.isActive,
      nowMs,
      onboardOpen: (goMode?.onboard?.status ?? 'idle') !== 'idle',
      planInstalledAtMs: null,
      rerouteSearching: goMode?.reRoute?.status === 'searching',
      riding: false
    })
  ) {
    return
  }
  const legs = (held.legs || []) as Leg[]
  const leg: any = legs[ctx.aboardLegIndex]
  const plannedStopId = placeStopId(leg?.to) as string
  const heldTail = legs.slice(ctx.aboardLegIndex + 1)
  const onwardOffset = heldTail.findIndex((l) => l.transitLeg)
  const onward = onwardOffset >= 0 ? heldTail[onwardOffset] : null
  const onwardLive =
    onwardOffset >= 0
      ? goMode?.liveLegTimes?.[ctx.aboardLegIndex + 1 + onwardOffset]
      : null
  const { downstream, results } = ctx.settled
  const plannedResult = results.find((r) => r && r.stopId === plannedStopId)
  const plannedStopArrivalMs =
    plannedResult?.busArrivalEpoch ??
    downstream.find((d) => d.stop?.id === plannedStopId)?.busArrivalEpoch ??
    null
  const shown: FasterRouteOffer | null = goMode?.fasterRoute ?? null
  const endShownAboard = (why: string) => {
    if (shown?.kind === 'aboard') {
      endFasterRouteOffer(dispatch, shown, 'expired', why)
    }
  }

  // Plan-dead (B1 found the aboard comparator had none): an offer measured
  // against a connection the rider is not going to make is not an offer.
  const dead = aboardPlanDeadWhy({
    heldTail,
    missedBusRecoveryActive: missedBusRecoveryActive(goMode),
    nowMs: ctx.settled.nowMs,
    onwardLiveBoardMs:
      onwardLive?.boardRealtime && !onwardLive.boardIsFloor
        ? onwardLive.boardEpoch
        : null,
    plannedStopArrivalMs,
    plannedStopId,
    results
  })
  const recordVerdict = (why: string, v?: AlightOfferVerdict) =>
    dispatch({
      payload: {
        answered: results.filter((r) => r && !r.error).length,
        asked: results.length,
        baselineArrival: v?.baselineArrival ?? null,
        candidateArrival: v?.candidateArrival ?? null,
        candidateStopId: v?.candidate?.stopId ?? null,
        elapsedMs: Date.now() - ctx.settled.nowMs,
        plannedAnswered: !!plannedResult && !plannedResult.error,
        plannedStopId,
        savingMs: v?.savingMs ?? null,
        tMs: nowMs,
        tripId: ctx.tripId,
        why
      },
      type: ABOARD_CHECK_VERDICT
    })
  if (dead) {
    recordVerdict(`plan-dead:${dead}`)
    endShownAboard('plan-dead')
    return
  }

  const alightInput = (rs: AlightCandidateResult[]): AlightOfferInput => ({
    boarded: { routeId: ctx.vehicle?.routeId ?? null, tripId: ctx.tripId },
    downstream,
    nowMs: ctx.settled.nowMs,
    // 56.1: the onward leg as the card shows it (route, stop, board time),
    // not only its trip id — which a retarget once left stale.
    plannedOnward: plannedOnwardOf(
      held,
      ctx.aboardLegIndex,
      goMode?.liveLegTimes
    ),
    plannedOnwardTripId: onward ? legTripId(onward) : null,
    plannedStopId,
    results: rs
  })
  const judge = (rs: AlightCandidateResult[]) =>
    compareAlightOffer(alightInput(rs))
  const lastPosition = goMode?.tracking?.lastPosition || null
  const offerOf = (v: ReturnType<typeof judge>, offerId: string) => {
    if (v.why !== 'offer' || !v.candidate) return null
    const offer = aboardOfferFromVerdict(v, {
      nowMs,
      offerId,
      spliced: buildOnboardItinerary(
        ctx.trip,
        ctx.vehicle,
        v.candidate,
        lastPosition
      ),
      tripId: ctx.tripId
    })
    // Too close to ring the bell for: it would lapse within the minute.
    return offer && !offerExpired(offer, nowMs + ABOARD_OFFER_LEAD_MS)
      ? offer
      : null
  }
  const verdict = judge(results)
  recordVerdict(verdict.why, verdict)
  // Auto (65.2 B2): with Auto on, the get-off pick of the rider's preset may
  // be taken without a tap. Off, nothing below changes.
  const auto: AutoState = goMode?.auto ?? AUTO_OFF
  if (auto.on) {
    const switching = autoSwitchAboard(dispatch, getState, {
      aboardLegIndex: ctx.aboardLegIndex,
      auto,
      held,
      input: alightInput(results),
      lastPosition,
      nowMs,
      plannedStopArrivalMs,
      trip: ctx.trip,
      tripId: ctx.tripId,
      vehicle: ctx.vehicle
    })
    if (switching) return switching
  }
  const fresh = offerOf(verdict, `fr-${session.fasterRouteOfferSeq + 1}`)
  if (fresh) {
    if (shown?.kind === 'aboard' && shown.routeSet === fresh.routeSet) {
      updateFasterRouteOffer(dispatch, getState, fresh, shown)
      return
    }
    const gate = latchAllows(session.fasterRouteLatch, offerKeyOf(fresh))
    if (gate.allow) {
      session.fasterRouteOfferSeq++
      // With Auto on, the push is for a switch, not the card.
      raiseFasterRouteOffer(
        dispatch,
        getState,
        fresh,
        gate.push && !auto.on,
        shown
      )
      return
    }
    // The winner may not be raised (the latch). The card up stands if this
    // answer still offers ITS stop and onward route.
    if (shown?.kind === 'aboard' && shown.aboard) {
      const winner = verdict.candidate
      const without = results.map((r) =>
        r && winner && r.stopId === winner.stopId
          ? {
              ...r,
              itineraries: (r.itineraries || []).filter(
                (it) => routeSetOf(it) !== routeSetOf(winner.itinerary)
              )
            }
          : r
      )
      const again = offerOf(judge(without), shown.offerId)
      if (again && again.routeSet === shown.routeSet) {
        updateFasterRouteOffer(dispatch, getState, again, shown)
        return
      }
    }
  }
  // A later check no longer sees the offer on screen.
  endShownAboard('not-seen')
}

/**
 * Aboard: decide on this check's get-off answers and, when Auto may, splice
 * the ride onto the preset's pick — the aboard offer's Switch, without the
 * tap. Returns the switch in progress, or null (today's card logic follows).
 */
function autoSwitchAboard(
  dispatch: any,
  getState: any,
  a: {
    aboardLegIndex: number
    auto: AutoState
    held: Itinerary
    input: AlightOfferInput
    lastPosition: any
    nowMs: number
    plannedStopArrivalMs: number | null
    trip: any
    tripId: string
    vehicle: any
  }
): Promise<void> | null {
  const v = rankAlightForPreset(a.input, a.auto.preset)
  // A stop the bus reaches within the minute has no time to ring the bell for
  // (the card's own ABOARD_OFFER_LEAD_MS rule).
  const ranked = v.ranked.filter(
    (s) => Number(s.option.busArrivalEpoch) - a.nowMs >= ABOARD_OFFER_LEAD_MS
  )
  const d = decideAboardAutoSwitch(
    { ...v, pick: ranked[0] ?? null, ranked },
    a.auto,
    session.autoAboardPending
  )
  session.autoAboardPending = d.pending
  const riding: RidingState | null = getState().otp?.goMode?.riding ?? null
  if (d.why !== 'switch' || !d.pick || !riding?.tripId) {
    recordAutoHeld(dispatch, a.auto, d, true)
    return null
  }
  const pick: AutoAlightScore = d.pick
  const heldTail = ((a.held.legs || []) as Leg[]).slice(a.aboardLegIndex + 1)
  const tailBoardings = heldTail.filter(
    (l: any) => l.transitLeg && !l.interlineWithPreviousLeg
  ).length
  const changesSaved = Math.max(0, tailBoardings - pick.changes)
  const spliced = buildOnboardItinerary(
    a.trip,
    a.vehicle,
    {
      arrivalIsFloor: pick.option.arrivalIsFloor,
      busArrivalEpoch: pick.option.busArrivalEpoch,
      itinerary: pick.option.itinerary,
      stopId: pick.option.stopId,
      stopName: pick.option.stopName
    },
    a.lastPosition
  )
  const undo: AutoUndo = {
    aboard: true,
    addedBikeM: Math.max(0, Math.round(-pick.bikeSavedM)),
    bikeSavedM: Math.max(0, Math.round(pick.bikeSavedM)),
    changesSaved,
    expiresAtMs: aboardUndoExpiresAt(
      pick.option.busArrivalEpoch,
      a.plannedStopArrivalMs
    ),
    fromItinerary: a.held,
    fromRouteSet: routeSetOf({ legs: heldTail } as Itinerary),
    headline: autoHeadline(a.auto.preset, {
      bikeSavedM: pick.bikeSavedM,
      changesSaved,
      savingMs: pick.savingMs
    }),
    laterMs: Math.max(0, -pick.savingMs),
    preset: a.auto.preset,
    routeLabel: routeLabelOf(pick.option.itinerary),
    savingMs: pick.savingMs,
    stopName: pick.option.stopName ?? null,
    switchId: `as-${++session.autoSwitchSeq}`,
    toRouteSet: routeSetOf(pick.option.itinerary),
    tripId: a.tripId
  }
  return (async () => {
    dispatch({
      payload: {
        accepted: true,
        autoApply: true,
        heldBoardMissed: false,
        originGapM: null,
        planLeftByRider: false,
        projectedAtMs: null,
        projectedM: 0,
        reason: 'auto-switch-aboard',
        refusedBecause: null,
        tMs: getCurrentTime().getTime()
      },
      type: AUTO_REPLAN
    })
    await dispatch(beginGoMode(spliced))
    await reassertAboardAfterSplice(
      dispatch,
      getState,
      spliced,
      riding,
      a.vehicle
    )
    finishAutoSwitch(dispatch, getState, undo)
  })()
}

/**
 * Switch on an aboard offer: splice the ride — stay on this bus to the
 * offered stop, then the onward plan from it — and install it the way the
 * aboard re-plan does (buildOnboardItinerary + beginGoMode +
 * reconfirmBoardedVehicle, the riding fact re-asserted on the spliced bus
 * leg, live leg times anchored at once). The stop times are read again from
 * the transit index and the vehicle context rebuilt, so the splice starts
 * where the bus is now, not where it was when the card went up.
 */
async function acceptAboardFasterRoute(
  dispatch: any,
  getState: any,
  offer: FasterRouteOffer
): Promise<void> {
  const state = getState()
  const goMode = state.otp?.goMode
  const riding: RidingState | null = goMode?.riding ?? null
  const a = offer.aboard
  if (!a || !riding?.tripId || !tripIdsMatch(riding.tripId, a.tripId)) {
    endFasterRouteOffer(dispatch, offer, 'expired', 'not-aboard')
    return
  }
  if (offerExpired(offer, getCurrentTime().getTime())) {
    endFasterRouteOffer(dispatch, offer, 'expired', 'board-time')
    return
  }
  const trip = state.otp?.transitIndex?.trips?.[riding.tripId]
  if (!trip?.stopTimes?.length) {
    endFasterRouteOffer(dispatch, offer, 'expired', 'no-trip')
    return
  }
  const vehicle = aboardVehicleContext(state, riding, riding.tripId)
  const spliced = buildOnboardItinerary(
    trip,
    vehicle,
    {
      arrivalIsFloor: a.arrivalIsFloor,
      busArrivalEpoch: a.busArrivalEpoch,
      itinerary: a.itinerary,
      stopId: a.stopId,
      stopName: a.stopName
    },
    goMode?.tracking?.lastPosition || null
  )
  dispatch({
    payload: {
      accepted: true,
      autoApply: false,
      heldBoardMissed: false,
      originGapM: null,
      planLeftByRider: false,
      projectedAtMs: null,
      projectedM: 0,
      reason: 'faster-route-aboard',
      refusedBecause: null,
      tMs: getCurrentTime().getTime()
    },
    type: AUTO_REPLAN
  })
  endFasterRouteOffer(dispatch, offer, 'switched')
  await dispatch(beginGoMode(spliced))
  await reassertAboardAfterSplice(dispatch, getState, spliced, riding, vehicle)
}

/**
 * After a ride spliced onto the bus the rider is on has gone in (the aboard
 * offer's Switch, Auto's aboard switch and its Undo): re-lock the bus,
 * re-assert the riding fact on its leg and anchor the live leg times.
 */
async function reassertAboardAfterSplice(
  dispatch: any,
  getState: any,
  spliced: Itinerary,
  riding: RidingState,
  vehicle: any
): Promise<void> {
  if (!riding.tripId) return
  // beginGoMode resets the vehicle match; re-lock the boarded bus.
  reconfirmBoardedVehicle(dispatch, vehicle)
  // ...and re-assert the riding fact on the spliced bus leg, as the aboard
  // re-plan does: START_GO_MODE's reanchorRiding may have nothing to carry.
  const busLegIndex = aboardLegIndexOf(spliced, riding.tripId)
  const ridingAfter: RidingState | null = getState().otp?.goMode?.riding ?? null
  dispatch(
    setRiding({
      boardedAt: ridingAfter?.boardedAt ?? riding.boardedAt,
      headsign:
        (spliced.legs?.[busLegIndex] as any)?.headsign ??
        riding.headsign ??
        null,
      legIndex: busLegIndex,
      offRouteSince: null,
      routeId: riding.routeId ?? null,
      routeShortName: riding.routeShortName ?? null,
      tripId: riding.tripId,
      vehicleId: riding.vehicleId ?? vehicle.vehicleId ?? null
    })
  )
  if (!isReplayActive()) {
    await dispatch(refreshLiveLegTimes())
  }
}

/**
 * Start the background route interval (56.1: every Go Mode trip, recording or
 * not — see backgroundRouteCheck). Cadence is the knob (each tick that sends is
 * a real plan() call); overridable via localStorage.otpRerouteSnapshotMs for
 * testing.
 */
function startRerouteSnapshotCapture(dispatch: any) {
  if (session.rerouteSnapshotIntervalId) return
  let intervalMs = REROUTE_SNAPSHOT_INTERVAL_MS
  try {
    const override = Number(
      window.localStorage?.getItem('otpRerouteSnapshotMs')
    )
    if (override > 0) intervalMs = override
  } catch {
    // ignore
  }
  session.rerouteSnapshotIntervalId = setInterval(() => {
    dispatch(backgroundRouteCheck())
    // The same timer drives the aboard get-off check (56.1 B4); it keeps its
    // own 360 s cadence and does nothing off the bus.
    dispatch(aboardRouteCheck())
  }, intervalMs)
}

function stopRerouteSnapshotCapture() {
  if (session.rerouteSnapshotIntervalId) {
    clearInterval(session.rerouteSnapshotIntervalId)
    session.rerouteSnapshotIntervalId = null
  }
}

/**
 * Silence the 15-second live-vehicle poll without touching the vehicle MATCH.
 *
 * stopVehicleTracking is the other half of a leg change and clears the match
 * with it — right there, wrong at arrival, where the match is the record of the
 * bus the rider actually rode and the arrival card may still be showing it.
 * This drops only the timer.
 *
 * It needs dropping because the timer is the one piece of the trip that lives
 * outside the tick and so is untouched by the arrival quiesce. It only survives
 * arrival when the trip is still ON a transit leg — advanceToLeg stops it on
 * the way to a walk or bike leg, which is why the 2026-09-01 rides, both ending
 * on an access leg, show no vehicle traffic after their arrival cards. The
 * 2026-08-31 18:52 mount is the case that does: it resumed a finished trip
 * whose leg 0 was the bus, armed the poll from startGoModeTracking, and logged
 * 392 REALTIME_VEHICLE_POSITIONS_RESPONSE over 104 minutes — one per 16 s, the
 * interval exactly — from a phone parked 41 m from its destination.
 */
function stopVehiclePolling() {
  if (session.vehiclePositionIntervalId) {
    clearInterval(session.vehiclePositionIntervalId)
    session.vehiclePositionIntervalId = null
  }
}

/**
 * Map a GTFS route_type to an OTP leg mode string, for synthesizing the bus leg
 * when the route's `mode` field is unavailable.
 */
function gtfsTypeToMode(type: number | undefined): string {
  switch (type) {
    case 0:
      return 'TRAM'
    case 1:
      return 'SUBWAY'
    case 2:
      return 'RAIL'
    case 4:
      return 'FERRY'
    case 3:
    default:
      return 'BUS'
  }
}

/**
 * Drop a kept riding fact that is no longer about now (54.1, 15.3), together
 * with the confirmed vehicle match it would otherwise re-assert. Returns true
 * when it dropped one. See ridingFactIsCurrent for the rules and the
 * 2026-10-15 ride they come from.
 */
function dropStaleRidingFact(dispatch: any, getState: any): boolean {
  const state = getState()
  const riding: RidingState | null = state.otp?.goMode?.riding ?? null
  if (!riding) return false
  const transitIndex = state.otp?.transitIndex
  const reason = ridingFactStaleReason({
    nowMs: Date.now(),
    riding,
    trip: riding.tripId ? transitIndex?.trips?.[riding.tripId] ?? null : null,
    vehicles: transitIndex?.routes?.[riding.routeId ?? '']?.vehicles ?? null
  })
  if (!reason) return false
  // eslint-disable-next-line no-console
  console.log(
    `[go-mode] dropped kept riding fact ${riding.vehicleId ?? '-'} / ` +
      `${riding.tripId ?? '-'}: ${reason}`
  )
  dispatch(clearRiding())
  const match: any = state.otp?.goMode?.vehicleMatch?.match
  if (
    match?.confidence === 'confirmed' &&
    ((riding.vehicleId != null && match.vehicleId === riding.vehicleId) ||
      (riding.tripId != null && match.tripId === riding.tripId))
  ) {
    dispatch(clearVehicleMatch())
  }
  return true
}

/**
 * "I'm already on the bus" — entry point. Captures the rider's trip origin,
 * navigates to the Go Mode screen, starts GPS, and kicks off discovery of the
 * live vehicle they are aboard. A destination must already be set on the query.
 */
export function beginOnboardFlow() {
  return function (dispatch: any, getState: any) {
    // A remembered train is only re-adopted while it is current (54.1, 15.3):
    // on 2026-10-15 this branch silently re-adopted a 3-hour-old northbound
    // Blue Line fact for a rider going south, and the get-off list offered
    // stations behind them. Dropped first, so nothing below — the kept route,
    // the silent re-adopt, the confirmed-match branch — can read it.
    dropStaleRidingFact(dispatch, getState)
    const before = getState()
    const originalFrom = before.otp.currentQuery?.from || null
    // Read the rider's plan BEFORE dispatching: BEGIN_ONBOARD_FLOW nulls
    // goMode.activeItinerary, and the route they chose for the leg after this
    // bus is the one the alight optimizer must not quietly replace. Pre-trip
    // there is no Go Mode itinerary yet, so fall back to the planner's active
    // one; boardedRouteId skips the leading leg for the bus they're aboard.
    const planned =
      before.otp.goMode?.activeItinerary ?? getActiveItinerary(before)
    const keepRouteId = onwardTransitRouteId(planned, {
      afterLegIndex: before.otp.goMode?.riding?.legIndex ?? -1,
      boardedRouteId: before.otp.goMode?.riding?.routeId ?? null
    })
    // The onboard flow is a ride in progress even though no trip is running:
    // BEGIN_ONBOARD_FLOW sets `isActive` without ever passing through
    // startGoModeTracking, so until this call nothing armed the native hold
    // during one (measured 2026-09-13: no `bundle_hold` across three flows
    // between 11:38:18 and 11:39:31). It also cancels the quiet timer that the
    // Stop the rider tapped a moment ago started.
    noteGoModeActivity({ onHoldChange: recordSessionEvent })
    // The stops the rider added to this search, with their stays (63.1): the
    // bus ride is part of a trip through them, and the candidates and the
    // trip it starts go through them too. A live multi-stop trip's stops it
    // has already reached are done, not passed — never asked about.
    const priorMultiStop = before.otp.goMode?.isActive
      ? before.otp.goMode?.multiStop ?? null
      : null
    const stops = onboardStopsFromQuery(
      before.otp.currentQuery,
      priorMultiStop
        ? priorMultiStop.stopNames.slice(0, priorMultiStop.index)
        : []
    )
    // "I'm already on the bus" starts a trip: an armed one is off (65.2 B4).
    const armed = before.otp.goMode?.arm ?? null
    if (armed) {
      dispatch({
        payload: { id: armed.id, why: 'onboard' },
        type: CLEAR_AUTO_ARM
      })
      saveArm(null)
    }
    dispatch(beginOnboardFlowAction({ keepRouteId, originalFrom, stops }))
    dispatch(setMobileScreen(MobileScreens.GO_MODE))
    dispatch(updateTrackingInterval({ interval: 5000 }))
    dispatch(startPositionTracking())

    // The rider's vehicle may already be known from a prior confirmation or
    // route match this ride (sticky riding state). Re-confirm it silently
    // instead of re-running discovery and re-asking which bus they're on.
    const riding: RidingState | null = getState().otp.goMode?.riding ?? null
    if (riding?.tripId) {
      // The label is what the onboard screen NAMES the assumed vehicle with
      // (15.3), so reach past the leg's own field for it: on 2026-09-13 the
      // Green Line's `routeShortName` was null and this fell straight through
      // to the headsign, so the only thing the rider could have been shown was
      // "Mpls-Target Field". The route index has the rider-facing name
      // whenever the route's vehicles have been polled this ride.
      const ridingRoute =
        getState().otp?.transitIndex?.routes?.[riding.routeId ?? ''] ?? null
      const label =
        riding.routeShortName ||
        ridingRoute?.shortName ||
        ridingRoute?.longName ||
        riding.headsign ||
        riding.routeId
      const vehicleId = riding.vehicleId || `route:${riding.routeId}`
      dispatch({
        payload: {
          confidence: 'confirmed' as const,
          distanceMeters: null,
          label: label || vehicleId,
          lastSeen: getCurrentTime().getTime(),
          routeId: riding.routeId,
          tripId: riding.tripId,
          vehicleId
        },
        type: CONFIRM_VEHICLE
      })
      dispatch(
        setOnboardVehicle({
          label,
          nextStopId: null,
          routeId: riding.routeId,
          tripId: riding.tripId,
          vehicleId
        })
      )
      // A real vehicle (not a route-only guess) on the plan's own train goes
      // straight to guidance for the plan's stop (54.1, rider's Q4 = A).
      dispatch(
        loadOnboardScheduleAndOptimize(riding.tripId, {
          planned: ridingFactIsEvidenced(riding) ? planned : null
        })
      )
      return
    }
    if (riding?.routeId) {
      // Route known but not the specific trip — resolve it without prompting.
      dispatch(confirmOnboardRoute(riding.routeId))
      return
    }

    // No riding fact, but the vehicle-match pipeline may already have a
    // confirmed vehicle (it survives BEGIN_ONBOARD_FLOW when confirmed).
    // Never re-ask the rider what the app has already verified.
    const now = getState()
    const match: any = now.otp.goMode?.vehicleMatch?.match
    // ...unless they have since GOT OFF that trip. 8/9 19:29:13: riding had
    // been cleared at the 19:27:43 alight, so this branch adopted a 4.5-minute
    // -old confirmed match for the trip the rider had just left — silently,
    // with its stale nextStopId — and built a bus leg back to a stop behind
    // them. An alight ends the assertion; from here the rider has to say, and
    // discoverNearbyVehicles below asks with the routes named.
    if (
      match?.confidence === 'confirmed' &&
      matchProvesAboard(match, now.otp.goMode?.alightedFrom ?? null)
    ) {
      // The anchor for the whole optimize comes off this field, so take it
      // only from a bus the feed can still see — the same guard replanFromAboard
      // applies at its own nextStopId. Null degrades to the GPS-nearest stop.
      const feedRecord = findVehicleById(
        now.otp?.transitIndex?.routes?.[match.routeId ?? '']?.vehicles,
        match.vehicleId,
        Date.now()
      )
      dispatch(
        setOnboardVehicle({
          label: match.label ?? match.vehicleId,
          nextStopId: isVehicleRecordFresh(feedRecord)
            ? match.nextStopId ?? null
            : null,
          routeId: match.routeId ?? null,
          tripId: match.tripId,
          vehicleId: match.vehicleId
        })
      )
      dispatch(loadOnboardScheduleAndOptimize(match.tripId, { planned }))
      return
    }

    dispatch(discoverNearbyVehicles())
  }
}

/**
 * Did this OTP read FAIL, as opposed to answering "nothing"?
 *
 * `createQueryAction` never rejects: on a timeout or a 5xx it dispatches the
 * caller's error action and RESOLVES with it (api.js, "Downstream this is an
 * ordinary failed request"), so an `await` on the poll looks identical whether
 * the feed said "no vehicles" or the server never answered. That is exactly
 * how the picker came to present a failed search as an empty list (17.5, and
 * the 2026-08-31 sighting alight-optimizer.ts:618 documents: "no state
 * anywhere said the search had failed").
 *
 * A throttled call resolves `undefined` (handleThrottlingUrl suppressed it) —
 * not a failure: the store already holds a fresh answer for that URL.
 */
function queryActionFailed(result: any): boolean {
  if (!result || typeof result !== 'object') return false
  return result.error === true || /_ERROR$/.test(String(result.type ?? ''))
}

/**
 * Discover the live transit vehicles near the rider so they can pick the one
 * they are on. Scans every route serving a nearby stop for vehicle positions,
 * then surfaces those within 200m via the boarding prompt. Retries while the
 * initial GPS fix is still being acquired; falls back to manual selection.
 */
export function discoverNearbyVehicles(attempt = 0) {
  return async function (dispatch: any, getState: any) {
    const goMode = getState().otp?.goMode
    if (!goMode?.isActive || goMode.onboard?.status === 'idle') return

    // This run owns the verdict: a retry that succeeds must clear the last
    // one's failure, or the sheet keeps apologising for a search that worked.
    dispatch(setBoardingSearchFailed(false))

    const pos = goMode.tracking?.lastPosition
    if (!pos) {
      if (attempt < 10) {
        setTimeout(() => dispatch(discoverNearbyVehicles(attempt + 1)), 1000)
      } else {
        // No GPS fix — let the rider pick their route manually.
        dispatch(setOnboardStatus('awaiting-selection'))
        dispatch(showBoardingPromptAction())
      }
      return
    }

    await dispatch(discoverVehiclesOnNearbyRoutes(pos))
    dispatch(setOnboardStatus('awaiting-selection'))
    dispatch(showBoardingPromptAction())
  }
}

/**
 * Live vehicles near the rider from EVERY route around them, not only the
 * plan's: the onboard flow's discovery (step 1-3 below), shared since 51.1 with
 * "On a different bus?" on the waiting and access cards, which has to find a
 * bus the itinerary does not hold. On 2026-10-13 the app polled only route
 * 1:539 for ten minutes while the rider sat on a 546.
 *
 * Writes `transitIndex.nearbyRoutes` (the sheet's route badges),
 * `vehicleMatch.nearbyVehicles` and the search-failed flag; changes no flow
 * status, so each caller decides what the sheet is for.
 */
export function discoverVehiclesOnNearbyRoutes(pos: GeolocationPosition) {
  return async function (dispatch: any, getState: any) {
    const lat = pos.coords.latitude
    const lon = pos.coords.longitude

    // 1. Candidate routes from the rider's POSITION — what they are ON, not
    // what stops are near: live vehicles around them first (the nearest bus
    // IS the answer), route shapes under them second (see the transitnav
    // sidecar's /api/onboard endpoints). Stop-radius discovery survives only
    // as the last-resort fallback when the sidecar is unreachable — it found
    // nothing three times mid-I-35W on the 2026-07-12 ride.
    let routes: Array<{
      color?: string | null
      id: string
      longName?: string | null
      shortName?: string | null
      textColor?: string | null
    }> = []
    const context = await fetchOnboardContext(
      lat,
      lon,
      speedAdjustedRadius(PICKER_RADIUS_METERS, pos.coords.speed)
    )
    const candidates = context?.routes
    // vehicleId -> {direction, headsign}; empty when the sidecar is unreachable
    // and the stop-radius fallback runs, in which case the picker simply shows
    // no direction rather than guessing one.
    const vehicleDetails: Record<string, any> = context?.vehicleDetails || {}
    if (candidates?.length) {
      routes = candidates
      // Same shape findRoutesNearby stores — keeps the boarding prompt's
      // manual route picker working off transitIndex.nearbyRoutes.
      dispatch({
        payload: { routes: candidates },
        type: 'NEARBY_ROUTES_RESPONSE'
      })
    } else {
      // Fallback: routes serving nearby stops, widened with rider speed and
      // retried once at a much larger radius before the manual prompt.
      const stopsRadius = speedAdjustedRadius(400, pos.coords.speed)
      await dispatch(findRoutesNearby({ lat, lon, radius: stopsRadius }))
      routes = getState().otp?.transitIndex?.nearbyRoutes || []
      if (!routes.length) {
        await dispatch(
          findRoutesNearby({
            lat,
            lon,
            radius: Math.max(1500, stopsRadius * 3)
          })
        )
        routes = getState().otp?.transitIndex?.nearbyRoutes || []
      }
    }

    // 2. Live vehicles for each nearby route.
    const polls = await Promise.all(
      routes.map((r: { id: string }) =>
        dispatch(getVehiclePositionsForRoute(r.id))
      )
    )
    // 17.5. Whether the feed ANSWERED is a separate fact from what it said,
    // and the sheet has to be able to tell the rider which one it is. On
    // 2026-09-15 five REALTIME_VEHICLE_POSITIONS_ERRORs landed between
    // 15:46:41 and 15:46:56, every one "Request timed out after 20000 ms".
    //
    // Only a failed READ counts. No routes at all is an honest answer ("No
    // buses detected nearby") and must not be dressed up as an outage.
    dispatch(setBoardingSearchFailed(polls.some(queryActionFailed)))

    // 3. Vehicles within range of the rider, across all those routes. The radius
    // is generous (750m): the rider is on a moving bus and GTFS-RT positions lag
    // and are sparse, so a tight radius silently matched nothing. When still none
    // are detected, the prompt offers manual route selection (confirmOnboardRoute).
    const routesIndex = getState().otp?.transitIndex?.routes || {}
    // Carry each route's rider-facing identity onto its vehicles while we still
    // know which route they came from — the feed records themselves have no
    // route name or color, and matching them back up afterwards would have to
    // guess at feed-prefixed vs bare ids.
    const allVehicles = routes.flatMap((r) =>
      (routesIndex[r.id]?.vehicles || []).map((v: Record<string, unknown>) => ({
        ...v,
        routeColor: r.color ?? null,
        routeName: r.shortName || r.longName || null,
        routeTextColor: r.textColor ?? null
      }))
    )
    const nearby = findNearbyVehicles(
      lat,
      lon,
      allVehicles,
      PICKER_RADIUS_METERS,
      { nowMs: getCurrentTime().getTime(), userSpeedMps: pos.coords.speed }
    ).map((v) => ({ ...v, ...(vehicleDetails[v.vehicleId] || {}) }))

    dispatch({ payload: nearby, type: UPDATE_NEARBY_VEHICLES })
    return nearby
  }
}

/**
 * Reset the onboard flow back to vehicle discovery (e.g. the rider picked the
 * wrong bus, or no good alight stop was found).
 *
 * `denied: false` re-opens the picker WITHOUT throwing the confirmed vehicle
 * match away — for a re-search the rider asked for after the search failed
 * (17.4), where the match is still the best evidence there is and is what the
 * sheet's fallback row names. The default drops it, because the caller has
 * just been told the vehicle is wrong.
 */
export function rediscoverOnboardVehicles(options: { denied?: boolean } = {}) {
  return function (dispatch: any) {
    dispatch(setOnboardStatus('discovering'))
    if (options.denied !== false) {
      dispatch(clearVehicleMatch())
      // And the vehicle THIS flow adopted, which is the one the rider has
      // just rejected. It used to survive a rediscover, harmlessly while
      // nothing read it after the fact — but the picker's fallback row does
      // (17.5), and offering a rider the bus they have just said they are not
      // on would undo 15.3 from the other side.
      dispatch(setOnboardVehicle(null))
    }
    dispatch(discoverNearbyVehicles())
  }
}

/**
 * "Not this one" / "Change bus" on the onboard screen (15.3).
 *
 * The onboard flow can adopt a vehicle WITHOUT asking: `riding` survives
 * STOP_GO_MODE by design (reducers/go-mode.ts, 7/12), so the next "I'm on the
 * bus" re-confirms the remembered trip silently. That is the right default —
 * never re-ask what the app already knows — but it leaves the rider no way to
 * say it is wrong. This is that way: the assumption is dropped through the
 * same deny path as the trip sheet's chip (BOARDING_DENY — riding and the
 * vehicle match both go, and the evidence-free board gate is held off so the
 * next tick cannot simply re-declare it), then the picker reopens.
 *
 * rediscoverOnboardVehicles alone was not enough: it clears the match but not
 * the riding fact, so the very next beginOnboardFlow would adopt the rejected
 * vehicle again.
 */
export function denyOnboardVehicle() {
  return function (dispatch: any, getState: any) {
    // 17.4. Except after a FAILED search, where the same button means
    // something else entirely.
    //
    // 2026-09-15, ride A. The rider tapped their own reroute at 15:46:02
    // (`START_REROUTE {autoApply: false, reason: "rider-reroute"}`) on Orange
    // Line trip 1:1346665, vehicle 1:8140 — a confirmed match 16 m away, on
    // route, riding set. Production OTP was timing out (17.8), so all five
    // candidate plans failed and `optimizeAlightFromTrip` settled
    // `setOnboardResult(null)` at 15:46:14, which the reducer turns into
    // `status: 'error'`. That put up AlightRecommendation's error card —
    // "Couldn't work out your bus. Try again?" — whose "Choose bus" is wired
    // to this thunk. Eight seconds later the rider tapped it, and the deny
    // path ran on a bus they had never contradicted: CLEAR_RIDING 15:46:22.706,
    // CLEAR_VEHICLE_MATCH .707, DISMISS_BOARDING_PROMPT .708,
    // SET_ONBOARD_STATUS "discovering" .709. Twenty seconds after that they
    // typed "Why'd you lose my bus??".
    //
    // A failed search is not evidence about which bus the rider is on. Re-open
    // the picker — but keep the riding fact, keep the confirmed match, and set
    // no denial hold, because the rider said nothing to deny. If they do pick
    // a different vehicle, confirmVehicleSelection overwrites riding with it;
    // if they pick the same one, nothing was ever lost.
    //
    // Every other status still denies, which is the whole point of the button
    // there: 'fetching-schedule'/'optimizing' is 15.3's "Not this one" beside
    // the assumed-vehicle badge, and 'ready' is "Change bus" under the
    // options. The trip sheet's own chip calls denyBoardingByRider directly
    // (6.10c), so it is untouched either way.
    if (getState().otp?.goMode?.onboard?.status === 'error') {
      dispatch(rediscoverOnboardVehicles({ denied: false }))
      return
    }
    dispatch(denyBoardingByRider())
    dispatch(rediscoverOnboardVehicles())
  }
}

/**
 * Fetch the confirmed vehicle's trip schedule, then optimize the alight stop.
 */
/**
 * How long the onboard flow will wait for something that says where on the run
 * the rider is — a position fix, or a nextStopId on the vehicle — before it
 * plans. Most of it is spent inside the findTrip round trip that has to happen
 * anyway; the observed gap needing covering was 689 ms.
 */
export const ONBOARD_ANCHOR_WAIT_MS = 3000
const ONBOARD_ANCHOR_POLL_MS = 100

/** Is there anything to anchor the candidate stops to yet? */
function hasOnboardAnchorEvidence(getState: any): boolean {
  const goMode = getState().otp?.goMode
  return !!(
    goMode?.tracking?.lastPosition || goMode?.onboard?.vehicle?.nextStopId
  )
}

/**
 * Load the boarded trip's schedule, then plan the onward options from it.
 *
 * The wait is the whole point of the middle step. `STOP_GO_MODE` resets Go
 * Mode to defaultState and keeps only the physical facts (riding, the
 * confirmed match, the alight) — a GPS sample is not one of those, so
 * `tracking.lastPosition` is gone; and `beginOnboardFlow` re-adopts a
 * remembered vehicle with `nextStopId: null` deliberately, because a stale
 * next stop is how 8/9 built a bus leg to a stop behind the rider. Tap Stop
 * and then "I'm on the bus" and for a fraction of a second the optimizer has
 * neither. On 2026-09-13 it had neither for 689 ms — `BEGIN_ONBOARD_FLOW`
 * 11:38:38.013, candidates built 11:38:38.346, first `UPDATE_POSITION`
 * 11:38:39.035 — and offered a rider at Lexington Pkwy the first six stops of
 * the Green Line starting at Union Depot, 4.7 km behind them.
 *
 * Waiting here rather than carrying the last fix across the Stop: the reset is
 * an explicit allowlist of facts that outlive leaving the screen, every
 * stale-anchor bug in this file's history came from one of those living too
 * long, and `startPositionTracking()` has already been dispatched by
 * `beginOnboardFlow`, so the fix is seconds away by construction. If it never
 * arrives, `getDownstreamStops` returns nothing and the rider sees that we do
 * not know — which is recoverable, unlike a confident list from the wrong end
 * of the line.
 */
export function loadOnboardScheduleAndOptimize(
  tripId: string,
  options: {
    /**
     * The rider's plan, when the vehicle was CONFIRMED rather than picked just
     * now: if it is the plan's own train (or line), the trip goes straight to
     * guidance for the plan's stop instead of the get-off list (54.1).
     */
    planned?: Itinerary | null
  } = {}
) {
  return async function (dispatch: any, getState: any) {
    // 75.9: this flow is the bus its caller has just adopted — every caller
    // dispatches setOnboardVehicle immediately before this — and it is over
    // once that object is no longer the onboard vehicle: "Not this one" drops
    // it, another pick replaces it, Back (STOP_GO_MODE) and CLEAR_ONBOARD
    // reset onboard to defaults. Each await below is a window for one of
    // those, and what follows it must not write into the flow that replaced
    // it, nor leave a status on a stopped Go Mode for the next Start Trip to
    // open on.
    const flowVehicle = getState().otp?.goMode?.onboard?.vehicle ?? null
    const flowIsOpen = () =>
      getState().otp?.goMode?.onboard?.vehicle === flowVehicle
    await dispatch(findTrip({ tripId }))
    if (!flowIsOpen()) return
    const trip = getState().otp?.transitIndex?.trips?.[tripId]
    if (!trip || !(trip.stopTimes?.length > 0)) {
      dispatch(setOnboardStatus('error'))
      return
    }
    dispatch(setOnboardTrip(trip))
    const waitMs =
      getState().otp?.config?.itinerary?.onboardAnchorWaitMs ??
      ONBOARD_ANCHOR_WAIT_MS
    const deadline = Date.now() + waitMs
    while (
      !hasOnboardAnchorEvidence(getState) &&
      Date.now() < deadline &&
      flowIsOpen()
    ) {
      await new Promise((resolve) =>
        setTimeout(resolve, ONBOARD_ANCHOR_POLL_MS)
      )
    }
    if (!flowIsOpen()) return
    // An added stop the bus has already left behind is the rider's call
    // (63.1): ask before any candidate is planned — the answer decides what
    // the candidates are asked. answerOnboardStopChoice resumes from here.
    if (dispatch(askAboutPassedStops('list', options.planned ?? null))) return
    continueOnboardFlow(dispatch, options.planned ?? null)
  }
}

/** The onboard flow after the added-stop question (if any): the plan's own
 * stop when the plan rides this train, else the get-off list. */
function continueOnboardFlow(dispatch: any, planned: Itinerary | null) {
  if (planned && dispatch(goStraightToPlannedStop(planned))) return
  dispatch(planFromOnboardBus())
}

/**
 * The rider's plan, held while the added-stop card is up from the flow
 * (63.1), so the answer can resume with it. Module scoped rather than in the
 * store so the card's action stays a handful of scalars on the debug stream;
 * keyed by the onboard trip it was asked about.
 */
let stopChoicePlanned: { planned: Itinerary | null; trip: any } | null = null

/**
 * Put up the added-stop card when any of the rider's undecided stops is
 * behind the bus (63.1, the rider 2026-10-20 Q2 = C: "Ask me each time").
 * Returns true when it did — the caller stops there, and
 * answerOnboardStopChoice carries on. A stop still ahead, a stop already
 * answered, and a flow that cannot place the rider (no fix, no next stop) all
 * return false: never ask what the app already knows, or cannot know.
 */
function askAboutPassedStops(
  stopChoiceFor: 'confirm' | 'list',
  planned: Itinerary | null = null
) {
  return function (dispatch: any, getState: any): boolean {
    const goMode = getState().otp?.goMode
    const onboard = goMode?.onboard
    if (!onboard?.stops?.length || !onboard.trip) return false
    const passed = passedOnboardStops({
      lastPosition: goMode.tracking?.lastPosition ?? null,
      nextStopId: onboard.vehicle?.nextStopId ?? null,
      nowMs: Date.now(),
      stops: onboard.stops,
      trip: onboard.trip
    })
    if (!passed.length) return false
    // eslint-disable-next-line no-console
    console.log(
      `[go-mode] onboard: bus has passed ${passed
        .map((s) => s.name || `${s.lat},${s.lon}`)
        .join(' + ')} — asking (${stopChoiceFor})`
    )
    if (stopChoiceFor === 'list') {
      stopChoicePlanned = { planned, trip: onboard.trip }
    }
    dispatch(setOnboardStopChoice({ passedStops: passed, stopChoiceFor }))
    return true
  }
}

/**
 * The rider's answer on the added-stop card (63.1). Keep: the stops stay in
 * this trip and are never asked about again. Skip: they leave this trip (the
 * search keeps them). Then the step the card interrupted carries on — the
 * flow's own next step, or the Confirm the rider had tapped.
 */
export function answerOnboardStopChoice(keep: boolean) {
  return function (dispatch: any, getState: any) {
    const onboard = getState().otp?.goMode?.onboard
    const passed: OnboardStop[] = onboard?.passedStops || []
    if (!passed.length) return
    const stopChoiceFor = onboard.stopChoiceFor
    dispatch(
      recordGoModeControlTap(keep ? 'onboard-stop-keep' : 'onboard-stop-skip', {
        stops: passed.length,
        where: stopChoiceFor ?? null
      })
    )
    dispatch({ payload: { keep }, type: ANSWER_ONBOARD_STOP_CHOICE })
    if (stopChoiceFor === 'confirm') {
      const option = getState().otp?.goMode?.onboard?.preview?.option
      if (option) {
        dispatch(confirmOnboardAlightStop(option, { stopsChanged: !keep }))
      }
      return
    }
    const held = stopChoicePlanned
    stopChoicePlanned = null
    let planned = held && held.trip === onboard.trip ? held.planned : null
    // A plan that still goes through a stop the rider has just skipped is not
    // their plan any more: the list, not straight to the plan's stop.
    if (planned && !keep) {
      const alight = plannedAlightOnTrip(
        planned,
        onboard.trip,
        getCurrentTime().getTime()
      )
      const rest = alight
        ? { ...planned, legs: (planned.legs || []).slice(alight.legIndex) }
        : planned
      if (itineraryVisitsStops(rest, passed)) planned = null
    }
    continueOnboardFlow(dispatch, planned)
  }
}

/**
 * Where the rider's plan gets off the train they are confirmed aboard, or null
 * when it does not (54.1). The plan's leg on the ridden TRIP wins; failing
 * that, its first leg on the same LINE whose alight stop the ridden trip still
 * reaches ahead of now — the rider's words are "the train in your plan", and
 * the next run of the planned line is that train to them. A stop the ridden
 * trip passed already (or never serves — the other direction) is no answer.
 */
export function plannedAlightOnTrip(
  planned: Itinerary | null | undefined,
  trip: any,
  nowMs: number
): {
  arrivalEpoch: number
  legIndex: number
  stopId: string
  stopName: string | null
} | null {
  const legs: any[] = planned?.legs || []
  const tripId = trip?.id ?? trip?.gtfsId ?? null
  const routeId = trip?.route?.id ?? trip?.route?.gtfsId ?? null
  const onTrip = (l: any) =>
    l?.transitLeg &&
    tripId != null &&
    (l.trip?.gtfsId === tripId || l.tripId === tripId)
  const onRoute = (l: any) =>
    l?.transitLeg && routeId != null && getLegRouteId(l) === routeId
  const order = [
    ...legs.map((l, i) => (onTrip(l) ? i : -1)),
    ...legs.map((l, i) => (!onTrip(l) && onRoute(l) ? i : -1))
  ].filter((i) => i >= 0)
  for (const legIndex of order) {
    const leg = legs[legIndex]
    const stopId = leg?.to?.stop?.gtfsId ?? leg?.to?.stopId ?? null
    if (!stopId) continue
    // The bus leg's shown arrival; read past the next-stop zero (57.1).
    const arrival = tripQueryAlightPoint(
      trip?.stopTimes || [],
      stopId,
      leg?.to?.name
    )
    if (!arrival || arrival.epoch <= nowMs) continue
    return {
      arrivalEpoch: arrival.epoch,
      legIndex,
      stopId,
      stopName: leg?.to?.name ?? null
    }
  }
  return null
}

/**
 * "I'm on the bus" on the plan's own train: straight to guidance for the
 * plan's stop, keeping the rest of the plan (54.1, the rider 2026-10-16: "If
 * it's the train in your plan: go straight to directions for your plan's stop,
 * with a 'Pick another stop' button. A different train: show the list.").
 *
 * The splice is the one replanFromAboard's automatic branch makes —
 * buildOnboardItinerary with the plan's alight stop and the plan's legs after
 * it — with the same "a stop still ahead" rule. Returns false (and changes
 * nothing) when the plan does not ride this train, so the caller shows the
 * list exactly as before.
 */
function goStraightToPlannedStop(planned: Itinerary) {
  return function (dispatch: any, getState: any): boolean {
    const goMode = getState().otp?.goMode
    const trip = goMode?.onboard?.trip
    const vehicle = goMode?.onboard?.vehicle
    if (!trip || !vehicle || goMode?.onboard?.status === 'idle') return false
    const alight = plannedAlightOnTrip(
      planned,
      trip,
      getCurrentTime().getTime()
    )
    if (!alight) return false
    // 77.1: the plan's stop by the clock is still ahead, but the rider is at
    // it or past it — the list, not a trip that ends where it starts.
    if (
      alightIsUnderOrBehindRider(
        trip,
        vehicle,
        alight,
        goMode.tracking?.lastPosition || null
      )
    ) {
      return false
    }
    const legs: any[] = planned.legs || []
    const spliced = buildOnboardItinerary(
      trip,
      vehicle,
      {
        busArrivalEpoch: alight.arrivalEpoch,
        itinerary: { ...planned, legs: legs.slice(alight.legIndex + 1) },
        stopId: alight.stopId,
        stopName: alight.stopName
      },
      goMode.tracking?.lastPosition || null
    )
    // eslint-disable-next-line no-console
    console.log(
      `[go-mode] onboard: plan's train ${vehicle.vehicleId ?? '-'} — ` +
        `straight to ${alight.stopName ?? alight.stopId}`
    )
    // Through the rider's added stops, one segment at a time (63.1): the
    // plan's legs after this train already go through any it reaches.
    const { begin, start } = onboardTripStart(getState, spliced)
    dispatch(clearOnboard())
    writeOnboardRidingFact(dispatch, getState, trip, vehicle, start)
    dispatch(begin)
    reconfirmBoardedVehicle(dispatch, vehicle)
    // After beginGoMode's START_GO_MODE, which clears the offer.
    const tripId = trip.id ?? trip.gtfsId ?? vehicle.tripId ?? null
    if (tripId) dispatch(setPlanStopOffer({ tripId }))
    if (!isReplayActive()) {
      dispatch(refreshLiveLegTimes())
    }
    return true
  }
}

/**
 * "Pick another stop": the escape from goStraightToPlannedStop — the existing
 * get-off list over the live trip (replanFromAboard's explicit path; the trip
 * keeps running underneath, and Back returns to it).
 */
export function pickAnotherAlightStop() {
  return function (dispatch: any) {
    dispatch(recordGoModeControlTap('pick-another-stop'))
    dispatch(
      replanFromAboard({ autoApply: false, reason: 'pick-another-stop' })
    )
  }
}

/**
 * How many onboard options the rider-facing picker may hold before
 * groupAlightOptionsByRoute folds them into rows. Twenty, not five: five is a
 * row count borrowed from the results list, and the results list stacks
 * everything past its rows behind each row's drill-down rather than throwing it
 * away (17.2). Overridable as `itinerary.onboardOptionPool`.
 */
const ONBOARD_OPTION_POOL = 20

/**
 * The routing preferences one onboard candidate plan is fetched with.
 *
 * The rider's own, whenever they have any — and when they have none, NOTHING
 * from the rider-facing picker, which is the whole of backlog 17.2's fetch
 * half. Until 2026-09-17 this substituted the `stay-seated` profile
 * (transferPenalty 600 + waitReluctance 4, util/routing-profiles.ts:194) on
 * every onboard path, and that is a thing a plain "search from here" never
 * sends: priced inside OTP's own search it does not re-order the answer, it
 * changes which itineraries come back at all, so the alternatives the rider
 * asked to see (15:48:32, 15:58:21) were never fetched. Every other Go Mode
 * background plan already reads currentQuery.routingPreferences with no profile
 * substitution — the aboard access re-plan, the reroute snapshot, both
 * round-trip plans — and the picker now matches them.
 *
 * Where the stay-seated INTENT lives instead, all of it ranking, none of it
 * fetch: compareAlightOptions breaks a tie (TIE_MS, 3 min) on the rider's own
 * route and then on fewer transfers; foldSameRouteRelay folds the same route on
 * a later trip into staying aboard rather than offering it as a transfer
 * (15.4); keepRouteId holds the chosen route a slot the cap cannot cut. And the
 * `preferred` route bias stays at the fetch on both paths — routingQuery sends
 * that same 900 whenever goMode.riding holds a route, so it is parity, and it
 * is the half of the 2026-07-13 MVTA-460 protection that is about ROUTES.
 *
 * `riderFacing: false` — the automatic aboard re-plan, which applies its result
 * without the rider ever seeing the list — keeps the old fetch bias exactly as
 * it was. That is the path the 07-13 note was written about ("hijack the
 * RECOMMENDATION"), and it is guarded harder still by keepRouteId: automatic
 * means same route, full stop.
 */
export function onboardCandidateRoutingPreferences(
  state: any,
  { prefsOverride, riderFacing }: { prefsOverride?: any; riderFacing: boolean }
): any {
  const staySeated = riderFacing
    ? undefined
    : getRoutingProfile('stay-seated')?.prefs
  return withObservedBikeSpeed(
    // The onward plans from each candidate alight stop are mostly bike egress,
    // so they get the observed pace too. It is null unless the rider was
    // cycling within rider-speed.ts's window, so a long bus ride simply falls
    // back to the profile / engine default.
    prefsOverride ?? state.otp?.currentQuery?.routingPreferences ?? staySeated,
    observedBikeSpeedMps()
  )
}

/**
 * The previous onboard optimize's per-stop answers, so the next one can fill a
 * hole instead of leaving one (17.3).
 *
 * Module scoped on purpose, NOT on the trip session: on 2026-09-15 run 1 was
 * the pre-trip onboard flow (15:54:19) and run 2 was re-entered from inside the
 * live trip three minutes later (15:57:15), with a START_GO_MODE in between —
 * a session-scoped cache would be wiped at exactly the moment it is needed.
 * Identity (trip + vehicle + stop), an age limit and a bus-arrival drift limit
 * are what keep it honest; `results` is never read across a different bus.
 */
let lastCandidateResults: {
  /** Per stop, with the moment that plan was fetched — never re-stamped, so a
   * carried-forward answer cannot keep renewing its own freshness. */
  byStopId: Map<string, { atMs: number; result: AlightCandidateResult }>
  stopsKey: string
  tripId: string | null
  vehicleId: string | null
} | null = null

/** Older than this and the previous run is not evidence about this one. */
const CANDIDATE_CACHE_MAX_AGE_MS = 10 * 60 * 1000
/**
 * How far the bus's predicted arrival at a stop may have moved and the cached
 * plan from that stop still be the same plan. Five minutes: past that the
 * onward departures it was built around are a different set, and
 * isReachableItinerary would be left to notice.
 */
const CANDIDATE_CACHE_MAX_DRIFT_MS = 5 * 60 * 1000

type CandidateRunKey = {
  nowMs: number
  /** The added stops the plans went through (63.1) — onboardStopsKey. */
  stopsKey: string
  tripId: string | null
  vehicleId: string | null
}

/**
 * Replace each hole in this run's results with the previous run's answer for
 * the same stop, when that answer is still about the same bus and still ahead
 * of the rider.
 *
 * The 2026-09-15 shape it exists for: run 2 re-planned all five stops and three
 * came back empty from their own 12 s deadline, while run 1's answers for two
 * of those very stops — 16:25 and 16:28 arrivals — were sitting in memory,
 * discarded. A hole is not a neutral outcome: rankAlightOptions skips an
 * errored result, so a stop that failed silently drops out of the list and the
 * rider is shown a shorter answer with nothing saying it is shorter.
 */
function mergeCachedCandidateResults(
  results: AlightCandidateResult[],
  key: CandidateRunKey
): AlightCandidateResult[] {
  const cache = lastCandidateResults
  if (!cache) return results
  if (
    cache.tripId !== key.tripId ||
    cache.vehicleId !== key.vehicleId ||
    cache.stopsKey !== key.stopsKey
  ) {
    return results
  }
  // Holes in a partial answer only. A run where NOTHING answered is not a
  // partial answer, it is a failure, and the rider is owed the error card that
  // offers Choose bus / Cancel (the 2026-08-31 settle) rather than a list
  // rebuilt entirely out of minutes-old plans and indistinguishable from a
  // fresh one.
  if (!results.some((result) => result && !result.error)) return results
  return results.map((result) => {
    if (!result?.error) return result
    const entry = cache.byStopId.get(result.stopId)
    const cached = entry?.result
    if (!entry || !cached?.itineraries?.length) return result
    if (key.nowMs - entry.atMs > CANDIDATE_CACHE_MAX_AGE_MS) return result
    // The bus has to still be coming: a plan that leaves a stop the rider has
    // already passed is a plan for someone else.
    if (!(result.busArrivalEpoch > key.nowMs)) return result
    if (
      Math.abs(cached.busArrivalEpoch - result.busArrivalEpoch) >
      CANDIDATE_CACHE_MAX_DRIFT_MS
    ) {
      return result
    }
    // The itineraries are the cached ones; everything about the BUS is this
    // run's, including `realtime`. isReachableItinerary still judges each
    // itinerary against the fresh arrival, so a carried-forward plan the rider
    // can no longer catch is dropped by the ranker rather than offered.
    return {
      busArrivalEpoch: result.busArrivalEpoch,
      itineraries: cached.itineraries,
      realtime: result.realtime,
      stopId: result.stopId,
      stopName: result.stopName
    }
  })
}

/**
 * Keep this run's FRESH answers for the next run's holes, alongside the ones
 * already held for stops this run did not answer. Carried-forward results are
 * deliberately not re-remembered: a plan is remembered once, with the moment it
 * was actually fetched, so it ages out on schedule however many runs reuse it.
 */
function rememberCandidateResults(
  results: AlightCandidateResult[],
  key: CandidateRunKey
): void {
  const sameBus =
    lastCandidateResults &&
    lastCandidateResults.tripId === key.tripId &&
    lastCandidateResults.vehicleId === key.vehicleId &&
    lastCandidateResults.stopsKey === key.stopsKey
  const byStopId = new Map(sameBus ? lastCandidateResults!.byStopId : [])
  let added = 0
  results.forEach((result) => {
    if (result?.error || !result?.itineraries?.length) return
    byStopId.set(result.stopId, { atMs: key.nowMs, result })
    added += 1
  })
  if (!added) return
  // Drop what has aged out rather than letting the map grow over a long ride.
  byStopId.forEach((entry, stopId) => {
    if (key.nowMs - entry.atMs > CANDIDATE_CACHE_MAX_AGE_MS) {
      byStopId.delete(stopId)
    }
  })
  lastCandidateResults = {
    byStopId,
    stopsKey: key.stopsKey,
    tripId: key.tripId,
    vehicleId: key.vehicleId
  }
}

/**
 * Plan the onward trip from one candidate alight stop to the destination,
 * anchored to the bus's expected arrival at that stop. Issues an ISOLATED
 * background plan (see fetchOnboardCandidatePlan) — no shared currentQuery, no
 * URL change, no active-search churn — and resolves to an AlightCandidateResult.
 */
function fetchCandidatePlan(
  candidate: {
    busArrivalEpoch: number
    realtime: boolean
    stop: { id: string; lat: number; lon: number; name: string }
  },
  ctx: {
    homeTimezone: string
    /** The rider's added stops (63.1) — `via` visits through
     * planConstraintVariables, as on the planner's own search. */
    intermediatePlaces?: Array<{ lat: number; lon: number; name?: string }>
    modeSettings: any
    modes: any
    /** The rider's "no transfers" constraint, as planConstraintVariables takes
     * it. Undefined on the paths that have no rider behind them. */
    noTransfers?: boolean
    numItineraries: number
    preferred: any
    routingPreferences: any
    /** The minimum stay at each added stop, minutes (58.3). */
    stopStays?: number[]
    to: { lat: number; lon: number; name?: string }
    /** The rider's "must pass through" stop, same story as noTransfers. */
    viaStop?: any
  }
) {
  return async function (dispatch: any): Promise<AlightCandidateResult> {
    const { busArrivalEpoch, realtime, stop } = candidate
    const zoned = utcToZonedTime(busArrivalEpoch, ctx.homeTimezone)
    const combo = {
      arriveBy: false,
      date: format(zoned, coreUtils.time.OTP_API_DATE_FORMAT),
      from: { lat: stop.lat, lon: stop.lon, name: stop.name },
      modes: ctx.modes,
      modeSettings: ctx.modeSettings,
      // Both become real plan() arguments through planConstraintVariables in
      // fetchOnboardCandidatePlan; carried here so the question asked from the
      // bus honors the same hard constraints as the question asked from the
      // planner (17.2).
      noTransfers: ctx.noTransfers,
      numItineraries: ctx.numItineraries,
      preferred: ctx.preferred,
      routingPreferences: ctx.routingPreferences,
      time: format(zoned, coreUtils.time.OTP_API_TIME_FORMAT),
      to: { lat: ctx.to.lat, lon: ctx.to.lon, name: ctx.to.name },
      viaStop: ctx.viaStop,
      ...(ctx.intermediatePlaces?.length
        ? {
            intermediatePlaces: ctx.intermediatePlaces,
            stopStays: ctx.stopStays || []
          }
        : null)
    }
    const { error, itineraries, query, response, variables } = await dispatch(
      fetchOnboardCandidatePlan(combo, { candidateStopId: stop.id })
    )
    // Recording only. These five plans are what the optimizer actually ranks,
    // and until now nothing kept them: fetchOnboardCandidatePlan resolves
    // through a local promise rather than dispatching ROUTING_RESPONSE, so
    // build-fixture.js never saw one. That is why the 8/9 fixture carries the
    // onboard trip and the ranked result but cannot replay the step between
    // them — its proof had to be written as a unit test instead
    // (__tests__/util/go-mode/alight-backwards-0809.ts). Keyed by the stop the
    // plan departs from, which is what a replay has to match on: five
    // simultaneous plans differ only by origin.
    if (isTripRecordingEnabled()) {
      dispatch({
        payload: {
          request: {
            busArrivalEpoch,
            from: combo.from,
            query,
            stopId: stop.id,
            to: combo.to,
            variables
          },
          response,
          tMs: getCurrentTime().getTime()
        },
        type: ONBOARD_CANDIDATE_SNAPSHOT
      })
    }
    return {
      busArrivalEpoch,
      error,
      itineraries,
      realtime,
      stopId: stop.id,
      stopName: stop.name
    }
  }
}

/**
 * Plan the remaining journey from each candidate alight stop to the rider's
 * destination, anchored to each stop's expected bus arrival. All candidates are
 * fetched in parallel as isolated background plans, then the best is scored and
 * dispatched here (deterministic — no selector polling / completion race).
 */
export function planFromOnboardBus() {
  return async function (dispatch: any, getState: any) {
    const state = getState()
    const goMode = state.otp?.goMode
    const trip = goMode?.onboard?.trip
    const vehicle = goMode?.onboard?.vehicle
    const to = state.otp.currentQuery?.to

    if (!trip || !to || to.lat == null || to.lon == null) {
      dispatch(setOnboardResult(null))
      return
    }

    await dispatch(
      optimizeAlightFromTrip({
        // The rider's added stops still in this trip (63.1).
        stops: goMode?.onboard?.stops ?? null,
        to: { lat: to.lat, lon: to.lon, name: to.name },
        trip,
        updateOnboardState: true,
        vehicle
      })
    )
  }
}

/**
 * The shared "where do I get off THIS bus" optimizer: downstream stops →
 * bounded candidate set → parallel isolated onward plans (biased toward the
 * boarded route, with the rider's own routing preferences —
 * onboardCandidateRoutingPreferences) → ranked, display-decorated options.
 * Extracted from planFromOnboardBus so the pre-trip onboard flow and the
 * mid-ride aboard replan (replanFromAboard) can never drift apart.
 *
 * Dispatches the onboard-UI bookkeeping (START_ONBOARD_OPTIMIZE /
 * SET_ONBOARD_RESULT) only when `updateOnboardState` is set: the autoApply
 * mid-ride path must not touch onboard.status — a non-idle status now renders
 * the onboard UI over the live trip screen (GoModeScreen), which an automatic
 * update must never do. Resolves to the ranked options, or null when none.
 */
function optimizeAlightFromTrip(options: {
  /**
   * Stops to plan from on top of the sampled five, when the bus still serves
   * them (53.1). The even sample across a long run can step over the one stop
   * that makes a connection; a caller that knows where the plan alights can
   * name the stops around it.
   */
  alsoAskStopIds?: string[]
  /**
   * The route the rider already chose for the leg AFTER this bus. Never
   * filters; it wins ties and holds a slot so the cap cannot cut it. Defaults
   * to the id captured when the onboard flow opened.
   */
  keepRouteId?: string | null
  /**
   * How many options to rank. Defaults to ONBOARD_OPTION_POOL on the
   * rider-facing path (the rows are folded out of the pool by
   * groupAlightOptionsByRoute, 17.2) and to rankAlightOptions' own five
   * elsewhere.
   */
  limit?: number
  /**
   * 75.15: the itinerary whose modes an AUTOMATIC swap must keep. Set, the
   * onward plans drop every vehicle mode it does not use
   * (inheritItineraryModes); unset, they ask with the search's modes, as the
   * rider-facing list and the background check always have.
   */
  modesFrom?: Itinerary | null
  /**
   * Handed the run's raw per-stop answers and the downstream stops, before
   * ranking (cycle 25 B4): the aboard faster-route check judges the stops
   * with its own comparator (compareAlightOffer), which needs the answers as
   * they came, not the ranked and decorated options this resolves to. Called
   * once, with an empty list when there was no stop to ask.
   */
  onSettled?: (
    results: AlightCandidateResult[],
    downstream: DownstreamStop[],
    nowMs: number
  ) => void
  /**
   * Pace the plans instead of sending them all at once (56.1, 2026-10-19; see
   * paceCandidatePlans): the stop named by `paced.firstStopId` is asked alone
   * first and, if it fails, nothing else is asked; the rest go
   * ABOARD_CHECK_MAX_CONCURRENT at a time under ABOARD_CHECK_SETTLE_MS. For
   * the background aboard check only — the rider-facing chooser keeps its
   * one burst, since someone is waiting on it.
   */
  paced?: { firstStopId: string | null } | null
  /** Rider-supplied routing prefs; falls back to currentQuery — see
   * onboardCandidateRoutingPreferences. */
  prefsOverride?: any
  /**
   * Ask the rider-facing question (the list's routing preferences and option
   * pool) without the list's bookkeeping. Defaults to `updateOnboardState`;
   * the onboard Confirm's re-check (64.1) sets it alone, so the re-asked list
   * is the same question the rider's list answered and nothing on screen
   * flashes to "optimizing".
   */
  riderFacing?: boolean
  /**
   * The rider's added stops this trip goes through (63.1): every candidate
   * plan carries them as `via` visits, with their stays, and the candidate
   * stops are picked around the first of them — the next place the rider is
   * going — rather than the destination. Null or empty: none.
   */
  stops?: OnboardStop[] | null
  to: { lat: number; lon: number; name?: string }
  trip: any
  updateOnboardState?: boolean
  vehicle: any
}) {
  return async function (dispatch: any, getState: any): Promise<any[] | null> {
    const { limit, prefsOverride, to, trip, updateOnboardState, vehicle } =
      options
    const state = getState()
    const goMode = state.otp?.goMode
    const lastPosition = goMode?.tracking?.lastPosition

    const { homeTimezone } = state.otp.config
    const userPos = anchorFixOf(lastPosition)
    // Wall clock on purpose, NOT getCurrentTime(). During a GPS simulation the
    // sim clock starts at the itinerary's start and advances by SCHEDULE deltas
    // while playback scales wall time by up to 25x, so it runs ahead of real
    // time — while the candidate plans verify-boarded-earlier and
    // verify-onboard-options fetch come from the live OTP server at real now.
    // Feeding sim time to the reachability check below would reject those
    // legitimate plans and break both gates. The guard has to be right for the
    // live app, which is the only place it runs against a real feed.
    const nowMs = Date.now()

    const stops: OnboardStop[] = options.stops || []
    const nextPlace = stops[0] ?? to
    // 77.1: never offer the stop the rider is standing at — the trip built to
    // it ends where it starts (2026-12-09, 98th & Humboldt).
    const downstream = dropStopsUnderfoot(
      getDownstreamStops(
        trip,
        vehicle,
        userPos,
        { lat: nextPlace.lat, lon: nextPlace.lon },
        nowMs
      ),
      userPos
    )
    const sampled = selectCandidateStops(downstream, 5)
    const alsoAsk = new Set(options.alsoAskStopIds || [])
    const candidates = alsoAsk.size
      ? downstream.filter((d) => sampled.includes(d) || alsoAsk.has(d.stop.id))
      : sampled
    if (candidates.length === 0) {
      options.onSettled?.([], downstream, nowMs)
      if (updateOnboardState) dispatch(setOnboardResult(null))
      return null
    }

    // Kept by identity: START_ONBOARD_OPTIMIZE stores this exact array, so
    // `onboard.candidates === candidatePayload` later is a precise "this is
    // still MY optimize run" token — a second run (Change bus, rediscover)
    // replaces it and the late re-rank below stands down.
    const candidatePayload = candidates.map((c) => ({
      busArrivalEpoch: c.busArrivalEpoch,
      realtime: c.realtime,
      stopId: c.stop.id,
      stopName: c.stop.name
    }))
    if (updateOnboardState) {
      dispatch(startOnboardOptimize({ candidates: candidatePayload }))
    }

    const {
      modes,
      modeSettings,
      noTransfers,
      numItineraries: configuredNumItineraries,
      viaStop
    } = getBasePlanParts(state)
    // Backlog 17.2, rider 2026-09-15 15:58:21: "I'm already on the bus should
    // just do same flow for search from here. They are returning different
    // results. No reason for that." The rider-facing picker now asks the plain
    // search's question. getBasePlanParts hands back the CONFIG option count
    // (util/api.ts getDefaultNumItineraries), which is right for a plan nobody
    // asked for; routingQuery prefers the rider's own (apiV2.js:1743), and the
    // picker is a search the rider ran, so it does too.
    const numItineraries =
      state.otp.currentQuery?.numItineraries ?? configuredNumItineraries
    const walkOnlyMax = state.otp.config?.itinerary?.maxWalkDistance ?? 1200
    // The question being answered is "where do I get off THIS bus" — bias the
    // onward plans toward the boarded route so a parallel express can't hijack
    // the recommendation into "get off in two stops and switch buses".
    // Observed 2026-07-13: MVTA 460 outran the Orange Line on I-35W and became
    // the top option.
    //
    // NOT a divergence from "search from here": routingQuery sends this exact
    // bias, from the same 900, whenever goMode.riding holds a route
    // (apiV2.js:1752-1765). It is the half of the 07-13 protection that is a
    // statement about ROUTES, and it stays at the fetch on both paths.
    const boardedRouteId =
      vehicle?.routeId || goMode?.riding?.routeId || trip.route?.id || null
    const riderFacing = options.riderFacing ?? !!updateOnboardState
    const ctx = {
      homeTimezone,
      modes: options.modesFrom
        ? inheritItineraryModes(modes, options.modesFrom)
        : modes,
      modeSettings,
      // A constraint the rider SET outlives the search it was set in — the
      // reason getBasePlanParts carries these at all. The onboard ctx used to
      // drop both on the floor, so "no transfers" and a via stop applied to
      // the search from here and not to the search from the bus.
      noTransfers,
      numItineraries,
      preferred: boardedRouteId
        ? { otherThanPreferredRoutesPenalty: 900, routes: boardedRouteId }
        : undefined,
      // Parity with "search from here" (17.2) — see the helper.
      routingPreferences: onboardCandidateRoutingPreferences(state, {
        prefsOverride,
        riderFacing
      }),
      to: { lat: to.lat, lon: to.lon, name: to.name },
      viaStop,
      // The rider's added stops (63.1), the planner's own two fields.
      ...(stops.length ? onboardStopsVia(stops) : null)
    }
    // NOT brought into parity, deliberately: searchWindow. Every Go Mode
    // background plan gets GO_MODE_SEARCH_WINDOW_SECONDS (3600) where a
    // foreground search gets 7200 (apiV2.js:1452-1464) — an economy that is
    // shared by all of them, not an onboard bias, and the picker fires five
    // plans at once. On 2026-09-15 that shape was already timing out at the
    // 12 s per-request deadline three times out of five (17.8), which is what
    // left the holes 17.3 is about; doubling each plan's window is the one
    // parity item that makes that worse. Revisit with 17.8, not before.

    // Bounded, NOT Promise.all. Each candidate plan already carries its own
    // request deadline (actions/api), and this is the backstop over the set:
    // whatever has answered when the clock runs out is what gets ranked. On
    // 2026-08-31 three of five candidate plans never settled, `Promise.all`
    // never resolved, SET_ONBOARD_RESULT was never dispatched, and the onboard
    // panel sat on 'optimizing' for 9m11s until the rider gave up. Two of five
    // would have been a real answer; the rider got none.
    const settleMs =
      state.otp.config?.itinerary?.onboardSettleMs ??
      ONBOARD_CANDIDATE_SETTLE_MS
    // Candidates the app is still waiting on: in flight at the settle
    // deadline, or put back in flight by retryFailedCandidates. A candidate
    // that is over and not being re-asked is never in here — telling the rider
    // we are still checking it would be a lie — which is what `failed` in
    // counts() below is for.
    const stillInFlight = new Set<number>()
    // Declared ahead of foldInLateResult, which reads it. A straggler's
    // callback can only run after settleCandidatePlans has returned (it sets
    // its hand-off flag synchronously before returning), so by then this holds
    // the array the rider was actually shown.
    let results: AlightCandidateResult[] = []
    const keepRouteId =
      options.keepRouteId !== undefined
        ? options.keepRouteId
        : goMode?.onboard?.keepRouteId ?? null

    const substitute = (index: number) => ({
      busArrivalEpoch: candidates[index].busArrivalEpoch,
      // rankAlightOptions skips an errored result, which is exactly right:
      // a candidate stop whose onward plan never came back is not a stop the
      // rider can be told to get off at.
      error: true,
      itineraries: [],
      realtime: candidates[index].realtime,
      stopId: candidates[index].stop.id,
      stopName: candidates[index].stop.name
    })

    // How many options the rider-facing list may hold. rankAlightOptions
    // defaults to 5 — "the five the results list shows" — but the results list
    // does not show five ITINERARIES, it shows five ROWS and stacks the rest
    // behind each row's "N options" drill-down. On 2026-09-15 15:48:53 the main
    // search emitted ITINERARY_VARIANT_ROWS {rows: 4, variantCounts: [11,0,0,0]}
    // — eleven alternatives under one row — while the picker, fed exactly five
    // options, could stack nothing (groupAlightOptionsByRoute needs two members
    // of a route chain to make a drill-down) and the other 195 itineraries it
    // had already paid for were dropped. Rider 15:48:32: "Please show me all
    // alternatives when I'm 'searching from here' also. Same sub menu as main
    // search." So the rider-facing pool is the ROW cap times the options a row
    // can hold; the rows themselves are still produced by
    // groupAlightOptionsByRoute, which is what 16.6 shipped.
    const optionLimit =
      limit ??
      (riderFacing
        ? state.otp.config?.itinerary?.onboardOptionPool ?? ONBOARD_OPTION_POOL
        : undefined)

    const rankAndDecorate = (
      settledResults: AlightCandidateResult[],
      at: number
    ) => {
      const ranked = rankAlightOptions(settledResults, {
        // What the rider is physically aboard, so an onward plan that boards
        // the SAME route on a LATER trip is folded into staying aboard rather
        // than offered as a Green Line → Green Line transfer (backlog 15.4).
        // `downstream` is the evidence for that: it holds only the stops the
        // boarded trip still serves, so a genuine short-turn is left alone.
        boarded: { routeId: boardedRouteId, tripId: trip?.id ?? null },
        downstream,
        keepRouteId,
        limit: optionLimit,
        nowMs: at,
        tokenHopMaxMeters: tokenHopMeters(state),
        tokenHopToleranceMs: tokenHopToleranceMs(state),
        walkOnlyMax
      })
      return decorateAlightOptions(ranked, trip, vehicle, lastPosition)
    }

    /**
     * The three counts the panel is allowed to say, always derived together so
     * they cannot drift: answered (a candidate with a plan), still in flight
     * (a straggler that may yet land), and failed — settled with no plan and
     * nothing more coming.
     *
     * Backlog 17.3: `failed` had no home at all. On 2026-09-15 15:54:19
     * SET_ONBOARD_RESULT carried `answeredCandidates: 2, pendingCandidates: 0`
     * over five candidate stops, and the three missing ones were not the
     * settle deadline's business — each had already RESOLVED from its own 12 s
     * request deadline as `{error: true, itineraries: []}` (apiV2.js:1543-1563
     * resolves rather than rejects), so `stillInFlight` never saw them and
     * neither count moved. Two of five stops were presented as the answer and
     * nothing on screen said so.
     */
    const counts = (rs: AlightCandidateResult[]) => ({
      answeredCandidates: rs.filter((r) => r && !r.error).length,
      failedCandidates: rs.filter((r, i) => r?.error && !stillInFlight.has(i))
        .length,
      pendingCandidates: stillInFlight.size,
      totalCandidates: candidates.length
    })

    /**
     * Is the onboard panel still showing THIS run, in `status`? Both of this
     * run's writes to it ask first: the result when the plans settle
     * ('optimizing', 75.9) and every late straggler after that ('ready').
     */
    const onScreenIsThisRun = (status: 'optimizing' | 'ready') => {
      const now = getState()
      const onboard = now.otp?.goMode?.onboard
      return (
        // (1) the status this run left it in, and (2) not a fresh run:
        // candidates is the very array this run dispatched.
        onboard?.status === status &&
        onboard?.candidates === candidatePayload &&
        // (3) same bus, same trip — a re-confirm can swap either.
        onboard?.trip?.id === trip?.id &&
        (onboard?.vehicle?.vehicleId ?? null) ===
          (vehicle?.vehicleId ?? null) &&
        // (4) the rider is still looking at this list (tapping an option
        // clears onboard; Back stops Go Mode).
        !!now.otp?.goMode?.isActive
      )
    }

    /**
     * A candidate plan that landed after the deadline. Folding it in is only
     * safe while the answer it would replace is still the one on screen: a
     * re-dispatched SET_ONBOARD_RESULT sets onboard.status back to 'ready',
     * and a non-idle onboard status renders the onboard UI OVER the live trip
     * screen — so doing this after the rider has tapped an option would throw
     * them back into the chooser mid-ride. Hence the four guards below;
     * anything else and the straggler is discarded, which is what the code
     * did unconditionally before.
     */
    const foldInLateResult = (index: number, value: AlightCandidateResult) => {
      // A late ANSWER replaces what is there; a late FAILURE never does. The
      // entry it would overwrite can be a real answer — a plan carried forward
      // from the previous run (mergeCachedCandidateResults) — and replacing a
      // stop's answer with the news that re-asking about it failed is the
      // "worse result wins" shape 17.3 is about.
      if (!(value?.error && results[index] && !results[index].error)) {
        results[index] = value
      }
      stillInFlight.delete(index)
      // Still showing an answer, not idle/optimizing/error.
      if (!onScreenIsThisRun('ready')) return
      const improved = rankAndDecorate(results, Date.now())
      if (!improved.length) return
      dispatch(
        setOnboardResult({
          ...counts(results),
          options: improved,
          resultAtMs: Date.now()
        })
      )
    }

    /**
     * Ask the failures again, once. A candidate that resolved `error` is a hole
     * in the answer, not an answer — and on 2026-09-15 the holes were 12 s
     * timeouts against a server that was answering other requests in the same
     * minute (17.8: good responses at 15:48:34, 15:48:53, 15:49:09), so the
     * single cheapest thing that fills them is asking again.
     *
     * They go back into `stillInFlight` before the first dispatch, so the panel
     * says "still checking" rather than flashing "2 of 5" and then correcting
     * itself; foldInLateResult takes them out again whichever way the retry
     * lands, and re-derives every count from `results`, so a retry that fails
     * too ends up reported as failed rather than as pending forever.
     *
     * Rider-facing only: the automatic path has already returned its answer to
     * its caller by then and has no list to improve.
     */
    const retryFailedCandidates = (failed: number[]) => {
      if (!failed.length) return
      failed.forEach((index) => stillInFlight.add(index))
      failed.forEach((index) => {
        Promise.resolve(dispatch(fetchCandidatePlan(candidates[index], ctx)))
          .then((value: AlightCandidateResult) =>
            foldInLateResult(index, value || substitute(index))
          )
          .catch(() => foldInLateResult(index, substitute(index)))
      })
    }

    const askOne = (index: number): Promise<AlightCandidateResult> =>
      Promise.resolve(dispatch(fetchCandidatePlan(candidates[index], ctx)))
    const pacing = options.paced
      ? paceCandidatePlans<AlightCandidateResult>(candidates.length, askOne, {
          firstIndex: candidates.findIndex(
            (c) => c.stop.id === options.paced?.firstStopId
          ),
          isFailure: (r) => !r || !!r.error,
          maxConcurrent: ABOARD_CHECK_MAX_CONCURRENT,
          onSkip: substitute
        })
      : null
    results = await settleCandidatePlans<AlightCandidateResult>(
      pacing ? pacing.plans : candidates.map((_, i) => askOne(i)),
      pacing ? ABOARD_CHECK_SETTLE_MS : settleMs,
      (index, reason) => {
        if (reason === 'timeout') stillInFlight.add(index)
        return substitute(index)
      },
      updateOnboardState ? foldInLateResult : undefined
    )
    // Whatever is still queued past the backstop is not sent.
    pacing?.stop()

    // What this run actually failed to answer, decided before the carry-forward
    // below hides it: a stop whose hole was filled from the previous run is
    // still re-asked, because the rider is owed the current answer and not a
    // three-minute-old one.
    const failedIndexes = results
      .map((r, i) => (r?.error && !stillInFlight.has(i) ? i : -1))
      .filter((i) => i >= 0)

    const runKey = {
      nowMs,
      // A plan through the rider's stops answers a different question from
      // one without them (63.1): never carried across.
      stopsKey: onboardStopsKey(stops),
      tripId: trip?.id ?? null,
      vehicleId: vehicle?.vehicleId ?? null
    }
    // Remember this run's own answers first, then fill this run's holes from
    // what is held — in that order, so a carry-forward can never be written
    // back as if it had just been fetched.
    rememberCandidateResults(results, runKey)
    results = mergeCachedCandidateResults(results, runKey)
    options.onSettled?.(results, downstream, nowMs)

    // 75.9: the same check the late re-rank has always made. The plans take
    // up to ONBOARD_CANDIDATE_SETTLE_MS to settle, and in that time the rider
    // can tap "Not this one" (the picker reopens, status 'discovering') or
    // Back (STOP_GO_MODE resets onboard to idle). Written unconditionally,
    // this result put the denied bus's get-off list back over the picker, or
    // left 'ready' on a stopped Go Mode for the next Start Trip to open on.
    // A run nobody is looking at re-asks nothing either.
    const stillOnScreen =
      !!updateOnboardState && onScreenIsThisRun('optimizing')
    if (stillOnScreen) retryFailedCandidates(failedIndexes)

    const decorated = rankAndDecorate(results, nowMs)
    if (stillOnScreen) {
      dispatch(
        decorated.length
          ? setOnboardResult({
              ...counts(results),
              options: decorated,
              // How old the list is, for the Confirm (64.1). Wall clock, the
              // same clock as `nowMs` above and as the Confirm's own check.
              resultAtMs: Date.now()
            })
          : setOnboardResult(null)
      )
    }
    return decorated.length ? decorated : null
  }
}

/**
 * The rider's fix as the onboard anchor reads it (77.1): position and
 * accuracy, and a fix older than ONBOARD_CONFIRM_FIX_MAX_AGE_MS (by the tick's
 * clock) counts as unboundedly coarse — it still names the nearest stop, but
 * never overrules the feed or rules a stop out.
 */
function anchorFixOf(
  lastPosition: any
): { accuracy: number | null; lat: number; lon: number } | null {
  const c = lastPosition?.coords
  if (c?.latitude == null || c?.longitude == null) return null
  const ts = lastPosition?.timestamp
  const old =
    typeof ts === 'number' &&
    Number.isFinite(ts) &&
    getCurrentTime().getTime() - ts > ONBOARD_CONFIRM_FIX_MAX_AGE_MS
  return {
    accuracy: old ? Infinity : c.accuracy ?? null,
    lat: c.latitude,
    lon: c.longitude
  }
}

/**
 * Would the aboard leg to this option end at or behind the rider (77.1)?
 * aboardLegEndsAtRider on the rider's current fix.
 */
function alightIsUnderOrBehindRider(
  trip: any,
  vehicle: any,
  option: { stopId?: string | null; stopName?: string | null } | null,
  lastPosition: any
): boolean {
  if (!option) return false
  return aboardLegEndsAtRider(
    trip,
    vehicle?.nextStopId,
    option,
    anchorFixOf(lastPosition)
  )
}

/**
 * The rider's bus and the onward plan's first leg as ONE ride, when that leg is
 * the same bus staying on past the chosen stop but its listed departure from
 * there is already behind the clock (43.3). Null when it is anything else.
 *
 * The synthesized leg starts at now and legsAreOneRide wants its legs in start
 * order, so a bus a few seconds late for the stop read as two rides: the row
 * said "Off at I-35W & Lake St", and guidance — normalised again in beginGoMode
 * after repairLegTimeInversions had put the legs in order — rode to 66th St
 * (nightlies 2026-12-17, 2.9 s past; 12-23, 35.3 s past).
 *
 * The bus has not left a stop it is still approaching, so only that departure
 * moves. The onward leg's own later times stand, its arrival above all; ours
 * for the stop may be a mere schedule floor, so it is held to the first of
 * them. An onward leg already over by now is stale, not a ride to join.
 */
function joinRideAlreadyDue(busLeg: any, next: any): any | null {
  const now = Number(busLeg.startTime)
  const nextEnd = Number(next?.endTime)
  if (!(Number(next?.startTime) < now && nextEnd > now)) return null

  const nextPlaces: any[] = next.intermediatePlaces || []
  const firstAhead = Number(nextPlaces[0]?.arrivalTime ?? nextEnd)
  const junction = Math.max(now, Math.min(Number(busLeg.endTime), firstAhead))
  const clampPlaces = (places: any[], clamp: (t: number) => number) =>
    places.map((p) => ({
      ...p,
      ...(p.arrivalTime != null
        ? { arrivalTime: clamp(Number(p.arrivalTime)) }
        : {}),
      ...(p.departureTime != null
        ? { departureTime: clamp(Number(p.departureTime)) }
        : {})
    }))

  // The merge stays the judge of "same trip, same stop": handed the two in
  // order, it either makes one leg of them or leaves both alone.
  const merged = mergeAdjacentSameTripLegs([
    {
      ...busLeg,
      endTime: junction,
      intermediatePlaces: clampPlaces(busLeg.intermediatePlaces || [], (t) =>
        Math.min(t, junction)
      )
    },
    {
      ...next,
      ...(next.intermediatePlaces
        ? {
            intermediatePlaces: clampPlaces(nextPlaces, (t) =>
              Math.max(t, junction)
            )
          }
        : {}),
      startTime: junction
    }
  ])
  return merged.length === 1 ? merged[0] : null
}

/**
 * Build a Go Mode itinerary that keeps the rider on their current bus to the
 * chosen alight stop, then continues with the onward plan. The bus leg is
 * synthesized from the trip schedule (geometry sliced between boarding and
 * alight stops, intermediate stops, schedule-anchored times).
 */
export function buildOnboardItinerary(
  trip: any,
  vehicle: any,
  best: {
    /**
     * `busArrivalEpoch` is a clamp floor rather than an estimate — see
     * AlightOption.arrivalIsFloor (backlog 17.6). Optional: a caller that
     * cannot say leaves the epoch treated as the estimate it usually is.
     */
    arrivalIsFloor?: boolean
    busArrivalEpoch: number
    itinerary: Itinerary
    stopId: string
    /** Alight stop NAME, for the twin-feed id fallback — see
     * findStopTimeIndex. Optional: callers that never had one are unchanged. */
    stopName?: string | null
  },
  lastPosition: GeolocationPosition | null
): Itinerary {
  const stopTimes = trip.stopTimes || []
  const onward = best.itinerary

  // Boarding stop: the bus's next stop, else the stop nearest the rider. A
  // sharp fix already past the feed's next stop overrules it (77.1: on
  // 2026-12-09 a 52 s-old frame's James Circle, 228 m behind the rider).
  let boardIdx = onboardBoardIndex(
    trip,
    vehicle?.nextStopId,
    anchorFixOf(lastPosition)
  )

  // Same id-then-name resolution liveStopArrival used to produce
  // best.busArrivalEpoch. When the two disagreed — a twin-feed stop id that
  // only the name lookup resolves — this fell through to `boardIdx + 1` and
  // collapsed the whole ride to a single stop pair carrying a perfectly valid
  // arrival time, which is most of what made 8/2's leg split look plausible.
  let alightIdx = findStopTimeIndex(stopTimes, best.stopId, best.stopName)
  if (alightIdx < 0) {
    alightIdx = Math.min(boardIdx + 1, stopTimes.length - 1)
  }
  // Alighting at the bus's very next stop: the ride segment is the approach to
  // that stop, not a leg starting there — anchor the board stop one back so
  // the rider's chosen stop is honored instead of silently pushed one further.
  //
  // NOTE (2026-08-31): this roll-back is what produced the phantom leg 0 of
  // that ride — the rider stood AT I-35W & 98th St, their own alight stop, and
  // the splice handed back a 4.6 km leg from Knox Ave & American Blvd, ridden
  // four minutes earlier, "departing" now. It is left alone deliberately. The
  // roll-back is the right model for the premise it is given ("you are aboard
  // trip T and will alight at S"); the premise was the lie, and it is fixed
  // upstream. Nothing in the inputs separates that ride from the legitimate
  // mid-ride case: onboard-flow's pinned splice cases sit at the same
  // alightIdx === boardIdx with a 4.4 km roll-back of their own, with the same
  // provenance (no live vehicle, nearest-stop board) and the same absent
  // realtime departures. A guard here cannot tell them apart.
  //
  // 77.1 (2026-12-09): with a sharp fix it can, and the callers that choose
  // the stop do — aboardLegEndsAtRider says when this roll-back would build a
  // leg ending at or behind the rider, and the Confirm, its re-check and the
  // aboard re-plan refuse that stop rather than build it. The board index
  // above is already the rider's (a fix past the feed's next stop overrules
  // it), so what still reaches here is the approach to the bus's very next
  // stop — the case this roll-back was written for — or a caller without a
  // fix.
  if (alightIdx <= boardIdx) {
    boardIdx = Math.max(0, alightIdx - 1)
  }

  const boardStop = stopTimes[boardIdx]?.stop
  const alightStop = stopTimes[alightIdx]?.stop
  // If the trip schedule lacks usable board/alight stop data we can't synthesize
  // the bus leg — fall back to the onward plan so the rider still gets guidance
  // to their destination rather than crashing.
  if (!boardStop || !alightStop) {
    return onward
  }
  const anchorSd = stopTimes[boardIdx].scheduledDeparture
  // The tick's clock, not the wall's: identical on a real ride, and under a
  // replay or GPS simulation the splice is dated on the ride's own day. On
  // Date.now() the 0729 replay's accepted boarded-earlier splice (28.6) was
  // dated two months after the ride and announced "arriving in 80320 min".
  const busLegStart = getCurrentTime().getTime()
  // Prefer the live (GPS-fed) realtime arrival per stop; otherwise anchor the
  // scheduled spacing to the start of the bus leg.
  const stopEpoch = (i: number) => {
    const st = stopTimes[i]
    if (hasLiveArrival(st)) {
      return (st.serviceDay + st.realtimeArrival) * 1000
    }
    return busLegStart + (st.scheduledDeparture - anchorSd) * 1000
  }

  // Slice the trip geometry between boarding and alight stops.
  let geomPoints = trip.geometry?.points || ''
  let geomSlice: [number, number][] = []
  try {
    const decoded = trip.geometry?.points
      ? polyline.decode(trip.geometry.points)
      : []
    if (decoded.length) {
      const startGeo = findClosestPolylineIndex(
        decoded,
        boardStop.lat,
        boardStop.lon,
        0
      )
      const endGeo = findClosestPolylineIndex(
        decoded,
        alightStop.lat,
        alightStop.lon,
        startGeo
      )
      geomSlice = decoded.slice(startGeo, endGeo + 1) as [number, number][]
      geomPoints = polyline.encode(geomSlice)
    }
  } catch {
    // Keep the full geometry on failure — guidance still works.
  }

  const intermediatePlaces = []
  for (let i = boardIdx + 1; i < alightIdx; i++) {
    const st = stopTimes[i]
    if (!st?.stop) continue
    const t = stopEpoch(i)
    intermediatePlaces.push({
      arrivalTime: t,
      departureTime: t,
      lat: st.stop.lat,
      lon: st.stop.lon,
      name: st.stop.name,
      stop: { code: st.stop.code, gtfsId: st.stop.id, id: st.stop.id }
    })
  }

  // An arrival that has already passed is not evidence the rider has arrived.
  // busLegStart is the clock now while best.busArrivalEpoch can be a realtime
  // prediction already behind the clock — on 8/2 that produced legs whose
  // endTime preceded their startTime by 114s, 175s and 268s, and a "Trip
  // updated — arriving 9:23 PM" push sent at 9:24. Only then substitute the
  // remaining SCHEDULED running time, the least we can honestly claim the
  // rest of the ride will take.
  //
  // Strictly an inversion guard, NOT a floor: a realtime arrival that is
  // merely EARLIER than schedule is a bus running ahead, which is exactly the
  // kind of truth realtime exists to tell. Flooring against the schedule
  // there would quietly make the app 30s pessimistic on every early bus
  // (caught by verify-rest-of-trip-times).
  //
  // A FLOORED arrival is refused for the same reason (backlog 12.18, the gap
  // 540b5373b named and left): `getDownstreamStops` seeds its schedule chain at
  // `nowMs`, so the anchor stop's own arrival comes back as "now" and every
  // stop floored onto it carries `now + scheduled offset`. That is a lower
  // bound on when the bus gets there, not a prediction of it, and putting it on
  // the leg makes the card say the ride ends earlier than any timetable claims
  // — `live-itinerary.ts` already refuses to publish one onto a leg
  // (`legBoard`/`buildLiveItinerary`, :162 and :190) and this is the same leg
  // seen a step earlier. Measured on the 2026-09-15 15:34 ride's own fixture:
  // I-35W & 66th St came back with `busArrivalEpoch` 15:47:30.813, the moment
  // the trip was read, for a stop the bus reached ~15:49:45.
  const arrivalEpoch = Number(best.busArrivalEpoch)
  const busLegEnd =
    Number.isFinite(arrivalEpoch) &&
    arrivalEpoch > busLegStart &&
    !best.arrivalIsFloor
      ? arrivalEpoch
      : busLegStart +
        Math.max(0, (stopTimes[alightIdx].scheduledDeparture - anchorSd) * 1000)

  const routeId = vehicle?.routeId || trip.route?.id || null
  const mode = trip.route?.mode || gtfsTypeToMode(trip.route?.type)

  const rawBusLeg: any = {
    // GraphQL shape, so convertGraphQLResponseToLegacy below can flatten it
    // the same way it flattens every planner leg — findTrip already fetches
    // all of these (its `id` IS the gtfsId, via an alias).
    agency: trip.route?.agency,

    // Measured along the sliced polyline, not 0. A zero distance propagates:
    // spliceAccessOntoItinerary's walkDistance recompute and the leg merge
    // both read it, so the lie outlives this function.
    distance: polylineLength(geomSlice),

    duration: (busLegEnd - busLegStart) / 1000,

    endTime: busLegEnd,

    // Every real OTP leg carries this (empty when the agency has no Fares V2
    // data). Omitting it crashes the fare table, which does
    // `transitLegs.flatMap(leg => leg.fareProducts)` and then reads
    // `.product` off each entry — a missing array lands `undefined` in that
    // list and takes the whole trip-details panel down.
    fareProducts: [],

    from: {
      lat: boardStop.lat,
      lon: boardStop.lon,
      name: boardStop.name,
      stop: { code: boardStop.code, gtfsId: boardStop.id, id: boardStop.id },
      stopId: boardStop.id
    },

    headsign: trip.tripHeadsign,

    intermediatePlaces,

    // OTP's convention for legGeometry.length is the POINT COUNT, not the
    // length of the encoded string. Nothing reads it today; free correctness.
    legGeometry: { length: geomSlice.length, points: geomPoints },

    mode,
    route: {
      color: trip.route?.color,
      gtfsId: routeId,
      id: routeId,
      longName: trip.route?.longName,
      shortName: trip.route?.shortName,
      textColor: trip.route?.textColor,
      type: trip.route?.type
    },
    routeLongName: trip.route?.longName,
    routeShortName: trip.route?.shortName,
    startTime: busLegStart,
    to: {
      lat: alightStop.lat,
      lon: alightStop.lon,
      name: alightStop.name,
      stop: { code: alightStop.code, gtfsId: alightStop.id, id: alightStop.id },
      stopId: alightStop.id
    },
    transitLeg: true,
    // Carry the boarded trip's id so refreshLiveLegTimes can re-poll this
    // leg's GTFS-RT mid-ride (it skips legs without a trip id).
    trip: { gtfsId: trip.id, tripHeadsign: trip.tripHeadsign },
    tripId: trip.id
  }

  // Flatten exactly like every planner leg. GoModeMap reads leg.routeColor and
  // itinerary-summary reads it too — neither looks inside leg.route — so the
  // hand-built leg drew the Orange Line in default blue on 8/2. Don't hand-copy
  // the fields; the repo already has the normalizer, applied to every real leg
  // in convertPlanResponseItineraries.
  const busLeg: any = {
    ...coreUtils.itinerary.convertGraphQLResponseToLegacy(rawBusLeg),

    // A synthesized leg is always first — there is no previous leg to interline
    // with.
    interlineWithPreviousLeg: false,

    // Honest: only true when busArrivalEpoch came from realtime data.
    realTime: !!(best as any).realtime,

    // The converter collapses route to a shortName STRING. apiV2 restores the
    // object for transit legs; skipping that here would make this leg diverge
    // from planner-sourced legs in a way unit tests miss and only the map
    // shows. Orange Line has no shortName at all, so the string would be null.
    route: rawBusLeg.route
  }
  // Deliberately NOT decorated with getRouteColorBasedOnSettings: this
  // deployment comments transitOperators out of app-config.yml, so it resolves
  // to the raw GTFS F68B1F anyway. Plumbing config into a pure builder to
  // reach the same value is cost without benefit.

  // Merge rather than prepend. OTP's onward plan from the alight stop can
  // legitimately begin with THIS SAME TRIP continuing — the route bias at the
  // fetch (otherThanPreferredRoutesPenalty: 900) is why, and that bias is
  // correct behavior, not a bug. Prepending was the bug: on 8/2 it rendered
  // one continuous Orange Line ride as two legs with a fake 5-minute transfer
  // at 66th St and the fare charged twice.
  //
  // ...and then hang what follows off the ride's real end. The onward plan was
  // fetched against the candidate's bus arrival, which is not the same moment
  // as this leg's, so the graft meets it with a hole in between: 5m41s of it on
  // 2026-09-08 (backlog 12.18 — leg 0 ending 11:41:09 against a walk still
  // starting 11:46:50). `anchorGraftedTail` pulls the access legs back onto the
  // alight and leaves every timetable alone, so the slack reappears as the wait
  // at the stop that it always was.
  const onwardLegs = onward.legs || []
  const joined = joinRideAlreadyDue(busLeg, onwardLegs[0])
  const legs =
    anchorGraftedTail(
      mergeAdjacentSameTripLegs(
        joined ? [joined, ...onwardLegs.slice(1)] : [busLeg, ...onwardLegs]
      )
    ) || []
  const transitLegCount = legs.filter((l: any) => l.transitLeg).length

  // Same clamp at the container: the onward plan was fetched against the
  // pre-clamp arrival, so its endTime can also sit behind the bus leg's. The
  // legs are the source of truth for the end now that the tail can move —
  // `onward.endTime` describes the plan before it was re-anchored.
  const tailEnd = Number(legs[legs.length - 1]?.endTime)
  const itineraryEnd = Math.max(
    Number.isFinite(tailEnd) ? tailEnd : Number(onward.endTime),
    joined ? Number(joined.endTime) : busLegEnd
  )

  // Repair here too, not only at beginGoMode. This return feeds the option
  // cards' displayItinerary, so without it the 8/9 card read "7:31 PM" above
  // "7:20 PM" BEFORE the rider tapped anything. The repaired card's duration
  // then disagrees with the score it was ranked on — which only happens for
  // options isReachableItinerary already drops.
  return repairLegTimeInversions({
    ...onward,
    duration: (itineraryEnd - busLegStart) / 1000,
    endTime: itineraryEnd,
    legs,
    startTime: busLegStart,
    transfers: Math.max(0, transitLegCount - 1)
  } as Itinerary) as Itinerary
}

/**
 * Decorate each ranked alight option with the itinerary the rider actually gets
 * on tap — current-bus leg included, transfers recounted, real bike legs — so
 * the results list displays exactly what confirmOnboardAlightStop will start.
 * The 7/12 cards showed the ONWARD plan's numbers instead: "0 more transfers"
 * became a 1-transfer trip after tapping.
 *
 * It also records where that built itinerary REALLY alights. An option's
 * stopId/stopName are the planning anchor — the stop its onward plan was
 * fetched from — and OTP's onward plan legitimately opens with the boarded trip
 * CONTINUING, which mergeAdjacentSameTripLegs then folds into the synthesized
 * bus leg as one ride running on to that leg's own alight stop. Live on
 * 2026-09-02 (6.44): the row captioned "Off at I-35W & Lake St Station" started
 * guidance that stayed aboard to Burnsville Heart of the City, the end of the
 * line — legs BUS,BICYCLE, alighting at 1:56830. The merge is right (splitting
 * one ride in two invented a fake transfer and charged the fare twice on 8/2);
 * the caption was the liar, so `builtAlightStop` gives the list the truth to
 * print.
 *
 * Once the anchors are collapsed like that, several candidate stops describe
 * ONE ride — on the reproduction three of five options all rode to the
 * terminus — so options whose built journey duplicates one already kept are
 * dropped rather than offered as three choices that do the same thing. Ranked
 * order is preserved, so the survivor of each set is the best-ranked one.
 */
export function decorateAlightOptions(
  ranked: any[] | null | undefined,
  trip: any,
  vehicle: any,
  lastPosition: GeolocationPosition | null
): any[] {
  const seen = new Set<string>()
  const decorated: any[] = []
  ;(ranked || []).forEach((option: any) => {
    let displayItinerary: Itinerary
    try {
      displayItinerary = buildOnboardItinerary(
        trip,
        vehicle,
        option,
        lastPosition
      )
    } catch {
      // Undecorated rather than dropped: an option the builder cannot splice
      // still ranks, and the list falls back to its onward itinerary.
      decorated.push(option)
      return
    }
    const actual = builtAlightStop(displayItinerary, trip?.id)
    const signature = journeySignature(
      actual?.stopId ?? option.stopId,
      displayItinerary
    )
    if (seen.has(signature)) return
    seen.add(signature)
    decorated.push({
      ...option,
      ...(actual && actual.stopId !== option.stopId
        ? { alightStopId: actual.stopId, alightStopName: actual.stopName }
        : {}),
      displayItinerary
    })
  })
  return decorated
}

/**
 * Re-lock the vehicle match onto the bus the rider is already aboard after a
 * beginGoMode itinerary swap, so tracking never re-runs matching or re-prompts
 * for a vehicle the app has verified. Deferred a tick so it lands after the
 * swap settles. Shared by confirmOnboardAlightStop and replanFromAboard.
 */
function reconfirmBoardedVehicle(dispatch: any, vehicle: any) {
  if (!vehicle?.vehicleId) return
  setTimeout(() => {
    dispatch({
      payload: {
        confidence: 'confirmed' as const,
        distanceMeters: null,
        label: vehicle.label || vehicle.vehicleId,
        lastSeen: getCurrentTime().getTime(),
        routeId: vehicle.routeId ?? null,
        tripId: vehicle.tripId ?? null,
        vehicleId: vehicle.vehicleId
      },
      type: CONFIRM_VEHICLE
    })
  }, 0)
}

/**
 * Write the riding fact for the bus an onboard Confirm has just committed to
 * (64.3) — before beginGoMode, so START_GO_MODE carries THIS fact, not
 * whatever an earlier trip left in the store. See onboardConfirmRidingFact
 * for the 2026-10-20 08:32 ride that had none. Shared by
 * confirmOnboardAlightStop and goStraightToPlannedStop, the two doors from
 * the onboard flow into a live trip.
 */
function writeOnboardRidingFact(
  dispatch: any,
  getState: any,
  trip: any,
  vehicle: any,
  itinerary: Itinerary
) {
  const fact = onboardConfirmRidingFact({
    legs: itinerary?.legs as Leg[],
    nowMs: getCurrentTime().getTime(),
    prior: getState().otp?.goMode?.riding ?? null,
    trip,
    vehicle
  })
  if (fact) dispatch(setRiding(fact))
}

/**
 * How an onboard trip enters Go Mode (63.1): through the rider's added stops
 * when the flow carries any — the itinerary marked at each stop it reaches
 * and split into segments, segment 0 started with the plan, exactly as a trip
 * started from the results (metro-itinerary.tsx) — and with an explicit null
 * plan when it carries none (every stop skipped, or none added), so a plan
 * from an earlier trip cannot ride along. A flow that never captured stops
 * (`stops` null: replanFromAboard's mid-ride list) starts as it always has.
 * Must be called BEFORE clearOnboard.
 */
function onboardTripStart(
  getState: any,
  itinerary: Itinerary
): { begin: any; start: Itinerary } {
  const goMode = getState().otp?.goMode
  const stops: OnboardStop[] | null = goMode?.onboard?.stops ?? null
  if (stops == null) return { begin: beginGoMode(itinerary), start: itinerary }
  // The round trip a live trip already had, as beginGoMode would keep it; on
  // a multi-stop trip it belongs to the last segment, inside the plan.
  const roundTrip = (goMode?.isActive && goMode?.roundTrip) || null
  const { itinerary: start, multiStop } = onboardMultiStopStart(
    itinerary,
    stops,
    roundTrip
  )
  // eslint-disable-next-line no-console
  console.log(
    `[go-mode] onboard: start ${
      multiStop
        ? `through ${multiStop.stopNames.slice(0, -1).join(' + ')}`
        : 'with no added stop'
    } (${stops.length} carried)`
  )
  return {
    begin: beginGoMode(
      start,
      multiStop ? { multiStop, roundTrip: null } : { multiStop: null }
    ),
    start
  }
}

/**
 * The commit tail every onboard Confirm ends in: the list goes, the fresh
 * riding fact goes in (64.3), the trip starts, the bus stays locked.
 */
function commitOnboardItinerary(
  dispatch: any,
  getState: any,
  trip: any,
  vehicle: any,
  itinerary: Itinerary
) {
  // Read before clearOnboard, which takes the flow's stops with it (63.1).
  const { begin, start } = onboardTripStart(getState, itinerary)
  dispatch(clearOnboard())
  writeOnboardRidingFact(dispatch, getState, trip, vehicle, start)
  dispatch(begin)

  // beginGoMode resets the vehicle match; re-confirm this bus so tracking
  // stays locked to the vehicle the rider is already aboard.
  reconfirmBoardedVehicle(dispatch, vehicle)

  // Same latent gap verify-boarded-earlier caught on the aboard splice:
  // live leg times otherwise wait for a position tick, so the synthesized
  // bus leg would show schedule-anchored times until GPS delivers. Anchor
  // them to the boarded trip immediately.
  if (!isReplayActive()) {
    dispatch(refreshLiveLegTimes())
  }
}

/**
 * Commit to the recommended alight stop: synthesize the full itinerary and hand
 * off into live Go Mode tracking, keeping the same bus confirmed as the vehicle.
 *
 * THE COMMIT, and the only one. Until 17.1 this also WAS the row tap: the
 * options list put `onSelect` on the whole row, so looking at an option
 * started the trip and `clearOnboard()` — the first thing here — destroyed the
 * only copy of the list on the way out. Reaching this now takes the preview
 * screen's explicit Confirm (or the pre-existing programmatic callers, which
 * pass their own option and never went through a row).
 *
 * Before it commits it asks whether the stop is still ahead of the rider and
 * the list still current (64.1, onboard-confirm.ts). When both hold — the
 * ordinary case — it commits at once, exactly as before. When the rider's fix
 * is already past the stop, or the list is more than two minutes old, it
 * re-asks from the first stop still ahead (recheckOnboardConfirm) and starts
 * the best of THAT; the preview stays up meanwhile with its Confirm disabled.
 */
export function confirmOnboardAlightStop(
  option?: any,
  opts: {
    /**
     * The rider has just skipped an added stop on the card this Confirm put
     * up (63.1): the option on screen was planned through it, so it is
     * re-asked without it before anything starts.
     */
    stopsChanged?: boolean
  } = {}
) {
  return function (dispatch: any, getState: any) {
    const goMode = getState().otp?.goMode
    const onboard = goMode?.onboard
    // One re-check at a time: a second tap while the first is out is the
    // same Confirm, not another one.
    if (onboard?.confirmingAtMs != null) return
    // The added-stop card is up: the Confirm waits for its answer.
    if (onboard?.passedStops?.length) return
    const preview = onboard?.preview
    // Preview before bestAlightStop: while a preview is open, the stop the
    // rider is looking at is the one they mean — never the ranker's favourite.
    const best = option || preview?.option || onboard?.bestAlightStop
    const trip = onboard?.trip
    const vehicle = onboard?.vehicle
    if (!best || !trip) return

    // An added stop that was still ahead when the list was asked for and is
    // behind the bus now (63.1): the same card, over the preview, before
    // anything starts. Only with a preview to come back to — the card's
    // answer resumes this Confirm from it.
    if (preview && dispatch(askAboutPassedStops('confirm'))) return

    const lastPosition = goMode.tracking?.lastPosition || null
    const itinerary = buildOnboardItinerary(trip, vehicle, best, lastPosition)

    // Recorded BEFORE clearOnboard, so the stream says which stop the rider
    // confirmed and whether they had previewed it (17.11). `fromPreview:
    // false` on a commit that reached here without a preview is the signal
    // that 17.1 has regressed.
    dispatch(
      recordGoModeControlTap('onboard-preview-confirm', {
        fromPreview: !!preview,
        stopId: best.stopId ?? null,
        stopName: best.alightStopName || best.stopName || null
      })
    )

    // Wall clock: the same clock `resultAtMs` was stamped with.
    const measured = onboardConfirmRecheck({
      itinerary,
      lastPosition,
      nowMs: Date.now(),
      resultAtMs: onboard?.resultAtMs ?? null,
      trip
    })
    // 77.1: a get-off where the rider is standing, or just behind them inside
    // the 50 m 'passed' line, is passed too — the trip built to it ends where
    // it starts. Measured on the stop the built leg really ends at.
    const underfoot =
      measured.reason !== 'passed' &&
      alightIsUnderOrBehindRider(
        trip,
        vehicle,
        builtAlightStop(itinerary, trip?.id ?? null) ?? best,
        lastPosition
      )
    // A skipped stop outranks a stale list and loses to a passed alight stop
    // — 'passed' is the one that filters the chosen stop out of the answer.
    const check: OnboardConfirmCheck = underfoot
      ? { ...measured, reason: 'passed' }
      : opts.stopsChanged && measured.reason !== 'passed'
      ? { ...measured, reason: 'stops' }
      : measured
    if (!check.reason) {
      commitOnboardItinerary(dispatch, getState, trip, vehicle, itinerary)
      return
    }
    return dispatch(
      recheckOnboardConfirm({ check, chosen: best, itinerary, trip, vehicle })
    )
  }
}

/**
 * The Confirm's re-check (64.1): re-ask the optimizer from the first stop
 * still ahead of the rider, then start the best of that answer.
 *
 * - The question is the list's own (riderFacing), but none of the list's
 *   bookkeeping runs: no START_ONBOARD_OPTIMIZE, no SET_ONBOARD_RESULT, so
 *   the preview the rider is looking at does not flash back to "optimizing".
 *   SET_ONBOARD_CONFIRMING is the only state it writes, and the preview
 *   shows it as its Confirm disabled under "Finding the best stop to get
 *   off…" — the existing string.
 * - Back (CLOSE_ONBOARD_PREVIEW) or anything that clears the onboard state
 *   drops it: an answer that comes back to a different token stands down.
 * - Pick: the chosen stop if still offered, else the same onward route,
 *   else the top (pickRecheckedAlight). The trip is built from the stop
 *   ahead, so its bus leg starts where the rider is, not behind them.
 * - "Trip updated" — the aboard re-plan's own card, in-app only, no push —
 *   only when the stop or the onward route changed.
 * - Nothing came back: when the chosen stop is BEHIND the rider the list is
 *   refreshed on screen (from the stop ahead) for them to choose again; when
 *   the list was only old, the rider's own choice starts.
 */
function recheckOnboardConfirm(input: {
  check: OnboardConfirmCheck
  chosen: any
  itinerary: Itinerary
  trip: any
  vehicle: any
}) {
  return async function (dispatch: any, getState: any) {
    const { check, chosen, itinerary, trip, vehicle } = input
    const token = Date.now()
    dispatch(setOnboardConfirming(token))
    const stillMine = () => {
      const ob = getState().otp?.goMode?.onboard
      return ob?.confirmingAtMs === token && ob?.trip === trip
    }
    const anchored = check.aheadStopId
      ? { ...vehicle, nextStopId: check.aheadStopId }
      : vehicle
    // The list's own destination: the end of the chosen option's onward plan.
    const chosenLegs: any[] = chosen?.itinerary?.legs || []
    const end = chosenLegs[chosenLegs.length - 1]?.to
    const queryTo = getState().otp?.currentQuery?.to
    const to =
      end?.lat != null && end?.lon != null
        ? { lat: end.lat, lon: end.lon, name: end.name }
        : queryTo?.lat != null && queryTo?.lon != null
        ? { lat: queryTo.lat, lon: queryTo.lon, name: queryTo.name }
        : null
    const chosenRoute = chosen?.itinerary
      ? onwardRouteOfItinerary(chosen.itinerary)
      : null

    // eslint-disable-next-line no-console
    console.log(
      `[go-mode] onboard confirm: re-check (${check.reason}) ` +
        `past=${check.pastM == null ? '-' : Math.round(check.pastM)}m ` +
        `age=${
          check.listAgeMs == null ? '-' : Math.round(check.listAgeMs / 1000)
        }s ahead=${check.aheadStopId ?? '-'}`
    )

    let ranked: any[] | null = null
    if (to) {
      try {
        ranked = await dispatch(
          optimizeAlightFromTrip({
            keepRouteId: chosenRoute ?? undefined,
            riderFacing: true,
            // The trip's added stops as they stand now (63.1).
            stops: getState().otp?.goMode?.onboard?.stops ?? null,
            to,
            trip,
            vehicle: anchored
          })
        )
      } catch {
        ranked = null
      }
    }
    if (!stillMine()) return
    dispatch(setOnboardConfirming(null))

    // A stop already behind the rider is never the answer, whatever the
    // re-ask says (it can only say it when no stop ahead could be placed and
    // the optimizer fell back to the old anchor).
    const behind =
      check.reason === 'passed' ? chosen?.alightStopId ?? chosen?.stopId : null
    // 77.1: nor is the stop the rider is standing at — 2026-12-09's re-check
    // took 98th & Humboldt, 5 m from the rider, as "the first stop ahead".
    const here = getState().otp?.goMode?.tracking?.lastPosition || null
    const ahead = (ranked || []).filter(
      (o: any) =>
        (!behind || (o.alightStopId ?? o.stopId) !== behind) &&
        !alightIsUnderOrBehindRider(
          trip,
          anchored,
          {
            stopId: o.alightStopId ?? o.stopId,
            stopName: o.alightStopName ?? o.stopName
          },
          here
        )
    )
    const pick = pickRecheckedAlight(ahead, chosen)
    if (!pick) {
      // A skipped stop (63.1) is the same: the rider's choice went through
      // it, so it is not theirs to start — the list again, without the stop.
      if (check.reason === 'passed' || check.reason === 'stops') {
        // The rider's stop is behind them and nothing ahead answered: show
        // them the list again, from where they are, and let them choose —
        // the ordinary visible optimize, to the list's own destination.
        dispatch({ type: CLOSE_ONBOARD_PREVIEW })
        dispatch(setOnboardVehicle(anchored))
        if (to) {
          await dispatch(
            optimizeAlightFromTrip({
              stops: getState().otp?.goMode?.onboard?.stops ?? null,
              to,
              trip,
              updateOnboardState: true,
              vehicle: anchored
            })
          )
        } else {
          dispatch(setOnboardResult(null))
        }
        return
      }
      // Only the list's age was in question: start what the rider chose.
      commitOnboardItinerary(dispatch, getState, trip, vehicle, itinerary)
      return
    }

    const rebuilt = buildOnboardItinerary(
      trip,
      anchored,
      pick,
      getState().otp?.goMode?.tracking?.lastPosition || null
    )
    commitOnboardItinerary(dispatch, getState, trip, anchored, rebuilt)
    if (recheckChangedTrip(pick, chosen)) {
      const notification = aboardTripUpdatedNotification(rebuilt)
      // After beginGoMode so the fresh trip's notification state keeps it.
      dispatch(addNotification(notification))
      if (!isReplayActive()) {
        // In-app only: the rider is looking at the screen they just tapped.
        showNotification(notification, getState().otp.goMode.notifications)
      }
    }
  }
}

/**
 * Vehicle context for an aboard splice, from the riding fact + the live match
 * (refreshConfirmedMatch keeps match.nextStopId fresh mid-ride). Only trust
 * nextStopId when the matched vehicle is the boarded bus AND its feed record is
 * fresh; otherwise buildOnboardItinerary falls back to nearest-stop boarding —
 * acceptable. Shared by the aboard re-plan and the aboard faster-route offer's
 * check and Switch (56.1 B4), so the two splice the same bus the same way.
 *
 * A fresh record is not a current one (77.1): VEHICLE_RECORD_STALE_SEC is two
 * minutes and a bus covers several stops in that. On 2026-12-09 both of the
 * rider's "this is my bus" re-plans (12:14:24, 12:14:37) took a 47 s-old
 * frame's next stop, 348 m behind the phone, and built a 546 leg the rider was
 * already at the end of. The context still reports the feed as it stands; its
 * consumers read it against the rider's fix — the optimizer's anchor
 * (riderAnchorIndex), the builder's board stop (onboardBoardIndex) — and
 * replanFromAboard refuses a stop the leg would end at or behind the rider
 * (aboardLegEndsAtRider).
 */
function aboardVehicleContext(state: any, riding: RidingState, tripId: string) {
  const match: any = state.otp?.goMode?.vehicleMatch?.match
  const matchIsBoarded =
    match != null &&
    (match.tripId === tripId ||
      (riding.vehicleId != null && match.vehicleId === riding.vehicleId))
  const feedRecord = findRidingVehicle(
    state.otp?.transitIndex?.routes?.[riding.routeId ?? '']?.vehicles,
    riding,
    Date.now()
  )
  return {
    label: riding.routeShortName || riding.headsign || riding.routeId || null,
    nextStopId:
      matchIsBoarded && isVehicleRecordFresh(feedRecord)
        ? match.nextStopId ?? null
        : null,
    routeId: riding.routeId ?? null,
    tripId,
    vehicleId:
      riding.vehicleId ||
      (matchIsBoarded ? match.vehicleId : null) ||
      `route:${riding.routeId}`
  }
}

/**
 * The aboard "Trip updated" card: the bus, the stop it now gets the rider off
 * at, and when the trip arrives. Extracted from replanFromAboard so the
 * onboard Confirm's re-check (64.1) says it in the same words — the rider's
 * rule: same look, same strings.
 */
function aboardTripUpdatedNotification(spliced: Itinerary): NotificationEvent {
  const busLeg: any = spliced.legs?.[0]
  // The arrival is the TRIP's end, not this leg's. `legs[0].endTime` is
  // when the rider steps off the bus, and quoting it as the arrival is how
  // 2026-09-01 ride 1 announced 8:45 AM against an itinerary that ended at
  // 8:51:45 — see itineraryArrivalMs. Alight stop and arrival time are two
  // facts, so the copy no longer runs them into one clause.
  const arrivalMs = itineraryArrivalMs(spliced)
  const intl = notifyIntl()
  const arrivalText =
    arrivalMs == null
      ? ''
      : intl.formatMessage(
          {
            defaultMessage: ' · arriving in {minutes} min',
            id: 'components.GoMode.notify.tripUpdatedArriving'
          },
          {
            minutes: Math.max(
              0,
              Math.round((arrivalMs - getCurrentTime().getTime()) / 60000)
            )
          }
        )
  const message = intl.formatMessage(
    {
      defaultMessage: '{routeName} · off at {stopName}{arrival}',
      id: 'components.GoMode.notify.tripUpdatedAlight'
    },
    {
      arrival: arrivalText,
      routeName:
        busLeg?.routeShortName ||
        busLeg?.routeLongName ||
        intl.formatMessage({
          defaultMessage: 'your bus',
          id: 'components.GoMode.notify.yourBus'
        }),
      stopName:
        busLeg?.to?.name ||
        intl.formatMessage({
          defaultMessage: 'your stop',
          id: 'components.GoMode.notify.yourStop'
        })
    }
  )
  return {
    id: `TRIP_UPDATED_auto_${getCurrentTime().getTime()}`,
    message,
    priority: 'high',
    timestamp: new Date(),
    title: intl.formatMessage({
      defaultMessage: 'Trip updated',
      id: 'components.GoMode.notify.tripUpdatedTitle'
    }),
    type: 'TRIP_UPDATED'
  }
}

/**
 * Mid-ride, ABOARD-AWARE re-plan — the recovery for "the app took me off the
 * Orange Line" (7/29). While the sticky riding fact holds a verified tripId,
 * any re-plan must start from the physical truth: the rider is ON that bus.
 * So instead of a point-to-point plan from a moving GPS fix (which can legally
 * board the same route at a different station, or another route entirely),
 * this fetches the boarded trip's schedule and runs the onboard alight
 * optimizer — the spliced result's FIRST leg IS the boarded bus, by
 * construction (buildOnboardItinerary), so an aboard re-plan can never take
 * the rider off their line.
 *
 * Two exits:
 * - autoApply (boarded-earlier auto-recovery): swap the itinerary in quietly
 *   via beginGoMode, re-confirm the vehicle, post "Trip updated".
 * - explicit (rider tapped a reroute entry in the TripSheet): populate the
 *   existing onboard alight-stop UI (AlightRecommendation) and let
 *   confirmOnboardAlightStop commit the choice — the trip keeps running
 *   underneath. NEVER via BEGIN_ONBOARD_FLOW: its reducer clears
 *   activeItinerary, which would kill the live trip mid-ride.
 *
 * Bookkeeping reuses startReroute/setRerouteResult (no new action types), so
 * the position tick's stuck-reroute recovery and idle/none gating apply
 * unchanged. Schedule-fetch failure settles reRoute to 'none' (retryable) —
 * never onboard.status 'error' mid-trip.
 */
export function replanFromAboard(
  options: {
    autoApply?: boolean
    preferences?: any
    profileId?: string
    reason?: string
  } = {}
) {
  return async function (dispatch: any, getState: any) {
    const state = getState()
    const goMode = state.otp?.goMode
    const riding: RidingState | null = goMode?.riding ?? null
    const itinerary: Itinerary | null = goMode?.activeItinerary
    const legs = itinerary?.legs || []
    const destLeg = legs[legs.length - 1]
    /**
     * 17.5. When this path is reached from the bus picker the rider is LOOKING
     * at the onboard panel, and `onboard.status` is the only thing that decides
     * what it shows. A bail that settles reRoute only is invisible there — the
     * panel keeps whatever it last said, forever. Settle it too, but only for
     * the explicit rider-facing path and only when the panel is already open:
     * the autoApply recovery must never put the onboard UI over a live trip
     * (optimizeAlightFromTrip's `updateOnboardState` note).
     */
    const settleOpenPanel = () => {
      const status = getState().otp?.goMode?.onboard?.status
      if (!options.autoApply && status && status !== 'idle') {
        dispatch(setOnboardStatus('error'))
      }
    }

    // Gate on the verified fact: no tripId, no aboard replan — callers fall
    // back to their existing behavior (point-plan / planner search).
    if (!goMode?.isActive || !riding?.tripId || !itinerary || !destLeg) {
      settleOpenPanel()
      return
    }

    // Destination from the ACTIVE ITINERARY, not currentQuery.to — a mid-trip
    // browse (browseFromCurrentPosition) rewrites the query, and an automatic
    // recovery must never adopt a destination the rider was only exploring.
    const to = {
      lat: destLeg.to.lat,
      lon: destLeg.to.lon,
      name: destLeg.to.name
    }

    // WHICH LEG IS THE BOARDED TRIP ACTUALLY ON? riding.legIndex comes from the
    // route matcher and can point at a leg the rider has not boarded, while
    // riding.tripId — the trip this whole path fetches and splices from — names
    // another. On 2026-08-31 a confirmed Orange Line match re-established the
    // riding fact on the 539's leg (index 2) while the trip stayed the Orange
    // Line's (leg 0). Resolve the anchor from the trip, because the trip is what
    // the splice replaces; fall back to riding.legIndex when the plan no longer
    // contains it.
    const boardedLegIndex = legs.findIndex(
      (l: any) =>
        l?.transitLeg &&
        (l.trip?.gtfsId === riding.tripId || l.tripId === riding.tripId)
    )
    // ...and when the fallback's leg is an ACCESS leg, the bus is the next
    // transit leg of the ridden route, not the bike ride before it. The
    // access-leg boarding (23.6) writes the riding fact on the leg the matcher
    // is on, which is the bike or walk leg by construction; when the rider
    // caught an earlier run than planned the trip is not in the plan, and
    // anchoring on that leg made the splice alight at the ACCESS leg's end —
    // on the 2026-09-22 09:33 replay, "ride 1:1268952 Marquette -> Lake St,
    // then board 1:1273236 at Lake St" for a rider already 250 m past Lake St
    // on 1268952, with "Board METRO Orange Line" pushed to them (26.6).
    const ridingLegIndex = riding.legIndex ?? -1
    const ridingLegIsAccess =
      ridingLegIndex >= 0 && !(legs[ridingLegIndex] as any)?.transitLeg
    const nextRiddenRouteLegIndex = ridingLegIsAccess
      ? legs.findIndex(
          (l: any, i: number) =>
            i > ridingLegIndex &&
            l?.transitLeg &&
            riding.routeId != null &&
            getLegRouteId(l) === riding.routeId
        )
      : -1
    // The rider named this bus themselves from "On a different bus?" (51.1),
    // on the automatic path. Its route need not be in the plan at all — on
    // 2026-10-13 it was a 546 against a planned 539 — and then the leg the
    // splice replaces is the planned transit leg the rider walked away from,
    // not the bike leg before it: alighting where THAT leg alights keeps the
    // rest of the plan when the picked bus serves the stop.
    const riderPicked =
      !!options.autoApply && options.reason === 'rider-picked-bus'
    const abandonedTransitLegIndex =
      riderPicked && ridingLegIsAccess
        ? legs.findIndex(
            (l: any, i: number) => i > ridingLegIndex && l?.transitLeg
          )
        : -1
    const aboardLegIndex =
      boardedLegIndex >= 0
        ? boardedLegIndex
        : nextRiddenRouteLegIndex >= 0
        ? nextRiddenRouteLegIndex
        : abandonedTransitLegIndex >= 0
        ? abandonedTransitLegIndex
        : ridingLegIndex

    // The route to preserve is the one the rider has NOT boarded yet — the leg
    // after this bus. riding.routeId used to be written here, which is the bus
    // they are already on: a constraint that is always satisfied and therefore
    // says nothing. Null when the plan has no onward transit leg.
    //
    // Anchored on riding.legIndex this read the 539 — the leg the rider had not
    // boarded and was standing at the stop for — as already ridden, so it came
    // out NULL, the automatic update was free to change lines, and it traded a
    // 17:53 arrival for an 18:28 one. An auto-update keeps the rider's route.
    // boardedRouteId is only for the pre-trip onboard flow, where there is no
    // index to start after; with one resolved the boarded leg is already behind
    // us, and passing it would skip the very route we are trying to keep.
    //
    // Asked from the leg the riding fact names, not from the corrected alight
    // anchor above: for a boarding on an access leg that is the ridden route's
    // own leg, which is exactly the route an automatic update must keep (23.2,
    // 23.6). Only where the splice ALIGHTS moved in 26.6.
    const keepRouteAfterIndex =
      boardedLegIndex >= 0 ? boardedLegIndex : ridingLegIndex
    // A bus the rider picked is the route change, made by the rider: there
    // is no "their route" left for an automatic update to keep (51.1). Held
    // to the planned 539 here, the 546 splice could only have been refused.
    const keepRouteId = riderPicked
      ? null
      : onwardTransitRouteId(itinerary, {
          afterLegIndex: keepRouteAfterIndex,
          boardedRouteId:
            keepRouteAfterIndex >= 0 ? null : riding.routeId ?? null
        })

    // Single-flight bookkeeping: same token/stuck-detection contract as
    // reRouteFromCurrentPosition.
    const searchId = randId()
    dispatch(
      startReroute({
        autoApply: !!options.autoApply,
        keepRouteId,
        reason: options.reason,
        searchId,
        startedAtMs: Date.now()
      })
    )
    const stillCurrent = () => {
      const after = getState().otp?.goMode
      return !!(
        after?.isActive &&
        after.reRoute?.searchId === searchId &&
        after.reRoute?.status === 'searching'
      )
    }

    const tripId = riding.tripId
    try {
      await dispatch(findTrip({ tripId }))
    } catch {
      // Settled below via the missing-trip check.
    }
    if (!stillCurrent()) return
    const trip = getState().otp?.transitIndex?.trips?.[tripId]
    if (!trip || !(trip.stopTimes?.length > 0)) {
      dispatch(setRerouteResult(null))
      settleOpenPanel()
      return
    }

    const vehicle = aboardVehicleContext(getState(), riding, tripId)

    // Same preference ladder as the other rider-facing re-plans; undefined
    // falls through to currentQuery prefs / stay-seated in the optimizer.
    const profile = options.profileId
      ? getRoutingProfile(options.profileId)
      : undefined
    const prefsOverride = profile?.prefs ?? options.preferences

    if (options.autoApply) {
      // An AUTO-APPLIED splice keeps the rider's plan: alight where the
      // active itinerary already alights whenever the boarded trip serves
      // that stop (same route, earlier bus — it almost always does), and
      // keep the plan's own onward legs. No optimizer, no candidate plans —
      // deterministic, and an automatic update cannot invent a route change
      // the rider didn't ask for (their standing rule). The optimizer run
      // below is the FALLBACK for a boarded trip that genuinely doesn't
      // reach the planned stop; even then a ranked candidate matching the
      // planned stop is preferred, because the ranking can legally favor a
      // hop-off-and-transfer — verify-boarded-earlier caught both holes: the
      // planned stop missing from the sampled candidates entirely, and
      // schedule-anchored epochs (no realtime yet) skewing the ranking into
      // a 3-minute-hop splice whose transfer leg then re-armed the
      // boarded-earlier gate and wiped the live-times anchor. The explicit
      // rider-facing path keeps the full ranked choice.
      const ridingLegForAlight: any =
        aboardLegIndex >= 0 ? legs[aboardLegIndex] : null
      const plannedAlightStopId =
        ridingLegForAlight?.to?.stop?.gtfsId ??
        ridingLegForAlight?.to?.stopId ??
        null
      const plannedArrivalAny =
        plannedAlightStopId != null
          ? // becomes the spliced bus leg's shown arrival (57.1)
            tripQueryAlightPoint(
              trip.stopTimes || [],
              plannedAlightStopId,
              ridingLegForAlight?.to?.name
            )
          : null
      // A picked bus on another route can serve the plan's stop BEHIND the
      // rider (51.1); only a stop still ahead is somewhere to get off. By the
      // clock for a picked bus — and by the rider's own fix for any (77.1):
      // a planned stop the rider is standing at, or past, is not one either.
      const plannedArrival =
        plannedArrivalAny &&
        ((riderPicked &&
          plannedArrivalAny.epoch <= getCurrentTime().getTime()) ||
          alightIsUnderOrBehindRider(
            trip,
            vehicle,
            {
              stopId: plannedAlightStopId,
              stopName: ridingLegForAlight?.to?.name ?? null
            },
            getState().otp?.goMode?.tracking?.lastPosition || null
          ))
          ? null
          : plannedArrivalAny
      let best: any = null
      // 53.1 — an EARLIER (or later) run of the planned route, not the plan's
      // own trip. The plan's tail was timed for the run the plan named: on
      // 2026-10-15 the held plan was the 18:18 539 into the 18:43 Blue Line,
      // the rider caught the 18:01, and the same-stop shortcut below kept the
      // 18:43 train behind an 18:11 alight — a 32-minute layover, pushed as
      // "arriving in 60 min", while the 18:13 train was makeable from an
      // earlier stop. Grafting cannot see that: anchorGraftedTail never moves
      // a transit leg (by design), and re-planning from the SAME stop still
      // misses the 18:13 by 41 s. So ask the optimizer, held to the plan's
      // ONWARD route (the 901 — not the ridden 539, which pickSameRouteAlight
      // would never find onward), and keep the planned stop when it does as
      // well as the best. Only with a timed transit leg onward: a street-only
      // tail moves with the bus already (anchorGraftedTail). A bus the rider
      // picked (51.1) keeps its own path below.
      const boardedOtherRun =
        boardedLegIndex < 0 && !riderPicked && !!ridingLegForAlight?.transitLeg
      const onwardRouteId = boardedOtherRun
        ? onwardTransitRouteId(itinerary, { afterLegIndex: aboardLegIndex })
        : null
      if (plannedArrival && onwardRouteId) {
        // The stop that made the 18:13 was Old Shakopee & 86th, two stops
        // before the planned one (the 539 loops past it first); the even
        // five-stop sample from 98th St stepped over it. Always ask from the
        // planned stop and the three just before it.
        const STOPS_BEFORE = 3
        const stopTimes = trip.stopTimes || []
        const plannedIdx = findStopTimeIndex(
          stopTimes,
          plannedAlightStopId,
          ridingLegForAlight?.to?.name
        )
        const alsoAskStopIds =
          plannedIdx >= 0
            ? stopTimes
                .slice(Math.max(0, plannedIdx - STOPS_BEFORE), plannedIdx + 1)
                .map((st: any) => st?.stop?.id ?? st?.stop?.gtfsId)
                .filter(Boolean)
            : []
        const ranked = await dispatch(
          optimizeAlightFromTrip({
            alsoAskStopIds,
            keepRouteId: onwardRouteId,
            limit: 50,
            // 75.15: applied without asking — the trip's own modes onward.
            modesFrom: itinerary,
            prefsOverride,
            to,
            trip,
            vehicle
          })
        )
        if (!stillCurrent()) return
        const arrivalOf = (o: any) =>
          scoreAlightOption(o.busArrivalEpoch, o.itinerary, {
            arrivalIsFloor: o.arrivalIsFloor
          })
        const top = pickSameRouteAlight(ranked, onwardRouteId)
        const atPlanned = pickSameRouteAlight(
          (ranked || []).filter((r: any) => r.stopId === plannedAlightStopId),
          onwardRouteId
        )
        const pick =
          atPlanned && top && arrivalOf(atPlanned) <= arrivalOf(top)
            ? atPlanned
            : top
        // The graft below arrives when the held plan does; an optimizer
        // answer has to beat that to be worth a different stop. No answer
        // at all (timeouts) leaves the graft — the boarded bus still goes in.
        const graftArrival = Number(legs[legs.length - 1]?.endTime)
        if (
          pick &&
          (!Number.isFinite(graftArrival) || arrivalOf(pick) < graftArrival)
        ) {
          best = pick
        }
      }
      if (!best && plannedArrival) {
        best = {
          busArrivalEpoch: plannedArrival.epoch,
          itinerary: {
            ...itinerary,
            legs: legs.slice(aboardLegIndex + 1)
          },
          stopId: plannedAlightStopId,
          // liveStopArrival resolved the epoch above by id-OR-name; the
          // builder must resolve the same stop the same way or it silently
          // falls back to boardIdx + 1.
          stopName: ridingLegForAlight?.to?.name ?? null
        }
      } else if (!best) {
        const ranked = await dispatch(
          optimizeAlightFromTrip({
            keepRouteId,
            // Not the five the results list shows. The chosen route can sit
            // below five faster alternatives and still be the only one this
            // path may apply — the same reason applyAutoReroute searches
            // collectRerouteCandidates(all, 50) instead of its display list.
            limit: 50,
            // 75.15: and the same goes for the mode.
            modesFrom: itinerary,
            prefsOverride,
            to,
            trip,
            vehicle
          })
        )
        if (!stillCurrent()) return
        const atPlannedStop = (r: any) =>
          plannedAlightStopId != null && r.stopId === plannedAlightStopId
        if (keepRouteId) {
          // Automatic means same route, full stop. Preferring the planned
          // alight stop within that route keeps the rest of the plan intact;
          // a stop match alone would not, because the onward plan from the
          // planned stop can still be built around a different line.
          best =
            pickSameRouteAlight(
              (ranked || []).filter(atPlannedStop),
              keepRouteId
            ) || pickSameRouteAlight(ranked, keepRouteId)
        } else {
          best = (ranked || []).find(atPlannedStop) || ranked?.[0]
        }
      }
      if (!best) {
        // Nothing onward on the rider's own route (last run of the day, or the
        // boarded trip does not reach it): settle the attempt and leave the
        // trip alone rather than swapping them onto a line they didn't pick.
        // 'none' stays retryable under the caller's attempt caps.
        dispatch(setRerouteResult(null))
        return
      }
      // 77.1: never a splice whose bus leg ends at or behind the rider — the
      // roll-back would build it and the tick would read it as done on its
      // first pass (2026-12-09 12:14:24: "off at Fremont" with the phone
      // already 34 m past Fremont, 100 %, "Board 539" five seconds later).
      if (
        alightIsUnderOrBehindRider(
          trip,
          vehicle,
          {
            stopId: best.alightStopId ?? best.stopId,
            stopName: best.alightStopName ?? best.stopName ?? null
          },
          getState().otp?.goMode?.tracking?.lastPosition || null
        )
      ) {
        dispatch(setRerouteResult(null))
        return
      }

      const spliced = buildOnboardItinerary(
        trip,
        vehicle,
        best,
        getState().otp?.goMode?.tracking?.lastPosition || null
      )

      // The last line before the rider's trip is replaced: if the splice is
      // materially the same trip they are already on, do not swap and do not
      // notify. On 8/2 all nine auto-applied itineraries were byte-identical
      // — the trigger read match.tripId while the remedy built from the
      // frozen riding.tripId, so the replan could never satisfy itself. The
      // conjunct in shouldReplanBoardedEarlier fixes that specific loop; this
      // guard makes the whole CLASS non-recurring, whatever arms it next.
      // Suppressing here rather than at the notification layer is deliberate:
      // the TRIP_UPDATED id embeds its own millisecond, so the reducer's
      // id-based dedupe can never catch these, and a notification-level dedupe
      // would be cleared by START_GO_MODE anyway.
      // Compare against the itinerary that is live NOW, not the one captured
      // before the schedule fetch — that is the one about to be replaced.
      const activeNow = getState().otp?.goMode?.activeItinerary ?? itinerary
      if (itinerarySignature(spliced) === itinerarySignature(activeNow)) {
        dispatch(setRerouteResult(null))
        return
      }

      // Boarding an EARLIER bus must not cost the rider time. On 2026-09-01's
      // first ride this path auto-applied a splice that moved the arrival
      // 08:42:51 -> 08:51:45 (+8:54) with no rider action; a re-plan that
      // arrives later than the plan in hand is not a recovery.
      //
      // A boarding onto a LATER run than planned is the other dead plan (28.6):
      // the 0729 fixture's plan still named the 17:08:29 run while the rider
      // boarded the next one at 17:27:50, and every splice onto the ridden bus
      // was refused against the 17:40:00 arrival of a bus that had already
      // left. The plan leg the splice replaces is the yardstick; a genuine
      // EARLIER boarding (that run still ahead) stays held to "no later".
      const planRunLeft = planRunLeftBeforeRider({
        boardedAtMs: riding.boardedAt,
        // liveLegTimes is keyed by the plan now live; only read it for the
        // leg captured above when that is still the same plan.
        liveLegTime:
          aboardLegIndex >= 0 && activeNow === itinerary
            ? getState().otp?.goMode?.liveLegTimes?.[aboardLegIndex] ?? null
            : null,
        planLeg: ridingLegForAlight,
        ridingTripId: tripId
      })
      if (
        autoReplanRejected(dispatch, getState(), spliced, {
          // A missed connection makes the plan in hand unachievable, so there
          // is no arrival left to defend — only the boarded-earlier case is
          // asked to be no worse than what it replaces.
          // The rider's own pick (51.1) is the same: they are on another bus,
          // so the plan in hand is not one they can still take.
          currentPlanIsDead:
            options.reason === 'missed-bus' || planRunLeft || riderPicked,
          reason: options.reason ?? 'boarded-earlier'
        })
      ) {
        dispatch(setRerouteResult(null))
        return
      }

      // What this swap replaces, kept so it can be undone if the riding fact
      // behind it turns out false (77.3). Read before beginGoMode, whose
      // START_GO_MODE wipes liveLegTimes. Only the app's own boarded-earlier
      // swap: a missed-bus plan is dead either way, and a bus the rider picked
      // (51.1) is their word, not a guess to take back.
      const preSwapLive =
        options.reason === 'boarded-earlier' &&
        !riderPicked &&
        activeNow === itinerary &&
        aboardLegIndex >= 0
          ? getState().otp?.goMode?.liveLegTimes?.[aboardLegIndex] ?? null
          : undefined

      dispatch(beginGoMode(spliced))
      // beginGoMode resets the vehicle match; re-lock the boarded bus.
      reconfirmBoardedVehicle(dispatch, vehicle)

      // The riding fact justified this replan, but by the time the async
      // splice lands the fact itself can be GONE: the schedule fetch and
      // alight optimization take seconds, and if the rider's fixes ran off
      // the OLD itinerary's short bus leg meanwhile, the off-route clock
      // (RIDING_OFFROUTE_CLEAR_MS — it counts SIM time, so a 16x run burns
      // it in seconds) clears the fact. START_GO_MODE's reanchorRiding then
      // has nothing to carry over, and with no further GPS ticks nothing
      // re-forms it (verify-boarded-earlier caught exactly this: riding
      // undefined after the splice). Re-assert the fact anchored to the
      // spliced bus leg — the rider verifiably being on `tripId` is the
      // premise of this whole path.
      const busLegIndex = (spliced.legs || []).findIndex(
        (l: any) =>
          l?.transitLeg && (l.trip?.gtfsId === tripId || l.tripId === tripId)
      )
      const ridingAfter: RidingState | null =
        getState().otp?.goMode?.riding ?? null
      dispatch(
        setRiding({
          boardedAt: ridingAfter?.boardedAt ?? riding.boardedAt,
          headsign:
            (spliced.legs?.[busLegIndex] as any)?.headsign ??
            riding.headsign ??
            null,
          legIndex: busLegIndex,
          offRouteSince: null,
          routeId: riding.routeId ?? null,
          routeShortName: riding.routeShortName ?? null,
          tripId,
          vehicleId: riding.vehicleId ?? vehicle.vehicleId ?? null
        })
      )
      if (preSwapLive !== undefined) {
        dispatch(
          setBoardedEarlierStash(
            buildBoardedEarlierStash({
              liveBoardEpochMs:
                preSwapLive?.boardRealtime && preSwapLive.boardEpoch != null
                  ? preSwapLive.boardEpoch
                  : null,
              nowMs: getCurrentTime().getTime(),
              preSwap: itinerary,
              preSwapBoardLegIndex: aboardLegIndex,
              riding: getState().otp?.goMode?.riding ?? null,
              swappedLegIndex: busLegIndex
            })
          )
        )
      }

      // Anchor the trip-overview times to the RIDDEN trip now. Live leg
      // times are otherwise refreshed only from position ticks
      // (handlePositionUpdate), and post-splice there may be none for a
      // while (GPS gap; verify-boarded-earlier's sim ran out of points) —
      // START_GO_MODE just wiped liveLegTimes, so the overview would sit on
      // the planned trip's times indefinitely. Skipped under replay like
      // every live-times poll (replays reproduce recorded data).
      if (!isReplayActive()) {
        await dispatch(refreshLiveLegTimes())
      }

      // Same "Trip updated" style as applyAutoReroute — but aboard, the new
      // ALIGHTING is the fact the rider needs (the boarding is under them).
      const notification = aboardTripUpdatedNotification(spliced)
      // After beginGoMode so the fresh trip's notification state keeps it.
      dispatch(addNotification(notification))
      if (!isReplayActive()) {
        showNotification(notification, getState().otp.goMode.notifications)
        sendPush({
          message: notification.message,
          priority: 1,
          title: notification.title
        })
      }
      return
    }

    // Explicit path: hand the decision to the existing onboard UI (rendered
    // by GoModeScreen whenever onboard.status is non-idle — the live trip
    // keeps running underneath; back = clearOnboard). reRoute was bookkeeping
    // only — clear it so idle/none gating is unaffected while the rider looks
    // at the options; onboard.status drives this UI from here.
    dispatch(clearReroute())
    dispatch(setOnboardVehicle(vehicle))
    dispatch(setOnboardTrip(trip))
    await dispatch(
      optimizeAlightFromTrip({
        // Rider-facing: this only holds their route a slot in the list and
        // wins its ties. Anything faster still ranks above it and is still
        // one tap away — the strict rule belongs on the automatic path above.
        keepRouteId,
        prefsOverride,
        to,
        trip,
        updateOnboardState: true,
        vehicle
      })
    )
  }
}

/**
 * Start GPS position tracking
 */
export function startPositionTracking() {
  return function (dispatch: any, getState: any) {
    // A replay plays its recorded track; the device's GPS never feeds it, and
    // nothing here would stop it when the track ends (75.29).
    if (isReplayActive()) return
    // The armed trip's watcher (65.2 B4) is let go here whatever path got a
    // trip this far — the armed start and beginGoMode stop it first; this is
    // the backstop (the onboard flow comes straight here). On the native
    // stream its handlers stay bound to the one watcher, so it is RE-armed
    // below with Go Mode's own; start/set-filter would keep the arm's.
    const armGps = releaseArmGps()
    // Native iOS shell: a continuous background-location stream replaces the
    // browser poll entirely. It keeps delivering fixes with the screen locked
    // (the whole reason the shell exists) at ~1/s — see native-gps.ts.
    if (hasNativeGps()) {
      const onNativePosition = (position: GeolocationPosition) => {
        if (!session.simulationActive) dispatch(handlePositionUpdate(position))
      }
      const onNativeError = (error: Error) => {
        if (!session.simulationActive) dispatch(setTrackingError(error as any))
      }
      // Arm — or RE-arm — the watcher at the filter this trip's current state
      // calls for. A live trip wants every fix; a trip that has already arrived
      // wants a coarse one, because the funnel added in Session 1.3 throttles
      // what we DO with fixes and does nothing at all about the chip that
      // produces them (2026-08-28: 5,318 post-arrival fixes over 88 parked
      // minutes, battery draw unchanged). This runs on every re-entry —
      // beginGoMode, a mid-trip swap, and the arrival branch below all come
      // back through here — and setNativeGpsDistanceFilter is a no-op when the
      // watcher already holds the requested filter, so a healthy stream is
      // never churned.
      const desiredFilter = nativeGpsDistanceFilterFor(
        getState().otp?.goMode?.arrivedAt != null
      )
      if (armGps.heldNative) {
        restartNativeGps(onNativePosition, onNativeError, {
          distanceFilter: desiredFilter
        })
      } else if (nativeGpsDistanceFilter() == null) {
        startNativeGps(onNativePosition, onNativeError, {
          distanceFilter: desiredFilter
        })
      } else {
        setNativeGpsDistanceFilter(
          desiredFilter,
          onNativePosition,
          onNativeError
        )
      }
      // Watchdog on the stream itself: a wedged watcher delivers no fix and no
      // error, so silence is the only symptom. Restart with the SAME handlers
      // after GPS_WATCHDOG_MS of quiet. Replaced (never stacked) on re-entry —
      // a mid-trip itinerary switch comes back through here.
      stopGpsWatchdog()
      lastFixAtMs = Date.now()
      nativeGpsRestartsSinceLastFix = 0
      session.gpsWatchdogIntervalId = setInterval(() => {
        if (session.simulationActive || !getState().otp?.goMode?.isActive)
          return
        const silenceMs = Date.now() - lastFixAtMs
        // Post-arrival the watcher is deliberately deaf: a parked phone under a
        // 50m filter delivers nothing, which reads to this check exactly like a
        // wedge. Restarting it would undo the idling and cost more battery than
        // never idling at all — so arrival suppresses the restart, and the next
        // trip re-arms the watcher by coming back through this function.
        if (
          !shouldRestartNativeWatcher({
            arrived: getState().otp?.goMode?.arrivedAt != null,
            maxFastRetries: GPS_WATCHDOG_MAX_FAST_RETRIES,
            restartsSinceLastFix: nativeGpsRestartsSinceLastFix,
            retryMs: GPS_WATCHDOG_RETRY_MS,
            silenceMs,
            watchdogMs: GPS_WATCHDOG_MS
          })
        ) {
          return
        }
        // console.warn feeds the debug-log sink (installGlobalErrorCapture),
        // so a remote device's wedge shows up in the jsonl with its timing.
        console.warn(
          `[Go Mode] GPS watchdog: no fix for ${Math.round(
            silenceMs / 1000
          )}s — restarting native watcher (attempt ${
            nativeGpsRestartsSinceLastFix + 1
          })`
        )
        // Reset the clock so a watcher that stays dead restarts once per
        // silence window, not on every poll.
        lastFixAtMs = Date.now()
        nativeGpsRestartsSinceLastFix += 1
        restartNativeGps(onNativePosition, onNativeError, {
          distanceFilter: nativeGpsDistanceFilterFor(false)
        })
      }, GPS_WATCHDOG_POLL_MS)
      // Ask for notification permission alongside the location prompt — trip
      // start is the moment the rider understands why. Fire-and-forget; alerts
      // fall back to in-app toasts if declined.
      if (hasNativeNotify()) ensureNativeNotifyPermission()
      return
    }

    if (!('geolocation' in navigator)) {
      // `message` here is diagnostic, NOT copy: it is a field of the synthetic
      // GeolocationPositionError this dispatches, and the only consumers are
      // the debug-log digest (`err:` in lib/util/debug-log.js) and
      // GoModeScreen, which renders its own already-localized sentence keyed
      // on `code` (0 -> "Unable to determine your location…"). Translating it
      // would translate the log and change nothing the rider reads, so it
      // stays English on purpose — see backlog 17.25.
      dispatch(
        setTrackingError({
          code: 0,
          message: 'Geolocation not supported',
          PERMISSION_DENIED: 1,
          POSITION_UNAVAILABLE: 2,
          TIMEOUT: 3
        } as GeolocationPositionError)
      )
      return
    }

    const options: PositionOptions = {
      enableHighAccuracy: true,
      maximumAge: 5000,
      timeout: 10000
    }

    // Use polling instead of watchPosition to avoid conflicts with react-map-gl
    const pollPosition = () => {
      // Skip real GPS updates while simulation is running
      if (session.simulationActive) return
      navigator.geolocation.getCurrentPosition(
        (position) => {
          // Double-check: simulation may have started while getCurrentPosition was pending
          if (session.simulationActive) return
          dispatch(handlePositionUpdate(tagBrowserPosition(position)))
        },
        (error) => {
          if (session.simulationActive) return
          dispatch(setTrackingError(error))
        },
        options
      )
    }

    // Initial position with 15s timeout
    let initialResolved = false
    const initialTimeout = setTimeout(() => {
      if (!initialResolved) {
        // Diagnostic, not copy — same reason as the `code: 0` error above:
        // GoModeScreen renders its own localized sentence for `code === 3`.
        dispatch(
          setTrackingError({
            code: 3,
            message: 'Initial GPS acquisition timed out',
            PERMISSION_DENIED: 1,
            POSITION_UNAVAILABLE: 2,
            TIMEOUT: 3
          } as GeolocationPositionError)
        )
      }
    }, 15000)

    navigator.geolocation.getCurrentPosition(
      (position) => {
        initialResolved = true
        clearTimeout(initialTimeout)
        // Skip if simulation started while waiting for initial GPS fix
        if (session.simulationActive) return
        dispatch(handlePositionUpdate(tagBrowserPosition(position)))
      },
      (error) => {
        initialResolved = true
        clearTimeout(initialTimeout)
        if (session.simulationActive) return
        dispatch(setTrackingError(error))
      },
      { ...options, timeout: 15000 }
    )

    // Set up polling interval. A mid-trip itinerary switch (rider switch or
    // missed-bus auto-update) re-enters here with a poll already running —
    // replace it, never stack a second one.
    if (session.gpsPollingIntervalId) {
      clearInterval(session.gpsPollingIntervalId)
      session.gpsPollingIntervalId = null
    }
    const state = getState()
    const interval = state.otp?.goMode?.tracking?.interval || 8000
    const intervalId = setInterval(pollPosition, interval)

    // Store interval ID in module-scoped variable for cleanup
    session.gpsPollingIntervalId = intervalId

    // Re-acquire position when tab regains focus (background tab suspension recovery)
    if (!session.visibilityChangeHandler) {
      session.visibilityChangeHandler = () => {
        if (
          document.visibilityState === 'visible' &&
          session.gpsPollingIntervalId
        ) {
          // Immediately poll position when returning from background
          pollPosition()
        }
      }
      document.addEventListener(
        'visibilitychange',
        session.visibilityChangeHandler
      )
    }
  }
}

/**
 * Handle a position update from GPS
 */
// Notification types worth a real phone push (vs in-app toast only). Kept tight
// so the rider's phone only buzzes for time-critical, act-now moments.
const PUSH_NOTIFICATION_TYPES = new Set<NotificationType>([
  'LEAVE_SOON',
  // The rider is somewhere else entirely — a shop, an office, a friend's
  // kitchen — with the phone in a pocket. A toast reaches nobody; this is the
  // whole delivery mechanism for the return half of a round trip.
  'LEAVE_FOR_RETURN',
  'CONNECTION_WARNING',
  'ARRIVING_STOP',
  'MISSED_BUS',
  // The rider's own bus closing on the boarding stop while they are still
  // walking or biking to it. Both stages are act-now: the rider asked to be
  // told, and a toast they cannot see from the pavement tells nobody.
  'BOARD_BUS_APPROACHING',
  'BOARD_BUS_ARRIVING',
  // The bus moved while the rider was on their way to it — the one thing they
  // cannot see from the pavement, and the reason they asked for this.
  'DEPARTURE_CHANGED',
  // Only the turns worth interrupting for; routine ones arrive as
  // UPCOMING_TURN, which is deliberately absent here and reaches the rider
  // through the silent turn card below instead. A paired watch gets one
  // vibration policy for the whole app, so restraint here IS the haptic design.
  'TURN_ALERT'
])

/**
 * Record an alert and, outside replay, actually raise it: the in-app toast and
 * its haptic, plus the phone's (and so the wrist's) system notification for the
 * types worth one.
 *
 * Lifted out of the tick's emission pass rather than copied, because the
 * post-arrival return countdown raises its alert from a different place in the
 * tick and everything that makes an alert behave — recording it always so
 * replay assertions and the debug stream see the sequence, suppressing the
 * real-world side effects during replay, and the `pushId` -> stable native id
 * hand-off — has to be the same in both.
 */
function emitNotification(
  dispatch: any,
  notification: NotificationEvent,
  config: any
): void {
  dispatch(addNotification(notification))
  if (isReplayActive()) return
  showNotification(
    notification,
    config || { enabled: true, soundEnabled: false, vibrationEnabled: true }
  )
  if (PUSH_NOTIFICATION_TYPES.has(notification.type)) {
    sendPush({
      // Almost always undefined — a one-off alert wants its own entry. An
      // alert that carries one (the ambiguous missed-bus outcome, the two
      // return-countdown alerts) is saying "replace/withdraw me by this id".
      id: notification.pushId,
      message: notification.message,
      priority: notification.priority === 'high' ? 1 : 0,
      title: notification.title
    })
  }
}

// -------------------------------------------------------------------------
// Round trip: the countdown that runs after the outbound trip has ended
// -------------------------------------------------------------------------

/**
 * How far ahead of `leaveByMs` the live refresh asks OTP to depart. The point
 * of the refresh is to catch the rider's own run running late or early, so the
 * query has to start a little BEFORE the planned departure or a run that has
 * slipped five minutes earlier is outside the answer.
 */
const RETURN_REFRESH_LEAD_MS = 5 * 60 * 1000

/**
 * Hand the two return alerts to the OS, dated.
 *
 * Belt and braces for a locked phone, and the reason `PushPayload.at` exists.
 * The tick-driven evaluator in {@link runReturnCountdown} is the primary path
 * and the only one that can react to a refreshed departure — but it only runs
 * while the JS layer is alive, and a rider at their destination pockets the
 * phone for an hour or three, long past the point where iOS has suspended the
 * WebView. These are scheduled at the SAME stable ids the evaluator posts
 * under, so whichever arrives second replaces the first rather than buzzing
 * the rider twice for one departure.
 *
 * Re-armed (cancel first, so a departure that moved out of the window leaves
 * nothing pending) whenever a refresh moves `leaveByMs`.
 */
async function armReturnPushes(
  plan: RoundTripPlan,
  nowMs: number
): Promise<void> {
  await cancelPush(RETURN_LEAVE_SOON_NOTIFICATION_ID)
  await cancelPush(RETURN_LEAVE_NOW_NOTIFICATION_ID)
  // Same words as the outbound LEAVE_SOON alert (notification-service's
  // `leaveInTitle` / `leaveNowTitle` — that builder's comment says it copied
  // this shape), so the two share one pair of keys and one translation. The
  // ↩ is the return marker, not copy, so it stays outside the message.
  const intl = notifyIntl()
  const soonAtMs = plan.leaveByMs - RETURN_LEAVE_SOON_MIN * 60000
  if (soonAtMs > nowMs) {
    await sendPush({
      at: soonAtMs,
      id: RETURN_LEAVE_SOON_NOTIFICATION_ID,
      message: '',
      priority: 1,
      title: `↩ ${intl.formatMessage(
        {
          defaultMessage: 'Leave in {minutes} min',
          id: 'components.GoMode.notify.leaveInTitle'
        },
        { minutes: RETURN_LEAVE_SOON_MIN }
      )}`
    })
  }
  if (plan.leaveByMs > nowMs) {
    await sendPush({
      at: plan.leaveByMs,
      id: RETURN_LEAVE_NOW_NOTIFICATION_ID,
      message: '',
      priority: 1,
      title: `↩ ${intl.formatMessage({
        defaultMessage: 'Leave now',
        id: 'components.GoMode.notify.leaveNowTitle'
      })}`
    })
  }
}

/**
 * The post-arrival tick of a ROUND TRIP, and the whole of what Go Mode still
 * does once the outbound trip is over: advance the countdown stage, raise at
 * most one alert on a stage transition, and fire the single live refresh of
 * the return plan when the departure comes into range.
 *
 * Every decision is in the pure evaluator (util/go-mode/round-trip.ts) so the
 * cadence is unit-testable and follows the simulated clock — the same shape as
 * the pacing card. This function is only the wiring.
 */
function runReturnCountdown(dispatch: any, getState: any, nowMs: number): void {
  const goMode = getState()?.otp?.goMode
  const plan: RoundTripPlan | null = goMode?.roundTrip ?? null
  if (!plan) return

  const prev: ReturnCountdownState | null = goMode.returnCountdown ?? null
  const decision = evaluateReturnCountdown(prev, {
    leaveByMs: plan.leaveByMs,
    nowMs
  })
  // Shallow compare, not a blind dispatch: post-arrival ticks run for hours and
  // an identical object every 30 s is a store write, a persistence write and a
  // re-render for nothing.
  if (
    !prev ||
    prev.stage !== decision.next.stage ||
    prev.leaveByMs !== decision.next.leaveByMs
  ) {
    dispatch(setReturnCountdown(decision.next))
  }

  if (decision.post) {
    const { post } = decision
    const soon = post.id === RETURN_LEAVE_SOON_NOTIFICATION_ID
    emitNotification(
      dispatch,
      {
        id: generateNotificationId('LEAVE_FOR_RETURN', soon ? 'soon' : 'now'),
        message: post.message,
        priority: 'high',
        // The stable native id: the OS-scheduled twin armed at arrival carries
        // the same one, so this REPLACES it instead of stacking.
        pushId: post.id,
        timestamp: new Date(nowMs),
        title: post.title,
        type: 'LEAVE_FOR_RETURN'
      },
      goMode.notifications
    )
  }

  // One live refresh per plan, inside the window. `shouldRefreshReturnPlan`
  // stays true for the whole window until `refreshedAtMs` lands in the store,
  // which is minutes after the first tick asked — so the in-flight flag on the
  // trip session is what keeps a 30 s cadence from firing thirty plans.
  if (!session.returnRefreshInFlight && shouldRefreshReturnPlan(plan, nowMs)) {
    session.returnRefreshInFlight = true
    dispatch(refreshReturnPlan())
  }
}

/**
 * Re-plan the return with live data as its departure comes into range, and
 * adopt a fresher run OF THE RIDER'S OWN ROUTE if there is one.
 *
 * An ISOLATED plan (fetchOnboardCandidatePlan): no shared currentQuery, no URL
 * change, no active-search churn — the rider may well be reading the planner
 * while this runs, and a background refresh must not redraw it.
 *
 * `pickRefreshedReturn` is deliberately narrower than the picker
 * `startReturnTrip` uses: a refresh may only move the rider to a different
 * DEPARTURE of the sequence they chose, never to a different route. When
 * nothing matches, the stored itinerary stands and `refreshedAtMs` is stamped
 * anyway so the window does not re-ask every 30 s for the next quarter hour.
 */
export function refreshReturnPlan() {
  return async function (dispatch: any, getState: any) {
    const state = getState()
    const plan: RoundTripPlan | null = state.otp?.goMode?.roundTrip ?? null
    if (!plan) {
      session.returnRefreshInFlight = false
      return
    }

    const { homeTimezone } = state.otp.config
    const nowMs = getCurrentTime().getTime()
    // Never into the past — OTP will not plan it — and otherwise a little
    // ahead of the departure, so a run that has slipped earlier is still in
    // the answer.
    const departAtMs = Math.max(nowMs, plan.leaveByMs - RETURN_REFRESH_LEAD_MS)
    const zoned = utcToZonedTime(departAtMs, homeTimezone)
    const { modes, modeSettings, numItineraries } = getBasePlanParts(state)
    const combo = {
      arriveBy: false,
      date: format(zoned, coreUtils.time.OTP_API_DATE_FORMAT),
      from: {
        lat: plan.destination.lat,
        lon: plan.destination.lon,
        name: plan.destination.name
      },
      modes,
      modeSettings,
      numItineraries,
      routingPreferences: state.otp.currentQuery?.routingPreferences,
      // The `Math.max` above can land this exactly on NOW, and flooring a
      // now-anchored request puts the refreshed return plan 0-59 s in the past
      // (18.4).
      time: format(zoned, GO_MODE_API_TIME_FORMAT),
      to: {
        lat: plan.origin.lat,
        lon: plan.origin.lon,
        name: plan.origin.name
      }
    }

    let itineraries: Itinerary[] = []
    try {
      const result = await dispatch(fetchOnboardCandidatePlan(combo))
      itineraries = result?.itineraries || []
    } catch {
      // fetchOnboardCandidatePlan never rejects; this is the belt for a
      // dispatch that throws before it. Keeping the planned departure is a
      // perfectly good outcome.
      itineraries = []
    } finally {
      session.returnRefreshInFlight = false
    }

    // The rider may have started the return, ended the trip, or had the plan
    // replaced while this was in flight. Identity is the check: the plan we
    // queried for has to still be the plan in the store.
    const after = getState().otp?.goMode
    if (!after?.isActive || after.roundTrip !== plan) return

    const settledMs = getCurrentTime().getTime()
    const picked = pickRefreshedReturn(itineraries, plan)
    const updated = picked ? withReturnItinerary(plan, picked, settledMs) : plan
    if (updated.refreshedAtMs == null) {
      // No usable match (or a candidate with no readable startTime). Stamp the
      // plan so the window closes; the rider keeps the departure they planned.
      dispatch(setRoundTrip({ ...plan, refreshedAtMs: settledMs }))
      // eslint-disable-next-line no-console
      console.log(
        '[go-mode] round trip: refresh kept the planned departure ' +
          `(${itineraries.length} candidates, none on ` +
          `${routeSequence(plan.returnItinerary) || 'walk'})`
      )
      return
    }
    dispatch(setRoundTrip(updated))
    const movedMin = Math.round((updated.leaveByMs - plan.leaveByMs) / 60000)
    // eslint-disable-next-line no-console
    console.log(
      '[go-mode] round trip: refreshed leaveBy=' +
        `${new Date(updated.leaveByMs).toISOString()} moved=${movedMin}min ` +
        `route=${routeSequence(updated.returnItinerary) || 'walk'}`
    )
    if (updated.leaveByMs !== plan.leaveByMs) {
      armReturnPushes(updated, settledMs)
    }
  }
}

/**
 * The rider tapped "Start return trip" on the countdown card.
 *
 * The return is a NEW one-way trip, not a phase of the old one: the outbound
 * trip is ended outright (which tears down its timers, its wrist cards and its
 * session), the planner's from/to are swapped so the app behind Go Mode
 * reflects where the rider is actually going, and the return itinerary enters
 * Go Mode through the same choke point as any other trip — with no `roundTrip`,
 * so it does not arrive with a countdown of its own.
 *
 * One fresh plan first, departing NOW, because the stored return itinerary was
 * planned hours ago against a schedule: `pickReturnItinerary` keeps the rider's
 * chosen route sequence when the fresh answer still has it. Robust to the fetch
 * coming back empty — the stored itinerary is the fallback, so the button
 * always does something.
 */
export function startReturnTrip() {
  return async function (dispatch: any, getState: any) {
    const state = getState()
    const plan: RoundTripPlan | null = state.otp?.goMode?.roundTrip ?? null
    if (!plan) return

    // The rider is acting on them right now; nothing pending is worth keeping.
    cancelPush(RETURN_LEAVE_SOON_NOTIFICATION_ID)
    cancelPush(RETURN_LEAVE_NOW_NOTIFICATION_ID)

    const { homeTimezone } = state.otp.config
    const nowMs = getCurrentTime().getTime()
    const zoned = utcToZonedTime(nowMs, homeTimezone)
    const { modes, modeSettings, numItineraries } = getBasePlanParts(state)
    const from = {
      lat: plan.destination.lat,
      lon: plan.destination.lon,
      name: plan.destination.name || 'Destination'
    }
    const to = {
      lat: plan.origin.lat,
      lon: plan.origin.lon,
      name: plan.origin.name || 'Origin'
    }

    let fresh: Itinerary[] = []
    try {
      const result = await dispatch(
        fetchOnboardCandidatePlan({
          arriveBy: false,
          date: format(zoned, coreUtils.time.OTP_API_DATE_FORMAT),
          from,
          modes,
          modeSettings,
          numItineraries,
          routingPreferences: state.otp.currentQuery?.routingPreferences,
          // Departing NOW (18.4).
          time: format(zoned, GO_MODE_API_TIME_FORMAT),
          to
        })
      )
      fresh = result?.itineraries || []
    } catch {
      fresh = []
    }

    const picked = pickReturnItinerary(fresh, plan.returnItinerary)
    const itinerary = picked || plan.returnItinerary
    if (!itinerary) return

    dispatch(endGoMode())
    // The planner behind Go Mode is now showing the OUTBOUND search. Swap it so
    // "back to the planner" is the return, not the trip that just finished. No
    // searchId: this sets the query, it does not run a search.
    dispatch(setQueryParam({ from, to }))
    await dispatch(beginGoMode(itinerary, { roundTrip: null }))
    dispatch(setMobileScreen(MobileScreens.GO_MODE))
    // eslint-disable-next-line no-console
    console.log(
      `[go-mode] round trip: return started fresh=${!!picked} ` +
        `route=${routeSequence(itinerary) || 'walk'}`
    )
  }
}

/**
 * The rider tapped "Continue to <next stop>" on the arrival card at a stop of a
 * multi-stop trip (backlog 43.1, "go mode does each leg at a time").
 *
 * The next segment is started the way a round trip's return is
 * (startReturnTrip): the segment just finished is ended outright — its timers,
 * wrist cards and session go with it, and the record shows one trip per
 * segment — and the next one enters Go Mode through the one choke point with
 * the plan carried forward. The stored segment was planned for a zero-minute
 * stay, so it is re-asked once, departing NOW from the stop, and the fresh
 * answer is taken only when it is still the rider's trip — same routes, same
 * way of riding (pickNextSegment); otherwise the stored segment stands and the
 * missed-bus handling moves it to the next departure. The button always does
 * something. The last segment carries the round trip's return, if
 * the rider asked for one.
 */
export function continueMultiStop() {
  return async function (dispatch: any, getState: any) {
    const state = getState()
    const plan: MultiStopPlan | null = state.otp?.goMode?.multiStop ?? null
    if (!hasNextSegment(plan)) return
    const nextIndex = (plan as MultiStopPlan).index + 1
    const segments = (plan as MultiStopPlan).segments
    const stored = segments[nextIndex]
    const legs = stored?.legs || []
    const fromPlace = legs[0]?.from
    const toPlace = legs[legs.length - 1]?.to
    if (!fromPlace || !toPlace) return

    const { homeTimezone } = state.otp.config
    const zoned = utcToZonedTime(getCurrentTime().getTime(), homeTimezone)
    const { modes, modeSettings, numItineraries } = getBasePlanParts(state)
    // A street-only segment (a bike or a walk to the stop) is asked as that
    // mode alone, so the answer has one to keep; a transit segment is asked
    // with the rider's modes and must come back on the same routes.
    const streetMode = segmentStreetMode(stored)
    let fresh: Itinerary[] = []
    try {
      const result = await dispatch(
        fetchOnboardCandidatePlan({
          arriveBy: false,
          date: format(zoned, coreUtils.time.OTP_API_DATE_FORMAT),
          from: {
            lat: fromPlace.lat,
            lon: fromPlace.lon,
            name: fromPlace.name
          },
          modes: streetMode ? [{ mode: streetMode }] : modes,
          modeSettings,
          numItineraries,
          routingPreferences: state.otp.currentQuery?.routingPreferences,
          // Departing NOW (18.4).
          time: format(zoned, GO_MODE_API_TIME_FORMAT),
          to: { lat: toPlace.lat, lon: toPlace.lon, name: toPlace.name }
        })
      )
      fresh = result?.itineraries || []
    } catch {
      fresh = []
    }
    // The rider may have ended the trip while the plan was in flight.
    if (getState().otp?.goMode?.multiStop !== plan) return

    const picked = pickNextSegment(fresh, stored)
    // Keep the rider's own label on the places OTP names by coordinate.
    const itinerary = picked
      ? withSegmentEndNames(picked, fromPlace.name, toPlace.name)
      : stored
    const isLast = nextIndex === segments.length - 1
    const next: MultiStopPlan = {
      ...(plan as MultiStopPlan),
      index: nextIndex,
      roundTrip: isLast ? null : (plan as MultiStopPlan).roundTrip ?? null
    }

    dispatch(endGoMode())
    await dispatch(
      beginGoMode(itinerary, {
        multiStop: next,
        roundTrip: isLast ? (plan as MultiStopPlan).roundTrip ?? null : null
      })
    )
    dispatch(setMobileScreen(MobileScreens.GO_MODE))
    // eslint-disable-next-line no-console
    console.warn(
      `[go-mode] multi-stop: segment ${nextIndex + 1} of ${segments.length} ` +
        `started fresh=${!!picked} route=${
          routeSequence(itinerary) || 'street'
        }`
    )
  }
}

/** A fresh segment plan with the stops' own names on its two ends. */
function withSegmentEndNames(
  itinerary: Itinerary,
  fromName?: string,
  toName?: string
): Itinerary {
  const legs = [...(itinerary.legs || [])]
  if (!legs.length) return itinerary
  if (fromName)
    legs[0] = { ...legs[0], from: { ...legs[0].from, name: fromName } }
  const last = legs.length - 1
  if (toName) {
    legs[last] = { ...legs[last], to: { ...legs[last].to, name: toName } }
  }
  return { ...itinerary, legs }
}

/**
 * Re-poll GTFS-realtime for the trip's upcoming transit legs so the trip
 * overview shows LIVE board/alight times mid-ride — not just the plan's
 * realtime-as-of-planning snapshot. For each transit leg from the current one
 * onward, fetch its trip schedule (findTrip carries per-stop realtimeArrival)
 * and read the live-or-scheduled epoch at the leg's board and alight stops.
 * Results are stored by leg index; TripSheet falls back to the plan's own leg
 * times for any leg without a live figure, so this only ever improves accuracy.
 */
export function refreshLiveLegTimes() {
  return async function (dispatch: any, getState: any) {
    const goMode = getState().otp?.goMode
    const itinerary: Itinerary | null = goMode?.activeItinerary
    if (!goMode?.isActive || !itinerary) return
    // Everything below is stored by leg INDEX after one await per leg, so a
    // plan swapped in meanwhile would receive this plan's times (and geometry
    // repairs) — 2026-10-26 12:14, the 12:53 D Line's times on the 12:20
    // plan's legs (backlog 72.1). Re-checked after every await.
    const planSig = itinerarySignature(itinerary)
    const stillCurrent = () =>
      liveTimesPlanStillCurrent(getState().otp?.goMode, planSig)

    const legs = itinerary.legs || []
    const currentLegIndex = goMode.routeMatch?.legIndex ?? 0
    const prevTimes: Record<number, LiveLegTime> = goMode.liveLegTimes || {}
    const liveTimes: Record<number, LiveLegTime> = {}
    const nowMs = getCurrentTime().getTime()
    const lp = goMode.tracking?.lastPosition
    const lastPos = lp
      ? { lat: lp.coords.latitude, lon: lp.coords.longitude }
      : null

    const riding = goMode.riding
    for (let i = currentLegIndex; i < legs.length; i++) {
      const leg: any = legs[i]
      if (!leg?.transitLeg) continue
      // convertGraphQLResponseToLegacy keeps leg.trip.gtfsId and also adds a
      // top-level leg.tripId; accept either. For the leg the rider is
      // verifiably aboard, the sticky riding fact wins: they may be on a
      // different run of the route than the plan boarded (earlier bus), and
      // the times shown must be THEIR bus's, not the planned one's.
      const tripId =
        (riding?.legIndex === i && riding.tripId) ||
        leg.trip?.gtfsId ||
        leg.tripId
      if (!tripId) continue

      // findTrip is noThrottle and idempotent; it refreshes the cached trip
      // (with current realtimeArrival) in transitIndex.trips[tripId].
      await dispatch(findTrip({ tripId }))
      // The plan changed (or the trip ended) while this answer was in flight:
      // nothing gathered here belongs to what is installed now.
      if (!stillCurrent()) return
      const trip = getState().otp?.transitIndex?.trips?.[tripId]

      // Heal a leg whose plan geometry is missing (the onboard flow builds one
      // with empty points when its trip fetch fails): the trip record fetched
      // above carries the full shape, so slice it to the leg and repair. Until
      // this lands, handlePositionUpdate holds route matching entirely — see
      // assessMatchTrust — so this dispatch is what ends that hold.
      if (!legGeometryUsable(leg) && trip?.geometry?.points) {
        const repaired = sliceTripGeometryForLeg(trip.geometry.points, leg)
        if (repaired) {
          dispatch(repairLegGeometry({ legGeometry: repaired, legIndex: i }))
        }
      }

      const stopTimes = trip?.stopTimes || []
      if (!stopTimes.length) continue

      // Where this bus actually is, but ONLY for the leg the rider is
      // verifiably aboard. With it, a stop that has no realtime is projected
      // forward from the bus's current position instead of falling back to an
      // absolute timetable moment that has already passed. For a leg not yet
      // boarded there is no such anchor and the timetable is the honest answer.
      // Keyed on the TRIP, not the leg index. The onboard "I'm already on a
      // bus" flow sets riding.legIndex to -1 until a route match exists
      // (setRiding at :3954 and :4184 both pass routeMatch?.legIndex ?? -1), so
      // a legIndex test is false exactly when the rider is most certainly
      // aboard — the projection below never fired on the flow it was built for.
      // tripId is set at every setRiding call site, and these stopTimes ARE
      // that trip's, so matching on it is both correct and stricter.
      const anchor =
        riding?.tripId && riding.tripId === tripId
          ? {
              nextStopId: goMode.vehicleMatch?.match?.nextStopId ?? null,
              nowMs,
              userPos: lastPos
            }
          : null

      // Merge each field against its previous value so a realtime dropout
      // (liveStopArrival falling back to the schedule) can never walk a
      // displayed time backwards or keep styling it live.
      const prev = prevTimes[i]
      const alight = mergeLiveTimePoint(
        prev?.alightEpoch != null
          ? {
              epoch: prev.alightEpoch,
              isFloor: prev.alightIsFloor,
              realtime: prev.alightRealtime ?? prev.realtime
            }
          : null,
        // The feed reads the bus's NEXT stop as the timetable under an
        // UPDATED flag while later stops keep the delay (57.1).
        tripQueryAlightPoint(
          stopTimes,
          leg.to?.stop?.gtfsId,
          leg.to?.name,
          anchor
        ),
        nowMs
      )
      // "Always prio the real times" (rider, 2026-09-21). The boarding stop is
      // polled separately (findStopTimesForStop -> transitIndex.stops[...]),
      // and on 09-21 08:26:24 that poll held a +5m27s prediction for the very
      // trip whose own query was publishing the SCHEDULE under an UPDATED
      // flag. When the stop poll has a live departure for THIS trip it wins;
      // the merge below is unchanged, so the monotonic display guarantees and
      // the isFloor/projected honesty are the same as they ever were.
      // Backlog 21.1; every rule lives in util/go-mode/board-departure.ts.
      const boardStopId = leg.from?.stop?.gtfsId
      const boardResolution = resolveBoardDeparture({
        nowMs,
        stopData: boardStopId
          ? getState().otp?.transitIndex?.stops?.[boardStopId]
          : null,
        tripId,
        // The trip query's timetable is never published as live (26.1).
        tripPoint: tripQueryBoardPoint(
          stopTimes,
          leg.from?.stop?.gtfsId,
          leg.from?.name,
          anchor
        )
      })
      // ...and when even the stop poll has nothing live to say, a "realtime"
      // board time already minutes in the past is still not a wait. Backlog
      // 17.18: the feed publishes a prediction for a from-stop the bus has
      // already passed, one per itinerary swap, and `boardRealtime` alone makes
      // it look like a live departure. Demoted — not deleted — when the bus's
      // OWN record places it short of the stop and the rider is not aboard;
      // every wait-quoting surface already refuses a floored point (17.6). The
      // rule and the measurement are in util/go-mode/board-departure.ts.
      const lastBoardVehicle = session.lastBoardVehicle
      const boardVehicleForLeg =
        lastBoardVehicle && lastBoardVehicle.tripId === tripId
          ? findVehicleForTrip([lastBoardVehicle.vehicle], tripId, nowMs)
          : null
      const boardPoint =
        boardResolution.point &&
        realtimeBoardIsSpent(boardResolution.point, nowMs, {
          boardStopId: boardStopId ?? null,
          riderAtBoardStop:
            lastPos && leg.from?.lat != null && leg.from?.lon != null
              ? calculateDistance(
                  lastPos.lat,
                  lastPos.lon,
                  leg.from.lat,
                  leg.from.lon
                ) <= RIDER_AT_BOARD_STOP_M
              : false,
          riding: riding?.legIndex === i || riding?.tripId === tripId,
          vehicle: boardVehicleForLeg
            ? {
                ageSec: boardVehicleForLeg.ageSec,
                distanceToBoardStopM:
                  leg.from?.lat != null && leg.from?.lon != null
                    ? calculateDistance(
                        boardVehicleForLeg.vehicle.lat,
                        boardVehicleForLeg.vehicle.lon,
                        leg.from.lat,
                        leg.from.lon
                      )
                    : null,
                nextStopId: boardVehicleForLeg.vehicle.nextStopId ?? null,
                passedBoardStop: vehiclePassedStopOnTrip(
                  tripStopIdsInOrder(trip ?? null),
                  boardStopId ?? null,
                  boardVehicleForLeg.vehicle.nextStopId ?? null
                )
              }
            : null
        })
          ? demoteSpentBoardPoint(boardResolution.point)
          : boardResolution.point
      const board = mergeLiveTimePoint(
        prev?.boardEpoch != null
          ? {
              epoch: prev.boardEpoch,
              isFloor: prev.boardIsFloor,
              realtime: prev.boardRealtime ?? prev.realtime
            }
          : null,
        boardPoint,
        nowMs
      )
      // The instrument, not the fix: record the gap so the OTP-side question
      // (why the two queries disagree) is measurable on the next ride.
      if (boardSourcesDisagree(boardResolution)) {
        dispatch(
          recordBoardTimeDisagreement({
            deltaMs: boardResolution.disagreementMs as number,
            legIndex: i,
            stopEpoch: boardResolution.stopEpoch,
            stopId: boardStopId ?? null,
            tripEpoch: boardResolution.tripEpoch,
            tripId
          })
        )
      }
      if (alight || board) {
        liveTimes[i] = {
          alightEpoch: alight?.epoch ?? null,
          // mergeLiveTimePoint says when it RAISED a stale value to `now`.
          // That is a bound, not a prediction, and carrying it here is what
          // keeps it out of the trip sheet's wait arithmetic (backlog 17.6).
          alightIsFloor: !!alight?.isFloor,
          alightProjected: !!alight?.projected,
          alightRealtime: !!alight?.realtime,
          boardEpoch: board?.epoch ?? null,
          boardIsFloor: !!board?.isFloor,
          boardProjected: !!board?.projected,
          boardRealtime: !!board?.realtime,
          // Which of OTP's two answers the published epoch came from. Truthful
          // after the merge: "stop" only when the merge actually took the
          // stop-level point (backlog 21.1).
          boardSource: publishedBoardSource(
            board,
            boardResolution,
            prev?.boardSource
          ),
          realtime: !!(alight?.realtime || board?.realtime)
        }
      }
    }

    if (!stillCurrent()) return
    dispatch(setLiveLegTimes(liveTimes))
  }
}

/**
 * Move the trip on to `legIndex`. Side-effectful — it clears the anchored
 * departure, swaps vehicle tracking, and restarts the position watcher at the
 * new leg's polling rate — so it must run once per leg; `session.lastTransitionedLegIndex`
 * is the guard, and setting it here is what keeps the automatic path from
 * re-running the same transition on the following tick.
 *
 * Both the GPS-driven transition and the rider's manual "I got off here" come
 * through this. Manual advances stick: matchPositionToRoute only ever searches
 * forward from the current leg, so the matcher cannot pull the trip back.
 */
export function advanceToLeg(legIndex: number) {
  return function (dispatch: any, getState: any) {
    const goMode = getState().otp?.goMode
    const itinerary: Itinerary | null = goMode?.activeItinerary
    if (!goMode?.isActive || !itinerary) return
    const legs = itinerary.legs || []
    if (legIndex < 0 || legIndex >= legs.length) return

    session.lastTransitionedLegIndex = legIndex
    dispatch(transitionLeg({ legIndex }))

    // New leg = new upcoming boarding = a fresh auto-anchor decision — unless
    // the bus the rider picked is still the one ahead (82.1): the first tick of
    // the picked plan itself makes this step when a walk comes before the ride.
    if (
      !session.riderPickedTripId ||
      !tripIdsMatch(
        nextBoardingTripId(legs, legIndex),
        session.riderPickedTripId
      )
    ) {
      session.riderPickedTripId = null
      session.manualDepartureLock = false
    }
    session.lastAutoAnchorMs = null
    // And a fresh departure baseline. The boardingKey carries the leg index so
    // this is belt-and-braces, but it keeps a finished boarding's figures from
    // riding along for the rest of the trip.
    session.lastDepartureBaseline = null
    // A new leg is also a fresh quiet-replan slate — an egress leg must not
    // inherit the access leg's miss streak.
    session.quietReplanMissStreak = 0
    // Same reasoning for the deviation smoother: the previous leg's distance
    // says nothing about the new leg's geometry.
    session.prevDistanceFromRoute = null
    session.deviatedSince = null
    // And the same reasoning, one step further out, for the off-route alert —
    // see the stamp in startGoModeTracking.
    session.geometryChangedAtMs = getCurrentTime().getTime()

    // Update tracking interval for new leg
    const newLeg = legs[legIndex]
    const newInterval = getTrackingIntervalForLeg(newLeg)
    dispatch(updateTrackingInterval({ interval: newInterval }))

    // Vehicle tracking follows the NEW leg, never the old one. Reading the leg
    // being left from routeMatch.legIndex misses: by the time a GPS-driven
    // transition dispatches, the matcher has usually already moved to the new
    // leg, so `previousLeg` reads as the BIKE leg and the transit teardown is
    // skipped. That is the 8/9 leak — the confirmed match for vehicle 1:8150
    // outlived the 19:27:43 alight by 90 s and the onboard flow then adopted it
    // as proof the rider was still aboard. A non-transit leg has no vehicle to
    // track, which is all this needs to know.
    const newLegRouteId = getLegRouteId(newLeg)
    if (newLeg?.transitLeg && newLegRouteId) {
      // ...and the MATCH follows it too (67.2). A same-stop change from one
      // transit leg to another never passes through stopVehicleTracking, so
      // without this the old route's match rides onto the new leg: on
      // 2026-10-20 the 94's confirmed 1:2015 outlived TRANSITION_LEG 1 at
      // 09:35:56 and every Gold Line poll refreshed it against the 1:905 feed,
      // found nothing and returned — the train the rider sat on for 21 minutes
      // was never matched. Clearing also re-arms the boarding prompt, which
      // startVehicleTracking then re-stamps for this leg. An interlined leg is
      // the same bus under a new number, so its match stands.
      if (!matchFollowsRoute(goMode.vehicleMatch?.match, newLegRouteId, legs)) {
        dispatch(clearVehicleMatch())
      }
      dispatch(startVehicleTracking(newLegRouteId))
    } else if (
      goMode.vehicleMatch?.match ||
      goMode.vehicleMatch?.trackedRouteId
    ) {
      dispatch(stopVehicleTracking())
    }

    // Restart tracking with new interval (but not during simulation)
    if (!session.simulationActive) {
      if (session.gpsPollingIntervalId) {
        clearInterval(session.gpsPollingIntervalId)
        session.gpsPollingIntervalId = null
      }
      dispatch(startPositionTracking())
    }
  }
}

/**
 * Progress along the leg the trip has actually REACHED, for the boarding-stop
 * term of `shouldTransitionToNextLeg`.
 *
 * The stored match is last tick's, and once the matcher nominates the transit
 * leg it is the transit leg it speaks about — so it only answers this question
 * while its own legIndex is still the transitioned one. Null (unknown) in
 * every other case, which the gate reads as "nothing to say" rather than as a
 * reason to refuse; a refused nomination is re-matched over the reached legs,
 * so in the ordinary flow the number is there on the next tick.
 */
function accessProgressOf(goMode: any, transitionedLegIndex: number) {
  const match = goMode?.routeMatch
  if (!match || match.legIndex !== transitionedLegIndex) return null
  const progress = Number(match.progressAlongLeg)
  return Number.isFinite(progress) ? progress : null
}

/**
 * The riding fact as the leg transition reads it (backlog 77.2): which
 * transit leg it names, whether that leg's bus is still matched to the rider,
 * and whether the bus has gone past the leg's alight stop. Read once per tick
 * from the tick's own `goMode` snapshot — before advanceToLeg can clear the
 * fact — so BOTH gate calls in handlePositionUpdate see the same answer.
 * `session.vehicleCompany` is last tick's company record, which is the newest
 * judgement there is at that point of the tick.
 */
function ridingLegGateOf(goMode: any, legs: any[]) {
  const riding = goMode?.riding ?? null
  const ridingLegIndex = ridingTransitLegIndex(legs, riding)
  // Buses the rider rode and has since left, by trip — a fact the tick
  // cleared, an early alight, a recorded alight. Legs the trip has not
  // reached can still be among them when the trip lagged behind the rider.
  const riddenLegIndexes = [
    session.clearedRiding?.tripId,
    goMode?.earlyAlight?.tripId,
    goMode?.alightedFrom?.tripId
  ]
    .filter((tripId): tripId is string => !!tripId)
    .map((tripId) =>
      legs.findIndex(
        (l: any) => l?.transitLeg && tripIdsMatch(legTripId(l), tripId)
      )
    )
    .filter((i) => i >= 0)
  if (ridingLegIndex < 0) return { legs, riddenLegIndexes, ridingLegIndex }
  const match = goMode?.vehicleMatch?.match ?? null
  return {
    legs,
    riddenLegIndexes,
    ridingLegIndex,
    ridingVehicleMatched: ridingVehicleStillMatched({
      company: session.vehicleCompany,
      match,
      riding
    }),
    ridingVehiclePassedAlight: vehiclePassedLegEnd(match, legs[ridingLegIndex])
  }
}

export function handlePositionUpdate(position: GeolocationPosition) {
  return function (dispatch: any, getState: any) {
    // 75.1: a fix with no usable coordinates is not a position. Every source
    // comes through here — the native watcher, the browser poll, the GPS sim
    // and trip replay — and one `{latitude: NaN, longitude: NaN}` stored as
    // tracking.lastPosition took the whole app to its error boundary mid-trip
    // (MapLibre: `Invalid LngLat object: (NaN, NaN)`). Turned away BEFORE the
    // heartbeats below on purpose: a watcher delivering only garbage is as
    // dead as a silent one, so the watchdog may restart it and the live board
    // timer keeps the board moving.
    if (!isUsableFix(position)) {
      noteRejectedFix(position)
      return
    }
    // Heartbeat for the native GPS watchdog — wall clock, unconditionally:
    // ANY position arriving proves the stream is alive, and with it that the
    // last restart worked, which is what returns the watchdog to its ordinary
    // budget after a run of fast retries.
    lastFixAtMs = Date.now()
    nativeGpsRestartsSinceLastFix = 0
    // ...and for the live board timer, which stands aside while fixes flow.
    // Not shared with lastFixAtMs: a watchdog restart resets that one. A
    // held coarse fix (80.1, below) does not count: it is held before the
    // tick's board poll, so the timer must keep the board moving through a
    // run of them exactly as it does through silence.
    const holdCoarseFix = isCoarseFix(position) && session.lastUsableFix != null
    if (!holdCoarseFix) session.lastPositionTickAt = Date.now()

    const state = getState()
    const goMode = state.otp?.goMode
    const ui = state.otp?.ui
    const intl =
      ui?.locale && ui?.localizedMessages
        ? createIntl(
            { locale: ui.locale, messages: ui.localizedMessages },
            intlCache
          )
        : undefined

    if (!goMode?.isActive) {
      return
    }

    // The post-arrival idle cadence, applied where the fixes land.
    // UPDATE_TRACKING_INTERVAL sizes the browser poll and nothing else: inside
    // the iOS shell the native watcher streams on its own terms (native-gps.ts
    // asks for distanceFilter: 0 so vehicle matching sees every fix), so on the
    // phone — the only place this bug has ever bitten — the tapered interval is
    // advisory unless the funnel enforces it. On 2026-08-28 that stream kept
    // delivering ~1 fix/s for 88 minutes past the arrival card: 5,318
    // positions, and with them 5,319 route matches and 5,319 progress
    // recomputations. Judged on the fix's own timestamp, not the wall clock, so
    // a replayed ride tapers exactly where the live one did.
    if (goMode.arrivedAt != null) {
      // The baseline falls back to the ARRIVAL ITSELF, not to Infinity.
      //
      // `session.lastArrivedFixMs` lives on the trip session, which is a
      // module-level object rebuilt from scratch on every page load, while
      // `arrivedAt` lives in the store and now survives one (cb453726). Null
      // therefore means two different things: "the first fix since we arrived",
      // and "a re-mount threw the baseline away". Reading it as Infinity waved
      // both through — harmless once, but on a phone that re-mounts twice in
      // 41 s, as this one did on 2026-08-31, it is a free full tick per mount
      // and the funnel visibly does not hold. Arrival is the true zero for
      // this taper, and it is the one the store remembers.
      const baselineMs = session.lastArrivedFixMs ?? goMode.arrivedAt
      const sinceLastFixMs = position.timestamp - baselineMs
      // A device clock that steps backwards reads as a fresh fix rather than
      // jamming the gate shut for as long as the skew lasts.
      if (sinceLastFixMs >= 0 && sinceLastFixMs < ARRIVED_TRACKING_INTERVAL_MS)
        return
      session.lastArrivedFixMs = position.timestamp
    }

    // 80.1: a fix this coarse cannot overrule a usable one. It is stored —
    // the blue dot draws its circle, and the readers with their own accuracy
    // guard (replan origin, onboard confirm, auto-arm) judge it for
    // themselves — but it cannot move the trip. Its radius is wider than
    // every off-route, boarding and leg-end threshold, so the route match it
    // would produce says nothing: on 2026-12-22 a 1129 m fix 226 m from the
    // stop flipped a rider standing there to `deviated`, and a 1414 m fix
    // 22 m from the Orange Line shape fired TRANSITION_LEG 4 min 44 s before
    // boarding. So no match, no leg change, no riding decision, no progress,
    // status or alerts, and no stale start-origin check; the trip holds what
    // the last usable fix gave it.
    //
    // Only once there IS a usable fix to hold. Before the first one the tick
    // runs as it always has, because the trip-start coarse fix already has
    // its own handling: the missed-bus notice goes out on the clock at once
    // and the re-plan waits for a usable origin or takes the planner's (51.3,
    // replan-origin-accuracy-1013). A phone that never gets a fine fix
    // (Precise Location off) therefore keeps today's behaviour rather than
    // freezing.
    if (holdCoarseFix) {
      dispatch(updatePosition(position))
      noteHeldCoarseFix(position)
      return
    }
    const priorUsableFix = session.lastUsableFix
    if (!isCoarseFix(position)) session.lastUsableFix = position

    // During the "I'm on the bus" onboard flow there is no active itinerary
    // yet; still record position so vehicle discovery and schedule anchoring
    // (alight-optimizer) can use the rider's location.
    if (!goMode.activeItinerary) {
      dispatch(updatePosition(position))
      return
    }

    dispatch(updatePosition(position))

    // The first fix of a trip is also the first chance to ask whether the plan
    // just installed even starts where the rider is (12.13): beginGoMode asks
    // too, but on a fresh start it can get there before any fix exists. Returns
    // on its first line unless a plan installation is actually waiting on an
    // answer, which on all but one tick of a trip it is not.
    dispatch(recoverStaleStartOrigin())

    const currentPosition: LatLngArray = [
      position.coords.latitude,
      position.coords.longitude
    ]

    const itinerary = goMode.activeItinerary
    const currentLegIndex = goMode.routeMatch?.legIndex || 0

    // The rider's OWN ground step since the last fix. `goMode` was read before
    // this tick's updatePosition dispatch, so tracking.lastPosition is still
    // the previous fix. Null on the first fix of a session, where there is no
    // step to measure and the matcher is ungated anyway. When that previous
    // fix was a held coarse one (80.1) the step is measured from the last
    // usable fix instead — from the coarse fix, the first good fix after it
    // would be credited with a kilometre-scale step nobody took.
    const storedFix = goMode.tracking?.lastPosition
    const previousFix =
      priorUsableFix && isCoarseFix(storedFix) ? priorUsableFix : storedFix
    const movedSinceFixM =
      previousFix?.coords?.latitude == null ||
      previousFix?.coords?.longitude == null
        ? null
        : calculateDistance(
            previousFix.coords.latitude,
            previousFix.coords.longitude,
            currentPosition[0],
            currentPosition[1]
          )

    // Match position to route
    let routeMatch = matchPositionToRoute(
      currentPosition,
      itinerary.legs,
      currentLegIndex,
      // Last tick's match, so a self-overlapping shape cannot flip between two
      // near-tied candidates and invent hundreds of metres of progress.
      // Already in the store; no new state needed.
      goMode.routeMatch,
      // The fix's OWN clock, matching the arrival taper above, so a replayed
      // ride gates exactly where the live one did. Deliberately NOT
      // previousMatchMs: that defaults to previousMatch.matchedAtMs, which the
      // matcher stamps and the store carries, and which is the moment the held
      // projection was ESTABLISHED. Feeding tracking.lastPosition.timestamp
      // instead would advance every tick — including through a
      // matchTrust.provisional hold, where the match does not move — freezing
      // the budget at ~1 s and stranding the rider on a stale point.
      {
        accuracyM: position.coords.accuracy,
        // Without this the jump budget is a mode ceiling and nothing else, and
        // a stationary rider on a bike leg is allowed 15 m/s of projection
        // movement they never made (2026-09-01, twice).
        movedSinceFixM,
        nowMs: position.timestamp
      }
    )

    if (!routeMatch) {
      dispatch(updateRouteMatch(routeMatch))
      return
    }

    // ONE current leg, not two.
    //
    // The matcher nominates a leg; TRANSITION_LEG decides. Those were two
    // independent answers to the same question, and the store held whichever
    // was written last — which is always the matcher, every tick. On
    // 2026-09-01 ride 2 the matcher moved to the Orange Line leg at 10:37:33
    // (810 m off it, `isOnRoute: false`) and TRANSITION_LEG did not follow
    // until 10:42:09, so for 4m36s the progress producer, the deviation
    // detector and the riding decision all ran against a bus polyline while
    // the trip believed it was still on the bike leg (backlog 6.3).
    //
    // So the nomination is put to the gate FIRST, and a refused nomination is
    // not stored: the match is re-taken over the legs the trip has actually
    // reached. The gate is re-asked from scratch every tick — this holds
    // nothing shut, it only declines to act early. `advanceToLeg` below then
    // sees an accepted match, unchanged.
    const transitionedLegIndex = session.lastTransitionedLegIndex ?? 0
    const ridingLegGate = ridingLegGateOf(goMode, itinerary.legs)
    if (
      routeMatch.legIndex > transitionedLegIndex &&
      !shouldTransitionToNextLeg(routeMatch, transitionedLegIndex, {
        ...ridingLegGate,
        // Last tick's stored match, and only while it still speaks about the
        // leg the trip has actually reached: that is the access-leg progress
        // the arrival term judges. Read from the tick's own `goMode`
        // snapshot, so BOTH gate calls below see the same number.
        accessLegProgress: accessProgressOf(goMode, transitionedLegIndex),
        boardEpoch: goMode.liveLegTimes?.[routeMatch.legIndex]?.boardEpoch,
        isRiding: goMode.riding?.legIndex === routeMatch.legIndex,
        nowMs: getCurrentTime().getTime(),
        riderPosition: currentPosition,
        riderSpeedMps: position.coords.speed ?? null,
        targetLeg: itinerary.legs[routeMatch.legIndex]
      })
    ) {
      routeMatch =
        matchPositionToRoute(
          currentPosition,
          // Sliced from the FRONT, so every legIndex the matcher returns is
          // still an index into itinerary.legs.
          itinerary.legs.slice(0, transitionedLegIndex + 1),
          Math.min(currentLegIndex, transitionedLegIndex),
          goMode.routeMatch,
          // Same gate as the nomination above, `movedSinceFixM` included.
          // Both calls measure from the same held match, so the rider's step
          // is not counted twice — but leaving it off here dropped the
          // unaccounted-ground accumulator on every tick the gate refused,
          // and that accumulator is the evidence that later releases a held
          // projection. A rider cycling toward the stop while the matcher
          // nominates the bus leg early would arrive with none of the ground
          // they had covered on the record.
          {
            accuracyM: position.coords.accuracy,
            movedSinceFixM,
            nowMs: position.timestamp
          }
        ) ?? routeMatch
    }

    // A match that had to see THROUGH a transit leg with unusable geometry is
    // no statement about where the rider is: the matcher silently skips such
    // legs and lands on whatever geometry remains. On 2026-08-27 that meant
    // five ticks pinned to a far-away point, a bogus "121m from route" push
    // and a 16-point progress jump while the trip fetch was failing. Holding
    // the PREVIOUS match is also what protects next tick's anchor — the
    // matcher only searches forward from routeMatch.legIndex, so storing a
    // blind cross-leg match would bake the jump in with no way back. Only the
    // live-times poll (the healing path — it re-fetches the trip and repairs
    // the leg's geometry) runs while the hold is on.
    const matchTrust = assessMatchTrust(
      itinerary.legs,
      currentLegIndex,
      routeMatch.legIndex
    )
    if (matchTrust.provisional) {
      if (session.matchHeldSinceMs == null) {
        session.matchHeldSinceMs = Date.now()
        // eslint-disable-next-line no-console
        console.log(
          '[go-mode] holding route match: unsettled geometry on leg(s) ' +
            matchTrust.unsettledLegIndexes.join(', ')
        )
      }
      // In a replay too (75.32): the trip answers are recorded.
      const heldPollAtMs = liveLegTimesPollDue(getCurrentTime().getTime())
      if (heldPollAtMs != null) {
        session.lastLiveLegTimesAt = heldPollAtMs
        dispatch(refreshLiveLegTimes())
      }
      return
    }
    if (session.matchHeldSinceMs != null) {
      // eslint-disable-next-line no-console
      console.log(
        `[go-mode] route match resumed after ${Math.round(
          (Date.now() - session.matchHeldSinceMs) / 1000
        )}s geometry hold`
      )
      session.matchHeldSinceMs = null
    }

    dispatch(updateRouteMatch(routeMatch))

    const matchedLeg: any = itinerary.legs[routeMatch.legIndex]
    const riding = goMode.riding
    const nowForRiding = getCurrentTime().getTime()

    // ── The leg the RIDDEN BUS is on, and the rider's position on it ─────────
    //
    // Backlog 23.2 / 22.1, both the same question: how is "aboard" judged on a
    // leg the rider has not reached? `riding.legIndex` cannot answer it — the
    // rider's own "I'm on the bus" stamps whatever leg the matcher was on, and
    // on 2026-09-21 ride 1 that was leg 0, the BIKE leg. So resolve the leg
    // from the trip the fact names (ridingTransitLegIndex), and when that is
    // not the leg the matcher favours, take a second match against it. That
    // match is what the off-route clock is measured on (decideRiding below),
    // and it is what makes a confirmed boarding on an access leg mean anything
    // at all.
    //
    // Costs one extra projection per tick, and only while the two disagree.
    const ridingLegIndex = ridingTransitLegIndex(itinerary.legs, riding)
    const ridingCorridor =
      ridingLegIndex >= 0 &&
      ridingLegIndex !== routeMatch.legIndex &&
      ridingFactIsEvidenced(riding)
        ? matchPositionToRoute(
            currentPosition,
            itinerary.legs.slice(0, ridingLegIndex + 1),
            ridingLegIndex,
            null,
            {
              accuracyM: position.coords.accuracy,
              movedSinceFixM,
              nowMs: position.timestamp
            }
          )
        : null

    // The ridden bus's own next stop, as its feed record currently has it —
    // the fourth gate on aboardBeforeLegStart. Only the match that speaks for
    // the boarded bus may supply it.
    const ridingMatchForAnchor = goMode.vehicleMatch?.match
    const ridingNextStopId =
      ridingMatchForAnchor != null &&
      (ridingMatchForAnchor.tripId === riding?.tripId ||
        (riding?.vehicleId != null &&
          ridingMatchForAnchor.vehicleId === riding.vehicleId))
        ? ridingMatchForAnchor.nextStopId ?? null
        : null

    // Aboard, and short of the stop this leg starts at (22.1). Read by the
    // status, the deviation card and the map — one answer, computed once.
    const aboardBeforeLeg = aboardBeforeLegStart({
      legs: itinerary.legs,
      riding,
      routeMatch,
      vehicleNextStopId: ridingNextStopId
    })
    // Once the rider has arrived the trip is over, and neither of the two
    // side-effectful blocks below has anything left to decide. The quiesce
    // further down already stops notifications, reroutes and polling, but it
    // sits BELOW these, so on 2026-08-27 a finished trip went on maintaining
    // riding state and advancing legs for four and a half hours — through the
    // rider's drive home, where it chased a leg 9.9km away at 18 m/s. Position,
    // route match and progress still update above, so the map stays honest
    // while the arrival card is up; only the decisions stop.
    const alreadyArrived = goMode.arrivedAt != null

    // ORDER MATTERS: the leg transition runs BEFORE the riding update.
    //
    // It used to be the other way round, and the two disagreed about what tick
    // they were in. SET_RIDING advanced riding.legIndex to the new leg, and
    // TRANSITION_LEG's alight test is `legIndex > state.riding.legIndex`
    // (reducers/go-mode.ts) — which was then false, so on a transit-to-transit
    // transfer riding was never cleared and alightedFrom was never recorded.
    // The 2026-08-27 Gold Line transition inherited the falsely-boarded 94's
    // tripId, vehicleId and boardedAt, and the record claimed a Gold Line train
    // identified by a Minneapolis bus. Transitioning first means the alight
    // test sees the riding fact from the leg the rider is actually leaving.
    //
    // The basis for "have we already advanced onto this leg" is the leg the
    // trip actually TRANSITIONED to, not the matcher's last projection. Those
    // were the same number until 3f5d5b95 gave the transition a way to say no:
    // an access leg and the transit leg after it share an endpoint, so a rider
    // waiting at the stop projects onto the bus leg while the bus is still
    // minutes out, and the board-time gate refuses. But updateRouteMatch above
    // has already stored legIndex 1, so the NEXT tick reads previousLegIndex 1,
    // `match.legIndex <= currentLegIndex` short-circuits ahead of the gate, and
    // the refusal becomes permanent — the gate never gets asked again, not even
    // once the rider is aboard.
    //
    // The 2026-07-29 Orange Line replay shows the whole cost: the rider reached
    // the platform at 17:19:43 for a 17:26 bus, 77 s outside the five-minute
    // window, and advanceToLeg never ran for the rest of the ride. That is the
    // only place startVehicleTracking is called for a mid-trip transit leg, so
    // vehicle tracking never started, no vehicle was ever matched, and the
    // riding fact was established from GPS alone with vehicleId null. Arriving
    // at the stop early — which is exactly what the app tells riders to do — was
    // enough to lose vehicle tracking for the whole bus leg.
    //
    // session.lastTransitionedLegIndex is null before the first transition and
    // is reset on every itinerary swap and trip start; leg 0 is where a trip
    // begins. Everywhere a transition actually happens the two values agree, and
    // routeMatch is null after both a swap and a restore, so this reads the same
    // as the old expression in every case except a refusal.
    const previousLegIndex = session.lastTransitionedLegIndex ?? 0
    if (
      !alreadyArrived &&
      shouldTransitionToNextLeg(routeMatch, previousLegIndex, {
        ...ridingLegGate,
        accessLegProgress: accessProgressOf(goMode, previousLegIndex),
        boardEpoch: goMode.liveLegTimes?.[routeMatch.legIndex]?.boardEpoch,
        isRiding: riding?.legIndex === routeMatch.legIndex,
        nowMs: nowForRiding,
        riderPosition: currentPosition,
        riderSpeedMps: position.coords.speed ?? null,
        targetLeg: matchedLeg
      }) &&
      routeMatch.legIndex !== session.lastTransitionedLegIndex
    ) {
      dispatch(advanceToLeg(routeMatch.legIndex))
    }

    // Maintain the sticky "riding" fact (see RidingState). Established once the
    // rider is verifiably aboard a transit leg; refreshed if the anchor leg
    // changes; dropped only after a sustained off-route period. The decision
    // itself is a pure function (util/go-mode/riding.ts) so it can be tested —
    // this is the seam every riding bug of 2026-08-27 lived in, and it had no
    // coverage at all.
    //
    // A finished trip holds nothing (47.1); the block keeps it current.
    if (alreadyArrived) session.ridingHeldByVehicle = false
    if (!alreadyArrived) {
      // "Has the rider waited at this stop?" is not a function of one fix, so
      // it is accumulated here and handed to the decision. See
      // BOARD_STOP_DWELL_MIN_MS: this is the evidence a bicycle overtaking a
      // bus route cannot manufacture, and its absence is what let 2026-09-01
      // ride 2 be declared aboard 4.3 km from its boarding stop.
      //
      // The wait happens where the access leg ENDS and the transit leg
      // begins, so it is measured against the next transit leg's boarding
      // stop whatever leg the matcher currently favours — otherwise the count
      // could not start until the trip had already stepped onto the bus, and
      // the two gates would depend on each other. Keyed by that leg's index,
      // so walking on to a different boarding stop starts the count again.
      const matchedLegIndex = routeMatch.legIndex
      const boardLegIndex = itinerary.legs.findIndex(
        (l: any, i: number) => i >= matchedLegIndex && l?.transitLeg
      )
      const boardStop: any =
        boardLegIndex >= 0 ? (itinerary.legs[boardLegIndex] as any).from : null
      session.boardStopDwell = trackBoardStopDwell(session.boardStopDwell, {
        distanceToBoardStopM:
          boardStop?.lat != null && boardStop?.lon != null
            ? calculateDistance(
                position.coords.latitude,
                position.coords.longitude,
                boardStop.lat,
                boardStop.lon
              )
            : null,
        legIndex: boardLegIndex,
        nowMs: nowForRiding
      })

      // Re-read riding: advanceToLeg above may have cleared it on alight.
      const ridingNow = getState().otp?.goMode?.riding ?? null

      // "Have the rider and the bus they are aboard been drifting apart?" is
      // likewise not a function of one fix (8.11). Accumulated here on the
      // same terms as the dwell above and handed to the same decision: the
      // rider standing at an on-route stop of THIS leg while the matched
      // vehicle — the one `riding` names — gets further away from them, or
      // serves stops past theirs. See EARLY_ALIGHT_MIN_MS in riding.ts.
      //
      // Only tracked while a riding fact is actually held and the matcher is
      // on the transit leg it names: everywhere else there is nothing to
      // diverge from, and a watch built on some other leg's stops would be
      // about a different question.
      const ridingMatch = goMode.vehicleMatch?.match ?? null
      if (
        ridingNow &&
        matchedLeg?.transitLeg &&
        ridingNow.legIndex === routeMatch.legIndex &&
        ridingMatch?.vehicleId != null &&
        ridingMatch.vehicleId === ridingNow.vehicleId
      ) {
        const riderStop = riderStopOnLeg(
          matchedLeg,
          position.coords.latitude,
          position.coords.longitude,
          calculateDistance
        )
        session.earlyAlightWatch = trackEarlyAlight(session.earlyAlightWatch, {
          atStop: riderStop,
          legIndex: routeMatch.legIndex,
          nowMs: nowForRiding,
          riderSpeedMps: position.coords.speed ?? null,
          // Simulated and replayed fixes carry the sim clock, which the feed's
          // own observation time knows nothing about — forced fresh so a
          // fixture replays identically, exactly as the progress inputs below
          // do with fixAgeMs.
          vehicleAgeMs:
            session.simulationActive || isReplayActive()
              ? 0
              : ridingMatch.lastSeen != null
              ? nowForRiding - ridingMatch.lastSeen
              : null,
          vehicleDistanceM: ridingMatch.distanceMeters ?? null,
          vehicleId: ridingMatch.vehicleId,
          vehiclePassedStop: vehiclePassedRiderStop(
            matchedLeg,
            ridingMatch.nextStopId,
            riderStop?.index ?? null
          )
        })
      } else {
        session.earlyAlightWatch = null
      }

      // Is the bus the fact names still WITH the rider (47.1)? Judged per
      // feed frame against the rider's own fix at that frame's moment — see
      // vehicle-company.ts for why `match.distanceMeters` cannot say.
      session.riderFixRing = pushRiderFix(session.riderFixRing, {
        lat: position.coords.latitude,
        lon: position.coords.longitude,
        tMs: position.timestamp
      })
      // Kept on the bus the FACT names, not whichever bus a `high` match
      // names this second — a poll the riding bus misses must not hand its
      // record to another (47.1, 2026-10-29).
      session.vehicleCompany = trackRidingCompany(session.vehicleCompany, {
        match: ridingMatch,
        riding: ridingNow,
        ring: session.riderFixRing,
        vehicles: ridingNow?.routeId
          ? getState().otp?.transitIndex?.routes?.[ridingNow.routeId]?.vehicles
          : null
      })
      const heldByVehicle = ridingHeldByVehicle({
        company: session.vehicleCompany,
        match: ridingMatch,
        nowMs: nowForRiding,
        riding: ridingNow
      })

      const decision = decideRiding({
        boardStopDwellMs:
          session.boardStopDwell?.legIndex === routeMatch.legIndex
            ? session.boardStopDwell.dwellMs
            : null,
        clearedRiding: session.clearedRiding,
        earlyAlight: session.earlyAlightWatch,
        earlyAlightedFrom: goMode.earlyAlight
          ? {
              legIndex: goMode.earlyAlight.legIndex,
              tripId: goMode.earlyAlight.tripId,
              vehicleId: goMode.earlyAlight.vehicleId
            }
          : null,
        // With no fact held the record follows the matched vehicle, so it is
        // the time-aligned verdict on the bus a first establishment would
        // name (77.2(b)).
        establishCompany: session.vehicleCompany,
        fixAccuracyM: position.coords.accuracy ?? null,
        heldByVehicle,
        matchedLeg,
        nowMs: nowForRiding,
        offRouteClearMs: RIDING_OFFROUTE_CLEAR_MS,
        prevRiding: ridingNow,
        riderHeadingDeg: position.coords.heading ?? null,
        riderSpeedMps: position.coords.speed ?? null,
        ridingCorridor,
        routeMatch,
        vehicleMatch: goMode.vehicleMatch
      })
      if (decision.kind === 'set' || decision.kind === 'markOffRoute') {
        // A rider who has just tapped "Not on the bus" must not be put back
        // aboard by the next tick's guess (6.10c). Only an evidence-free
        // establishment is held, and only while riding is unset — a matched
        // vehicle, or the rider's own "I'm on the bus", still lands at once.
        if (
          !ridingSuppressedByRider({
            deniedAtMs: session.riderDeniedBoardingAtMs,
            next: decision.riding,
            nowMs: nowForRiding,
            prev: ridingNow
          })
        ) {
          dispatch(setRiding(decision.riding))
        }
      } else if (decision.kind === 'clear') {
        // Kept so the same trip, bus and leg coming back is the same boarding.
        session.clearedRiding = ridingNow
        dispatch(clearRiding())
      } else if (decision.kind === 'alightedEarly') {
        // Off the bus, at a stop that is still on its route (8.11). Three
        // things have to happen together, or the fix is inert:
        //
        //  - the riding fact goes, and WHERE they got off is recorded, so the
        //    boarding alerts and their vehicle poll re-anchor on the next
        //    transit leg instead of the one the matcher is still sitting on
        //    (SET_EARLY_ALIGHT does both);
        //  - the confirmed vehicle match goes with it. It is the stickiest
        //    fact Go Mode holds — refreshConfirmedMatch never re-matches — and
        //    leaving it would have the matcher still asserting the rider is on
        //    a bus that is by now a quarter-mile down the road;
        //  - the watch is retired, so the next tick starts a fresh one rather
        //    than re-firing on the same evidence.
        dispatch(setEarlyAlight(decision.record))
        dispatch(clearVehicleMatch())
        session.earlyAlightWatch = null
      }

      // The hold as the status and the deviation card see it (47.1): the
      // fact survived this tick, its bus is with the rider, and the matcher is
      // OFF the shape of that bus's own leg. Anywhere else there is no detour
      // for it to explain. Recorded on the edge only.
      const ridingAfter = getState().otp?.goMode?.riding ?? null
      const heldLegIndex = ridingTransitLegIndex(itinerary.legs, ridingAfter)
      const holdEngaged =
        heldByVehicle &&
        ridingAfter != null &&
        heldLegIndex >= 0 &&
        heldLegIndex === routeMatch.legIndex &&
        !routeMatch.isOnRoute
      if (holdEngaged !== session.ridingHeldByVehicle) {
        dispatch({
          payload: {
            distanceFromRouteM: Math.round(routeMatch.distanceFromRoute),
            frameSeconds: session.vehicleCompany?.lastFrameSeconds ?? null,
            legIndex: routeMatch.legIndex,
            // This tick's match as the hold read it: `confirmed`, `high`, or
            // `none` in a poll the riding bus missed while its record still
            // spoke (47.1, 2026-10-29).
            matchConfidence: ridingMatch?.confidence ?? null,
            on: holdEngaged,
            riding: ridingAfter != null,
            tMs: nowForRiding,
            togetherAtMs: session.vehicleCompany?.lastTogetherAtMs ?? null,
            togetherFrames: session.vehicleCompany?.togetherFrames ?? null,
            vehicleDistanceM:
              session.vehicleCompany?.lastDistanceM != null
                ? Math.round(session.vehicleCompany.lastDistanceM)
                : null,
            vehicleId: ridingAfter?.vehicleId ?? null,
            verdict: session.vehicleCompany?.verdict ?? null
          },
          type: RIDING_VEHICLE_HOLD
        })
        session.ridingHeldByVehicle = holdEngaged
      }

      // ── The app noticing a boarding BY ITSELF, on an access leg (23.6) ────
      //
      // The rider, 09:21:52: *"if I'm waiting at the stop and then I begin
      // moving rapidly away…. It's pretty safe to assume I'm on the bus."*
      // Nothing in Go Mode could reach that conclusion. `decideRiding` above
      // returns at `onTransit` before it evaluates anything, and the
      // auto-confirm inside `performVehicleMatching` is reachable only through
      // `shouldShowBoardingPrompt`, which refuses while
      // `boardingPrompt.transitLegEnteredAt` is null — and only
      // `startVehicleTracking` stamps that, on transit legs. So on 2026-09-21
      // the rider did 12-30 m/s down I-35W for two minutes with 8228 in the
      // polled feed, and the app learned it only when they tapped the button
      // at 09:22:08. 23.2 made that tap work; this is the automatic half.
      //
      // Every gate is riding.ts's own, all four at once and sustained (see
      // trackAccessBoard). Nothing existing is relaxed and there is no second
      // matcher: this can only ever ADD a riding fact that a trusted vehicle
      // match on the leg's own route already stands behind.
      const ridingBeforeAccessBoard = getState().otp?.goMode?.riding ?? null
      const accessLegIndex = routeMatch.legIndex
      const accessBoardLegIndex = matchedLeg?.transitLeg
        ? -1
        : itinerary.legs.findIndex(
            (l: any, i: number) => i > accessLegIndex && l?.transitLeg
          )
      if (
        !ridingBeforeAccessBoard &&
        accessBoardLegIndex > 0 &&
        // Asked before the projection below, which costs a decode-and-scan of
        // the bus leg's shape: under transit pace the run cannot start
        // whatever the geometry says, so there is nothing to pay for...
        ((position.coords.speed ?? 0) >= ACCESS_BOARD_MIN_SPEED_MPS ||
          // ...unless a transit-pace run is already open. A bus slows for its
          // stops; dropping the run on the first fix under 12 m/s is what let
          // the quiet re-plan send a rider on the bus back to Gate C by bike
          // on 2026-10-13 (09:54:14, 11.8 m/s, 42 fast fixes just counted).
          // trackTransitPace decides whether a slow fix keeps the run; the
          // access-board run is unaffected — it refuses any fix under pace.
          session.transitPace != null)
      ) {
        const accessBoardSample = {
          boardLeg: itinerary.legs[accessBoardLegIndex],
          boardLegIndex: accessBoardLegIndex,
          fixAccuracyM: position.coords.accuracy ?? null,
          legIndex: accessLegIndex,
          nowMs: nowForRiding,
          riderSpeedMps: position.coords.speed ?? null,
          // Measured against the BUS's shape. The access leg the matcher
          // favours is the wrong geometry entirely — on 09-21 the rider was
          // 192 m -> 1,166 m off the bike path precisely BECAUSE they were on
          // the bus (23.2d) — and stop proximity is never the question.
          routeMatch: matchPositionToRoute(
            currentPosition,
            itinerary.legs.slice(0, accessBoardLegIndex + 1),
            accessBoardLegIndex,
            null,
            {
              accuracyM: position.coords.accuracy,
              movedSinceFixM,
              nowMs: position.timestamp
            }
          ),
          vehicleMatch: goMode.vehicleMatch
        }
        session.accessBoard = trackAccessBoard(
          session.accessBoard,
          accessBoardSample
        )
        // The same fix, the same projection, minus the vehicle: what stands
        // the quiet access re-plan down while the feed is too stale to name
        // the bus (26.6). Keyed on the fix's own clock so a fix the stream
        // delivers twice is counted once.
        session.transitPace = trackTransitPace(session.transitPace, {
          ...accessBoardSample,
          nowMs: position.timestamp
        })
      } else {
        session.accessBoard = null
        session.transitPace = null
      }
      if (
        accessBoardEstablished(session.accessBoard) &&
        // A rider who has just said "no, I'm still on my bike" outranks the
        // app's own conclusion (6.10c). `ridingSuppressedByRider` would not
        // catch this one — the fact written below is evidenced, and that
        // function deliberately only holds guesses — so the denial is asked
        // here directly.
        !boardingDenialHolds(session.riderDeniedBoardingAtMs, nowForRiding)
      ) {
        const boardedVehicleId = session.accessBoard!.vehicleId
        // Retired before the dispatch: the run has been spent, and the next
        // tick must start a fresh one rather than re-fire on the same ticks.
        session.accessBoard = null
        // Handed to the rider's own flow verbatim. `confirmVehicleSelection`
        // is what the "I'm on the bus" tap calls, and 23.2's aboard re-plan
        // trigger reads exactly the fact it writes — so the plan re-targets
        // the way a tap makes it re-target, and there is only ever one way to
        // board. Inventing a second one is the shape of 6.1.
        dispatch(confirmVehicleSelection(boardedVehicleId))
      }
    }

    // Feed the rolling bike-speed estimate the re-plan builders query with.
    // Gated on the rider being on a bike leg and NOT aboard anything: a fix
    // taken on a bus reads 15 m/s and would clamp straight to the top of the
    // lever range, which is how "tell OTP how fast the rider is" turns into a
    // different lie. Judged on the fix's own timestamp so a replay reproduces
    // the live estimate exactly. See util/go-mode/rider-speed.ts.
    if (
      matchedLeg?.mode === 'BICYCLE' &&
      !matchedLeg?.transitLeg &&
      !getState().otp?.goMode?.riding
    ) {
      const speedFix = {
        speedMps: position.coords.speed ?? null,
        tMs: position.timestamp
      }
      session.riderSpeedSamples = recordRiderSpeedSample(
        session.riderSpeedSamples,
        speedFix
      )
      // ...and the sparse ride-level series the floor is taken from. Same gate,
      // same fix, same timestamp: the anchor must never see a sample the short
      // window did not, or a bus minute would anchor the rider to a bus.
      session.riderSpeedAnchor = recordRiderSpeedAnchorSample(
        session.riderSpeedAnchor,
        speedFix
      )
    }

    // ...and the smoothed pace the countdown falls back on once the trip's end
    // anchor has passed (75.7), for walk legs as well as bike legs. Same gate,
    // for the same reason: a fix taken aboard is the bus's speed, not the
    // rider's. smoothRiderPace ignores transit modes itself.
    if (!matchedLeg?.transitLeg && !getState().otp?.goMode?.riding) {
      session.riderPace = smoothRiderPace(session.riderPace, {
        mode: matchedLeg?.mode,
        speedMps: position.coords.speed ?? null,
        tMs: position.timestamp
      })
    }

    // Calculate progress — use simulated clock during simulation, real time for live GPS
    const currentTime = getCurrentTime()
    const departureOverride = goMode.departureOverride ?? null

    // On transit legs, hand progress calculation the trust-assessed inputs for
    // stop counting: is the rider's own fix sound, and what does their bus's
    // own feed record say (position projected on the leg, next-stop fact).
    // On 7/29 a stale fix kept driving the count while the bus knew better.
    // Simulation/replay fixes carry the sim clock in `timestamp`, so their age
    // is forced fresh — fixtures replay identically.
    let transitCtx
    const legForProgress: any = itinerary.legs[routeMatch.legIndex]
    if (legForProgress?.transitLeg) {
      const fixAgeMs =
        session.simulationActive || isReplayActive()
          ? 0
          : Date.now() - position.timestamp
      const ridingVehicle = findRidingVehicle(
        goMode.riding?.routeId
          ? state.otp?.transitIndex?.routes?.[goMode.riding.routeId]?.vehicles
          : null,
        goMode.riding,
        currentTime.getTime()
      )
      const vehicleFresh = isVehicleRecordFresh(ridingVehicle)
      transitCtx = {
        riderTrusted: assessRiderGpsTrust({
          accuracy: position.coords.accuracy,
          anchorLegIndex: goMode.riding?.legIndex ?? routeMatch.legIndex,
          fixAgeMs,
          routeMatch
        }),
        vehicleProgress: vehicleFresh
          ? vehicleProgressOnLeg(legForProgress, ridingVehicle!.vehicle)
          : null,
        vehicleStops: vehicleFresh
          ? stopsAheadFromNextStopId(
              legForProgress,
              ridingVehicle!.vehicle.nextStopId
            )
          : null
      }
    }

    // The live GTFS-realtime prediction for the boarding the rider is heading
    // toward. Believed ONLY when the feed genuinely flagged it live: a non-live
    // epoch is a moment that has gone, flagged a floor by mergeLiveTimePoint /
    // markStaleLegTimes, so trusting it would read as a bus perpetually
    // about to leave. Without this the wait math runs on a departure time that
    // cannot move, and a bus running six minutes late reaches the pacing card
    // as if it were on time.
    const boardingLegIndex = routeMatch.legIndex + 1
    const boardingLeg: any = itinerary.legs[boardingLegIndex]
    const liveBoarding = goMode.liveLegTimes?.[boardingLegIndex]
    const liveBoardMs =
      boardingLeg?.transitLeg &&
      liveBoarding?.boardRealtime &&
      liveBoarding.boardEpoch != null
        ? liveBoarding.boardEpoch
        : null

    // The live arrival at the leg the rider is ON. legAlight resolves
    // live -> projected -> plan in one place, so the header, the alight banner
    // and the notification ETA all read the same number instead of the header
    // quietly using the plan's frozen endTime.
    const liveAlightMs = itinerary.legs[routeMatch.legIndex]?.transitLeg
      ? Number(
          legAlight(
            routeMatch.legIndex,
            itinerary.legs[routeMatch.legIndex],
            goMode.liveLegTimes || {}
          ).epoch
        )
      : null

    // The rider's pick, as the run it names reads NOW (29.3). A pick is a bus,
    // not a minute: on 2026-09-23 the tapped 15:53:49 stayed the tick's
    // departure while that very trip's live board slid to 15:55:44. Only the
    // timing below reads the followed value; the anchor, the missed-bus
    // classifier and the drift baseline keep the stored epoch, whose identity
    // they key on.
    const tickDepartureOverride = overrideDepartureForTick({
      boardingLegTripId:
        boardingLeg?.trip?.gtfsId ?? boardingLeg?.tripId ?? null,
      departureOverrideMs: departureOverride,
      departureOverrideTripId: goMode.departureOverrideTripId ?? null,
      departures:
        departureOverride != null && goMode.departureOverrideTripId
          ? getRouteDepartures(
              state.otp?.transitIndex?.stops?.[
                boardingLeg?.from?.stop?.gtfsId ?? ''
              ],
              getLegRouteId(boardingLeg),
              legBoardingDirection(boardingLeg)
            )
          : [],
      liveBoard: boardingLeg?.transitLeg ? liveBoarding : null
    })

    const progress = calculateTripProgress(
      currentTime,
      itinerary,
      routeMatch,
      tickDepartureOverride,
      transitCtx,
      // The fix's own ground speed lets turn-announcement leads scale with how
      // fast the rider is actually moving (7/29: 6.5 m/s made the static 120 m
      // prepare an 18 s warning).
      position.coords.speed ?? null,
      liveBoardMs,
      Number.isFinite(liveAlightMs) ? liveAlightMs : null,
      // The raw fix, so arrival can be judged by where the rider actually is
      // and not only by a progress scalar that can freeze short of the bar.
      currentPosition,
      // Aboard, short of this leg's first stop: the gap to the anchor is not a
      // deviation, so the clock decides the status (22.1).
      aboardBeforeLeg,
      // ...and the evidenced riding fact, which ends the platform wait: a
      // rider the feed has confirmed aboard is riding, not standing (18.6).
      goMode.riding?.legIndex ?? null,
      // ...and a bus on a road detour with the rider in it is not the rider
      // off route (47.1): the clock decides, as for 22.1.
      session.ridingHeldByVehicle,
      // ...and the rider's smoothed pace, not this fix's speed, once the end
      // anchor has passed (75.7).
      session.riderPace,
      // Turn guidance in the rider's own language, when one is loaded.
      intl
    )

    // The rider's MEASURED pace, and the missed-bus classifier's last verdict.
    // Both are applied here rather than inside calculateTripProgress for the
    // same reason the stops latch below is: they are held across ticks and the
    // calculator is pure. The card uses them to stop a projection moving the
    // departure it has already shown (16.3 — see resolveCardDeparture); the
    // verdict is the previous tick's, because classifyMissedBus runs several
    // hundred lines below this dispatch and every release condition it feeds
    // already waits minutes of grace.
    progress.riderPaceMps = observedBikeSpeedMps()
    progress.boardingMiss = session.riderBoardingMiss

    // A stop the rider has passed stays passed. calculateTripProgress is pure
    // and re-derives the count from this tick's position alone, so the latch is
    // applied here rather than inside it. The leg goes with the reading: the
    // floor belongs to the stop list it measured, so a re-plan that installs a
    // different leg at the same index starts a new floor instead of pinning
    // the new leg's honest count to the old one's (2026-09-15 15:44:06.753).
    if (progress.stopsRemaining != null) {
      const latched = latchStopsRemaining(session.stopCountLatch, {
        leg: itinerary.legs?.[progress.currentLegIndex],
        legIndex: progress.currentLegIndex,
        stopsRemaining: progress.stopsRemaining,
        trusted: progress.stopsTrusted !== false
      })
      session.stopCountLatch = latched.next
      progress.stopsRemaining = latched.stopsRemaining
    } else {
      session.stopCountLatch = null
    }

    // How late the rider ARRIVED is a fact fixed at arrival. computeCurrentDelay
    // measures the schedule against the wall clock, so on a trip that is already
    // over it just counts the time since: on 2026-08-31 a rider standing still
    // at their destination went from "24 min late" to "31 min late" over the
    // 104 minutes the finished trip kept ticking, and every notification and
    // card that quotes delay climbed with it. Carry the measurement taken on the
    // arrival tick instead — the last one that meant anything. Not a fabricated
    // number: it is the real delay, held at the moment it stopped changing.
    // `arrivedDelay` is the measurement itself, recorded on the arrival tick and
    // saved with the session; `progress.delay` is the same number arriving by
    // the older route, the previous tick's copy of it. The store field is read
    // FIRST because it is the one that survives a page load: `progress` is
    // GPS-derived state session-persistence deliberately omits, so a re-mount
    // onto a finished trip used to come back with nothing to hold, re-measure
    // once against the wall clock, and freeze THAT — 534.7 s where the arrival
    // measured 495.99 s, replaying 2026-09-01's ride 1 (mtin0l9c-yieexg)
    // through a re-mount 61 s after arrival. Bounded at ~5 min for a one-way
    // trip by ARRIVED_RESUME_GRACE_MS, and unbounded for a round trip, whose
    // saved session outlives the outbound arrival by hours on purpose.
    if (goMode.arrivedAt != null) {
      const heldDelay = goMode.arrivedDelay ?? goMode.progress?.delay
      if (heldDelay != null) progress.delay = heldDelay
    }

    // The near-destination dwell (12.17, rider's Q4: "also count it once I've
    // been within 75 m for a minute"). A bike or walking finish now needs the
    // rider within ARRIVAL_RADIUS_ACTIVE_M to arrive on distance, and this is
    // what keeps that from stranding a trip whose phone never reads inside
    // 40 m: the first fix within ARRIVAL_RADIUS_M (past the progress floor)
    // starts a minute, any fix outside ends it, and a full minute is an
    // arrival through the same latch and the same notification pass as a
    // distance arrival. Decided here on the tick's own clock — the simulated
    // one in replay — and backed by a wall-clock timer for the phone that goes
    // quiet at the door (syncNearArrivalTimer). Never more eager than the
    // 75 m rule it stands in for.
    let arrivedByDwell = false
    if (goMode.arrivedAt == null) {
      const prevNear: NearDestination | null = goMode.nearDestination ?? null
      const near = nextNearDestination(prevNear, {
        distanceToDestination: progress.distanceToDestination,
        legs: itinerary.legs,
        nowMs: currentTime.getTime(),
        overallProgress: progress.overallProgress
      })
      if (near !== prevNear) dispatch(setNearDestination(near))
      if (
        progress.status !== 'completed' &&
        nearDestinationDwellDone(near, itinerary.legs, currentTime.getTime())
      ) {
        progress.status = 'completed'
        arrivedByDwell = true
      }
      syncNearArrivalTimer(dispatch, getState)
    }

    dispatch(updateProgress(progress))
    // The deviated streak's onset, from the status the rider was just shown —
    // the quiet full re-plan below reads it (35.2, accessPlanDeadByDeviation).
    session.deviatedSince = nextDeviatedSince(session.deviatedSince, {
      destinationM: progress.distanceToDestination,
      legIndex: progress.currentLegIndex,
      nowMs: currentTime.getTime(),
      status: progress.status
    })

    // The lock screen, throttled to once a minute plus anything the rider can
    // actually see change (leg change, boarding, alighting). Read back from the
    // store rather than from `progress`, so the card quotes the same live
    // itinerary the trip sheet renders — in particular the ITINERARY's arrival
    // and not the current leg's end, which is the 08-31/09-01 defect.
    pushLiveActivity(getState, currentTime.getTime())

    // The only thing that remembers distanceToDestination past this tick. Until
    // now it was computed every tick and read by nothing but the arrival latch,
    // so no part of the app could see the 8/28 afternoon failure: 32 minutes of
    // re-planning into the State Fairgrounds interior that never once got
    // inside 454 m. See util/go-mode/destination-progress.ts.
    session.destinationProgress = noteDestinationDistance(
      session.destinationProgress,
      progress.distanceToDestination,
      // ...and since 2026-09-15, what "closer" is measured along. An access leg
      // to a boarding stop can only increase the straight line to a destination
      // the bus runs back past: that morning it rose 18,340 m -> 18,653 m while
      // the gap to the stop fell 1,920 m -> 1,270 m, and the mode was retired
      // mid-trip on the strength of it.
      destinationReachMeasure(
        itinerary.legs,
        routeMatch?.legIndex ?? 0,
        currentPosition
      )
    )

    // Arrival: mark it once and let this tick's notification pass emit
    // TRIP_COMPLETE; every later tick quiesces here — no live-times polling,
    // auto-anchor, notifications, missed-bus or reroute activity for a rider
    // who has arrived (on 7/12 the deviation checks kept firing after the
    // destination). Position/route/progress updates above keep the map honest
    // while the arrival card is up.
    const hasArrived = goMode.arrivedAt != null
    if (
      !hasArrived &&
      (progress.status === 'completed' ||
        hasArrivedAtDestination(
          progress.overallProgress,
          progress.distanceToDestination,
          progress.finalLegProgress,
          progress.finalLegMode
        ))
    ) {
      latchArrival(dispatch, getState, currentTime.getTime(), {
        byDwell: arrivedByDwell,
        distanceToDestination: progress.distanceToDestination,
        finalLegProgress: progress.finalLegProgress,
        overallProgress: progress.overallProgress
      })
    } else if (hasArrived) {
      // A ROUND TRIP is the one thing with work left after arrival. The rider
      // is at their destination for the next hour or three, and the countdown
      // to the return departure — its two alerts, and the one live refresh of
      // the return plan — is the whole of what still runs. Everything the
      // quiesce holds off stays held off: no live-times polling, no vehicle
      // matching, no boarding, missed-bus or reroute activity for a trip that
      // is over. See util/go-mode/round-trip.ts.
      if (goMode.roundTrip) {
        runReturnCountdown(dispatch, getState, currentTime.getTime())
        return
      }
      // A ONE-WAY trip has nothing left at all, so after the dwell it puts
      // itself away. The tick does not DECIDE that any more — it only makes
      // sure the clock is running. Deciding here is what failed on 2026-09-17:
      // the check was evaluated only when a fix arrived, and the phone stopped
      // producing fixes the moment the rider went indoors. Idempotent, and a
      // no-op once armAutoEndTimer has already armed at SET_ARRIVED; this call
      // exists for the trip that came back from persistence already arrived.
      armAutoEndTimer(dispatch, getState)
      return
    }

    // Keep the trip-overview transit rows current off GTFS-realtime, throttled
    // to LIVE_LEG_TIMES_INTERVAL_MS regardless of tick rate.
    //
    // In a replay too, on the sim clock (75.32). It was skipped there, "which
    // reproduces recorded data rather than re-polling live feeds" — but every
    // fixture records what this poll read, the engine answers each read from
    // that record, and nothing else polls the boarding route's vehicles on the
    // access leg or runs the anchor below. So no replay could say "Bus coming"
    // or "departure changed", or put the plan on the earlier bus the rider
    // caught: ride-1019-0844-aboard-offer re-targeted at 08:48:29 and was aboard
    // at 08:57:49; its replay kept the 09:14:51 run and went 17 sim-min with no
    // leg change, no riding fact and no notification.
    const pollAtMs = liveLegTimesPollDue(currentTime.getTime())
    if (pollAtMs != null) {
      session.lastLiveLegTimesAt = pollAtMs
      pollBoardingFeeds(dispatch, getState, {
        itinerary,
        legIndex: routeMatch.legIndex,
        nowMs: currentTime.getTime(),
        waitingAtBoardingStop: progress.waitingAtBoardingStop
      })

      // Auto-anchor: while walking/biking toward a transit boarding, target the
      // soonest same-route departure the rider can actually catch — the planned
      // itinerary may board a much later trip, and the wait/notification math
      // must track the real bus. Writing it into departureOverride is what makes
      // progress, the pacing card and missed-bus all agree on which bus that is.
      // Every rule lives in util/go-mode/departure-anchor.ts. The stop poll it
      // reads was just dispatched by pollBoardingFeeds.
      const anchorLeg = itinerary.legs[routeMatch.legIndex]
      const anchorNextLeg = itinerary.legs[routeMatch.legIndex + 1]
      const boardingStopId = anchorBoardingStopId(anchorLeg, anchorNextLeg)
      if (boardingStopId) {
        const anchor = evaluateDepartureAnchor(session.lastAutoAnchorMs, {
          departureOverride,
          // Only the runs that go the rider's WAY. The stop serves both
          // directions of a route as often as not (19.1: I-35W & 98th St Gate
          // E serves 2:465:0:* North to UMN and 2:465:1:* South to Burnsville
          // TS), and a route id on its own cannot tell them apart.
          departures: getRouteDepartures(
            getState().otp.transitIndex?.stops?.[boardingStopId],
            getLegRouteId(anchorNextLeg),
            legBoardingDirection(anchorNextLeg)
          ),
          manualLock: session.manualDepartureLock,
          nowMs: currentTime.getTime(),
          plannedBoardMs: anchorNextLeg?.startTime,
          rideSecondsRemaining: Math.max(
            0,
            (anchorLeg?.duration || 0) *
              (1 - (progress.currentLegProgress || 0) / 100)
          )
        })
        session.lastAutoAnchorMs = anchor.next
        if (anchor.clear) {
          // The departure in force is one the rider cannot reach. Dropping it
          // is not the same as leaving it alone: the card, progress and the
          // pacing math all read `departureOverride ||` first, so only an
          // explicit null hands them back to the soonest catchable departure.
          if (departureOverride != null) {
            dispatch(setDepartureOverride({ ms: null, source: 'anchor' }))
          }
        } else if (anchor.anchorMs != null) {
          dispatch(
            setDepartureOverride({ ms: anchor.anchorMs, source: 'anchor' })
          )
          // ...and the plan goes with it (23.3). Not awaited: the tick owns
          // this second, and a re-target that has to be refused (the rider is
          // aboard, the access leg would not make it) must not hold it up.
          // The override above stands whatever this decides, so the card is
          // never worse off than it was before the re-target existed.
          dispatch(retargetPlanToDeparture(anchor.anchorMs, 'anchor'))
        }
      }
    } else {
      // Between polls the clock keeps walking — flag any non-live epoch that
      // has fallen behind the displayed minute so nothing quotes a wait from
      // it. Nothing is moved (backlog 17.19). In a replay too, now that the
      // poll runs there (75.32) — on the tick's clock, as on the phone.
      const staleClamped = markStaleLegTimes(
        getState().otp.goMode?.liveLegTimes,
        currentTime.getTime()
      )
      if (staleClamped) dispatch(setLiveLegTimes(staleClamped))
    }

    // Perform vehicle matching on transit legs
    const currentLegForVehicle = itinerary.legs[routeMatch.legIndex]
    const currentLegRouteId = getLegRouteId(currentLegForVehicle)
    if (currentLegForVehicle?.transitLeg && currentLegRouteId) {
      dispatch(performVehicleMatching(currentLegRouteId))
    } else if (ridingLegIndex >= 0 && ridingFactIsEvidenced(riding)) {
      // ...and for the bus the rider has TOLD us they are on, even though the
      // matcher is still on the access leg to it (backlog 23.2a).
      //
      // This gate used to be `transitLeg` and nothing else, so between 09:19
      // and 09:23:50 on 2026-09-21 there was no UPDATE_VEHICLE_MATCH at all
      // while the rider did 12-30 m/s down I-35W with their bus in the polled
      // feed. After 09:22:10 that also meant the `confirmed` match the rider
      // had just created was never refreshed: `refreshConfirmedMatch` is the
      // only thing that keeps its distance, lastSeen and nextStopId current,
      // and every gate downstream of the confirmation reads those.
      //
      // Deliberately NOT an automatic-detection path. `performVehicleMatching`
      // can only auto-confirm a bus through `shouldShowBoardingPrompt`, which
      // refuses while `boardingPrompt.transitLegEnteredAt` is null
      // (vehicle-matching.ts:696) — and only `startVehicleTracking` stamps
      // that, on transit legs. Requiring an EVIDENCED riding fact keeps it
      // that way on purpose: this refreshes a boarding the rider has already
      // asserted, it never asserts one.
      const ridingRouteId =
        riding?.routeId ?? getLegRouteId(itinerary.legs[ridingLegIndex])
      if (ridingRouteId) dispatch(performVehicleMatching(ridingRouteId))
    } else if ((position.coords.speed ?? 0) >= ACCESS_BOARD_MIN_SPEED_MPS) {
      // ...and for the bus the rider may have got on WITHOUT telling us — the
      // automatic half of the same question (23.6). While the fix stream says
      // they are being carried at a pace no bicycle reaches, match the NEXT
      // transit leg's route, so the four-gate run above has real evidence to
      // weigh instead of the nothing it had on 2026-09-21. Under that pace
      // this does not run at all: the poll is not widened, only woken.
      //
      // Still not an auto-confirm path. `shouldShowBoardingPrompt` refuses
      // while `boardingPrompt.transitLegEnteredAt` is null, which on an access
      // leg it always is, so the only thing that can board the rider from here
      // is trackAccessBoard's four gates, held for ACCESS_BOARD_MIN_MS. What
      // it also fixes for free: the trip sheet's own "I'm on the bus" button
      // names `vehicleMatch.match.vehicleId`, which on an access leg was
      // always null — the rider's tap had to go through the search sheet.
      const matcherLegIndex = routeMatch.legIndex
      const aheadLegIndex = itinerary.legs.findIndex(
        (l: any, i: number) => i > matcherLegIndex && l?.transitLeg
      )
      const aheadRouteId =
        aheadLegIndex > 0 ? getLegRouteId(itinerary.legs[aheadLegIndex]) : null
      if (aheadRouteId) dispatch(performVehicleMatching(aheadRouteId))
    }

    // Check for notifications
    const currentLeg = itinerary.legs[routeMatch.legIndex]
    const nextLeg =
      routeMatch.legIndex < itinerary.legs.length - 1
        ? itinerary.legs[routeMatch.legIndex + 1]
        : undefined

    // How close the rider is to their exit, for the two alight alerts. The live
    // alight epoch is used ONLY when it is genuinely realtime or a projection:
    // the non-live branch is a moment already gone, flagged a floor by
    // markStaleLegTimes. Schedule data falls back to the plan leg's own
    // endTime, and GPS distance backs both up at the kerb.
    const liveAlight = goMode.liveLegTimes?.[routeMatch.legIndex]
    // Same value the header and the alight banner use. This used to be a
    // hand-rolled copy that honoured only alightRealtime, so it ignored a
    // projected time entirely and could disagree with the banner about when
    // the rider gets off.
    const alightEpochMs = Number.isFinite(liveAlightMs)
      ? (liveAlightMs as number)
      : Number(currentLeg?.endTime)
    const alightContext: AlightContext = {
      distanceMetres:
        currentLeg?.to?.lat != null && currentLeg?.to?.lon != null
          ? calculateDistance(
              currentPosition[0],
              currentPosition[1],
              currentLeg.to.lat,
              currentLeg.to.lon
            )
          : null,
      etaSeconds: Number.isFinite(alightEpochMs)
        ? (alightEpochMs - currentTime.getTime()) / 1000
        : null,
      // As this tick's riding decision left it (77.3).
      riding: !!getState().otp?.goMode?.riding
    }

    // Deviation is judged on the smaller of this tick's and last tick's matched
    // distance, so one wild fix cannot read as drift — see deviation.ts.
    const smoothed = smoothDistanceFromRoute(
      session.prevDistanceFromRoute,
      routeMatch.distanceFromRoute
    )
    const persistedDistanceFromRoute = smoothed.distance
    session.prevDistanceFromRoute = smoothed.next

    // A reroute stuck at 'searching' (both the fetch and its timeout timer
    // lost to a WebView suspension) blocks every auto-update below — declare
    // it dead once definitively overdue so recovery can proceed.
    let reRouteStatus = goMode.reRoute?.status || 'idle'
    if (
      reRouteStatus === 'searching' &&
      goMode.reRoute?.startedAtMs != null &&
      Date.now() - goMode.reRoute.startedAtMs > REROUTE_STUCK_MS
    ) {
      dispatch(clearReroute())
      reRouteStatus = 'idle'
    }

    // Undoing a wrong boarding (77.3): the riding fact a boarded-earlier swap
    // was built on is gone and the matcher is still on the leg that swap put
    // the rider on. Decided here, before the notification pass, for the reason
    // the quiet re-plan below is: the tick that fixes the plan must not also
    // push "Off route" about the plan it is replacing — nor read the swapped
    // plan's leg as a missed bus. Acted on at the head of the re-plan chain.
    const goModeForUndo = getState().otp?.goMode
    const falseBoardUndo = falseBoardUndoDue({
      arrived: goModeForUndo?.arrivedAt != null,
      currentLegIndex: progress.currentLegIndex,
      progress,
      reRouteStatus,
      riding: goModeForUndo?.riding ?? null,
      stash: goModeForUndo?.boardedEarlierStash ?? null
    })

    // ORDER MATTERS: this is decided BEFORE the notification pass, not after.
    //
    // The quiet access-leg re-plan used to be evaluated at the bottom of the
    // tick, long after the cards had gone out, and on 2026-08-28 the "Off
    // Route" push beat the re-plan that made it moot by under two seconds three
    // times over (17:12:57, 17:14:45, 17:36:33). The rider was told they were
    // lost and then silently un-lost. Asking first is only possible since the
    // re-plan stopped keying on the notification (see shouldQuietReplanAccessLeg
    // in deviation.ts); while that dependency ran backwards, suppressing the
    // card would have suppressed the fix.
    //
    // The dispatch itself stays where it is, inside the else-if chain that
    // gives missed-bus recovery and the boarded-earlier swap precedence. Both
    // of those are re-plans too, so a tick they win is still a tick the app is
    // fixing the route on.
    // Did the rider join the plan the app last handed them? Asked here, on the
    // same smoothed distance every other deviation decision uses, so "ignored"
    // and "off route" can never disagree about the same metre. 2026-09-21
    // 16:38:05 -> deviated again at 16:38:16 (11 s) is an ignored re-plan;
    // 17:34:42 -> on_track at 17:34:57 (14 s) is not.
    const replanFollowUp = noteReplanFollowed({
      appliedAtMs: session.lastQuietReplanAppliedAt,
      distanceFromRoute: persistedDistanceFromRoute,
      ignoredStreak: session.quietReplanIgnoredStreak,
      nowMs: currentTime.getTime(),
      thresholdM: deviationThresholdM(currentLeg)
    })
    session.lastQuietReplanAppliedAt = replanFollowUp.appliedAtMs
    session.quietReplanIgnoredStreak = replanFollowUp.ignoredStreak

    const quietReplanImminent = willQuietReplanAccessLeg({
      currentLeg,
      distanceFromRoute: persistedDistanceFromRoute,
      ignoredStreak: session.quietReplanIgnoredStreak,
      lastReplanAtMs: session.lastQuietReplanAt,
      nowMs: currentTime.getTime(),
      recentReplanAtMs: session.quietReplanHistory,
      remainingAccessMeters: remainingAccessDistanceM(
        itinerary.legs,
        routeMatch.legIndex,
        routeMatch.progressAlongLeg
      ),
      reRouteStatus
    })

    const notifications = checkForNotifications(
      progress,
      currentLeg,
      previousLegIndex,
      nextLeg,
      persistedDistanceFromRoute,
      goMode.notifications?.sentNotifications || [],
      goMode.notifications || {
        enabled: true,
        soundEnabled: false,
        vibrationEnabled: true
      },
      itinerary.legs,
      alightContext,
      {
        aboardBeforeLeg,
        geometryChangedAtMs: session.geometryChangedAtMs,
        handledAtMs: session.deviationHandledAtMs,
        nowMs: currentTime.getTime(),
        replanImminent: quietReplanImminent || falseBoardUndo,
        // Still told — the rider asked for that — but at medium (47.1, Q1 "C").
        ridingHeldByVehicle: session.ridingHeldByVehicle
      },
      // The rider's turn-by-turn switch for the leg they are actually on: off
      // globally unless they said otherwise on the Settings screen, and
      // overridden either way by a per-leg opt-in from the trip sheet.
      turnCuesEnabledForLeg(goMode.turnCues, routeMatch.legIndex),
      goMode.units || 'imperial'
    )

    // One clock for three arms — told, quietly re-planned around, or simply
    // still off the line. The first two are the same event handled two ways;
    // the third is what stopped ride 2 of 2026-09-01 getting five identical
    // "Off Route" cards 120 s apart through one continuous excursion. All of
    // the reasoning, and the reason the third arm can only extend an open
    // window and never open one, is on nextDeviationHandledAtMs.
    session.deviationHandledAtMs = nextDeviationHandledAtMs({
      aboardBeforeLeg,
      alerted: notifications.some((n) => n.type === 'ROUTE_DEVIATION'),
      currentLeg,
      distanceFromRoute: persistedDistanceFromRoute,
      handledAtMs: session.deviationHandledAtMs,
      nowMs: currentTime.getTime(),
      replanImminent: quietReplanImminent
    })

    // Missed boarding? Judged outside checkForNotifications because it needs
    // live board times, the sticky riding fact, and the raw GPS fix. The
    // planned trip's own vehicle record rides along so the classifier can
    // cross-check a "departed" epoch against where the bus actually is (7/29:
    // the epoch said departed while bus 8140 was still pulling in).
    //
    // After an early alight (8.11) the matcher is still on the transit leg the
    // rider stepped off, so "the next boarding" has to be looked for one leg
    // further on — otherwise findBoardLegIndex answers with the leg they just
    // left. This index is shared with classifyMissedBus below on purpose: the
    // two must be told about the SAME boarding or the classifier would judge
    // the departed bus against the freshly-cleared riding fact and announce a
    // missed bus for a ride the rider completed.
    //
    // Read fresh, not off the tick's opening snapshot: the riding decision
    // above may have dispatched SET_EARLY_ALIGHT a few lines ago, and `goMode`
    // predates it.
    const earlyAlightNow = getState().otp?.goMode?.earlyAlight ?? null
    const boardSearchLegIndex =
      earlyAlightNow?.legIndex === routeMatch.legIndex
        ? routeMatch.legIndex + 1
        : routeMatch.legIndex
    const boardLegIndex = findBoardLegIndex(itinerary.legs, boardSearchLegIndex)
    const boardLeg: any =
      boardLegIndex >= 0 ? itinerary.legs[boardLegIndex] : null
    // ONE live board epoch for every push that quotes this boarding's minutes
    // — the approach alert and the departure-drift alert both read it, through
    // one helper, so they cannot grow separate readings or separate roundings
    // (24.4). Measured 2026-09-21 16:18:05 / 16:19:18: they already agreed on
    // the source and still printed "4 min" and "5 min" 73 s apart, because the
    // epoch had moved; the cadence rule is what fixes that, and this is what
    // keeps the two from ALSO disagreeing about the same instant.
    const boardPushEpochMs = liveBoardEpochFor(
      boardLegIndex >= 0 ? goMode.liveLegTimes?.[boardLegIndex] : null
    )
    const boardTripId: string | null = boardLeg
      ? boardLeg.trip?.gtfsId || boardLeg.tripId || null
      : null
    const nowForVehicle = currentTime.getTime()
    const polledBoardVehicle = boardLeg
      ? findVehicleForTrip(
          state.otp?.transitIndex?.routes?.[getLegRouteId(boardLeg) ?? '']
            ?.vehicles,
          boardTripId,
          nowForVehicle
        )
      : null
    // A vehicle poll that comes back EMPTY must not be read as "the bus is
    // gone". REALTIME_VEHICLE_POSITIONS_RESPONSE $sets the route's vehicle
    // list, so one empty response erases every vehicle of the route until the
    // next poll refills it — 15 of 124 polls did exactly that on the
    // 2026-09-21 17:04 ride, and MISSED_BUS fired 0.9 s after two of them.
    // The last record of the BOARDING trip's own bus is carried over instead,
    // with its age recomputed from the feed's own timestamp so it ages out on
    // its own (VEHICLE_RECORD_STALE_SEC), and `seenAtMs` bounding the carry
    // for feeds that publish no timestamp at all.
    if (polledBoardVehicle && boardTripId) {
      session.lastBoardVehicle = {
        seenAtMs: nowForVehicle,
        tripId: boardTripId,
        vehicle: polledBoardVehicle.vehicle
      }
    } else if (
      session.lastBoardVehicle &&
      (boardTripId == null ||
        session.lastBoardVehicle.tripId !== boardTripId ||
        nowForVehicle - session.lastBoardVehicle.seenAtMs >
          VEHICLE_RECORD_STALE_SEC * 1000)
    ) {
      session.lastBoardVehicle = null
    }
    const boardVehicleRecord =
      polledBoardVehicle ??
      (session.lastBoardVehicle
        ? findVehicleForTrip(
            [session.lastBoardVehicle.vehicle],
            session.lastBoardVehicle.tripId,
            nowForVehicle
          )
        : null)
    // One reading of the planned trip's vehicle, shared by the missed-bus
    // classifier and the board-vehicle alert so they judge the same evidence.
    const boardVehicleInfo = boardVehicleRecord
      ? {
          ageSec: boardVehicleRecord.ageSec,
          distanceToBoardStopM:
            boardLeg?.from?.lat != null && boardLeg?.from?.lon != null
              ? calculateDistance(
                  boardVehicleRecord.vehicle.lat,
                  boardVehicleRecord.vehicle.lon,
                  boardLeg.from.lat,
                  boardLeg.from.lon
                )
              : null,
          nextStopId: boardVehicleRecord.vehicle.nextStopId ?? null,
          // Where the bus is relative to the BOARDING stop on its own run.
          // The board leg only knows the stops from boarding onward, so it
          // cannot tell "five stops short" from "long gone"; the trip record
          // refreshLiveLegTimes already fetches every tick can.
          passedBoardStop: vehiclePassedStopOnTrip(
            tripStopIdsInOrder(
              state.otp?.transitIndex?.trips?.[boardTripId ?? ''] ?? null
            ),
            boardLeg?.from?.stop?.gtfsId ?? null,
            boardVehicleRecord.vehicle.nextStopId ?? null
          )
        }
      : null
    // The aboard facts as they stand NOW, not as the tick found them (75.5).
    // `goMode` is the snapshot taken at the top of this function, and since
    // then this tick's performVehicleMatching has written the vehicle match and
    // the riding decision may have set or cleared `riding`. Read off the
    // snapshot, the "strong match on this boarding" guard saw the PREVIOUS
    // tick's match: replayed 2026-10-20 09:34:30 (transfer-match-1020), the
    // planned 94 trip's bus 1:2015 was matched `high` at 17 m and "94 missed ·
    // next departure" plus an auto-applied re-plan followed 22 ms later, with
    // the riding fact landing on the next tick.
    const goModeNow = getState().otp?.goMode
    // Not on the tick that undoes a wrong boarding (77.3): the leg it would
    // judge is the swapped plan's, a trip the rider was never on.
    const missedCtx = falseBoardUndo
      ? null
      : classifyMissedBus({
          boardVehicle: boardVehicleInfo,
          // ...and the boarding the rider has already made, which a cleared
          // `riding` no longer says (75.3).
          clearedRiding: session.clearedRiding,
          currentLegIndex: boardSearchLegIndex,
          departureOverrideMs: departureOverride,
          legs: itinerary.legs,
          liveLegTimes: goMode.liveLegTimes || {},
          nowMs: currentTime.getTime(),
          progressOnCurrentLeg:
            progress.currentLegIndex === boardSearchLegIndex ? progress : null,
          riderPosition: currentPosition,
          riderSpeedMps: position.coords.speed ?? null,
          riding: goModeNow?.riding ?? null,
          vehicleConfidence: goModeNow?.vehicleMatch?.match?.confidence
        })
    // Carried to the next tick's progress for the current-leg card's hold.
    // The card may only give up a departure it is already showing on evidence,
    // and this is the app's one definition of "gone" — reused, not re-derived.
    session.riderBoardingMiss = missedCtx
      ? {
          definitive: missedCtx.definitive,
          effectiveBoardMs: missedCtx.effectiveBoardMs
        }
      : null
    const missedEvent =
      missedCtx &&
      checkMissedBus(
        missedCtx,
        itinerary.legs,
        goMode.notifications?.sentNotifications || []
      )
    if (missedEvent) notifications.push(missedEvent)

    // An AMBIGUOUS missed bus, once its re-plan has settled.
    //
    // checkMissedBus says nothing for an ambiguous miss (it returns null), and
    // that is deliberate: from eb74a9d8 until 2026-09-03 the app pushed "…may
    // have left… — checking alternatives…" the instant it detected one, ran a
    // real search, put the answer in goMode.reRoute, and then showed the rider
    // nothing at all, because the Switch/Keep card that used to render that
    // slice had been deleted. Observed on the 18:24 ride: the push at
    // 18:24:39.372, two real itineraries at 18:24:43.856, and no screen that
    // could display them.
    //
    // So the story is told here instead, once, when there is something to tell:
    // the candidates go to the planner (the rider's own "other ways from here"
    // screen, with its "Switch to this trip" button — nothing is applied, which
    // is the point, because the app is NOT sure the bus is gone), and one push
    // carries the outcome in the numbers the rider acts on. When the search
    // came back empty they are told that in the same push rather than left
    // waiting on a search that already finished.
    //
    // Latched on the departure AND on what the rider was last told, so an
    // improvement (settled with nothing, then a retry finds something) is worth
    // a second push while a repeat of the same answer is not. The push carries
    // a stable native id, so that second one replaces the first on the wrist.
    const missedRecovery = getState().otp?.goMode?.reRoute
    const missedSettled =
      missedRecovery?.reason === 'missed-bus' &&
      !missedRecovery.autoApply &&
      (missedRecovery.status === 'found' || missedRecovery.status === 'none')
    if (missedCtx && !missedCtx.definitive && missedSettled) {
      const candidates: Itinerary[] = missedRecovery.candidates || []
      const noticeKey = `${missedCtx.effectiveBoardMs}:${
        candidates.length ? 'found' : 'none'
      }`
      if (session.missedBusNoticeKey !== noticeKey) {
        session.missedBusNoticeKey = noticeKey
        // Only claim the planner when there is something to put in it; a
        // "no alternatives" push must not also throw the rider off their trip
        // screen onto an empty results list.
        if (candidates.length) dispatch(showRerouteCandidates(candidates))
        notifications.push(
          buildMissedBusOutcomeNotice({
            candidates,
            ctx: missedCtx,
            legs: itinerary.legs,
            nowMs: currentTime.getTime()
          })
        )
      }
    } else if (session.missedBusNoticeKey !== null && !missedCtx) {
      // Withdrawn: the bus was not missed after all — the rider boarded, a
      // vehicle match resumed, or the planned trip's own vehicle turned up at
      // the stop, any of which makes classifyMissedBus return null again.
      //
      // Take the claim back off the phone and the wrist, and drop the settled
      // re-plan so its now-irrelevant alternatives cannot be re-surfaced and so
      // the next recovery starts from 'idle'. The screen is deliberately NOT
      // yanked back: the rider may be reading, and the ReturnToTripBanner is
      // already one tap away — stealing it is the churn the 8/31 ride was made
      // of. Nothing new is pushed either; boarding announces itself.
      session.missedBusNoticeKey = null
      cancelPush(MISSED_BUS_NOTICE_ID)
      if (missedSettled) dispatch(clearReroute())
    }

    // Set when the approach alert quotes this boarding's minutes on this tick,
    // so the drift watcher can fold that figure in rather than contradict it
    // a minute later (24.4).
    let boardMinutesToldMs: number | null = null

    // "Your bus is coming", while the rider walks or bikes to the stop —
    // rider-requested from the kerb on 2026-08-27. Judged out here for the
    // same reason as missed-bus, on the same vehicle reading; skipped on a
    // tick that raised MISSED_BUS, which owns the bus-already-gone story, and
    // once riding is established there is nothing left to announce.
    if (
      !missedEvent &&
      !goMode.riding &&
      boardLeg &&
      routeMatch.legIndex < boardLegIndex &&
      (currentLeg?.mode === 'WALK' ||
        currentLeg?.mode === 'BICYCLE' ||
        // …or the rider got off early and is standing at an on-route stop with
        // the matcher still on the bus leg they left (8.11). This is the whole
        // point of the row: on 08-27 the rider transferred early and "was not
        // receiving notifications then to board the next bus".
        earlyAlightNow?.legIndex === routeMatch.legIndex)
    ) {
      const boardAlert = checkBoardVehicleApproach(
        boardLeg,
        {
          // Gate A: the run the rider is actually targeting. A pick that names
          // a different run makes the planned trip's vehicle somebody else's
          // bus (2026-09-04: override 12:13 against a boarding at 11:15:30).
          departureOverrideMs: departureOverride,
          liveBoardEpochMs: boardPushEpochMs,
          nowMs: currentTime.getTime(),
          // Gate B: the ground still in front of them, at the pace they are
          // actually keeping — the same access chain and the same observed
          // pace the quiet re-plan and the pacing card already run on.
          // Measured from the leg the rider is actually walking now. After an
          // early alight that is the transfer leg, not the bus leg the matcher
          // still favours — and none of it is done yet, so no progress figure
          // applies (the matcher's is progress along the BUS leg).
          secondsToBoardStop: accessSecondsToBoardStop(
            itinerary.legs,
            boardSearchLegIndex,
            boardSearchLegIndex === routeMatch.legIndex
              ? progress.currentLegProgress
              : null,
            observedBikeSpeedMps()
          ),
          vehicle: boardVehicleInfo
        },
        goMode.notifications?.sentNotifications || []
      )
      if (boardAlert) {
        notifications.push(boardAlert)
        // "Bus here" carries no number, so it cannot contradict anything; only
        // the "Bus coming · N min" stage hands the rider a figure to hold.
        if (boardAlert.type === 'BOARD_BUS_APPROACHING') {
          boardMinutesToldMs = boardPushEpochMs
        }
      }
    }

    // Has the bus the rider is travelling toward moved? Judged out here rather
    // than inside checkForNotifications because the answer needs a baseline
    // held across ticks — the same reason classifyMissedBus lives out here.
    //
    // Skipped entirely on a tick that already raised MISSED_BUS or LEAVE_SOON:
    // both say the actionable thing, and a second buzz would only dilute them.
    // Skipping rather than discarding also keeps the baseline intact, so a
    // drift that is still real re-alerts on the next tick.
    const supersedesDrift = notifications.some(
      (n) => n.type === 'MISSED_BUS' || n.type === 'LEAVE_SOON'
    )
    if (
      !supersedesDrift &&
      getState().otp.config.goMode?.departureDrift !== false
    ) {
      const onAccessLeg =
        currentLeg?.mode === 'WALK' || currentLeg?.mode === 'BICYCLE'
      const boardingTripId =
        boardingLeg?.trip?.gtfsId || boardingLeg?.tripId || null
      // The drift alert and the approach alert must be talking about the SAME
      // boarding, or "they agree on the number" is meaningless. They coincide
      // on an ordinary walk-then-bus tick; where they do not (an early alight
      // moves boardSearchLegIndex on, a transfer leg sits between them) the
      // honest answer is no figure, which evaluateDepartureDrift handles by
      // holding the baseline and saying nothing.
      const driftWatchesBoardLeg = boardingLegIndex === boardLegIndex
      const drift = evaluateDepartureDrift(session.lastDepartureBaseline, {
        boardingKey:
          onAccessLeg && boardingLeg?.transitLeg && boardingTripId
            ? `${boardingLegIndex}:${boardingTripId}:${
                departureOverride ?? 'plan'
              }`
            : null,
        // The rider's cadence window is shared with "Bus coming" / "Leave in
        // N min" — whichever spoke last starts it (24.4).
        lastBoardMinutesPushAtMs: lastBoardMinutesPushAtMs(
          goMode.notifications?.sentNotifications
        ),
        // A rider-selected departure is a DIFFERENT bus from the one
        // liveLegTimes follows (it keys off the planned leg's trip id), so
        // there is no honest live figure to watch and nothing to report.
        liveDepartureMs:
          departureOverride == null && driftWatchesBoardLeg
            ? boardPushEpochMs
            : null,
        nowMs: currentTime.getTime(),
        routeName:
          boardingLeg?.routeShortName ||
          boardingLeg?.routeLongName ||
          'Your bus',
        toldDepartureMs: driftWatchesBoardLeg ? boardMinutesToldMs : null,
        waitSeconds: progress.waitTimeAtStop ?? null
      })
      session.lastDepartureBaseline = drift.next
      if (drift.alert) notifications.push(drift.alert)
    }

    // Show notifications. Always record them in state (so replay assertions and
    // the debug log see the sequence), but suppress the real-world side effects
    // (in-app toast/vibration and the phone's system notification) during replay
    // so a fast offline replay loop doesn't buzz the phone.
    const replaying = isReplayActive()
    // The body of this loop is `emitNotification` above. Repeat suppression
    // lives in each individual check, not there: turn cues are latched per
    // (cue, stage) for the life of the leg in checkUpcomingTurn, with
    // wasRecentlySent's window as a backstop; the others carry their own
    // windows. This comment used to claim checkForNotifications guaranteed
    // "each fires at most once" — it never did and gated nothing, and on 7/31 a
    // stationary rider got the same turn pushed 14 times in 7 min.
    notifications.forEach((notification) => {
      emitNotification(dispatch, notification, goMode.notifications)
    })

    // The two sticky cards on the rider's wrist. Both sit BELOW the arrival
    // quiesce's `else if (hasArrived) return`, so the tick that latches arrival
    // is the last one that ever reaches them — which means whatever card was
    // posted last has no path to being cleared. On the 2026-08-28 ride the
    // watch still read "Turn left on George Perry Floyd Jr Place" 88 minutes
    // after the trip ended; only endGoMode cancels these, so a rider who
    // backgrounds or kills the app keeps a dead turn on their wrist. That
    // became reachable when 73ef2b9a taught arrival to fire on distance
    // (correctly — it is why the trip ends at all now), moving the latch off
    // the final tick and ahead of the last cue.
    //
    // Arrival is the end of navigation: clear both, once, and do not evaluate
    // them again. Evaluating would be worse than doing nothing — the arrival
    // tick can still have a cue pending, so it would post a fresh turn card
    // onto a wrist that nothing will visit again.
    if (getState().otp.goMode?.arrivedAt != null) {
      if (session.lastTurnCardKey !== null) {
        cancelPush(TURN_CARD_NOTIFICATION_ID)
        session.lastTurnCardKey = null
      }
      if (session.lastPacingCard !== null) {
        cancelPush(PACING_CARD_NOTIFICATION_ID)
        session.lastPacingCard = null
      }
    } else {
      // What to show and when to swap or clear it is decided in
      // util/go-mode/turn-card.ts, which carries the reasoning and the rides
      // behind it.
      const turnCard = evaluateTurnCard(session.lastTurnCardKey, {
        currentLeg,
        enabled: !replaying && getState().otp.config.goMode?.turnCard !== false,
        progress
      })
      session.lastTurnCardKey = turnCard.next
      if (turnCard.post) {
        sendPush({ id: TURN_CARD_NOTIFICATION_ID, ...turnCard.post })
      } else if (turnCard.clear) {
        cancelPush(TURN_CARD_NOTIFICATION_ID)
      }

      // The pacing card (id 2, alongside the turn card): ride time left, the
      // bus being chased, and the buffer at the stop, so the rider knows
      // whether to go fast or slow. Every decision — cadence, clearing, and the
      // enable gate — lives in util/go-mode/pacing-card.ts.
      //
      // The last two arguments are the rider's 2026-09-01 ask (6.10a): the
      // feed's own departure (liveBoardMs is already the boardRealtime-gated
      // one, computed above for exactly this reason) and the rolling observed
      // cycling pace, which is non-null only after the rider has really been
      // moving on a bike leg. With both, the card's buffer becomes measured
      // flex rather than plan arithmetic, and it is allowed to buzz when that
      // flex erodes. Without them the card behaves exactly as it did.
      const pacingCard = evaluatePacingCard(session.lastPacingCard, {
        currentLeg,
        enabled:
          !replaying && getState().otp.config.goMode?.pacingCard !== false,
        liveBoardEpochMs: liveBoardMs,
        nextLeg,
        nowMs: currentTime.getTime(),
        observedSpeedMps: observedBikeSpeedMps(),
        progress
      })
      session.lastPacingCard = pacingCard.next
      if (pacingCard.post) {
        sendPush({ id: PACING_CARD_NOTIFICATION_ID, ...pacingCard.post })
      } else if (pacingCard.clear) {
        cancelPush(PACING_CARD_NOTIFICATION_ID)
      }
    }

    // Whether a missed bus re-plans now, whether the result is applied without
    // asking, and the per-departure retry schedule all live in
    // util/go-mode/missed-bus-recovery.ts.
    const recovery = evaluateMissedBusRecovery(
      session.missedBusRerouteAttempt,
      {
        justRaised: missedEvent != null,
        missed: missedCtx,
        // Wall clock, not currentTime: the retry schedule is about how long the
        // rider has really been stranded, and this is what the inline version
        // used. It does mean a sped-up replay does not reproduce the retry
        // cadence faithfully — see the note in missed-bus-recovery.ts.
        nowMs: Date.now(),
        reRouteStatus
      }
    )
    session.missedBusRerouteAttempt = recovery.next
    if (falseBoardUndo) {
      // Undoing a wrong boarding (77.3) — see undoFalseBoarding.
      dispatch(undoFalseBoarding())
    } else if (recovery.replan && missedCtx) {
      // Never reached while the rider is aboard: classifyMissedBus returns null
      // outright when the sticky riding fact is set (notification-service,
      // "Aboard already?"), so a missed-bus re-plan can only ever run for a
      // rider who is not on a bus. That is what makes this path's
      // currentPositionOrigin anchor — the next stop ahead — safe.
      //
      // 51.3: and never from a fix too poor to say where the rider is. On
      // 2026-10-13 09:31:25 this re-plan went out from a 1,414 m fix 1,247 m
      // south of a rider standing at I-35W & 46th St, and installed a 2 km
      // bike loop back to the same station. With no usable fix it waits, and
      // the attempt is handed back unspent with its clock at zero, so the
      // first tick that has a usable fix re-plans (retryDue in
      // missed-bus-recovery) — at 09:31:48 on that ride, the 90 m fix.
      if (!currentPositionOrigin(getState(), { trustedOnly: true })) {
        const next = session.missedBusRerouteAttempt
        session.missedBusRerouteAttempt = next
          ? { ...next, attempts: Math.max(0, next.attempts - 1), lastAtMs: 0 }
          : next
        noteReplanOriginWait(dispatch, getState(), 'missed-bus')
      } else {
        noteReplanOriginResume(dispatch, getState(), 'missed-bus')
        dispatch(
          reRouteFromCurrentPosition({
            autoApply: recovery.autoApply,
            keepRouteId: getLegRouteId(
              itinerary.legs[missedCtx.boardLegIndex] as Leg
            ),
            reason: 'missed-bus'
          })
        )
      }
    } else if (
      // Boarded an EARLIER same-route trip than the itinerary planned (the
      // auto-anchor targets it while walking; this fixes the legs once the
      // rider is verifiably aboard). Proof is either a confirmed vehicle
      // match on a different tripId than planned, or simply being aboard
      // before the planned bus could exist. Recovery is replanFromAboard:
      // the boarded trip's own schedule drives the alight optimizer, so the
      // applied itinerary's first leg IS the ridden bus and downstream
      // transfers are real; beginGoMode (via the auto-apply path) then
      // resets the override.
      (() => {
        // 'none' is a settled failed/empty attempt — retryable, same as the
        // missed-bus auto-update. Anything else is in flight or showing a card.
        if (reRouteStatus !== 'idle' && reRouteStatus !== 'none') return false
        const riding = goMode.riding
        if (!riding || riding.legIndex == null || riding.legIndex < 0)
          return false
        // The leg the ridden TRIP is on, not the leg the fact happens to be
        // stamped with (backlog 23.2c).
        //
        // This read `itinerary.legs[riding.legIndex]` and refused anything
        // non-transit, and on 2026-09-21 ride 1 that made the rider's own
        // confirmation unusable: `CONFIRM_VEHICLE` at 09:22:10 named Orange
        // Line trip 1:1268952 at 215.7 m, `SET_RIDING` carried `legIndex: 0`
        // — the BIKE leg — and so this returned false on every tick and
        // `replanFromAboard({reason:'boarded-earlier'})` could never fire.
        // The confirmed bus was never spliced in; three quiet access re-plans
        // went on rebuilding a bike leg from the moving bus back to Lake St
        // for a 10:12 departure, and the rider killed the trip at 09:23:45.
        //
        // replanFromAboard already resolves its splice anchor from the trip
        // this way (`boardedLegIndex`), so the trigger now asks the same
        // question as the remedy. An access-leg fact must also be EVIDENCED —
        // a real vehicle id, i.e. the rider's confirmation or a trusted match,
        // never a GPS projection.
        const ridingLegForReplanIndex = ridingTransitLegIndex(
          itinerary.legs,
          riding
        )
        if (ridingLegForReplanIndex < 0) return false
        const ridingLeg = itinerary.legs[ridingLegForReplanIndex]
        if (!ridingLeg?.transitLeg) return false
        if (
          ridingLegForReplanIndex !== riding.legIndex &&
          !ridingFactIsEvidenced(riding)
        ) {
          return false
        }
        // Key the latch on facts that SURVIVE an auto-apply. legIndex is
        // exactly the field the splice rewrites, so on 8/2 every successful
        // replan minted a fresh key and reset the attempt counter — the cap
        // never held. tripId and boardedAt are both preserved by setRiding
        // across the splice, and both change on a genuine re-board, since
        // TRANSITION_LEG clears riding on alight.
        const boardingKey = `${riding.tripId ?? ''}:${riding.boardedAt ?? ''}`
        // The retry spacing runs on the tick's clock (75.29), like every gate
        // below: on the wall clock a replay's re-plan count moved with its
        // speed (28.7: 0 at 1x, 3 at 6x, 0 at 8x, 1 at 25x on one build).
        if (
          session.earlyBoardReplan?.key === boardingKey &&
          (session.earlyBoardReplan.attempts >=
            EARLY_BOARD_REPLAN_MAX_ATTEMPTS ||
            currentTime.getTime() - session.earlyBoardReplan.lastAtMs <
              EARLY_BOARD_REPLAN_RETRY_MS)
        ) {
          return false
        }
        // The proof gates live in shouldReplanBoardedEarlier: a trusted match
        // on a different trip must also be sustained (a flap can't arm it),
        // same-headsign (an opposite-direction same-route vehicle is never
        // "the earlier bus you boarded" — 7/29), and backed by a fresh feed
        // record for the matched vehicle.
        const matched = goMode.vehicleMatch?.match
        const ridingVehicles =
          state.otp?.transitIndex?.routes?.[
            riding.routeId ?? getLegRouteId(ridingLeg as Leg) ?? ''
          ]?.vehicles
        const matchedRecord =
          findVehicleById(
            ridingVehicles,
            matched?.vehicleId,
            currentTime.getTime()
          ) ??
          findVehicleForTrip(
            ridingVehicles,
            matched?.tripId,
            currentTime.getTime()
          )
        // The ridden leg's board time as the feed has it now. Without this the
        // early-board clock test runs on the plan's frozen startTime, and a bus
        // running ahead of schedule reads as a bus the rider could not yet be
        // on. Same resolution as the boarding-approach alert below.
        const liveRidingBoard = goMode.liveLegTimes?.[ridingLegForReplanIndex]
        if (
          !shouldReplanBoardedEarlier({
            liveBoardEpochMs:
              liveRidingBoard?.boardRealtime &&
              liveRidingBoard.boardEpoch != null
                ? liveRidingBoard.boardEpoch
                : null,
            nowMs: currentTime.getTime(),
            // Every leg's trip, so the gate can tell "an earlier run of this
            // route" from "the trip of a leg already ridden" — the 8/31
            // transfer loop was entirely the latter.
            plannedTripIds: (itinerary.legs || []).map(
              (l: any) => l?.trip?.gtfsId ?? l?.tripId ?? null
            ),
            ridingBoardedAtMs: riding.boardedAt ?? null,
            ridingLeg: ridingLeg as Leg,
            ridingTripId: riding.tripId,
            vehicleMatchState: goMode.vehicleMatch,
            vehicleRecord: matchedRecord
          })
        ) {
          return false
        }
        session.earlyBoardReplan = {
          attempts:
            session.earlyBoardReplan?.key === boardingKey
              ? session.earlyBoardReplan.attempts + 1
              : 1,
          key: boardingKey,
          lastAtMs: currentTime.getTime()
        }
        return true
      })()
    ) {
      // Every trust gate lives above (shouldReplanBoardedEarlier IIFE,
      // rebind hysteresis, attempt caps, session.earlyBoardReplan bookkeeping) —
      // only the dispatched recovery changed. The old keepRouteId point-plan
      // could still legally board the same route at a different station;
      // the aboard replan keeps the rider on the physically-boarded trip by
      // construction.
      dispatch(replanFromAboard({ autoApply: true, reason: 'boarded-earlier' }))
    } else if (
      shouldQuietReplanAccessLeg({
        currentLeg,
        // The drift itself, not only a fresh alert about it. checkRouteDeviation
        // dedups on a 120 s window because that is how often it is decent to
        // interrupt someone — borrowing it as the re-plan's retry interval is
        // why 8/28's 670 m leg went un-replanned for three minutes and why
        // scaling the re-plan cooldown alone would have changed nothing. Rate
        // is quietReplanAdmitted's job now.
        distanceFromRoute: persistedDistanceFromRoute,
        notifications,
        reRouteStatus
      })
    ) {
      // Drifted off a walk/bike leg: the rider chose their own way. Quietly
      // re-plan the access path from where they are (car-GPS style) — no card,
      // no screen change; same-route rule enforced by the picker. Why a transit
      // leg gets nothing automatic is in deviation.ts.
      dispatch(quietReplanAccessLeg())
    }
  }
}

/**
 * Start polling vehicle positions for a transit route.
 */
export function startVehicleTracking(routeId: string) {
  return function (dispatch: any) {
    // Clean up any existing interval
    if (session.vehiclePositionIntervalId) {
      clearInterval(session.vehiclePositionIntervalId)
      session.vehiclePositionIntervalId = null
    }

    // Fetch immediately, then every 15 seconds
    dispatch(getVehiclePositionsForRoute(routeId))

    if (isReplayActive()) {
      // Replay drives vehicle refresh off the simulated clock (per GPS tick in
      // scheduleNextSimulationPoint), not wall-clock — so fast/slow playback
      // stays deterministic. Just remember which route to refresh.
      replayTrackedRouteId = routeId
    } else {
      session.vehiclePositionIntervalId = setInterval(() => {
        dispatch(getVehiclePositionsForRoute(routeId))
        dispatch(performVehicleMatching(routeId))
      }, 15000)
    }

    dispatch({
      payload: getCurrentTime().getTime(),
      type: SET_TRANSIT_LEG_ENTERED
    })
  }
}

/**
 * Stop polling vehicle positions.
 */
export function stopVehicleTracking() {
  return function (dispatch: any) {
    if (session.vehiclePositionIntervalId) {
      clearInterval(session.vehiclePositionIntervalId)
      session.vehiclePositionIntervalId = null
    }
    replayTrackedRouteId = null
    dispatch(clearVehicleMatch())
  }
}

/**
 * Match user position against live vehicle positions.
 */
export function performVehicleMatching(routeId: string) {
  return function (dispatch: any, getState: any) {
    const state = getState()
    const goMode = state.otp?.goMode
    if (!goMode?.isActive) return

    const userPos = goMode.tracking.lastPosition
    if (!userPos) return

    const vehicles = state.otp?.transitIndex?.routes?.[routeId]?.vehicles || []
    if (vehicles.length === 0) {
      // No vehicles on this route at all. Usually the feed simply hasn't
      // landed yet, but some agencies (e.g. MVTA before its GTFS-RT was wired
      // up) publish none — count the empty polls so the UI can stop promising
      // a match that will never come. See NO_LIVE_VEHICLE_POLLS.
      dispatch({
        payload: { emptyPolls: (goMode.vehicleMatch?.emptyPolls || 0) + 1 },
        type: UPDATE_VEHICLE_MATCH
      })
      return
    }

    // A match for ANOTHER route is no evidence about this one (67.2): the
    // rider has changed vehicles, so it neither short-circuits as confirmed
    // nor seeds the matcher's continuity. advanceToLeg clears it at the leg
    // change; this covers the paths that arm a leg without one (start,
    // resume). An interlined leg keeps its bus — see matchFollowsRoute.
    const storedMatch = goMode.vehicleMatch?.match || null
    const previousMatch = matchFollowsRoute(
      storedMatch,
      routeId,
      goMode.activeItinerary?.legs ?? []
    )
      ? storedMatch
      : null

    // A confirmed match never re-matches — but it must not freeze either. On
    // 7/29 the confirmed record kept its confirmation-time lastSeen/nextStopId
    // for the whole ride, so a dead feed looked healthy and the next-stop fact
    // was useless. Refresh distance/lastSeen/nextStopId from the SAME
    // vehicle's feed record; absent from the feed → dispatch nothing and let
    // lastSeen age honestly (the badge goes stale at VEHICLE_MATCH_FRESH_MS).
    if (previousMatch?.confidence === 'confirmed') {
      const refreshed = refreshConfirmedMatch(
        previousMatch,
        vehicles,
        userPos.coords.latitude,
        userPos.coords.longitude,
        // The tick's clock (75.29): on the wall clock a replayed confirmed
        // match's lastSeen read weeks stale and a fresh one's read live.
        getCurrentTime().getTime()
      )
      if (refreshed) {
        dispatch({
          payload: { emptyPolls: 0, match: refreshed },
          type: UPDATE_VEHICLE_MATCH
        })
      }
      return
    }

    // Widen the match radius by rider speed: on a moving bus the GTFS-RT
    // position lags behind the rider (freeway BRT can outrun the feed by
    // several hundred meters), so fixed walking-scale radii never match.
    // Speed also feeds the direction gate — headings only count against a
    // candidate while the rider is actually moving.
    const riderSpeed = userPos.coords.speed

    // Which way is the rider's own leg going? The PLANNED leg cannot say — the
    // plan query never fetched direction_id — so ask the feed: find the record
    // for the trip the rider is supposed to be on and read its direction. When
    // that trip isn't currently reporting there is no expected direction and
    // the gate stays inert, which is the honest answer rather than a guess.
    // The leg the rider is boarding: the next TRANSIT leg at or after the one
    // the matcher favours. Reading the matcher's own leg would name the access
    // leg while the rider is still walking to the stop, and an access leg has
    // no trip and no boarding stop id — so both the direction gate and the
    // board-stop gate below would go inert exactly while the rider waits.
    const legs: any[] = goMode.activeItinerary?.legs ?? []
    const matcherLegIndex = goMode.routeMatch?.legIndex ?? 0
    const boardLegIndex = legs.findIndex(
      (l: any, i: number) => i >= matcherLegIndex && l?.transitLeg
    )
    const plannedLeg: any =
      boardLegIndex >= 0 ? legs[boardLegIndex] : legs[matcherLegIndex]
    const plannedTripId = plannedLeg?.trip?.gtfsId || plannedLeg?.tripId || null
    const expectedDirectionId = plannedTripId
      ? vehicles.find((v: any) => v.tripId === plannedTripId)?.directionId ??
        null
      : null

    const matchResult = matchUserToVehicle(
      userPos.coords.latitude,
      userPos.coords.longitude,
      userPos.coords.heading,
      vehicles,
      routeId,
      previousMatch,
      // The BASE radius. Each frame now pays for its own feed lag inside the
      // matcher (measureVehicle age-corrects it to now), and the rider-speed
      // widening survives only as the fallback for a frame that carries no
      // usable `seconds`/`speed` — which is what 12.11 asked for: on
      // 2026-09-15 a 61 s-old frame for bus 8220 sat ~1,340 m back while
      // speedAdjustedRadius(80, 22) allowed 1,070 m, and the correct vehicle
      // was rejected 27 times in 28 minutes.
      80,
      riderSpeed,
      expectedDirectionId,
      // The bus the rider is riding keeps the match unless it is truly gone
      // (35.1, 12.11): held in range through a heading-less or turn-stale
      // frame, and ranked by its corridor as well as its projected point.
      // Frames are aged against the tick's clock (54.6): the wall clock on a
      // ride, the sim clock in a replay — where Date.now() made every
      // recorded frame read as hours old and the matcher drop it.
      {
        nowMs: getCurrentTime().getTime(),
        ridingVehicleId: goMode.riding?.vehicleId ?? null
      }
    )

    // Track consecutive matches — per tick, and per distinct feed frame. The
    // tick count drives the confidence promotion as before; the frame count
    // is what the riding rebind gate also needs, because on 2026-09-28 nine
    // ticks against ONE 8151 frame rebound the ride (35.1).
    const prevId = previousMatch?.vehicleId
    let consecutiveMatches = goMode.vehicleMatch?.consecutiveMatches || 0
    let consecutiveFrames = goMode.vehicleMatch?.consecutiveFrames || 0
    if (matchResult.vehicleId && matchResult.vehicleId === prevId) {
      consecutiveMatches++
      if (matchResult.frameKey !== previousMatch?.frameKey) {
        consecutiveFrames++
      }
      // Promote to 'high' after 2+ consecutive matches with same vehicle
      if (consecutiveMatches >= 2 && matchResult.confidence === 'medium') {
        matchResult.confidence = 'high'
      }
    } else {
      consecutiveMatches = matchResult.vehicleId ? 1 : 0
      consecutiveFrames = matchResult.vehicleId ? 1 : 0
    }

    dispatch({
      payload: {
        consecutiveFrames,
        consecutiveMatches,
        emptyPolls: 0,
        match: matchResult
      },
      type: UPDATE_VEHICLE_MATCH
    })

    // Update nearby vehicles for boarding prompt (same speed widening)
    const nearby = findNearbyVehicles(
      userPos.coords.latitude,
      userPos.coords.longitude,
      vehicles,
      200,
      { nowMs: getCurrentTime().getTime(), userSpeedMps: riderSpeed }
    )
    dispatch({ payload: nearby, type: UPDATE_NEARBY_VEHICLES })

    // Boarding confirmation. shouldShowBoardingPrompt fires only when the
    // vehicle match is still low/medium confidence — i.e. we're unsure which
    // bus the rider is on.
    if (
      !goMode.boardingPrompt?.shown &&
      shouldShowBoardingPrompt(
        matchResult,
        goMode.boardingPrompt?.transitLegEnteredAt,
        getCurrentTime().getTime(),
        goMode.boardingPrompt?.lastDismissedAt
      )
    ) {
      // On a planned trip the route is already known from the itinerary, so we
      // never ask the rider which bus they're on. When a clear vehicle on that
      // route is matched (this matcher only ever considers `routeId`), auto-
      // confirm it and keep guidance moving. 'low' confidence means several
      // same-route buses are ambiguously near — binding one could pick the
      // wrong bus, and confirming freezes further matching, so we stay silent
      // and let the match keep refining rather than guessing. The manual prompt
      // is reserved for the onboard ("I'm already on the bus") flow, which has
      // no itinerary and genuinely needs the rider to identify their route.
      if (goMode.activeItinerary) {
        // Auto-confirming is the app boarding the rider on their behalf, so it
        // needs more than one poll and more than a bus that is on its way.
        //
        // 2026-09-01 ride 1, 08:26:26: one poll (`consecutiveMatches: 1`,
        // confidence `medium`), vehicle 8139 135 m off with `nextStopId` still
        // "I-35W & 98th St Station" — the rider's OWN boarding stop, so it had
        // not arrived — and the rider standing on the platform at 0.0-0.9 m/s.
        // This fired anyway, minted `confidence: "confirmed"`, and SET_RIDING
        // landed 3 ms later. The boarded-earlier branch then swapped the whole
        // itinerary with `autoApply: true`, moving the estimated arrival
        // +8m54s. Both halves of that are the same missing gate.
        if (
          matchResult.vehicleId &&
          matchResult.confidence !== 'low' &&
          consecutiveMatches >= BOARD_AUTO_CONFIRM_MIN_CONSECUTIVE &&
          vehicleReachedBoardStop(matchResult, plannedLeg)
        ) {
          dispatch(confirmVehicleSelection(matchResult.vehicleId))
        }
      } else if (!goMode.riding) {
        // With sticky riding state set, the rider's bus is already known —
        // never re-ask, even in the onboard flow.
        dispatch(showBoardingPromptAction())
      }
    }
  }
}

/**
 * Search the rider's OWN boarding route for live vehicles around them, then
 * open the boarding prompt on what that search found.
 *
 * The prompt renders `vehicleMatch.nearbyVehicles`, and until 2026-09-13 the
 * only writer of that list was `performVehicleMatching`, which the 15 s
 * `startVehicleTracking` interval runs and which is armed only when a TRANSIT
 * leg becomes current. A rider who boards early — while Go Mode still has them
 * on the bike/walk access leg — therefore tapped "I'm on the bus" into a list
 * nothing had ever written: 11:36:24 and 11:36:37 that day, aboard Green Line
 * train 1:32141, zero UPDATE_NEARBY_VEHICLES in the window, and the sheet said
 * "No buses detected nearby" while the app's own 20 s poll of route 1:902 (the
 * access-leg poll in handlePositionUpdate) held that train in every response.
 *
 * So the tap runs the search itself, against the route the rider already chose
 * — the itinerary's next transit leg, never a wider set of routes or modes.
 * The sheet opens immediately in its searching state; the empty-list copy is
 * only reachable once a poll has actually been compared against a fix.
 */
export function searchBoardingVehicles() {
  return async function (dispatch: any, getState: any) {
    const goMode = getState().otp?.goMode
    const legs: any[] = goMode?.activeItinerary?.legs ?? []
    const matcherLegIndex = goMode?.routeMatch?.legIndex ?? 0
    // After an early alight (8.11) the matcher still sits on the transit leg
    // the rider stepped off, so the boarding to look for starts one leg on —
    // the same rule the tick's access-leg poll and classifyMissedBus use.
    const searchFromIndex =
      goMode?.earlyAlight?.legIndex === matcherLegIndex
        ? matcherLegIndex + 1
        : matcherLegIndex
    const boardLegIndex = findBoardLegIndex(legs, searchFromIndex)
    const boardLeg: any = boardLegIndex >= 0 ? legs[boardLegIndex] : null
    const routeId = boardLeg ? getLegRouteId(boardLeg) : null

    // With no route to poll there is no search to announce, and the prompt
    // keeps exactly the behaviour it had.
    if (!routeId) {
      dispatch(showBoardingPromptAction())
      return
    }
    // Otherwise the sheet opens on the same tick as the tap, already saying it
    // is looking — the poll below is a round trip away.
    dispatch(setBoardingSearching(true))
    dispatch(setBoardingSearchFailed(false))
    dispatch(showBoardingPromptAction())

    try {
      // Refresh rather than trust the store: the access-leg poll runs at 20 s
      // and the tap can land just before the next one.
      const poll = await dispatch(getVehiclePositionsForRoute(routeId))
      // A feed that would not answer is a different thing from a feed with
      // nothing on it (17.5) — say which, and offer the retry.
      if (queryActionFailed(poll)) dispatch(setBoardingSearchFailed(true))
      const state = getState()
      const pos = state.otp?.goMode?.tracking?.lastPosition
      // No fix means nothing to compare a frame against — leaving the list
      // untouched keeps the sheet honest about what it does not know.
      if (!pos) return
      // Feed records carry no route name or colour; the leg the rider picked
      // does, and every vehicle here is on that leg's route by construction.
      const vehicles = (
        state.otp?.transitIndex?.routes?.[routeId]?.vehicles || []
      ).map((v: Record<string, unknown>) => ({
        ...v,
        routeColor: v.routeColor ?? boardLeg.routeColor ?? null,
        routeName:
          v.routeName ??
          (boardLeg.routeShortName || boardLeg.routeLongName || null),
        routeTextColor: v.routeTextColor ?? boardLeg.routeTextColor ?? null
      }))
      const nearby = findNearbyVehicles(
        pos.coords.latitude,
        pos.coords.longitude,
        vehicles,
        PICKER_RADIUS_METERS,
        { nowMs: getCurrentTime().getTime(), userSpeedMps: pos.coords.speed }
      )
      dispatch({ payload: nearby, type: UPDATE_NEARBY_VEHICLES })
    } catch {
      // Best-effort: a feed that will not answer is reported by the sheet
      // ending its search, not by an unhandled rejection off a button tap.
      dispatch(setBoardingSearchFailed(true))
    } finally {
      dispatch(setBoardingSearching(false))
    }
  }
}

/**
 * "On a different bus?" — the link under the waiting card and the access
 * (bike/walk) card (51.1, rider's design answer B, 2026-10-13).
 *
 * Ride mv6ret6s-h5he2i: the rider waited at I-35W & 98th St Gate C for the
 * planned 539, then boarded a 546 at 09:52. The plan did not hold the 546 and
 * the app polled only route 1:539, so there was no vehicle match, no riding
 * fact and nothing the rider could tap to say which bus they were on — and the
 * quiet re-plans kept routing them back to Gate C by bike. Their note at
 * 09:52:16: "Add a button to change which bus I get on if I choose a
 * different one mid trip. This triggers a re route".
 *
 * Opens the boarding sheet in its choose-bus mode: live buses near the rider
 * from every route first, then the nearby routes as badges, then a box for a
 * route number that is not listed. Never opens by itself — only this tap.
 */
export function openChooseBusSheet() {
  return function (dispatch: any, getState: any) {
    const goMode = getState().otp?.goMode
    dispatch(
      recordGoModeControlTap('choose-bus-open', {
        legIndex: goMode?.routeMatch?.legIndex ?? null
      })
    )
    return dispatch(searchAnyNearbyBus())
  }
}

/**
 * The choose-bus sheet's search: the onboard flow's discovery across every
 * nearby route (discoverVehiclesOnNearbyRoutes), without entering that flow —
 * its status would put the onboard screen over the live trip.
 */
export function searchAnyNearbyBus() {
  return async function (dispatch: any, getState: any) {
    dispatch(openChooseBusAction())
    const pos = getState().otp?.goMode?.tracking?.lastPosition
    if (!pos) {
      // No fix to compare a feed against: the route badges and the route
      // number box still work (the schedule resolver needs a fix too, and
      // says so through the sheet's error line).
      dispatch(setBoardingSearching(false))
      return
    }
    try {
      await dispatch(discoverVehiclesOnNearbyRoutes(pos))
    } catch {
      dispatch(setBoardingSearchFailed(true))
    } finally {
      dispatch(setBoardingSearching(false))
    }
  }
}

/** True while the boarding sheet is the choose-bus one and no onboard flow is
 * running underneath it (the flow's own picker keeps its old behaviour). */
function choosingBus(goMode: any): boolean {
  const status = goMode?.onboard?.status
  return !!goMode?.boardingPrompt?.chooseBus && (!status || status === 'idle')
}

/**
 * After a choose-bus pick has stamped the riding fact: record the pick and
 * re-plan from that bus. Automatic and quiet — the rider has already said
 * which bus they are on, and asking where to get off before showing anything
 * is the redundant prompt their standing rule forbids. The riding trip id is
 * what holds the quiet access re-plan off from here on (quietReplanAccessLeg).
 */
function replanFromRiderPickedBus(
  dispatch: any,
  pick: {
    how: 'route' | 'typed' | 'vehicle'
    routeId: string | null
    tripId: string | null
    vehicleId: string | null
  }
) {
  dispatch(recordGoModeControlTap('choose-bus-pick', pick))
  return dispatch(
    replanFromAboard({ autoApply: true, reason: 'rider-picked-bus' })
  )
}

/**
 * The choose-bus sheet's "Type a route number" box (51.1): for a bus the feed
 * shows nothing for and whose route is not among the nearby badges. The
 * short name the rider typed is resolved through the route index the app
 * already holds, then the nearby routes, then OTP itself; the trip comes from
 * the same static-schedule resolver a route badge uses.
 */
export function confirmTypedRoute(typed: string) {
  return async function (dispatch: any, getState: any) {
    const wanted = (typed || '').trim()
    if (!wanted) return
    const same = (name?: string | null) =>
      !!name && name.trim().toLowerCase() === wanted.toLowerCase()
    const state = getState()
    const indexed: any[] = Object.entries(
      state.otp?.transitIndex?.routes || {}
    ).map(([id, r]: [string, any]) => ({ ...r, id: r?.id ?? id }))
    const nearby: any[] = state.otp?.transitIndex?.nearbyRoutes || []
    let route: any =
      indexed.find((r) => same(r?.shortName)) ||
      nearby.find((r) => same(r?.shortName))
    if (!route) {
      dispatch(setBoardingSearching(true))
      const resp: any = await dispatch(
        onboardGraphQLQuery(
          `{ routes(name: ${JSON.stringify(
            wanted
          )}) { gtfsId shortName longName } }`
        )
      )
      const found = (resp?.data?.routes || []).find((r: any) =>
        same(r?.shortName)
      )
      route = found ? { ...found, id: found.gtfsId } : null
    }
    if (!route?.id) {
      dispatch(setChooseBusError({ kind: 'no-route', route: wanted }))
      return
    }
    return dispatch(
      confirmOnboardRoute(route.id, {
        how: 'typed',
        shortName: route.shortName ?? wanted
      })
    )
  }
}

/**
 * The rider says they ARE on the bus (trip-sheet button, 6.10c).
 *
 * Deliberately not a new way to write `riding`: it routes through
 * `confirmVehicleSelection`, exactly as the boarding prompt's own "This one"
 * button does, so the fact that lands carries a real vehicle and trip id
 * instead of a rider-shaped placeholder — which is what makes it usable by
 * everything downstream that keys on `riding.tripId` (the alight optimizer,
 * the access re-plan's aboard check, the stop counter).
 *
 * With no vehicle matched yet there is nothing honest to name, so the existing
 * boarding prompt opens — over a search this tap starts itself, because on an
 * access leg nothing else ever fills the list it shows (see
 * {@link searchBoardingVehicles}). No new surface, and no guessing.
 */
export function confirmBoardingByRider() {
  return function (dispatch: any, getState: any) {
    const goMode = getState().otp?.goMode
    // A confirmation retires any standing denial: the rider has changed their
    // answer, and the hold exists to respect them, not to outlive them.
    session.riderDeniedBoardingAtMs = null
    const vehicleId = goMode?.vehicleMatch?.match?.vehicleId || null
    // Returned, not swallowed: the search is asynchronous and a caller (a test,
    // or any future sequencing) needs a handle on when it has settled.
    return vehicleId
      ? dispatch(confirmVehicleSelection(vehicleId))
      : dispatch(searchBoardingVehicles())
  }
}

/**
 * "Try again" on the bus picker (17.5).
 *
 * The sheet had no retry at all: when every backing request timed out the
 * rider was left with a list that could not refill itself, and the only
 * controls on screen were "Not yet" and — on the error card behind it —
 * a "Choose bus" that threw the riding fact away (17.4). Re-running the same
 * search the sheet was opened by is the whole fix; which search that is
 * depends on which entry point opened it.
 */
export function retryBoardingSearch() {
  return function (dispatch: any, getState: any) {
    // "On a different bus?" (51.1) searches every nearby route, not the plan's.
    if (getState().otp?.goMode?.boardingPrompt?.chooseBus) {
      return dispatch(searchAnyNearbyBus())
    }
    const onboardStatus = getState().otp?.goMode?.onboard?.status
    // Inside the onboard flow, discovery is what fills the list — and never
    // as a denial: the rider asked for a re-search, not to be taken off the
    // bus the app has already confirmed.
    if (onboardStatus && onboardStatus !== 'idle') {
      return dispatch(rediscoverOnboardVehicles({ denied: false }))
    }
    // Pre-boarding (access leg, 15.2): the route's own feed.
    return dispatch(searchBoardingVehicles())
  }
}

/**
 * "Not yet" / the overlay tap on the bus picker.
 *
 * Mid-ride the onboard flow renders OVER the live trip, and `status` alone
 * decides that (GoModeScreen). Dismissing the sheet without resolving the
 * status left the rider on a screen with the prompt "Which bus are you on?
 * Pick it below." and nothing below it and no way back — the 15:47:25
 * screenshot in 17.5. Mid-ride, closing the picker means going back to the
 * trip that is still running, which is exactly what the header's Back button
 * does. Pre-trip there is no trip to go back to, so the status stands and Back
 * still exits the flow.
 */
export function dismissOnboardPicker() {
  return function (dispatch: any, getState: any) {
    const goMode = getState().otp?.goMode
    const dismissible =
      goMode?.onboard?.status === 'awaiting-selection' ||
      goMode?.onboard?.status === 'discovering'
    dispatch(dismissBoardingPrompt())
    if (dismissible && goMode?.activeItinerary) dispatch(clearOnboard())
  }
}

/**
 * The rider says they are NOT on the bus (trip-sheet button, 6.10c).
 *
 * Drops the riding fact and the vehicle match that fed it, and holds the
 * evidence-free half of the board gate off for BOARDING_DENIAL_HOLD_MS so the
 * next tick cannot simply re-declare it. The rider's word is the strongest
 * signal there is in either direction; on 2026-09-01 they had to say it out
 * loud with no way to tell the app.
 */
export function denyBoardingByRider() {
  return function (dispatch: any) {
    session.riderDeniedBoardingAtMs = getCurrentTime().getTime()
    dispatch(clearRiding())
    dispatch(clearVehicleMatch())
    dispatch(dismissBoardingPrompt())
  }
}

/**
 * User selected a vehicle from the boarding prompt.
 */
export function confirmVehicleSelection(vehicleId: string) {
  return function (dispatch: any, getState: any) {
    const state = getState()
    const goMode = state.otp?.goMode
    const nearby = goMode?.vehicleMatch?.nearbyVehicles || []
    let selected = nearby.find(
      (v: { vehicleId: string }) => v.vehicleId === vehicleId
    )
    // The nearby list (tighter radius, per-tick snapshot) can miss a vehicle
    // the matcher itself found — falling through with tripId null here used to
    // confirm a bus whose run we then couldn't identify (and skipped the
    // riding fact entirely). Recover the identity from the raw route feeds.
    if (!selected) {
      const routes = state.otp?.transitIndex?.routes || {}
      for (const routeId of Object.keys(routes)) {
        const v = (routes[routeId]?.vehicles || []).find(
          (rv: { vehicleId: string }) => rv.vehicleId === vehicleId
        )
        if (v) {
          selected = { ...v, routeId: v.routeId ?? routeId }
          break
        }
      }
    }
    // 17.5. Both lookups above read the FEED, and the feed is exactly what is
    // missing when the picker's fallback row is the row the rider taps: that
    // row names the vehicle Go Mode itself has already confirmed, from state,
    // and during the 2026-09-15 outage neither `nearbyVehicles` nor
    // `transitIndex.routes` held a record for it. Falling through here
    // confirmed a bus with a null tripId, which the onboard branch below can
    // only turn into 'error' — the dead end the row exists to avoid.
    if (!selected?.tripId) {
      const known = knownAboardVehicle({
        alightedFrom: goMode?.alightedFrom ?? null,
        match: goMode?.vehicleMatch?.match ?? null,
        onboardVehicle: goMode?.onboard?.vehicle ?? null,
        riding: goMode?.riding ?? null
      })
      if (known?.vehicleId === vehicleId) selected = { ...selected, ...known }
    }

    // "On a different bus?" (51.1). A feed record with no trip id still names
    // its route, and a route is enough for the schedule resolver — the same
    // fallback a route badge takes.
    const choosing = choosingBus(goMode)
    if (choosing && !selected?.tripId && selected?.routeId) {
      return dispatch(
        confirmOnboardRoute(selected.routeId, {
          how: 'vehicle',
          shortName: selected.routeName ?? null
        })
      )
    }

    dispatch({
      payload: {
        confidence: 'confirmed' as const,
        distanceMeters: selected?.distanceMeters || null,
        label: selected?.label || vehicleId,
        lastSeen: getCurrentTime().getTime(),
        routeId: selected?.routeId ?? null,
        tripId: selected?.tripId ?? null,
        vehicleId
      },
      type: CONFIRM_VEHICLE
    })

    // An explicit rider confirmation is the strongest aboard-ness signal —
    // stamp the sticky riding fact directly (no GPS heuristics needed).
    if (selected?.routeId || selected?.tripId) {
      const prevRiding = goMode?.riding
      // Keep a board time that already had a bus behind it; re-stamp one that
      // did not. On 2026-09-01 ride 2 riding was established from GPS alone at
      // 10:47:15 with `vehicleId: null`; real evidence arrived 3m40s later
      // (CONFIRM_VEHICLE 10:50:55, vehicle 1:8216 at 127.9 m) and this line
      // carried the fabricated `boardedAt: 1788277635049` straight through it,
      // so the recorded boarding stayed 3m40s early even after confirmation.
      const prevBoardedAt = ridingFactIsEvidenced(prevRiding)
        ? prevRiding?.boardedAt
        : null
      dispatch(
        setRiding({
          // The tick's clock, which decideRiding stamps the same field with
          // (75.29): a rider tap in a simulation wrote wall time into a field
          // faster-route-offer and replan-acceptance age on the sim clock.
          boardedAt: prevBoardedAt ?? getCurrentTime().getTime(),
          headsign: selected.tripHeadsign ?? null,
          legIndex: goMode?.routeMatch?.legIndex ?? -1,
          offRouteSince: null,
          routeId: selected.routeId ?? null,
          // The choose-bus rows carry the route's rider-facing name (51.1).
          routeShortName: choosing ? selected.routeName ?? null : null,
          tripId: selected.tripId ?? null,
          vehicleId
        })
      )
      if (choosing) {
        return replanFromRiderPickedBus(dispatch, {
          how: 'vehicle',
          routeId: selected.routeId ?? null,
          tripId: selected.tripId ?? null,
          vehicleId
        })
      }
    }

    // In the "I'm on the bus" onboard flow, use the selected vehicle's trip to
    // fetch the schedule and optimize the alight stop.
    const onboardStatus = goMode?.onboard?.status
    if (onboardStatus && onboardStatus !== 'idle') {
      if (!selected?.tripId) {
        // No trip id on the realtime feed — can't anchor to this vehicle.
        dispatch(setOnboardStatus('error'))
        return
      }
      // 17.5. MID-RIDE the flow keeps its itinerary by design — replanFromAboard's
      // explicit path renders the onboard UI over a trip that is still running
      // and never goes through BEGIN_ONBOARD_FLOW, precisely so the live trip
      // survives. This branch used to be gated on `!goMode.activeItinerary`,
      // so mid-ride a tap on "This one" did NOTHING: CONFIRM_VEHICLE hid the
      // sheet (reducers/go-mode.ts, `shown: false`) and nothing advanced the
      // status, leaving "Which bus are you on? Pick it below." over an empty
      // body. 2026-09-15 15:46:49.885: the rider picked bus 1:8140 out of the
      // list and sat on that dead end for 36 s — 19 UPDATE_PROGRESS ticks, so
      // the itinerary was live throughout — until the app relaunched itself at
      // 15:47:11.
      //
      // Mid-ride the onward plan has to come from the ACTIVE ITINERARY's
      // destination, not `currentQuery.to` (a mid-trip browse rewrites the
      // query — replanFromAboard's own warning), so the continuation is
      // replanFromAboard, not loadOnboardScheduleAndOptimize. `riding` was
      // just stamped with the selected trip above, which is what it anchors to.
      if (goMode.activeItinerary) {
        // setOnboardVehicle moves the panel to 'fetching-schedule', which is
        // the point of doing it here: without it the picker's own prompt sits
        // over an empty body for the length of a findTrip round trip (20 s at
        // the deadline).
        dispatch(
          setOnboardVehicle({
            label: selected.label || vehicleId,
            nextStopId: selected.nextStopId || null,
            routeId: selected.routeId || null,
            tripId: selected.tripId,
            vehicleId
          })
        )
        dispatch(replanFromAboard({ reason: 'rider-picked-bus' }))
        return
      }
      dispatch(
        setOnboardVehicle({
          label: selected.label || vehicleId,
          nextStopId: selected.nextStopId || null,
          routeId: selected.routeId || null,
          tripId: selected.tripId,
          vehicleId
        })
      )
      dispatch(loadOnboardScheduleAndOptimize(selected.tripId))
    }
  }
}

/**
 * Trust the rider when they tap a route: infer the specific GTFS trip they are
 * most likely on from the STATIC schedule. Uses the two facts we already have —
 * the rider's GPS (which direction's stops are near them) and their destination
 * (which direction heads toward it) — then picks, at the nearest stop, the trip
 * whose departure is closest to now. Returns { tripId, headsign } or null.
 */
export function resolveOnboardTripFromSchedule(routeId: string) {
  return async function (dispatch: any, getState: any) {
    const state = getState()
    const pos = state.otp?.goMode?.tracking?.lastPosition
    if (!pos) return null
    const userLat = pos.coords.latitude
    const userLon = pos.coords.longitude
    // Mid-trip the destination is the ACTIVE ITINERARY's, not the query's: a
    // mid-trip browse rewrites currentQuery (replanFromAboard's own warning),
    // and the choose-bus pick (51.1) is always mid-trip. Pre-trip there is no
    // itinerary and the query is what the rider asked for.
    const legsNow: any[] = state.otp?.goMode?.activeItinerary?.legs || []
    const to = legsNow.length
      ? legsNow[legsNow.length - 1]?.to
      : state.otp.currentQuery?.to

    // 1. Route directions (patterns) with their ordered stops.
    const routeResp: any = await dispatch(
      onboardGraphQLQuery(
        `{ route(id: "${routeId}") { patterns {
            code
            headsign
            stops { gtfsId lat lon }
          } } }`
      )
    )
    const patterns = routeResp?.data?.route?.patterns || []
    if (!patterns.length) return null

    // For each direction: the stop nearest the rider, and whether the
    // destination lies downstream of it (i.e. this is the way they're heading).
    const nearestIdx = (stops: any[], lat: number, lon: number) => {
      let idx = -1
      let best = Infinity
      stops.forEach((s, i) => {
        if (s?.lat == null || s?.lon == null) return
        const d = calculateDistance(lat, lon, s.lat, s.lon)
        if (d < best) {
          best = d
          idx = i
        }
      })
      return { dist: best, idx }
    }

    const scored = patterns
      .map((p: any) => {
        const stops = p.stops || []
        const rider = nearestIdx(stops, userLat, userLon)
        const dest =
          to?.lat != null && to?.lon != null
            ? nearestIdx(stops, to.lat, to.lon)
            : { dist: Infinity, idx: -1 }
        return {
          headedToDest: dest.idx > rider.idx,
          nearestStop: stops[rider.idx],
          pattern: p,
          riderDist: rider.dist
        }
      })
      .filter((s: any) => s.nearestStop)

    if (!scored.length) return null
    const towardDest = scored.filter((s: any) => s.headedToDest)
    const pool = towardDest.length ? towardDest : scored
    pool.sort((a: any, b: any) => a.riderDist - b.riderDist)
    const best = pool[0]

    // 2. Today's departures at that stop; pick the trip on the chosen direction
    // whose departure is closest to now — the bus the rider just boarded.
    // The Go Mode clock, so a replayed ride resolves against its own moment
    // (getCurrentTime is wall time on a live ride).
    const nowDate = getCurrentTime()
    const startOfToday = (() => {
      const d = new Date(nowDate.getTime())
      d.setHours(0, 0, 0, 0)
      return Math.floor(d.getTime() / 1000)
    })()
    const schedResp: any = await dispatch(
      onboardGraphQLQuery(
        `{ stop(id: "${best.nearestStop.gtfsId}") {
            stoptimesForPatterns(startTime: ${startOfToday}, numberOfDepartures: 1000, omitNonPickups: false, omitCanceled: false) {
              pattern { code route { gtfsId } }
              stoptimes {
                serviceDay
                scheduledDeparture
                realtimeDeparture
                realtimeState
                trip { gtfsId tripHeadsign pattern { code } }
              }
            }
          } }`
      )
    )
    const groups = schedResp?.data?.stop?.stoptimesForPatterns || []
    const now = nowDate.getTime()
    let chosen: { headsign?: string; tripId: string } | null = null
    let bestDelta = Infinity
    groups.forEach((g: any) => {
      if (g?.pattern?.route?.gtfsId !== routeId) return
      const samePattern = g?.pattern?.code === best.pattern.code
      ;(g.stoptimes || []).forEach((st: any) => {
        const live =
          st.realtimeState === 'UPDATED' && st.realtimeDeparture != null
        const secs = live ? st.realtimeDeparture : st.scheduledDeparture
        if (secs == null || st.serviceDay == null || !st.trip?.gtfsId) return
        const epoch = (st.serviceDay + secs) * 1000
        // Strongly prefer the direction we resolved; only fall back to the other
        // direction if it is dramatically closer in time.
        const delta = Math.abs(epoch - now) + (samePattern ? 0 : 60 * 60 * 1000)
        if (delta < bestDelta) {
          bestDelta = delta
          chosen = { headsign: st.trip.tripHeadsign, tripId: st.trip.gtfsId }
        }
      })
    })

    return chosen
  }
}

/**
 * Onboard fallback: the rider taps a nearby route ("I'm on the 546") when no
 * live vehicle was matched within range. Anchor to the nearest live vehicle on
 * that route if there is one (no radius cap — the rider says they're aboard);
 * otherwise infer the trip from the static schedule. Then run the same schedule
 * fetch + alight optimization as a direct vehicle pick.
 */
export function confirmOnboardRoute(
  routeId: string,
  /** How a choose-bus pick named the route, and its rider-facing name (51.1). */
  pickedVia: {
    how?: 'route' | 'typed' | 'vehicle'
    shortName?: string | null
  } = {}
) {
  return async function (dispatch: any, getState: any) {
    const state = getState()
    const goMode = state.otp?.goMode
    const onboardStatus = goMode?.onboard?.status
    // "On a different bus?" (51.1): mid-trip, outside the onboard flow, which
    // this used to refuse outright (the `onboardStatus === 'idle'` exit below).
    const choosing = choosingBus(goMode)
    const nearbyRoute = (state.otp?.transitIndex?.nearbyRoutes || []).find(
      (r: { id: string }) => r.id === routeId
    )
    const routeShortName =
      pickedVia.shortName ??
      nearbyRoute?.shortName ??
      state.otp?.transitIndex?.routes?.[routeId]?.shortName ??
      null
    if (choosing) dispatch(setBoardingSearching(true))
    const pos = goMode?.tracking?.lastPosition
    const routesIndex = state.otp?.transitIndex?.routes || {}
    const vehicles = (routesIndex[routeId]?.vehicles || []).filter(
      (v: { lat: number; lon: number }) => v.lat && v.lon
    )

    let chosen: any = null
    if (pos && vehicles.length) {
      chosen = findNearbyVehicles(
        pos.coords.latitude,
        pos.coords.longitude,
        vehicles,
        // A choose-bus pick (51.1) comes from a sheet that has already listed
        // every live bus within the picker's radius; a route badge tapped
        // there means none of them was the rider's, and the nearest run of
        // that route kilometres away is not either. The schedule decides.
        choosing
          ? speedAdjustedRadius(PICKER_RADIUS_METERS, pos.coords.speed)
          : Infinity,
        { nowMs: getCurrentTime().getTime(), userSpeedMps: pos.coords.speed }
      )[0]
    } else if (vehicles.length && !choosing) {
      chosen = vehicles[0]
    }

    let tripId: string | null = chosen?.tripId || null
    let label: string | null = chosen?.label || chosen?.vehicleId || null

    // No realtime vehicle on this route — infer the rider's trip from the
    // static schedule (their direction + the trip closest to now).
    if (!tripId) {
      const resolved: any = await dispatch(
        resolveOnboardTripFromSchedule(routeId)
      )
      if (resolved?.tripId) {
        tripId = resolved.tripId
        label = resolved.headsign || label
      }
    }

    if (choosing) {
      if (!tripId) {
        // Said on the sheet, which stays open: the onboard error card would
        // put the onboard screen over a trip that is still running.
        dispatch(
          setChooseBusError({
            kind: 'no-trip',
            route: routeShortName || routeId
          })
        )
        return
      }
      const vehicleId = chosen?.vehicleId || `route:${routeId}`
      dispatch({
        payload: {
          confidence: 'confirmed' as const,
          distanceMeters: chosen?.distanceMeters ?? null,
          // The bus's own number when the feed has it, else the route: the
          // schedule resolver's headsign is not something a badge can say.
          label:
            chosen?.label || chosen?.vehicleId || routeShortName || routeId,
          lastSeen: getCurrentTime().getTime(),
          routeId,
          tripId,
          vehicleId
        },
        type: CONFIRM_VEHICLE
      })
      // A new boarding: the bus the rider names is not the one any earlier
      // riding fact described, so its board time is now.
      dispatch(
        setRiding({
          boardedAt: getCurrentTime().getTime(),
          // With no live bus, `label` is the schedule resolver's headsign.
          headsign: chosen ? chosen.tripHeadsign ?? null : label ?? null,
          legIndex: goMode?.routeMatch?.legIndex ?? -1,
          offRouteSince: null,
          routeId,
          routeShortName,
          tripId,
          vehicleId
        })
      )
      return replanFromRiderPickedBus(dispatch, {
        how: pickedVia.how ?? 'route',
        routeId,
        tripId,
        vehicleId: chosen?.vehicleId ?? null
      })
    }

    if (!tripId || !onboardStatus || onboardStatus === 'idle') {
      dispatch(setOnboardStatus('error'))
      return
    }

    const vehicleId = chosen?.vehicleId || `route:${routeId}`
    dispatch({
      payload: {
        confidence: 'confirmed' as const,
        distanceMeters: chosen?.distanceMeters ?? null,
        label: label || routeId,
        lastSeen: getCurrentTime().getTime(),
        routeId,
        tripId,
        vehicleId
      },
      type: CONFIRM_VEHICLE
    })
    dispatch(
      setOnboardVehicle({
        label: label || routeId,
        nextStopId: chosen?.nextStopId || null,
        routeId,
        tripId,
        vehicleId
      })
    )
    // The rider explicitly told us their route — stamp the sticky riding fact
    // so no later flow re-asks which bus they're on.
    const prevRiding = goMode?.riding
    dispatch(
      setRiding({
        boardedAt: prevRiding?.boardedAt ?? getCurrentTime().getTime(),
        headsign: chosen?.tripHeadsign ?? null,
        legIndex: goMode?.routeMatch?.legIndex ?? -1,
        offRouteSince: null,
        routeId,
        routeShortName: null,
        tripId,
        vehicleId
      })
    )
    dispatch(loadOnboardScheduleAndOptimize(tripId))
  }
}

/**
 * Toggle map following user position
 */
export function toggleUserFollow() {
  return function (dispatch: any) {
    dispatch(toggleMapFollow())
  }
}

/**
 * Update notification settings
 */
export function updateNotificationSettings(config: {
  enabled?: boolean
  soundEnabled?: boolean
  vibrationEnabled?: boolean
}) {
  return function (dispatch: any) {
    dispatch(setNotificationConfig(config))
  }
}

/**
 * Haversine distance in meters between two [lat, lng] points.
 */

/**
 * Create a mock GeolocationPosition from lat/lng coordinates.
 * `fix` carries recorded accuracy/heading/speed during trip replay; when absent
 * (itinerary-derived sim) synthetic defaults are used.
 */
function createMockPosition(
  lat: number,
  lng: number,
  fix?: Pick<TimedSimulationPoint, 'accuracy' | 'heading' | 'speed'>
): TaggedPosition {
  return {
    coords: {
      accuracy: fix?.accuracy ?? 10,
      altitude: null,
      altitudeAccuracy: null,
      heading: fix?.heading ?? null,
      latitude: lat,
      longitude: lng,
      speed: fix?.speed ?? null
    },
    // Additive, and the reason a replayed day file can be told apart from the
    // ride it reproduces: the coords contract itself is untouched, which is
    // what the fixture builder and every consumer read.
    source: isReplayActive() ? POSITION_SOURCE_REPLAY : POSITION_SOURCE_SIM,
    timestamp:
      session.simulationActive && session.simulatedTimeMs > 0
        ? session.simulatedTimeMs
        : Date.now()
  } as TaggedPosition
}

/**
 * Schedule the next simulation point using setTimeout.
 * Each point has its own delay (derived from schedule or even distribution).
 */
function scheduleNextSimulationPoint(dispatch: any) {
  if (
    !session.simulationActive ||
    session.simulationPointIndex >= session.simulationCoords.length
  ) {
    // Swaps recorded after the track's last fix are never reached (75.30).
    if (isReplayActive()) {
      for (const swap of replaySwapQueue.splice(0)) {
        dispatch(skipReplaySwap(swap, 'after-track'))
      }
    }
    session.simulationActive = false
    session.gpsSimulationTimeoutId = null
    dispatch({ type: STOP_GPS_SIMULATION })
    console.info('[Go Mode] GPS simulation complete')
    return
  }

  const point = session.simulationCoords[session.simulationPointIndex]

  // A recorded swap due before this fix is played at its own time, on the
  // same clock, and the fix then at its own (75.30): the 2026-10-26 planner
  // Start at 12:17:00.050 lands between that ride's 1 s fixes, not on one.
  const swap = replaySwapQueue[0]
  if (
    swap &&
    isReplayActive() &&
    swap.tMs <= session.simulatedTimeMs + point.delayMs
  ) {
    const stepMs = Math.max(0, swap.tMs - session.simulatedTimeMs)
    session.gpsSimulationTimeoutId = setTimeout(() => {
      if (!session.simulationActive) return
      session.simulatedTimeMs += stepMs
      point.delayMs -= stepMs
      setReplayClock(session.simulatedTimeMs)
      replaySwapQueue.shift()
      dispatch(applyReplaySwap(swap))
      scheduleNextSimulationPoint(dispatch)
    }, Math.max(50, stepMs / simulationSpeedMultiplier))
    return
  }

  const delay = Math.max(50, point.delayMs / simulationSpeedMultiplier)

  session.gpsSimulationTimeoutId = setTimeout(() => {
    if (!session.simulationActive) return

    // Advance the simulated clock by the un-scaled delay (actual schedule time)
    session.simulatedTimeMs += point.delayMs

    // Replay: keep the fixture clock in step and refresh the recorded vehicle
    // snapshot for the current sim time BEFORE matching runs in
    // handlePositionUpdate, so vehicle matching sees sim-time-aligned positions
    // (the wall-clock 15s poll is disabled during replay for determinism).
    if (isReplayActive()) {
      setReplayClock(session.simulatedTimeMs)
      if (replayTrackedRouteId) {
        dispatch(getVehiclePositionsForRoute(replayTrackedRouteId))
      }
    }

    const cur = session.simulationCoords[session.simulationPointIndex]
    dispatch(
      handlePositionUpdate(createMockPosition(cur.coord[0], cur.coord[1], cur))
    )
    session.simulationPointIndex++
    dispatch({
      payload: { pointIndex: session.simulationPointIndex },
      type: UPDATE_SIMULATION_PROGRESS
    })

    scheduleNextSimulationPoint(dispatch)
  }, delay)
}

/**
 * Start GPS simulation mode for development.
 * For transit legs with schedule data, timing follows the bus timetable.
 * For walk/bike legs, positions are evenly distributed over leg duration.
 */
export function startGpsSimulation(speedMultiplier = 1) {
  return function (dispatch: any, getState: any) {
    const state = getState()
    const itinerary = state.otp?.goMode?.activeItinerary

    if (!itinerary) {
      console.warn('[Go Mode] No active itinerary for GPS simulation')
      return
    }

    const timedPoints = extractItineraryTimedPoints(itinerary)
    if (timedPoints.length === 0) {
      console.warn('[Go Mode] No coordinates found in itinerary')
      return
    }

    // Clean up any existing simulation
    if (session.gpsSimulationTimeoutId) {
      clearTimeout(session.gpsSimulationTimeoutId)
      session.gpsSimulationTimeoutId = null
    }

    // Clean up real GPS tracking if running. The native watchdog goes with it
    // — simulated ticks would look like GPS silence and trigger restarts.
    if (session.gpsPollingIntervalId) {
      clearInterval(session.gpsPollingIntervalId)
      session.gpsPollingIntervalId = null
    }
    stopGpsWatchdog()

    // Store in module scope for pause/resume
    session.simulationCoords = timedPoints
    session.simulationPointIndex = 0
    simulationSpeedMultiplier = speedMultiplier
    session.simulationActive = true
    session.simulatedTimeMs = itinerary.startTime // begin simulated clock at itinerary start

    console.info(
      `[Go Mode] Starting schedule-aware GPS simulation: ${timedPoints.length} points, ` +
        `speed ${speedMultiplier}x`
    )

    dispatch({
      payload: { speedMultiplier, totalPoints: timedPoints.length },
      type: START_GPS_SIMULATION
    })

    // Dispatch the first point immediately
    const first = timedPoints[0]
    dispatch(
      handlePositionUpdate(createMockPosition(first.coord[0], first.coord[1]))
    )
    session.simulationPointIndex = 1
    dispatch({
      payload: { pointIndex: session.simulationPointIndex },
      type: UPDATE_SIMULATION_PROGRESS
    })

    // Start the setTimeout chain
    scheduleNextSimulationPoint(dispatch)
  }
}

/**
 * Stop GPS simulation and optionally resume real GPS tracking.
 */
export function stopGpsSimulation() {
  return function (dispatch: any, getState: any) {
    if (session.gpsSimulationTimeoutId) {
      clearTimeout(session.gpsSimulationTimeoutId)
      session.gpsSimulationTimeoutId = null
    }
    session.simulationActive = false

    session.simulationPointIndex = 0
    session.simulationCoords = []
    session.simulatedTimeMs = 0

    dispatch({ type: STOP_GPS_SIMULATION })

    // Resume real GPS polling if Go Mode is still active (but not during replay —
    // replay never wants live GPS).
    const state = getState()
    if (state.otp?.goMode?.isActive && !isReplayActive()) {
      dispatch(startPositionTracking())
    }

    console.info('[Go Mode] GPS simulation stopped')
  }
}

/**
 * Convert a recorded GPS track (from a replay fixture) into timed simulation
 * points. delayMs between fixes is the recorded wall-clock gap, so playback
 * preserves the trip's real pacing (scaled by speedMultiplier at run time).
 *
 * It is the gap BEFORE each fix (75.29): scheduleNextSimulationPoint waits
 * `delayMs` and advances the clock by it on its way TO a point, so once the
 * clock stands on the first fix every later fix plays at its own recorded
 * time. It was the gap AFTER (`track[i + 1].tMs - fix.tMs`), floored at
 * 50 ms: each fix went out stamped with its successor's gap — the fix before
 * orange-line-0729's 121 s GPS gap 121 s late, bike-false-board-1029's by
 * 41 min — and orange-line-0729's 181 repeated timestamps drifted the clock
 * 9 s. Unfloored here (a repeated timestamp is 0 ms of the ride); the
 * scheduler floors only its wall-clock wait.
 */
function trackToTimedPoints(track: ReplayGpsFix[]): TimedSimulationPoint[] {
  return track.map((fix, i) => ({
    accuracy: fix.accuracy,
    coord: [fix.lat, fix.lon] as [number, number],
    delayMs: i > 0 ? Math.max(0, fix.tMs - track[i - 1].tMs) : 0,
    heading: fix.heading,
    speed: fix.speed
  }))
}

/**
 * Play back an explicit recorded GPS track (trip replay), as opposed to
 * startGpsSimulation which derives points from itinerary geometry. Reuses the
 * same setTimeout chain + handlePositionUpdate funnel; the only difference is the
 * source of the points and that every fix is played at its own recorded time
 * (75.29) — see trackToTimedPoints.
 *
 * `startMs` is when the trip began (replayTrip: the recorded START_GO_MODE).
 * The clock starts there, and fixes from before it are not played: a trip
 * entered through the onboard flow is set up before START_GO_MODE, and the
 * fixture builder keeps those 11-137 s of fixes for the flow's own inputs —
 * Go Mode never saw them, and the plan they would be run against starts its
 * first leg at `startMs`. ride-1020-0819: 22 of its 38 fixes predate the
 * trip; played on their own clock, the trip began 20 s early, its 25 s
 * deviation settle window ran out five seconds into the ride's real trip,
 * and the replay pushed "1977m from the route" — the ride pushed nothing.
 */
export function startTrackReplay(
  track: ReplayGpsFix[],
  speedMultiplier = 1,
  startMs?: number
) {
  return function (dispatch: any) {
    if (!track || track.length === 0) {
      console.warn('[Go Mode] startTrackReplay: empty track')
      return
    }
    const fromStart =
      startMs != null ? track.filter((fix) => fix.tMs >= startMs) : track
    if (!fromStart.length) {
      console.warn(
        '[Go Mode] startTrackReplay: no fix after the trip start; playing all'
      )
    }
    const played = fromStart.length ? fromStart : track

    if (session.gpsSimulationTimeoutId) {
      clearTimeout(session.gpsSimulationTimeoutId)
      session.gpsSimulationTimeoutId = null
    }
    if (session.gpsPollingIntervalId) {
      clearInterval(session.gpsPollingIntervalId)
      session.gpsPollingIntervalId = null
    }
    // Replay drives positions itself; the native watchdog would read the
    // recorded track as GPS silence.
    stopGpsWatchdog()

    session.simulationCoords = trackToTimedPoints(played)
    session.simulationPointIndex = 0
    simulationSpeedMultiplier = speedMultiplier
    session.simulationActive = true
    session.simulatedTimeMs = startMs ?? played[0].tMs
    setReplayClock(session.simulatedTimeMs)

    console.info(
      `[Go Mode] Starting trip replay: ${session.simulationCoords.length} fixes, ` +
        `speed ${speedMultiplier}x`
    )

    dispatch({
      payload: {
        speedMultiplier,
        totalPoints: session.simulationCoords.length
      },
      type: START_GPS_SIMULATION
    })

    // Swaps between the trip's start and its first fix, each at its own time
    // (75.30) — 2026-10-26's 23.3 re-target came 152 ms after its START.
    while (
      isReplayActive() &&
      replaySwapQueue.length &&
      replaySwapQueue[0].tMs <= played[0].tMs
    ) {
      const swap = replaySwapQueue.shift() as RecordedSwap
      if (swap.tMs > session.simulatedTimeMs) {
        session.simulatedTimeMs = swap.tMs
        setReplayClock(session.simulatedTimeMs)
      }
      dispatch(applyReplaySwap(swap))
    }

    // The first fix at its own time too: the clock moves from the trip's
    // start to it (on the ride, Go Mode waited for it), and the replay engine
    // serves the vehicles of that moment, as every later tick does.
    if (played[0].tMs > session.simulatedTimeMs) {
      session.simulatedTimeMs = played[0].tMs
      setReplayClock(session.simulatedTimeMs)
      if (isReplayActive() && replayTrackedRouteId) {
        dispatch(getVehiclePositionsForRoute(replayTrackedRouteId))
      }
    }
    const first = session.simulationCoords[0]
    dispatch(
      handlePositionUpdate(
        createMockPosition(first.coord[0], first.coord[1], first)
      )
    )
    session.simulationPointIndex = 1
    dispatch({
      payload: { pointIndex: session.simulationPointIndex },
      type: UPDATE_SIMULATION_PROGRESS
    })

    scheduleNextSimulationPoint(dispatch)
  }
}

/**
 * Recording only, like GO_MODE_CONTROL_TAP: no reducer consumes either, so
 * neither is on create-otp-reducer's goMode delegation list, and the payload
 * is scalars. One per recorded itinerary swap a replay reaches (75.30):
 * APPLIED when it was the rider's and the replayed app is not already on that
 * plan, SKIPPED with `why` (SwapSkipReason) otherwise. A verify reads which of
 * the ride's plan changes the replay made again from these.
 */
export const REPLAY_SWAP_APPLIED = 'REPLAY_SWAP_APPLIED'
export const REPLAY_SWAP_SKIPPED = 'REPLAY_SWAP_SKIPPED'

/** The scalars both records carry: the swap, and the plan it met. */
function replaySwapFacts(swap: RecordedSwap, active: Itinerary | null) {
  return {
    active: transitPlanKey(active),
    atMs: swap.tMs,
    by: swap.by ?? null,
    cause: swap.cause ?? null,
    plan: transitPlanKey(swap.itinerary)
  }
}

function replaySwapSkipped(
  swap: RecordedSwap,
  active: Itinerary | null,
  why: SwapSkipReason
) {
  return {
    payload: { ...replaySwapFacts(swap, active), why },
    type: REPLAY_SWAP_SKIPPED
  }
}

/** A swap the replay will not reach, recorded as such against the live plan. */
function skipReplaySwap(swap: RecordedSwap, why: SwapSkipReason) {
  return function (dispatch: any, getState: any) {
    dispatch(
      replaySwapSkipped(
        swap,
        getState().otp?.goMode?.activeItinerary ?? null,
        why
      )
    )
  }
}

/**
 * A recorded itinerary swap the replay's clock has reached (75.30). The
 * rider's is made again through the door their tap went through —
 * `beginGoMode`, with what that caller passed — unless the replayed app is
 * already on the plan. The app's is left to the app: what the replayed app
 * does at that moment IS the test. See replay-swaps.ts.
 */
function applyReplaySwap(swap: RecordedSwap) {
  return async function (dispatch: any, getState: any) {
    const goMode = getState().otp?.goMode
    const active: Itinerary | null = goMode?.activeItinerary ?? null
    const verdict = replaySwapVerdict(swap, goMode)
    if (!verdict.apply) {
      dispatch(replaySwapSkipped(swap, active, verdict.why))
      return
    }
    dispatch({
      payload: replaySwapFacts(swap, active),
      type: REPLAY_SWAP_APPLIED
    })
    // eslint-disable-next-line no-console
    console.log(
      `[go-mode] replay: the rider's ${swap.cause ?? 'swap'} at ` +
        `${new Date(swap.tMs).toISOString()} -> ${transitPlanKey(
          swap.itinerary
        )} (75.30)`
    )
    // Start Trip says `newTrip` (Auto goes off with the old trip, 65.2); a
    // departure pick re-targets the plan the rider is already on and keeps
    // the anchor off their bus, as retargetPlanToDeparture does.
    const departurePick = swap.cause === 'departure-pick'
    await dispatch(
      beginGoMode(swap.itinerary, {
        newTrip: swap.newTrip || undefined,
        originUnchanged: departurePick || undefined,
        riderPick: departurePick
          ? { tripId: nextBoardingOnSwap(swap.itinerary, goMode) }
          : undefined
      })
    )
  }
}

/**
 * Replay a recorded trip fixture fully offline & deterministically. Loads the
 * recorded itinerary into Go Mode exactly as a live trip would, then plays the
 * recorded GPS track; every OTP read (vehicle positions, stop times, reroute
 * plans) is served from the fixture via the replay-engine interception, and
 * every plan change the RIDER made is made again at its recorded time
 * (75.30, applyReplaySwap). Exposed as window.__replayTrip (see main.js). See
 * build-fixture.js for the producer.
 */
export function replayTrip(
  fixture: any,
  options: { speedMultiplier?: number } = {}
) {
  return async function (dispatch: any, getState: any) {
    if (!fixture?.itinerary) {
      console.warn('[Go Mode] replayTrip: fixture is missing an itinerary')
      return
    }
    const speedMultiplier = options.speedMultiplier || 1

    // Arm the replay engine BEFORE any dispatch, so startVehicleTracking and the
    // OTP interception both see replay mode from the first action.
    beginReplay(fixture)

    // ...and start the replay's clock before the trip exists (75.29). It used
    // to be set only by startTrackReplay, after startGoMode and
    // startGoModeTracking had run, so everything those stamp read the WALL
    // clock: SET_TRANSIT_LEG_ENTERED, geometryChangedAtMs, planInstalledAtMs
    // and the stop-time prefetch's service day. transfer-match-1020 entered
    // its first transit leg at 2026-10-29 04:38 (wall) on a clock reading
    // 2026-10-20 09:34:30, which held the boarding prompt shut for the whole
    // leg and kept the 25 s deviation settle window from ever opening:
    // ride-1020-0819 pushed "1939m from the route" one second in, a push the
    // ride itself never sent. It starts where the ride's trip did, the
    // recorded START_GO_MODE (`meta.startMs`), and from there every fix plays
    // at its own recorded time (startTrackReplay). Before, each fix was played
    // at `meta.startMs` plus the track's elapsed time: a fixture whose track
    // begins at the onboard flow ran 11-137 s ahead of its own fixes, and
    // ride-1019-0902 first matched the rider's own bus at 851 m — 577 m when
    // its first in-trip fix meets the vehicles of its own moment.
    const replayStartMs: number | undefined =
      fixture.meta?.startMs ?? fixture.gpsTrack?.[0]?.tMs
    replaySwapQueue = replayStartMs
      ? pendingReplaySwaps(fixture.itinerarySwaps, replayStartMs)
      : []
    if (replayStartMs && fixture.gpsTrack?.length) {
      session.simulationActive = true
      session.simulatedTimeMs = replayStartMs
      setReplayClock(replayStartMs)
    }

    const originalFrom =
      fixture.itinerary.legs?.[0]?.from ||
      getState().otp?.currentQuery?.from ||
      null
    // Same normalization beginGoMode applies. This path bypasses beginGoMode,
    // so without it a replay would exercise different code than the live app
    // and the verification scripts would prove nothing.
    dispatch(
      startGoMode({
        itinerary: normalizeGoModeItinerary(fixture.itinerary) as Itinerary,
        nowMs: replayStartMs,
        originalFrom
      })
    )
    dispatch(setMobileScreen(MobileScreens.GO_MODE))

    // Set up tracking machinery (stop-time prefetch, vehicle tracking, window
    // hooks) but skip live GPS — the recorded track drives the trip instead.
    await dispatch(startGoModeTracking(fixture.itinerary, { replay: true }))

    dispatch(startTrackReplay(fixture.gpsTrack, speedMultiplier, replayStartMs))
  }
}

/**
 * Stop an in-progress trip replay: halt track playback, exit Go Mode, and
 * disarm the replay engine so live OTP requests resume. Exposed as
 * window.__stopReplay.
 */
export function stopReplay() {
  return function (dispatch: any) {
    if (session.gpsSimulationTimeoutId) {
      clearTimeout(session.gpsSimulationTimeoutId)
      session.gpsSimulationTimeoutId = null
    }
    session.simulationActive = false
    session.simulationPointIndex = 0
    session.simulationCoords = []
    session.simulatedTimeMs = 0
    replayTrackedRouteId = null
    replaySwapQueue = []
    dispatch({ type: STOP_GPS_SIMULATION })
    dispatch(endGoMode())
    endReplay()
    console.info('[Go Mode] Trip replay stopped')
  }
}

/**
 * Pause GPS simulation — preserves current position index.
 */
export function pauseGpsSimulation() {
  return function (dispatch: any) {
    if (session.gpsSimulationTimeoutId) {
      clearTimeout(session.gpsSimulationTimeoutId)
      session.gpsSimulationTimeoutId = null
    }
    session.simulationActive = false

    dispatch({ type: PAUSE_GPS_SIMULATION })
    console.info(
      `[Go Mode] GPS simulation paused at point ${session.simulationPointIndex}/${session.simulationCoords.length}`
    )
  }
}

/**
 * Resume GPS simulation from where it was paused.
 */
export function resumeGpsSimulation() {
  return function (dispatch: any, getState: any) {
    const state = getState()
    const sim = state.otp?.goMode?.simulation

    if (!sim || sim.status !== 'paused') {
      console.warn('[Go Mode] Cannot resume — simulation is not paused')
      return
    }

    if (session.simulationPointIndex >= session.simulationCoords.length) {
      console.warn('[Go Mode] Cannot resume — simulation already complete')
      dispatch({ type: STOP_GPS_SIMULATION })
      return
    }

    simulationSpeedMultiplier = sim.speedMultiplier
    session.simulationActive = true

    dispatch({ type: RESUME_GPS_SIMULATION })

    console.info(
      `[Go Mode] GPS simulation resumed at point ${session.simulationPointIndex}/${session.simulationCoords.length}`
    )

    scheduleNextSimulationPoint(dispatch)
  }
}
