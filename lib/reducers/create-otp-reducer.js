/* eslint-disable no-case-declarations */
import { defaultModeSettings } from '@opentripplanner/trip-form'
import clone from 'clone'
import coreUtils from '@opentripplanner/core-utils'
import deepmerge from 'deepmerge'
import objectPath from 'object-path'
import update from 'immutability-helper'

import { addToSearches, getISOLikeTimestamp } from '../util/state'
import { applyRouteModeOverrides } from '../util/itinerary'
import { clampStayMinutes, ROUND_TRIP_STORAGE_KEY } from '../actions/round-trip'
import {
  FETCH_STATUS,
  PERSIST_TO_LOCAL_STORAGE,
  TIMEOUT_IGNORED_ACTIONS
} from '../util/constants'
import { getDefaultQuery } from '../util/api'
// Read through safe-storage (75.12) so a value a full store refused this
// session is still the one read back.
import {
  EXPLORE_MODE_STORAGE_KEY,
  normalizeExploreMode
} from '../util/bike-explore'
import { getItem } from '../util/safe-storage'
import { loadArm } from '../util/go-mode/auto-arm'
import { loadGoModeSession } from '../util/go-mode/session-persistence'
import { MainPanelContent, MobileScreens } from '../actions/ui-constants'
import { MAX_CARRIED_EMPTY_VEHICLE_POLLS } from '../util/go-mode/vehicle-matching'
import { restoreAutoState } from '../util/go-mode/auto-switch'
import { restoreNotificationLatches } from '../util/go-mode/notification-service'
import {
  restoreTurnCueSettings,
  TURN_CUE_STORAGE_KEY
} from '../util/go-mode/turn-cue-settings'
import { tripStartExploreMode } from '../util/go-mode/explore-replan'

import bikeExploreReducer, {
  BIKE_EXPLORE_VARIANTS,
  initialBikeExploreState,
  SET_BIKE_EXPLORE_MODE
} from './bike-explore'
import goModeReducer from './go-mode'
import roundTripReducer from './round-trip'

const { filterProfileOptions } = coreUtils.profile
const { getUrlParams } = coreUtils.query
const { getUserTimezone } = coreUtils.time

/** How many legs' "how often it runs" answers the store keeps (58.1). */
const LEG_FREQUENCY_MAX_ENTRIES = 40

// TODO: fire planTrip action if default query is complete/error-free

/**
 * Validates the initial state of the store. This is intended to mainly catch
 * configuration issues since a manually edited config file is loaded into the
 * initial state.
 * TODO: maybe it's a better idea to move all of this to a script that can do
 *  JSON Schema validation and other stuff.
 */
function validateInitialState(initialState) {
  const { config } = initialState

  const errors = []

  // validate that the ArcGIS geocoder isn't used with a persistence strategy of
  // `localStorage`. ArcGIS requires the use of a paid account to store geocode
  // results.
  // See https://developers.arcgis.com/rest/geocode/api-reference/geocoding-free-vs-paid.htm
  if (
    objectPath.get(config, 'persistence.enabled') &&
    objectPath.get(config, 'persistence.strategy') ===
      PERSIST_TO_LOCAL_STORAGE &&
    objectPath.get(config, 'geocoder.type') === 'ARCGIS'
  ) {
    errors.push(
      new Error(
        'Local Storage persistence and ARCGIS geocoder cannot be enabled at the same time!'
      )
    )
  }

  if (errors.length > 0) {
    throw new Error(
      errors.reduce((message, error) => {
        return `${message}\n- ${error.message}`
      }, 'Encountered the following configuration errors:')
    )
  }
}

/**
 * Create the initial state of otp-react-redux using user-provided config, any
 * items in localStorage and a few defaults.
 */
export function getInitialState(userDefinedConfig) {
  const defaultConfig = {
    autoPlan: {
      default: 'ONE_LOCATION_CHANGED',
      mobile: 'BOTH_LOCATIONS_CHANGED'
    },
    debouncePlanTimeMs: 0,
    language: {},
    onTimeThresholdSeconds: 60,
    realtimeEffectsDisplayThreshold: 120,
    stopViewer: {
      // Hide block ids unless explicitly enabled in config.
      showBlockIds: false
    },
    transitOperators: []
  }

  const config = Object.assign(defaultConfig, userDefinedConfig)

  if (!config.homeTimezone) {
    config.homeTimezone = getUserTimezone()
    console.warn(
      `Config value 'homeTimezone' not configured for this webapp!\n
      This value is recommended in order to properly display stop times for
      users that are not in the timezone that the transit system is in. The
      detected user timezone of '${config.homeTimezone}' will be used. Hopefully
      that is the right one...`
    )
  }

  // Phone format options fall back to US region if not provided.
  if (!config.phoneFormatOptions) {
    config.phoneFormatOptions = {}
  }
  if (!config.phoneFormatOptions.countryCode) {
    config.phoneFormatOptions.countryCode = 'US'
  }

  // Load query-related user settings from local storage.
  // User overrides determine user's default mode/query parameters.
  const userOverrides = getItem('defaultQuery', {})
  // Combine user overrides with default query to get default search settings.
  const defaults = Object.assign(getDefaultQuery(config), userOverrides)

  // TODO: parse and merge URL query params w/ default query
  // populate query by merging any provided query params w/ the default params
  const currentQuery = Object.assign(defaults, userDefinedConfig.initialQuery)

  // Restore the rider's last-used routing profile / preferences. These keys
  // are not part of the OTP query (so they aren't carried in the URL); they are
  // persisted to local storage on selection in actions/routing-profiles.
  const savedRoutingProfile = getItem('routingProfile', null)
  if (savedRoutingProfile) {
    if (savedRoutingProfile.activeProfileId) {
      currentQuery.activeProfileId = savedRoutingProfile.activeProfileId
    }
    if (savedRoutingProfile.routingPreferences) {
      currentQuery.routingPreferences = savedRoutingProfile.routingPreferences
    }
  }
  // Restore the settings panel's search options (how many itineraries to ask
  // for, and whether to drop the walk-access call from the mode fan-out). Same
  // reasoning as the profile above: they ride on currentQuery but aren't
  // carried in the URL, so local storage is what gets them across a reload.
  const savedSearchOptions = getItem('searchOptions', null)
  if (savedSearchOptions) {
    if (typeof savedSearchOptions.numItineraries === 'number') {
      currentQuery.numItineraries = savedSearchOptions.numItineraries
    }
    if (typeof savedSearchOptions.maxStopCount === 'number') {
      currentQuery.maxStopCount = savedSearchOptions.maxStopCount
    }
    currentQuery.hideWalkTransitOptions =
      !!savedSearchOptions.hideWalkTransitOptions
    currentQuery.arriveOnTimeAccess = !!savedSearchOptions.arriveOnTimeAccess
    currentQuery.noTransfers = !!savedSearchOptions.noTransfers
    // Only a shape this build understands: an id list plus a name. An older
    // single-id entry is dropped rather than half-restored, which would send a
    // `via` with no stop ids in it.
    const viaStop = savedSearchOptions.viaStop
    currentQuery.viaStop =
      viaStop && Array.isArray(viaStop.ids) && viaStop.ids.length
        ? viaStop
        : null
  }
  // Restore the round-trip question (actions/round-trip.ts). Same reasoning
  // again: both keys ride on currentQuery but are listed in NON_OTP_QUERY_KEYS,
  // so they never reach OTP and are never carried in the URL. A stay outside
  // the offered range (hand-edited storage) falls back to the default rather
  // than planning a return nobody asked for.
  const savedRoundTripOptions = getItem(ROUND_TRIP_STORAGE_KEY, null)
  if (savedRoundTripOptions) {
    currentQuery.roundTrip = !!savedRoundTripOptions.roundTrip
    currentQuery.stayMinutes = clampStayMinutes(
      savedRoundTripOptions.stayMinutes
    )
  }
  // Check for alternative routerId in session storage. This is generally used
  // for testing single GTFS feed OTP graphs that are deployed to feed-specific
  // routers (e.g., https://otp.server.com/otp/routers/non_default_router).
  // This routerId session value is initially set by visiting otp-rr
  // with the path /start/:latLonZoomRouter, which dispatches the SET_ROUTER_ID
  // action and stores the value in sessionStorage.
  // Note: this mechanism assumes that the OTP API path is otp/routers/default.
  const routerId = window.sessionStorage.getItem('routerId')
  // If routerId is found, update the config.api.path (keep the original config
  // value at originalPath in case it needs to be reverted.)
  if (routerId) {
    config.api.originalPath = userDefinedConfig.api.path
    config.api.path = `/otp/routers/${routerId}`
  }

  let initialModeSettings = defaultModeSettings
  if (!initialModeSettings?.length) {
    initialModeSettings = []
  }

  const transitModeSettings = config?.modes?.transitModes.map((transitMode) => {
    const { mode, overrideMode } = transitMode
    if (Array.isArray(mode) && !overrideMode) {
      console.warn(
        `Mode ${mode} is an array, but no overrideMode is specified.`
      )
    }
    const displayedMode = overrideMode || mode
    const addTransportModes = Array.isArray(mode)
      ? mode.map((m) => ({ mode: m }))
      : { mode }
    return {
      // This is the mode that gets added to the actual query to OTP
      addTransportMode: addTransportModes,
      applicableMode: 'TRANSIT',
      default: true,
      iconName: displayedMode?.toLowerCase?.() || displayedMode,
      key: displayedMode?.toLowerCase?.() || displayedMode,
      // This overrideMode is used in case we need to filter routes out based on their overrideMode
      overrideMode,
      type: 'SUBMODE'
    }
  })

  const modeSettingDefinitions = [
    ...initialModeSettings,
    ...(config?.modes?.modeSettingDefinitions || []),
    ...(transitModeSettings || [])
  ]

  const sessionId = new URLSearchParams(getUrlParams()).get('sessionId')

  const nearbyFilters = config.nearbyView?.filters

  // Resume an in-progress Go Mode trip if one was saved recently (see
  // session-persistence). On a valid restore, drop the rider straight back onto
  // the Go Mode screen; GPS re-acquires and progress recomputes.
  const savedGoModeSession = loadGoModeSession()
  const baseGoMode = goModeReducer(undefined, { type: '@@INIT' })
  // The notifier's per-leg memory is module state keyed on the leg OBJECT, so
  // it cannot ride in the store — it is re-keyed onto the restored legs here,
  // beside the restore that produced them. Same reason loadGoModeSession is
  // called from here at all: this is the one place the saved trip is turned
  // back into the running one.
  if (savedGoModeSession) {
    restoreNotificationLatches(
      savedGoModeSession.activeItinerary?.legs,
      savedGoModeSession.notificationLatches
    )
  }
  // The rider's global turn-by-turn default (Settings screen). Its own storage
  // key, restored here for the same reason routingProfile is: it rides on the
  // store but is not part of the OTP query, so nothing in the URL carries it
  // across a reload. Absent or malformed reads as OFF, which is the default the
  // rider asked for.
  const turnCues = restoreTurnCueSettings(getItem(TURN_CUE_STORAGE_KEY, null))
  const initialGoMode = savedGoModeSession
    ? {
        ...baseGoMode,
        activeItinerary: savedGoModeSession.activeItinerary,
        // Restored WITH vehicleMatch below, never without it: the match says
        // "aboard", this says "got off", and only the pair is the truth.
        alightedFrom: savedGoModeSession.alightedFrom ?? null,
        // Restored so a trip that is OVER comes back over. Without it the
        // whole app treated a finished trip as freshly begun on every
        // re-mount: the notification pass replayed from an empty
        // sentNotifications ("Board 546" and "You have arrived" in the same
        // second), the post-arrival GPS funnel and the reroute guard both key
        // off this and so were disarmed, and the tick's own quiesce never
        // fired. See the 2026-08-31 18:52 sessions.
        arrivedAt: savedGoModeSession.arrivedAt ?? null,
        // ...and WITH the delay measured at that arrival. The tick holds the
        // delay steady after arrival off the previous tick's `progress.delay`,
        // and `progress` is GPS-derived state the session does not save — so
        // without this a resumed finished trip re-measured against the wall
        // clock once and froze the wrong number (534.7 s where the arrival
        // measured 495.99 s, replaying the 2026-09-01 ride through a re-mount
        // 61 s after arrival; unbounded on a round trip, whose session outlives
        // the outbound arrival by hours by design).
        arrivedDelay: savedGoModeSession.arrivedDelay ?? null,
        // Auto survives a reload within the trip (65.2 Q2 = A) — not one of a
        // trip that is already over, and never its Undo (restoreAutoState).
        auto: restoreAutoState(
          savedGoModeSession.auto,
          savedGoModeSession.arrivedAt
        ),
        // The plan a boarded-earlier swap replaced (77.3), so a reload between
        // the swap and the riding fact being dropped can still put it back.
        boardedEarlierStash: savedGoModeSession.boardedEarlierStash ?? null,
        departureOverride: savedGoModeSession.departureOverride ?? null,

        // ...and WHOSE pick it is (12.15). Restoring the value without this
        // left it belonging to nobody: not the anchor's, because
        // `session.lastAutoAnchorMs` came back null and the anchor refuses to
        // overwrite an override it did not set, and not the rider's, because
        // `manualDepartureLock` came back false. A reachable restored pick was
        // held as though the anchor owned it. `resumeGoModeTrip` reads the
        // source back off the saved session and rebuilds the matching
        // trip-session flag.
        departureOverrideSource:
          savedGoModeSession.departureOverrideSource ?? null,

        departureOverrideTripId:
          savedGoModeSession.departureOverrideTripId ?? null,
        // The trip's Calm / Wander mode (76.3); a session saved before it
        // existed reads it off the ride it was riding.
        exploreMode: savedGoModeSession.exploreMode
          ? normalizeExploreMode(savedGoModeSession.exploreMode)
          : tripStartExploreMode(savedGoModeSession.activeItinerary),
        isActive: true,
        // The rider's stops (43.1) — a trip resumed at a stop must come back
        // to its "Continue" card, not as a one-way trip that auto-ends.
        multiStop: savedGoModeSession.multiStop ?? null,
        // ...and the minute already spent near a bike or walking finish
        // (12.17), so a relaunch at the door does not start it again. The
        // tick and the timer re-check it against the itinerary before using
        // it.
        nearDestination: savedGoModeSession.nearDestination ?? null,
        // What the rider has already been told. `wasRecentlySent` suppresses
        // against this list and nothing else, so a re-mount that comes back
        // with it empty re-fires every card whose condition still stands —
        // "Board 546" again because previousLegIndex resets to 0, the same
        // "3 min late" again because the bus is still 3 min late. Restoring
        // it is not the same as START_GO_MODE's deliberate filter (go-mode.ts
        // :686): that keeps only stop-keyed ids because the trip CHANGED, and
        // a resume is the same trip continuing.
        //
        // recentNotifications is left empty on purpose — it is the toast feed
        // rather than a dedupe list, and re-seeding it would pop the newest
        // already-seen card back on screen.
        notifications: {
          ...baseGoMode.notifications,
          sentNotifications: savedGoModeSession.sentNotifications ?? []
        },
        originalFrom: savedGoModeSession.originalFrom ?? null,
        // The round-trip pair. Restored together and for the same reason the
        // notification list above is: a rider who re-mounts at the destination
        // must come back to the countdown they left, and to the record of what
        // it has already told them — without the stage, the first post-arrival
        // tick after a re-mount reads as a first evaluation and re-fires
        // "leave in 10 min" (round-trip.ts's `prevStage == null` branch).
        // loadGoModeSession has already decided the session is worth resuming;
        // for a round trip that decision is made against `roundTrip.leaveByMs`.
        returnCountdown: savedGoModeSession.returnCountdown ?? null,
        riding: savedGoModeSession.riding ?? null,
        roundTrip: savedGoModeSession.roundTrip ?? null,
        tracking: { ...baseGoMode.tracking, isTracking: true },
        turnCues,
        ui: {
          ...baseGoMode.ui,
          // A trip backgrounded behind the planner resumes backgrounded — the
          // banner reappears; the Go Mode screen isn't forced back.
          backgrounded: savedGoModeSession.backgrounded ?? false
        },
        vehicleMatch: {
          ...baseGoMode.vehicleMatch,
          match: savedGoModeSession.vehicleMatch ?? null
        }
      }
    : {
        ...baseGoMode,
        // "Start when I leave" (65.2 B4): an armed trip survives a reload
        // until it lapses; a saved live trip wins over it (main.js resumes).
        arm: loadArm(Date.now()),
        turnCues
      }

  return {
    activeSearchId: 0,
    // Direct / Calm / Wander (backlog 76.2): the rider's choice, restored
    // like turnCues above — its own storage key, not part of the OTP query.
    // Absent or malformed reads as Direct, the old routing.
    bikeExplore: initialBikeExploreState(
      getItem(EXPLORE_MODE_STORAGE_KEY, null)
    ),
    config,
    currentQuery,
    filter: {
      sort: {
        direction: 'ASC',
        // Only apply custom sort if batch routing is enabled.
        type: config.itinerary?.defaultSort || 'BEST'
      }
    },
    goMode: initialGoMode,
    initialUrl: `${window.location.pathname}${
      sessionId ? `?sessionId=${sessionId}` : ''
    }`,
    lastActionMillis: 0,
    // How often each transit leg runs (backlog 58.1), keyed by
    // lib/util/leg-frequency.ts's question key. App-wide, not per search: the
    // planner's opened trip and Go Mode's sheet and transfer card share it.
    legFrequency: {},
    location: {
      currentPosition: {
        coords: null,
        error: null,
        fetching: false
      },
      nearbyStops: [],
      sessionSearches: []
    },
    modeSettingDefinitions,
    overlay: {
      bikeRental: {
        stations: []
      },
      carRental: {
        stations: []
      },
      parkAndRide: {
        // null default value indicates no request for P&R list has been made
        locations: null
      },
      transit: {
        stops: []
      },
      transitive: null,
      vehicleRental: {
        stations: []
      },
      zipcar: {
        locations: []
      }
    },
    roundTrip: roundTripReducer(undefined, { type: '@@INIT' }),
    searches: {},
    tnc: {
      etaEstimates: {},
      rideEstimates: {}
    },
    transitIndex: {
      areaStops: {},
      feeds: [],
      routes: {},
      routesFetchStatus: FETCH_STATUS.UNFETCHED,
      stops: {},
      trips: {}
    },
    ui: {
      diagramLeg: null,
      errors: {
        networkConnectionLost: !navigator.onLine
      },
      injectedUrlParams: {},
      loadedModules: new Set(),
      loadingMessages: false,
      locale: null,
      localizedMessages: null,
      mainPanelContent: null,
      // 'from' | 'to' while the rider is picking that end off the map, else null.
      mapPickLocationType: null,
      mobileScreen:
        savedGoModeSession && !savedGoModeSession.backgrounded
          ? MobileScreens.GO_MODE
          : MobileScreens.WELCOME_SCREEN,
      nearbyView: {
        filters:
          // Set the filters according to the configuration settings. If there's no filter config, set the filters to default (which is just all filters set to true)
          nearbyFilters
            ? Object.fromEntries(
                nearbyFilters.map((filter) => [
                  filter.cardType,
                  filter.initiallyShown
                ])
              )
            : {
                BikeRentalStation: true,
                RentalVehicle: true,
                Stop: true,
                VehicleParking: true
              }
      },
      popup: { id: null },
      printView: window.location.href.indexOf('/print/') !== -1,
      routeViewer: {
        filter: {
          agency: null,
          mode: null,
          search: ''
        }
      },
      stopClosures: {
        closedStops: undefined,
        error: undefined
      },
      timetable: {}
    }
  }
}

/**
 * Backlog 38.3: a search's still-out fan-out combinations with one answered
 * (or failed) index removed. An answer without an index (a query made outside
 * the mode fan-out) leaves the map as it is.
 */
function withoutPendingCombo(pendingCombos, index) {
  if (!pendingCombos || index === undefined || index === null) {
    return pendingCombos
  }
  // eslint-disable-next-line no-unused-vars
  const { [index]: _answered, ...rest } = pendingCombos
  return rest
}

function createOtpReducer(config) {
  const initialState = getInitialState(config)
  // validate the initial state
  validateInitialState(initialState)

  /* eslint-disable-next-line complexity */
  return (prevState = initialState, action) => {
    // Update last action timestamp for eligible actions.
    const state = TIMEOUT_IGNORED_ACTIONS.includes(action.type)
      ? prevState
      : update(prevState, {
          lastActionMillis: { $set: new Date().valueOf() }
        })

    const searchId = action.payload && action.payload.searchId
    const requestId = action.payload && action.payload.requestId
    const activeSearch = state.searches[searchId]
    const timestamp = getISOLikeTimestamp(config.homeTimezone)
    switch (action.type) {
      case 'ROUTING_REQUEST':
        const {
          activeItinerary,
          pending,
          pendingCombos: requestedCombos,
          updateSearchInReducer
        } = action.payload
        // Backlog 38.3: the kind of each fan-out index still out, keyed by
        // index; ROUTING_RESPONSE / ROUTING_ERROR drop their index.
        const pendingCombos = Object.assign({}, requestedCombos || [])
        const searchUpdate = updateSearchInReducer
          ? {
              activeItinerary: { $set: activeItinerary },
              activeLeg: { $set: null },
              activeStep: { $set: null },
              pending: { $set: pending },
              pendingCombos: { $set: pendingCombos },
              // FIXME: get query from action payload?
              query: { $set: clone(state.currentQuery) },
              // omit requests reset to make sure requests can be added to this
              // search
              timestamp: { $set: timestamp }
            }
          : {
              $set: {
                activeItinerary,
                activeLeg: null,
                activeStep: null,
                pending,
                pendingCombos,
                // FIXME: get query from action payload?
                query: clone(state.currentQuery),
                response: [],
                timestamp
              }
            }
        return update(state, {
          activeSearchId: { $set: searchId },
          // A new outbound search invalidates any return plan hanging off the
          // previous results. Folded into the existing case rather than added
          // as a second one — a duplicate `case 'ROUTING_REQUEST'` would be
          // unreachable and the stale list would keep rendering.
          roundTrip: { $set: roundTripReducer(state.roundTrip, action) },
          searches: { [searchId]: searchUpdate }
        })
      // One more plan query on a search that has already settled (backlog
      // 14.2's wider re-query for a thin result). Increments `pending` so the
      // results panel keeps showing the spinner instead of announcing "no
      // transit connection" over a query still in flight, and leaves the
      // responses already collected alone. ROUTING_RESPONSE decrements it
      // again, so the counts stay paired.
      // Backlog 38.3: the full bike + transit pass names itself (`index`,
      // `pendingCombo`) so the pending line can say what it is waiting on.
      case 'ROUTING_EXTRA_REQUEST': {
        if (!searchId || !state.searches[searchId]) return state
        const { index: extraIndex, pendingCombo } = action.payload
        const named =
          pendingCombo && extraIndex !== undefined && extraIndex !== null
        return update(state, {
          searches: {
            [searchId]: {
              pending: { $set: (activeSearch?.pending || 0) + 1 },
              ...(named
                ? {
                    pendingCombos: {
                      $set: {
                        ...(activeSearch?.pendingCombos || {}),
                        [extraIndex]: pendingCombo
                      }
                    }
                  }
                : null)
            }
          }
        })
      }
      // Backlog 38.3: a bike + transit pass that failed without the rider
      // being told (the other pass answers for it). Settles the count exactly
      // as ROUTING_ERROR does and stores NOTHING in `response`: an `{error}`
      // there draws the failure card and stops 14.2's widen.
      case 'ROUTING_SILENT_ERROR':
        if (!searchId || !state.searches[searchId]) return state
        return update(state, {
          searches: {
            [searchId]: {
              pending: { $set: Math.max(0, (activeSearch?.pending || 0) - 1) },
              pendingCombos: {
                $set: withoutPendingCombo(
                  activeSearch?.pendingCombos,
                  action.payload.index
                )
              }
            }
          }
        })
      case 'ROUTING_ERROR':
        // TODO: correctly handle OTP2 routing errors
        if (!searchId) return state
        return update(state, {
          searches: {
            [searchId]: {
              pending: { $set: activeSearch?.pending - 1 },
              pendingCombos: {
                $set: withoutPendingCombo(
                  activeSearch?.pendingCombos,
                  action.payload.index
                )
              },
              response: {
                $push: [
                  {
                    error: action.payload.error,
                    requestId,
                    url: action.payload.url
                  }
                ]
              }
            }
          }
        })
      // Backlog 21.5: itineraries a result row's "Other stops" looked up,
      // appended at the END of the search's responses so no itinerary already
      // on screen changes position (23.5). `pending` is left alone: this is
      // not a request the search made, and the spinner is not this row's
      // "Looking…".
      case 'ROUTING_RESPONSE_EXTRA': {
        if (!searchId || !state.searches[searchId]) return state
        const extra = action.payload.response
        ;(extra?.plan?.itineraries || []).forEach((itinerary) =>
          applyRouteModeOverrides(itinerary, state.config.routeModeOverrides)
        )
        return update(state, {
          searches: {
            [searchId]: { response: { $push: [extra] } }
          }
        })
      }
      // Where each row's "Other stops" lookup stands, keyed by the row's
      // itinerary index on the search it belongs to, so it is neither lost on
      // a re-render nor repeated on a re-tap.
      case 'OTHER_STOPS_LOOKUP': {
        if (!searchId || !state.searches[searchId]) return state
        // eslint-disable-next-line no-unused-vars
        const { index, searchId: _searchId, ...entry } = action.payload
        return update(state, {
          searches: {
            [searchId]: {
              otherStopsLookup: {
                $apply: (prev) => ({ ...(prev || {}), [index]: entry })
              }
            }
          }
        })
      }
      // The realtime boarding tracks ("voies") ltw resolved for the search's
      // transit legs (actions/leg-platform.ts), keyed by `tripBase|stopId`.
      // One entry per search: the lookup claims the search, not each row.
      case 'BOARD_PLATFORMS': {
        if (!searchId || !state.searches[searchId]) return state
        // eslint-disable-next-line no-unused-vars
        const { searchId: _searchId, ...entry } = action.payload
        return update(state, {
          searches: {
            [searchId]: {
              boardPlatforms: { $set: entry }
            }
          }
        })
      }
      // Where each route row's timetable request stands (backlog 36.1), keyed
      // by the row's stop|route|alight|access key on its search, so the stop
      // is asked once per search however often the list re-renders.
      case 'ROUTE_ROW_TIMETABLE': {
        if (!searchId || !state.searches[searchId]) return state
        // eslint-disable-next-line no-unused-vars
        const { key, searchId: _searchId, ...entry } = action.payload
        return update(state, {
          searches: {
            [searchId]: {
              routeRowTimetable: {
                $apply: (prev) => ({ ...(prev || {}), [key]: entry })
              }
            }
          }
        })
      }
      // One leg's "how often it runs" answer (backlog 58.1). Bounded: the
      // oldest entries go once there are more than LEG_FREQUENCY_MAX_ENTRIES.
      case 'LEG_FREQUENCY': {
        const { entry, key } = action.payload
        const next = { ...(state.legFrequency || {}), [key]: entry }
        const keys = Object.keys(next)
        if (keys.length > LEG_FREQUENCY_MAX_ENTRIES) {
          keys
            .filter((k) => k !== key)
            .sort((a, b) => (next[a].fetchedAt || 0) - (next[b].fetchedAt || 0))
            .slice(0, keys.length - LEG_FREQUENCY_MAX_ENTRIES)
            .forEach((k) => delete next[k])
        }
        return update(state, { legFrequency: { $set: next } })
      }
      case 'ROUTING_RESPONSE':
        const response =
          state.currentQuery.routingType === 'PROFILE'
            ? filterProfileOptions(action.payload.response)
            : action.payload.response
        response.requestId = requestId
        response.plan.itineraries = response.plan?.itineraries?.map(
          (itinerary) => {
            applyRouteModeOverrides(itinerary, state.config.routeModeOverrides)
            return itinerary
          }
        )
        return update(state, {
          searches: {
            [searchId]: {
              pending: { $set: activeSearch?.pending - 1 },
              pendingCombos: {
                $set: withoutPendingCombo(
                  activeSearch?.pendingCombos,
                  action.payload.index
                )
              },
              // Backlog 52.1: only a slot that already holds a PLAN is a field
              // trip's append. ROUTING_ERROR pushes rather than placing by
              // index, so two errors that land before a slower answer (the
              // rider's stops: the street chain's two segments outlast two
              // refused transit plans) leave an `{error}` at that answer's
              // index, and appending into it threw — the answer was lost and
              // the search stayed pending.
              response:
                action.payload.index !== undefined
                  ? state.searches[searchId].response?.[action.payload.index]
                      ?.plan
                    ? {
                        // Field Trip may make multiple requests, one itinerary at a time,
                        // to divide up large groups. In that case, append the itineraries to the plan array
                        // at the indicated response index, as if multiple itineraries were returned in one request.
                        [action.payload.index]: {
                          plan: {
                            itineraries: {
                              $push: [...response.plan.itineraries]
                            }
                          }
                        }
                      }
                    : state.searches[searchId].response?.[action.payload.index]
                    ? // That index holds another call's error: keep it, add this.
                      { $push: [response] }
                    : {
                        // Accommodate regular mode combination responses in the order they were requested
                        // to ensure that the response order remains the same if doing the same search again.
                        [action.payload.index]: {
                          $set: response
                        }
                      }
                  : {
                      // If queries were made outside of mode combinations, just add the responses
                      // in the order they are received (order may change if doing the same search again).
                      $push: [response]
                    }
            }
          },
          ui: {
            diagramLeg: { $set: null }
          }
        })
      case 'SET_PENDING_REQUESTS':
        return update(state, {
          searches: {
            [searchId]: {
              pending: { $set: action.payload?.pending }
            }
          }
        })
      case 'SET_ACTIVE_ITINERARIES':
        const responseUpdate = {}
        Object.entries(action.payload.assignedItinerariesByResponse).forEach(
          ([responseIdx, responsePlanItineraries]) => {
            responseUpdate[responseIdx] = {
              plan: {
                itineraries: Object.entries(responsePlanItineraries).reduce(
                  (prev, [itinIdx, itin]) => {
                    prev[itinIdx] = { $set: itin }
                    return prev
                  },
                  {}
                )
              }
            }
          }
        )
        return update(state, {
          searches: {
            [searchId]: {
              response: responseUpdate
            }
          }
        })
      case 'SET_ACTIVE_ITINERARIES_FROM_FIELD_TRIP':
        return update(state, {
          activeSearchId: { $set: searchId },
          searches: {
            [searchId]: {
              $set: {
                activeItinerary: 0,
                activeLeg: null,
                activeStep: null,
                pending: 0,
                // FIXME: get query from action payload?
                query: clone(state.currentQuery),
                response: action.payload.response,
                timestamp
              }
            }
          },
          ui: {
            diagramLeg: { $set: null }
          }
        })
      case 'BIKE_RENTAL_REQUEST':
        return update(state, {
          overlay: {
            bikeRental: {
              error: { $set: null },
              pending: { $set: true }
            }
          }
        })
      case 'BIKE_RENTAL_ERROR':
        return update(state, {
          overlay: {
            bikeRental: {
              error: { $set: action.payload },
              pending: { $set: false }
            }
          }
        })
      case 'BIKE_RENTAL_RESPONSE':
        return update(state, {
          overlay: {
            bikeRental: {
              pending: { $set: false },
              stations: { $set: action.payload }
            }
          }
        })
      case 'CAR_RENTAL_ERROR':
        return update(state, {
          overlay: {
            carRental: {
              error: { $set: action.payload },
              pending: { $set: false }
            }
          }
        })
      case 'CAR_RENTAL_RESPONSE':
        return update(state, {
          overlay: {
            carRental: {
              pending: { $set: false },
              stations: { $set: action.payload.stations }
            }
          }
        })
      case 'VEHICLE_RENTAL_ERROR':
        return update(state, {
          overlay: {
            vehicleRental: {
              error: { $set: action.payload },
              pending: { $set: false }
            }
          }
        })
      case 'VEHICLE_RENTAL_RESPONSE':
        return update(state, {
          overlay: {
            vehicleRental: {
              pending: { $set: false },
              stations: { $set: action.payload.data.rentalVehicles }
            }
          }
        })
      case 'STOP_CLOSURES_RESPONSE':
        const alerts = action.payload
        const set = new Set()
        alerts.forEach((alert) => {
          alert?.entities?.forEach((entity) => {
            if (entity.__typename === 'StopOnRoute') {
              const stop = entity.stop.gtfsId
              set.add(stop)
            }
          })
        })
        return update(state, {
          ui: {
            stopClosures: {
              closedStops: {
                $set: set
              }
            }
          }
        })
      case 'STOP_CLOSURES_ERROR':
        return update(state, {
          ui: {
            stopClosures: {
              error: {
                $set: action.payload
              }
            }
          }
        })
      case 'TIMETABLE_ROUTE_RESPONSE':
        return update(state, {
          ui: {
            timetable: { $set: action.payload.data }
          }
        })
      case 'TIMETABLE_ROUTE_ERROR':
        return update(state, {
          ui: {
            timetable: {
              error: { $set: action.payload }
            }
          }
        })
      case 'SET_ACTIVE_ITINERARY':
        if (state.activeSearchId !== null) {
          return update(state, {
            searches: {
              [state.activeSearchId]: {
                activeItinerary: { $set: action.payload.index },
                activeLeg: { $set: null },
                activeStep: { $set: null },
                visibleItinerary: { $set: null }
              }
            }
          })
        }
        return state
      case 'SET_VISIBLE_ITINERARY':
        if (state.activeSearchId !== null) {
          return update(state, {
            searches: {
              [state.activeSearchId]: {
                visibleItinerary: { $set: action.payload.index }
              }
            }
          })
        }
        return state
      case 'SET_ACTIVE_LEG':
        if (state.activeSearchId !== null) {
          return update(state, {
            searches: {
              [state.activeSearchId]: {
                activeLeg: { $set: action.payload.index },
                activeStep: { $set: null }
              }
            }
          })
        }
        return state
      case 'SET_ACTIVE_STEP':
        if (state.activeSearchId !== null) {
          return update(state, {
            searches: {
              [state.activeSearchId]: {
                activeStep: { $set: action.payload.index }
              }
            }
          })
        }
        return state
      case 'SET_LOCATION':
        return update(state, {
          currentQuery: {
            [action.payload?.locationType]: { $set: action.payload?.location }
          }
        })
      case 'CLEAR_LOCATION':
        return update(state, {
          currentQuery: { [action.payload.locationType]: { $set: null } }
        })

      case 'SET_QUERY_PARAM':
        return update(state, { currentQuery: { $merge: action.payload } })

      case 'CLEAR_ACTIVE_SEARCH':
        return update(state, { activeSearchId: { $set: null } })
      case 'SET_ACTIVE_SEARCH':
        return update(state, { activeSearchId: { $set: action.payload } })
      case 'SET_AUTOPLAN':
        return update(state, {
          config: { autoPlan: { $set: action.payload.autoPlan } }
        })
      case 'SET_ROUTER_ID':
        const routerId = action.payload
        // Store original path value in originalPath variable.
        const originalPath =
          config.api.originalPath || config.api.path || '/otp/routers/default'
        const path = routerId
          ? `/otp/routers/${routerId}`
          : // If routerId is null, revert to the original config's API path (or
            // the standard path if that is not found).
            originalPath
        // Store routerId in session storage (persists through page reloads but
        // not when a new tab/window is opened).
        if (routerId) window.sessionStorage.setItem('routerId', routerId)
        else window.sessionStorage.removeItem('routerId')
        return update(state, {
          config: {
            api: {
              originalPath: { $set: originalPath },
              path: { $set: path }
            }
          }
        })
      case 'SET_LEG_DIAGRAM':
        return update(state, {
          ui: {
            diagramLeg: { $set: action.payload },
            mapillaryId: { $set: false }
          }
        })
      case 'SET_MAPILLARY_ID':
        return update(state, {
          ui: {
            diagramLeg: { $set: false },
            mapillaryId: { $set: action.payload }
          }
        })
      case 'SET_ELEVATION_POINT':
        return update(state, {
          ui: {
            elevationPoint: { $set: action.payload }
          }
        })
      case 'SET_MAP_POPUP_LOCATION':
        // If we are trying to add the name to a location, and the
        // popup is closed or has been moved somewhere else,
        // don't update!
        if (
          action?.payload?.location?.name &&
          (state.ui?.mapPopupLocation === null ||
            !coreUtils.map.matchLatLon(
              state.ui.mapPopupLocation,
              action.payload.location
            ))
        ) {
          return state
        }

        return update(state, {
          ui: {
            mapPopupLocation: { $set: action.payload.location }
          }
        })
      case 'SET_MAP_PICK_MODE':
        return update(state, {
          ui: {
            // Picking a point off the map and the map popup are two ways to do
            // the same thing; never show both at once.
            mapPickLocationType: { $set: action.payload.locationType },
            mapPopupLocation: { $set: null }
          }
        })
      case 'POSITION_FETCHING':
        return update(state, {
          location: {
            currentPosition: { $merge: { fetching: action.payload.type } }
          }
        })
      case 'POSITION_ERROR':
        return update(state, {
          location: { currentPosition: { $set: action.payload } }
        })
      case 'POSITION_RESPONSE':
        return update(state, {
          location: { currentPosition: { $set: action.payload.position } }
        })
      case 'ADD_LOCATION_SEARCH':
        return update(state, {
          location: {
            sessionSearches: {
              $set: addToSearches(
                state.location.sessionSearches,
                action.payload.location
              )
            }
          }
        })

      case 'NEARBY_STOPS_RESPONSE':
        const { focusStopId, stops } = action.payload
        const stopLookup = {}
        stops.forEach((s) => {
          stopLookup[s.id] = s
        })

        const stopIds = stops
          .map((stop) => stop.id)
          .filter((id) => focusStopId !== id)

        if (!focusStopId) {
          return update(state, {
            location: {
              nearbyStops: { $set: stopIds }
            },
            transitIndex: { stops: { $merge: stopLookup } }
          })
        } else {
          // We need to remove the parent stop from the stop lookup to avoid overwriting it and
          // losing the child stops field we're adding here.
          delete stopLookup[focusStopId]
          return update(state, {
            transitIndex: {
              stops: {
                // We'll keep all of the main child stop objects in the stops lookup (to match how the state currently looks)
                $merge: stopLookup, // going to include the parentStop
                // For the parent stop, we want to add the nearby stops as a new child stops field
                [focusStopId]: { $merge: { nearbyStops: stopIds } }
              }
            }
          })
        }
      case 'STOPS_WITHIN_BBOX_RESPONSE':
        return update(state, {
          overlay: {
            transit: {
              pending: { $set: false },
              stops: { $set: action?.payload?.stops }
            }
          }
        })
      case 'REALTIME_VEHICLE_POSITIONS_RESPONSE': {
        const { routeId: vpRouteId, vehicles } = action.payload || {}
        // routeId is required to key the route entry; without it the update
        // below would try to descend into routes[undefined] and crash.
        if (!vehicles || !vpRouteId) return state

        // immutability-helper does not auto-create intermediate objects, so for
        // a route that was never individually fetched (e.g. a nearby route in
        // the Go Mode onboard flow) routes[vpRouteId] is undefined. Mirror the
        // FIND_ROUTE_RESPONSE pattern: $set a fresh entry, else $merge.
        // A route's first response counts itself too when it is empty (27.2:
        // the card's "No live bus data" reads this count).
        const firstEntry = {
          emptyVehiclePolls: vehicles.length === 0 ? 1 : 0,
          vehicles
        }
        if (!state.transitIndex.routes) {
          return update(state, {
            transitIndex: { routes: { $set: { [vpRouteId]: firstEntry } } }
          })
        }
        if (!state.transitIndex.routes[vpRouteId]) {
          return update(state, {
            transitIndex: { routes: { [vpRouteId]: { $set: firstEntry } } }
          })
        }
        // An EMPTY but successful poll is not "the route has no buses" (25.4).
        // On the 2026-09-21 16:46 ride 15 of 124 polls for 1:904 came back with
        // `vehicles: []` between polls carrying 12, and each one blanked every
        // reader of this list — the map, the riding checks, the missed-bus
        // guard — until the next poll. Keep the last non-empty list for up to
        // MAX_CARRIED_EMPTY_VEHICLE_POLLS empty responses. The carried records
        // keep their own feed `seconds`, but age correction only repairs a
        // frame up to MAX_CORRECTABLE_FRAME_AGE_SECONDS; the picker and the
        // matcher drop a frame older than MAX_LIVE_FRAME_AGE_SECONDS (54.6),
        // which is what keeps an hours-old carried frame from being offered
        // as a live bus; `emptyVehiclePolls` counts the empty responses so
        // the carry is visible and bounded. Past the bound the list empties
        // and the route reads as having no live vehicles, exactly as before.
        const route = state.transitIndex.routes[vpRouteId]
        const emptyVehiclePolls =
          vehicles.length === 0 ? (route.emptyVehiclePolls || 0) + 1 : 0
        const carry =
          vehicles.length === 0 &&
          route.vehicles?.length > 0 &&
          emptyVehiclePolls <= MAX_CARRIED_EMPTY_VEHICLE_POLLS
        return update(state, {
          transitIndex: {
            routes: {
              [vpRouteId]: {
                emptyVehiclePolls: { $set: emptyVehiclePolls },
                ...(!carry && { vehicles: { $set: vehicles } })
              }
            }
          }
        })
      }
      case 'CLEAR_STOPS_OVERLAY':
        return update(state, {
          overlay: {
            transit: {
              pending: { $set: false },
              stops: { $set: [] }
            }
          }
        })
      case 'SET_MOBILE_SCREEN':
        return update(state, {
          ui: { mobileScreen: { $set: action.payload } }
        })
      case 'SET_MAIN_PANEL_CONTENT':
        return update(state, {
          ui: {
            mainPanelContent: { $set: action.payload }
          }
        })
      case 'SET_VIEWED_STOP':
        if (action?.payload !== null) {
          // If setting to a stop (not null), also set main panel.
          return update(state, {
            ui: {
              mainPanelContent: { $set: MainPanelContent.STOP_VIEWER },
              viewedStop: { $set: action.payload }
            }
          })
        } else {
          // Otherwise, just replace viewed stop with null
          return update(state, {
            ui: { viewedStop: { $set: action.payload } }
          })
        }

      case 'SET_NEARBY_COORDS':
        if (action?.payload !== null) {
          return update(state, {
            ui: {
              mainPanelContent: { $set: MainPanelContent.NEARBY_VIEW },
              nearbyViewCoords: { $set: action.payload }
            }
          })
        } else {
          return update(state, {
            ui: { nearbyViewCoords: { $set: null } }
          })
        }
      case 'CLEAR_VIEWED_STOP':
        return update(state, { ui: { viewedStop: { $set: null } } })

      case 'SET_VIEWED_TRIP':
        return update(state, { ui: { viewedTrip: { $set: action.payload } } })
      case 'CLEAR_VIEWED_TRIP':
        return update(state, { ui: { viewedTrip: { $set: null } } })

      case 'SET_HIGHLIGHTED_LOCATION':
        return update(state, {
          ui: { highlightedLocation: { $set: action.payload } }
        })

      case 'SET_VIEWED_ROUTE':
        if (action.payload) {
          // If setting to a route, assign the MainPanel according to whether there is a pattern.
          const mainPanelValue = action.payload.patternId
            ? MainPanelContent.PATTERN_VIEWER
            : MainPanelContent.ROUTE_VIEWER
          return update(state, {
            ui: {
              mainPanelContent: { $set: mainPanelValue },
              viewedRoute: { $set: action.payload }
            }
          })
        } else {
          // Otherwise, just replace viewed route with null
          return update(state, {
            ui: { viewedRoute: { $set: action.payload } }
          })
        }
      case 'FETCH_NEARBY_RESPONSE':
        return update(state, {
          transitIndex: {
            nearby: { $set: action.payload }
          }
        })
      case 'FETCH_NEARBY_ERROR':
        return update(state, {
          transitIndex: {
            nearby: {
              $set: {
                error: action.payload
              }
            }
          }
        })
      case 'FIND_TRIP_RESPONSE':
        return update(state, {
          transitIndex: {
            trips: { [action.payload.id]: { $set: action.payload } }
          }
        })
      case 'NEARBY_ROUTES_RESPONSE':
        return update(state, {
          transitIndex: {
            nearbyRoutes: { $set: action.payload.routes }
          }
        })
      case 'FIND_STOPS_FOR_PATTERN_RESPONSE':
        const patternStops = action?.payload?.stops || []

        return update(state, {
          transitIndex: {
            routes: {
              [action?.payload?.routeId || 'null']: {
                patterns: {
                  [action.payload.patternId]: {
                    stops: { $set: patternStops }
                  }
                }
              }
            }
          }
        })
      case 'FETCHING_STOP_TIMES_FOR_STOP':
      case 'FETCHING_AREA_STOP_AGENCIES': {
        const { stopId } = action.payload
        if (!stopId) return state

        const typeMap = {
          FETCHING_AREA_STOP_AGENCIES: 'areaStops',
          FETCHING_STOP_TIMES_FOR_STOP: 'stops'
        }
        const stopType = typeMap[action.type]
        const unknownStop = !state?.transitIndex?.[stopType]?.[stopId]

        return update(state, {
          transitIndex: {
            [stopType]: unknownStop
              ? {
                  $merge: {
                    [stopId]: { fetchStatus: FETCH_STATUS.FETCHING }
                  }
                }
              : {
                  [stopId]: {
                    fetchStatus: { $set: FETCH_STATUS.FETCHING }
                  }
                }
          }
        })
      }
      case 'FIND_STOP_TIMES_FOR_STOP_RESPONSE':
      case 'FIND_AREA_STOP_AGENCIES_RESPONSE': {
        if (!action.payload?.gtfsId) return state

        const typeMap = {
          FIND_AREA_STOP_AGENCIES_RESPONSE: 'areaStops',
          FIND_STOP_TIMES_FOR_STOP_RESPONSE: 'stops'
        }
        const stopType = typeMap[action.type]
        const stopData = action.payload
        const stopUpdate = {
          [stopData.gtfsId]: { $set: stopData }
        }
        // Store stop data under both gtfsId and stopId keys to handle cases
        // where the stopId used in the request differs from the gtfsId in the
        // response (fork fix: keep both lookups valid).
        if (
          stopType === 'stops' &&
          stopData.stopId &&
          stopData.stopId !== stopData.gtfsId
        ) {
          stopUpdate[stopData.stopId] = { $set: stopData }
        }
        return update(state, {
          transitIndex: {
            [stopType]: stopUpdate
          }
        })
      }
      case 'FINDING_ROUTES':
        return update(state, {
          transitIndex: { routesFetchStatus: { $set: FETCH_STATUS.FETCHING } }
        })
      case 'FIND_ROUTES_RESPONSE':
        // If routes is undefined, initialize it w/ the full payload
        if (!state.transitIndex.routes) {
          return update(state, {
            transitIndex: {
              routes: { $set: action.payload },
              routesFetchStatus: { $set: FETCH_STATUS.FETCHED }
            }
          })
        }
        // otherwise, merge new data into what's already defined
        return update(state, {
          transitIndex: {
            routes: {
              $merge: deepmerge(action.payload, state.transitIndex.routes)
            },
            routesFetchStatus: { $set: FETCH_STATUS.FETCHED }
          }
        })
      case 'FINDING_ROUTE':
        // If routes is undefined, initialize it w/ this route only
        if (!state.transitIndex.routes) {
          return update(state, {
            transitIndex: {
              routes: { $set: { [action.payload]: { pending: true } } }
            }
          })
        }
        // Otherwise, overwrite only this route
        if (!state.transitIndex.routes[action.payload]) {
          return update(state, {
            transitIndex: {
              // If it is a new route, set rather than merge with an empty object
              routes: { [action.payload]: { $set: { pending: true } } }
            }
          })
        }
        return update(state, {
          transitIndex: {
            routes: { [action.payload]: { $merge: { pending: true } } }
          }
        })
      case 'FIND_ROUTE_RESPONSE':
        // If routes is undefined, initialize it w/ this route only
        if (!state.transitIndex.routes) {
          return update(state, {
            transitIndex: {
              routes: { $set: { [action.payload.id]: action.payload } }
            }
          })
        }
        // Otherwise, overwrite only this route
        if (!state.transitIndex.routes[action.payload.id]) {
          return update(state, {
            transitIndex: {
              // If it is a new route, set rather than merge with an empty object
              routes: { [action.payload.id]: { $set: action.payload } }
            }
          })
        }
        return update(state, {
          transitIndex: {
            routes: {
              [action.payload.id]: {
                $merge: { ...action.payload, pending: false }
              }
            }
          }
        })
      case 'TNC_ETA_RESPONSE':
        return update(state, {
          tnc: {
            etaEstimates: {
              [action.payload.from]: (fromData) => {
                fromData = Object.assign({}, fromData)
                const estimates = action.payload.estimates || []
                estimates.forEach((estimate) => {
                  if (!fromData[estimate.company]) {
                    fromData[estimate.company] = {}
                  }
                  fromData[estimate.company][estimate.productId] =
                    Object.assign(
                      {
                        estimateTimestamp: new Date()
                      },
                      estimate
                    )
                })
                return fromData
              }
            }
          }
        })
      case 'TNC_RIDE_RESPONSE':
        return update(state, {
          tnc: {
            rideEstimates: {
              [action.payload.from]: (fromData) => {
                fromData = Object.assign({}, fromData)
                const { company, rideEstimate, to } = action.payload
                if (!rideEstimate) {
                  return fromData
                }
                if (!fromData[to]) {
                  fromData[to] = {}
                }
                if (!fromData[to][company]) {
                  fromData[to][company] = {}
                }
                fromData[to][company][rideEstimate.rideType] = Object.assign(
                  {
                    estimateTimestamp: new Date()
                  },
                  rideEstimate
                )
                return fromData
              }
            }
          }
        })

      case 'PARK_AND_RIDE_RESPONSE':
        return update(state, {
          overlay: {
            parkAndRide: {
              locations: { $set: action.payload },
              pending: { $set: false }
            }
          }
        })

      // TODO: can this be broken out into a separate module?
      case 'ZIPCAR_LOCATIONS_RESPONSE':
        return update(state, {
          overlay: {
            zipcar: {
              locations: { $set: action.payload.locations },
              pending: { $set: false }
            }
          }
        })
      case 'UPDATE_OVERLAY_VISIBILITY':
        const mapOverlays = clone(state.config.map.overlays)
        for (const overlayInfo of action.payload) {
          const { overlay: targetOverlay, visible } = overlayInfo
          const targetCompanies = targetOverlay.companies?.join(',')
          const targetModes = targetOverlay.modes?.join(',')
          // Find overlay to change not by name (name is no longer required in config and changes with i18n),
          // but by type/companies/modes instead.
          const overlay = mapOverlays.find(
            (o) =>
              o.type === overlayInfo.overlay.type &&
              o.companies?.join(',') === targetCompanies &&
              o.modes?.join(',') === targetModes
          )
          overlay.visible = visible
        }
        return update(state, {
          config: { map: { overlays: { $set: mapOverlays } } }
        })
      case 'UPDATE_ITINERARY_FILTER':
        return update(state, { filter: { $set: action.payload } })
      case 'SET_ITINERARY_VIEW':
        return update(state, {
          ui: { itineraryView: { $set: action.payload } }
        })
      case 'UPDATE_LOCALE':
        return update(state, {
          ui: {
            locale: { $set: action.payload.locale },
            localizedMessages: { $set: action.payload.messages }
          }
        })

      case 'UPDATE_NEARBY_VIEW_FILTER':
        return update(state, {
          ui: {
            nearbyView: {
              filters: { $set: action.payload }
            }
          }
        })

      case 'UPDATE_ROUTE_VIEWER_FILTER':
        return update(state, {
          ui: {
            routeViewer: {
              filter: { $merge: action.payload }
            }
          }
        })
      case 'SET_POPUP_CONTENT':
        const target = state.config.popups?.targets?.[action.payload]
        return update(state, {
          ui: {
            popup: {
              appendLocale: { $set: target?.appendLocale },
              appendParams: { $set: target?.appendParams },
              id: { $set: action.payload },
              // Explicit check done so that `true` is default
              modal: { $set: target?.modal !== false },
              url: {
                $set: target?.url
              }
            }
          }
        })
      case 'SET_NETWORK_CONNECTION_LOST':
        return update(state, {
          ui: {
            errors: {
              networkConnectionLost: { $set: action.payload }
            }
          }
        })
      case 'SERVICE_TIME_RANGE_REQUEST':
        return update(state, {
          serviceTimeRange: { $set: { pending: true } }
        })
      case 'SERVICE_TIME_RANGE_RESPONSE':
        return update(state, {
          serviceTimeRange: { $set: action.payload.data.serviceTimeRange }
        })
      case 'FIND_FEEDS_RESPONSE':
        return update(state, {
          transitIndex: {
            feeds: { $set: action.payload }
          }
        })
      case 'SERVICE_TIME_RANGE_ERROR':
        return update(state, {
          serviceTimeRange: { $set: { error: true } }
        })
      // Handle Go Mode actions. Every action type handled by goModeReducer must
      // be delegated here — the `default` case below leaves state untouched, so
      // any omission silently drops the action (which previously broke the
      // re-route, vehicle-match, boarding-prompt and departure-override flows).
      case 'START_GO_MODE':
      case 'STOP_GO_MODE':
      case 'UPDATE_POSITION':
      case 'UPDATE_ROUTE_MATCH':
      case 'UPDATE_PROGRESS':
      case 'TRANSITION_LEG':
      case 'ADD_NOTIFICATION':
      case 'SET_TRACKING_ERROR':
      case 'TOGGLE_MAP_FOLLOW':
      case 'SET_MAP_FOLLOW':
      case 'UPDATE_TRACKING_INTERVAL':
      case 'SET_NOTIFICATION_CONFIG':
      case 'START_GPS_SIMULATION':
      case 'STOP_GPS_SIMULATION':
      case 'PAUSE_GPS_SIMULATION':
      case 'RESUME_GPS_SIMULATION':
      case 'UPDATE_SIMULATION_PROGRESS':
      case 'SET_DEPARTURE_OVERRIDE':
      case 'SET_LIVE_LEG_TIMES':
      case 'SET_PLAN_STOP_OFFER':
      // The faster-route card (56.1). FASTER_ROUTE_OFFER is NOT here on
      // purpose: no reducer handles it, it is recording only.
      case 'SET_FASTER_ROUTE_OFFER':
      case 'CLEAR_FASTER_ROUTE_OFFER':
      // Auto mode (65.2 B2): the toggle, its switches and the Undo.
      case 'SET_AUTO_MODE':
      case 'AUTO_SWITCH':
      case 'SET_AUTO_UNDO':
      // "Start when I leave" (65.2 B4): the armed trip, its lapse, its start.
      case 'SET_AUTO_ARM':
      case 'CLEAR_AUTO_ARM':
      case 'AUTO_ARM_TRIGGER':
      case 'SET_RIDING':
      case 'CLEAR_RIDING':
      case 'SET_EARLY_ALIGHT':
      // Undoing a wrong boarding (77.3): what the boarded-earlier swap replaced.
      case 'SET_BOARDED_EARLIER_STASH':
      case 'CLEAR_VEHICLE_MATCH':
      case 'CONFIRM_VEHICLE':
      case 'UPDATE_VEHICLE_MATCH':
      case 'UPDATE_NEARBY_VEHICLES':
      case 'SHOW_BOARDING_PROMPT':
      case 'SET_BOARDING_SEARCHING':
      case 'SET_BOARDING_SEARCH_FAILED':
      case 'DISMISS_BOARDING_PROMPT':
      // "On a different bus?" (51.1).
      case 'OPEN_CHOOSE_BUS':
      case 'SET_CHOOSE_BUS_ERROR':
      case 'SET_TRANSIT_LEG_ENTERED':
      case 'START_REROUTE':
      case 'SET_REROUTE_RESULT':
      case 'CLEAR_REROUTE':
      case 'BEGIN_ONBOARD_FLOW':
      case 'CLEAR_ONBOARD':
      // The onboard preview screen (17.1). GO_MODE_CONTROL_TAP is NOT here on
      // purpose: no reducer handles it, it is recording only.
      case 'OPEN_ONBOARD_PREVIEW':
      case 'CLOSE_ONBOARD_PREVIEW':
      case 'SET_ONBOARD_CONFIRMING':
      // The added-stop card and its answer (63.1).
      case 'SET_ONBOARD_STOP_CHOICE':
      case 'ANSWER_ONBOARD_STOP_CHOICE':
      case 'SET_ONBOARD_STATUS':
      case 'SET_ONBOARD_VEHICLE':
      case 'SET_ONBOARD_TRIP':
      case 'START_ONBOARD_OPTIMIZE':
      case 'SET_ONBOARD_RESULT':
      case 'SET_ARRIVED':
      // The near-destination dwell (12.17) — without this line the minute is
      // never recorded and a bike finish 41-75 m out never arrives.
      case 'SET_NEAR_DESTINATION':
      case 'REPAIR_LEG_GEOMETRY':
      // Round trip: the plan itself and the destination countdown's stage.
      case 'SET_ROUND_TRIP':
      case 'SET_RETURN_COUNTDOWN':
      case 'SET_GO_MODE_ACTIVE_LEG':
      case 'SET_GO_MODE_BACKGROUNDED':
      case 'SET_TURN_CUE_DEFAULT':
      case 'SET_LEG_TURN_CUES':
        return update(state, {
          goMode: { $set: goModeReducer(state.goMode, action) }
        })
      // Handle round-trip actions. Same rule as the Go Mode block above: every
      // action type roundTripReducer handles must be delegated here or the
      // `default` case drops it silently. (ROUTING_REQUEST is delegated inside
      // its own case, further up — it is handled by both reducers.)
      case 'CLEAR_RETURN_PLAN':
      case 'SELECT_RETURN_ITINERARY':
      case 'SET_RETURN_PLAN':
        return update(state, {
          roundTrip: { $set: roundTripReducer(state.roundTrip, action) }
        })
      case 'LOAD_MODULES':
        return update(state, {
          ui: {
            loadedModules: { $add: [...action.payload] }
          }
        })
      case 'LOADING_MESSAGES':
        return update(state, {
          ui: {
            loadingMessages: { $set: action.payload }
          }
        })
      // Direct / Calm / Wander and its stored variants (backlog 76.2).
      case SET_BIKE_EXPLORE_MODE:
      case BIKE_EXPLORE_VARIANTS:
        return update(state, {
          bikeExplore: {
            $set: bikeExploreReducer(state.bikeExplore, action)
          }
        })
      case 'INJECT_URL_PARAMS':
        return update(state, {
          ui: {
            injectedUrlParams: { $merge: action.payload }
          }
        })
      case 'SUBTRACT_URL_PARAMS':
        return update(state, {
          ui: {
            injectedUrlParams: { $unset: [...Object.keys(action.payload)] }
          }
        })
      default:
        return state
    }
  }
}

export default createOtpReducer
