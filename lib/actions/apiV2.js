import {
  aggregateModes,
  getBannedRoutesFromSubmodes,
  populateSettingWithValue
} from '@opentripplanner/trip-form'
import { createAction } from 'redux-actions'
import { decodeQueryParams, DelimitedArrayParam } from 'use-query-params'
import { format } from 'date-fns'
import { FormFactor } from '@opentripplanner/types'
import { getMostReadableTextColor } from '@opentripplanner/core-utils/lib/route'
import { isGeoJsonFlex } from '@opentripplanner/stops-overlay'
import { utcToZonedTime } from 'date-fns-tz'
import clone from 'clone'
import coreUtils from '@opentripplanner/core-utils'

import {
  applyRoutingPreferences,
  clampSearchWindow,
  DEFAULT_SEARCH_WINDOW_SECONDS,
  effectiveStopCap,
  extendPlanQueryWithLevers,
  FIRST_PASS_STOP_CAP,
  GO_MODE_SEARCH_WINDOW_SECONDS,
  LOW_BIKE_RELUCTANCE,
  planConstraintVariables,
  STOP_CAP_RANGE,
  stopCapVariables
} from '../util/routing-profiles'
import { arriveByEpochMs } from '../util/arrive-by-catchable'
import {
  beginForegroundSearch,
  MAX_CONCURRENT_PLAN_QUERIES,
  runPlanQuery
} from '../util/plan-concurrency'
import {
  buildDiagnosticPlanQuery,
  claimRoutingDiagnostic,
  pickDiagnosticTarget,
  shouldDiagnoseMissingTransit,
  summariseDiagnosticPlan
} from '../util/plan-diagnostic'
import {
  checkForRouteModeOverride,
  isModuleEnabled,
  Modules
} from '../util/config'
import {
  convertToPlace,
  getPersistenceMode,
  getUserWithEmail
} from '../util/user'
import { epochMs } from '../util/go-mode/time'
import { FETCH_STATUS } from '../util/constants'
import {
  generateModeSettingValues,
  getDefaultNumItineraries,
  getServiceStart
} from '../util/api'
import {
  generateModeSubsets,
  SIMPLIFICATIONS,
  toPlanModesInput,
  toPlanModesInputWithTransitFilter
} from '../util/plan-combinations'
import {
  getActiveItinerary,
  getRouteOperator,
  isValidSubsequence,
  queryIsValid
} from '../util/state'
import { getCurrentServiceWeek } from '../util/current-service-week'
import {
  getRouteColorBasedOnSettings,
  getRouteIdForPattern,
  getRouteTextColorBasedOnSettings,
  routeIsValid
} from '../util/viewer'
import { goModeClockMs } from '../util/go-mode/clock'
import { hasUsablePosition } from '../util/go-mode/vehicle-matching'
import { isLastStop } from '../util/stop-times'
import {
  isReplayActive,
  resolveReplayQuery
} from '../util/go-mode/replay/replay-engine'
import {
  markStopLegs,
  queryStops,
  queryStopStays,
  stitchSegments
} from '../util/multi-stop'
import { pickTripServiceInstance } from '../util/go-mode/alight-optimizer'
import { riderLeftRiddenLeg } from '../util/go-mode/riding'

import { addToRecentSearches, rememberPlace } from './user'
import {
  combinationHasTransit,
  countFlexModes,
  countTransitItineraries,
  dropRidesAlreadyListed,
  everySubQueryFailed,
  filterWalkAccessCombinations,
  isProgressiveBikeTransitSearch,
  pendingComboKind,
  pickWidenTarget,
  planRequestSignature,
  preferRoutesInPlace,
  shouldRunFullBikeTransitPass,
  shouldRunLowBikePass,
  shouldWidenThinSearch,
  toBannedRoutesArray,
  WIDENED_SEARCH_WINDOW_SECONDS
} from './api-utils'
import {
  createQueryAction,
  fetchingAreaStopAgencies,
  fetchingStopTimesForStop,
  fetchNearbyError,
  fetchNearbyResponse,
  findAreaStopAgenciesError,
  findAreaStopAgenciesResponse,
  findFeedsError,
  findFeedsResponse,
  findRouteError,
  findRouteResponse,
  findRoutesError,
  findRoutesResponse,
  findStopTimesForStopError,
  findStopTimesForStopResponse,
  findTripError,
  findTripResponse,
  GO_MODE_FETCH_TIMEOUT_MS,
  receivedNearbyStopsError,
  receivedNearbyStopsResponse,
  receivedVehiclePositions,
  receivedVehiclePositionsError,
  rememberSearch,
  routingError,
  routingRequest,
  routingResponse,
  updateOtpUrlParams
} from './api'
import {
  recordPlannedTripInHistory,
  storeLastPlannedSearch
} from '../util/planned-trips'
import { RoutingQueryCallResult } from './api-constants'
import { setViewedNearbyCoords } from './ui'

const { generateOtp2Query } = coreUtils.queryGen
const { getTripOptionsFromQuery, getUrlParams } = coreUtils.query
const { convertGraphQLResponseToLegacy } = coreUtils.itinerary
const { randId } = coreUtils.storage

const LIGHT_GRAY = '666666'

/**
 * One plan plants at most one recent per endpoint. A search fans out into one
 * GraphQL call per mode combination, and each ROUTING_RESPONSE used to
 * re-remember the endpoints: on 2026-09-04 a single plan dispatched
 * REMEMBER_LOCAL_USER_PLACE three times (10:52:45.046, :45.367, :47.219) with
 * three ids — recent-shsni9qi1, recent-idfg17afy, recent-gxln259t5 — for the
 * identical Southdale Mall coordinates. First response for a search wins.
 *
 * Bounded so it cannot grow across a long session; it only has to outlive the
 * handful of responses belonging to one search, and the reducer's own
 * proximity dedupe (util/recent-places) is the backstop for anything older.
 */
const MAX_REMEMBERED_SEARCH_IDS = 20
const rememberedSearchIds = []

export function claimSearchForRecents(searchId) {
  if (searchId == null) return true
  if (rememberedSearchIds.includes(searchId)) return false
  rememberedSearchIds.push(searchId)
  if (rememberedSearchIds.length > MAX_REMEMBERED_SEARCH_IDS) {
    rememberedSearchIds.shift()
  }
  return true
}

/**
 * One plan plants at most one planned-trip history entry. Same latch shape as
 * the recents one: first successful response of a search wins; the mode
 * fan-out's later responses are the same planning.
 */
const MAX_PLANNED_HISTORY_SEARCH_IDS = 20
const plannedTripHistorySearchIds = []

export function claimSearchForPlannedTripHistory(searchId) {
  if (searchId == null) return true
  if (plannedTripHistorySearchIds.includes(searchId)) return false
  plannedTripHistorySearchIds.push(searchId)
  if (plannedTripHistorySearchIds.length > MAX_PLANNED_HISTORY_SEARCH_IDS) {
    plannedTripHistorySearchIds.shift()
  }
  return true
}

/** Test seam: forget which searches have already planted their history. */
export function resetPlannedTripHistorySearchIds() {
  plannedTripHistorySearchIds.length = 0
}

/**
 * One more plan query appended to a search that has already settled — backlog
 * 14.2's wider re-query. ROUTING_REQUEST would be wrong: it re-sets `pending`
 * rather than incrementing it, re-clones the query, clears the rider's active
 * leg, and invalidates any return plan hanging off the results. This only says
 * "one more answer is coming".
 */
const routingExtraRequest = createAction('ROUTING_EXTRA_REQUEST')

/**
 * Backlog 38.3: a bike + transit pass failed and the rider is NOT told — the
 * quick pass while the full pass is still to come, or the full pass after the
 * quick one answered. Settles `pending` like ROUTING_ERROR but stores nothing
 * in the search's responses: an `{error}` there is what draws the failure card
 * over the list (util/state.js SYSTEM_ERROR) and what stops 14.2's widen
 * (`hadError`). The debug stream still records it.
 */
const routingSilentError = createAction('ROUTING_SILENT_ERROR')

/**
 * How long the full bike + transit pass may take. Nobody watches a spinner for
 * it — the quick answer is already on screen — so it may wait past the 20 s a
 * rider-initiated plan gets (DEFAULT_FETCH_TIMEOUT_MS); nginx's /otp read
 * timeout is 60 s. Measured 2026-10-12 on the Linode: 7.0-11.4 s on the city
 * trips, 17.4 s on Lake Elmo -> Hiawatha.
 */
export const FULL_PASS_TIMEOUT_MS = 45000

/** What a failed request says about itself, for the debug stream. */
const describeFailure = (err) => ({
  message: err?.message,
  status: err?.response?.status,
  timedOut: !!err?.timedOut
})

/**
 * Backlog 52.1 — OTP answered the plan with no plan at all: `{errors:[{message:
 * 'Exception while fetching data (/plan) : All connection need to be
 * pareto-optimal: …'}], data: {plan: null}}`, measured against production on
 * the rider's first multi-stop search (2026-10-15, stop ALDI Richfield). The
 * rider-search rewritePayload used to `.map` the missing list and hand the
 * slot a TypeError; now it throws this, labelled, carrying OTP's own words.
 */
export const PLAN_UNAVAILABLE = 'PLAN_UNAVAILABLE'

export function planUnavailableError(response) {
  const otpErrors = Array.isArray(response?.errors) ? response.errors : []
  const err = new Error(
    otpErrors.find((e) => e?.message)?.message || 'OTP returned no plan'
  )
  err.code = PLAN_UNAVAILABLE
  err.otpErrors = otpErrors
  return err
}

export const isPlanUnavailable = (err) => err?.code === PLAN_UNAVAILABLE

/**
 * The plan query now uses OTP's planConnection API (upstream dev): the
 * GraphQL answer arrives as `data.planConnection` ({edges, routingErrors,
 * ...}) instead of the deprecated `plan` field's `data.plan`
 * ({itineraries, routingErrors, ...}). Every Go Mode consumer in this file
 * and in actions/go-mode.ts, the replay fixtures and the trip machinery
 * read the legacy `plan` shape, so a planConnection payload is normalized
 * in place — one pass, before any consumer touches the response. OTP
 * servers still answering `data.plan` pass through untouched.
 */
export function normalizePlanConnectionResponse(response) {
  const conn = response?.data?.planConnection
  if (!conn || response?.data?.plan) return response
  response.data = {
    ...response.data,
    plan: {
      ...conn,
      itineraries: (conn.edges || []).map((e) => e?.node).filter(Boolean)
    }
  }
  return response
}

/**
 * Recording only, like ITINERARY_VARIANT_ROWS / REROUTE_SNAPSHOT: no reducer
 * consumes it, it never reaches the rider's results, and dispatching it cannot
 * feed back into a render. It exists so that the NEXT time a transit-bearing
 * search comes back with no transit and no routing error, the debug stream says
 * what OTP's itinerary-filter chain did with the transit it built — backlog
 * 22.2, where the 2026-09-21 09:25:58 failure could not be reproduced 80
 * minutes later and left nothing behind to read.
 *
 * Payload shape is documented on `runMissingTransitDiagnostic` below; the
 * ride-watch daemon reads these records out of the day file.
 */
const routingDiagnostic = createAction('ROUTING_DIAGNOSTIC')

/** Release for a search that holds no duplicate latch (field trip's appends). */
const noop = () => undefined

/** A promise that resolves when `p` settles, whichever way it settles. */
const settled = (p) => Promise.resolve(p).then(noop, noop)

/** Test seam: forget which searches have already planted their recents. */
export function resetRememberedSearchIds() {
  rememberedSearchIds.length = 0
}

function formatRecentPlace(place) {
  return convertToPlace({
    ...place,
    icon: 'clock-o',
    id: `recent-${randId()}`,
    timestamp: new Date().getTime(),
    type: 'recent'
  })
}

/**
 * The record of one search, kept for the rider's history and — since it is
 * dispatched as REMEMBER_SEARCH — read back out of the debug log as the only
 * durable statement of what was asked for.
 *
 * `modes` is passed in rather than read off currentQuery because currentQuery
 * does not have it: the mode-button system writes `modeButtons`/`modeSettings`,
 * and routingQuery derives `baseQuery.modes` locally without writing it back.
 * These are the modes the plan() call actually went out with, and the shape
 * matches what addToRecentSearches already stores for a signed-in rider, so the
 * two histories stop disagreeing.
 *
 * The legacy `mode` string is dropped on the way past. It is an OTP1 query
 * param nothing in this app writes or sends, so every record ever made carried
 * its bare default — `"WALK,TRANSIT"` (core-utils query-params) — on all 347
 * records between 2026-08-25 and 09-01, while the request was transit+bike
 * every time. It reads exactly like ground truth and cost one session a wrong
 * diagnosis. Dropping it is inert for the rider: the recent-search restore
 * path (`components/form/user-settings.js`, TripRequest._onSelect) spreads the
 * saved query into setQueryParam, and a field that is absent simply leaves
 * currentQuery's own default — the same string — in place.
 */
export function formatRecentSearch(state, queryParamData, modes) {
  const { mode, ...query } = getTripOptionsFromQuery(
    { ...state.otp.currentQuery, queryParamData },
    true
  )
  return {
    id: randId(),
    query: { ...query, modes },
    timestamp: new Date().getTime()
  }
}

function isStoredPlace(place) {
  return ['home', 'work', 'suggested', 'stop'].indexOf(place.type) !== -1
}

/**
 * Whether an endpoint is worth remembering as a recent place. Skips places the
 * user already has saved, and the live-GPS origin — "(Current Location)" is a
 * moving point, not a destination to offer back later.
 */
export function shouldRememberPlace(place) {
  return (
    !!place &&
    place.category !== 'CURRENT_LOCATION' &&
    // Belt and braces: synthetic origins are supposed to carry the category,
    // but a bare "Current location" name must never become a recent either.
    !/^\(?current location\)?$/i.test(place.name || '') &&
    !isStoredPlace(place)
  )
}

/**
 * Generic helper for crafting GraphQL queries.
 *
 * Exported so a caller outside this module can run a one-off read (the settings
 * panel's stop lookup) without inventing a second fetch path: replay
 * interception, throttling and the API host all live in here.
 */
export function createGraphQLQueryAction(
  query,
  variables,
  responseAction,
  errorAction,
  options
) {
  const fetchOptions = {
    body: JSON.stringify({ batchId: options.batchId, query, variables }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST'
  }

  // Trip replay: serve every OTP GraphQL read from the recorded fixture instead
  // of the live server, so a captured Go Mode trip replays fully offline &
  // deterministically. Single chokepoint for vehicle positions, stop times,
  // plans, and onboard trip lookups. Vehicle/stop/trip payloads are
  // post-rewrite and dispatched directly; plans are served as RAW and re-run
  // through the real rewritePayload so this call's searchId is stamped in
  // (a direct dispatch would land the itineraries under the wrong searchId).
  // A static GTFS read (`live`) goes to the server below — see
  // resolveReplayQuery for what answers what.
  const replay = isReplayActive()
    ? resolveReplayQuery({
        planKey: options.replayPlanKey,
        query,
        variables
      })
    : null
  if (replay && replay.mode !== 'live') {
    const r = replay
    if (r.mode === 'raw') {
      return createQueryAction(null, responseAction, errorAction, {
        ...options,
        fetchOptions,
        noThrottle: true,
        replayRawResponse: r.payload,
        url: '/gtfs/v1'
      })
    }
    return function (dispatch) {
      if (r.mode === 'direct') return dispatch(responseAction(r.payload))
      return errorAction
        ? dispatch(errorAction(new Error(r.message)))
        : undefined
    }
  }
  return createQueryAction(null, responseAction, errorAction, {
    ...options,
    fetchOptions,
    noThrottle: true,
    url: '/gtfs/v1'
  })
}

// The dateless trip.stoptimes field returns SCHEDULED times with no service
// date (serviceDay = -1) — never realtime. Fetch stoptimesForDate for BOTH
// today's and yesterday's service dates (an after-midnight run belongs to
// yesterday's service day) and keep the instance the rider is actually on.
const TRIP_STOP_TIME_FIELDS = `
            arrivalDelay
            realtimeArrival
            realtimeState
            scheduledArrival
            scheduledDeparture
            serviceDay
            stop {
              code
              id: gtfsId
              lat
              locationType
              lon
              name
              stopId: gtfsId
              wheelchairBoarding
              zoneId
            }`

export const findTrip = (params) =>
  function (dispatch, getState) {
    const { homeTimezone } = getState().otp.config
    const zonedNow = homeTimezone
      ? utcToZonedTime(Date.now(), homeTimezone)
      : new Date()
    const today = format(zonedNow, 'yyyyMMdd')
    const yesterday = format(
      new Date(zonedNow.getTime() - 24 * 3600 * 1000),
      'yyyyMMdd'
    )
    return dispatch(
      createGraphQLQueryAction(
        `{
        trip(id: "${params.tripId}") {
          id: gtfsId
          route {
            id: gtfsId
            agency {
              id: gtfsId
              name
              url
              timezone
              lang
              phone
              fareUrl
            }
            shortName
            longName
            mode
            type
            url
            color
            textColor
            routeBikesAllowed: bikesAllowed
            bikesAllowed
          }
          serviceId
          tripHeadsign
          directionId
          blockId
          shapeId
          wheelchairAccessible
          bikesAllowed

          stopTimesToday: stoptimesForDate(serviceDate: "${today}") {${TRIP_STOP_TIME_FIELDS}
          }
          stopTimesYesterday: stoptimesForDate(serviceDate: "${yesterday}") {${TRIP_STOP_TIME_FIELDS}
          }

          geometry: tripGeometry {
            length
            points
          }
        }
      }`,
        {},
        findTripResponse,
        findTripError,
        {
          noThrottle: true,
          rewritePayload: (payload) => {
            const trip = payload?.data?.trip
            if (!trip) return {}
            const { stopTimesToday, stopTimesYesterday, ...rest } = trip
            return {
              ...rest,
              stopTimes: pickTripServiceInstance(
                [stopTimesToday, stopTimesYesterday],
                Date.now()
              )
            }
          }
        }
      )
    )
  }

// TODO: numberOfDepartures needs to come from config!
const stopTimeGraphQLQuery = `
stopTimes: stoptimesForPatterns(numberOfDepartures: 3) {
  pattern {
    desc: name
    headsign
    id: code
  }
  times: stoptimes {
    arrivalDelay
    departureDelay
    headsign
    realtime
    realtimeArrival
    realtimeDeparture
    realtimeState
    scheduledArrival
    scheduledDeparture
    serviceDay
    stop {
      id: gtfsId
    }
    timepoint
    trip {
      id
    }
  }
}
`

const stopGraphQLQuery = `
id: gtfsId
code
lat
lon
locationType
name
wheelchairBoarding
zoneId
geometries {
  geoJson
}
routes {
  id: gtfsId
  agency {
    gtfsId
    name
  }
  longName
  mode
  color
  textColor
  shortName
}
${stopTimeGraphQLQuery}
`
// TODO: Merge with above
const stopForStopTimeGraphQLQuery = `
  gtfsId
  code
  lat
  lon
  locationType
  name
  wheelchairBoarding
  routes {
    id: gtfsId
    agency {
      gtfsId
      name
    }
    longName
    mode
    color
    textColor
    shortName
    patterns {
      id
      headsign
    }
  }
`

// OTP2 GraphQL nearby-stops lookup. Used both by the stop viewer (which passes a
// focusStopId) and by the location field's "stops near me" affordance (which
// passes only { lat, lon, max } and no focusStopId). The legacy REST equivalent
// in actions/api.js builds its URL from the now-undefined OTP1 `api.path`, so it
// produced an invalid URL ("...:9966undefined/index/stops") under OTP2 — use
// this GraphQL version instead.
export const findNearbyStops = ({
  focusStopId,
  lat,
  lon,
  max,
  radius = 1000
}) => {
  if (lat == null || lon == null) return {}
  return createGraphQLQueryAction(
    `{
    stopsByRadius(lat: ${lat}, lon: ${lon}, radius: ${radius}) {
      edges {
        node {
          distance
          stop {
            ${stopGraphQLQuery}
          }
        }
      }
    }
  }`,
    {},
    receivedNearbyStopsResponse,
    receivedNearbyStopsError,
    {
      noThrottle: true,
      rewritePayload: (payload) => {
        // stopsByRadius edges come back ordered nearest-first, so capping to
        // `max` keeps the closest stops (the location field requests ~4).
        let stops =
          payload?.data?.stopsByRadius?.edges?.map((edge) => {
            const { stop } = edge.node
            return {
              ...stop,
              agencyId: stop?.route?.agency?.gtfsId,
              agencyName: stop?.route?.agency?.name,
              dist: edge.node.distance
            }
          }) || []
        if (max && stops.length > max) stops = stops.slice(0, max)
        return { focusStopId, stops }
      }
    }
  )
}

// Go Mode "I'm on the bus" flow: discover the transit routes serving stops
// near the rider so we can scan each for the live vehicle they're aboard.
const receivedNearbyRoutes = createAction('NEARBY_ROUTES_RESPONSE')
const receivedNearbyRoutesError = createAction('NEARBY_ROUTES_ERROR')

export const findRoutesNearby = ({ lat, lon, radius = 250 }) =>
  createGraphQLQueryAction(
    `{
      stopsByRadius(lat: ${lat}, lon: ${lon}, radius: ${radius}) {
        edges {
          node {
            stop {
              routes {
                id: gtfsId
                mode
                shortName
                longName
              }
            }
          }
        }
      }
    }`,
    {},
    receivedNearbyRoutes,
    receivedNearbyRoutesError,
    {
      noThrottle: true,
      rewritePayload: (payload) => {
        const routeMap = {}
        payload?.data?.stopsByRadius?.edges?.forEach((edge) => {
          const stopRoutes = edge?.node?.stop?.routes || []
          stopRoutes.forEach((r) => {
            if (r?.id) routeMap[r.id] = r
          })
        })
        return { routes: Object.values(routeMap) }
      }
    }
  )

const mergeSameStops = (nearbyResponse) => {
  return nearbyResponse?.reduce((prev, { node }) => {
    const existingStop = prev.find(
      (stop) => stop.place.code === node.place.code
    )
    // Only merge if the stop has a code at all
    if (existingStop && node.place.code) {
      existingStop.place.stoptimesForPatterns = [
        ...(existingStop.place.stoptimesForPatterns || []),
        ...(node.place.stoptimesForPatterns || [])
      ]
    } else {
      prev.push(node)
    }
    return prev
  }, [])
}

/**
 * Causes the nearby view to be set to the coordinates of a stop
 * @param {stopId} GTFS Stop ID
 */
export const fetchNearbyFromStopId = (stopId) => {
  // Get a single stop based on its ID, i.e. value of field gtfsId (ID format is FeedId:StopId)
  return createGraphQLQueryAction(
    `query Stop(
      $stopId: String!
    ) {
      stop(id: $stopId) {
        lat
        lon
        gtfsId
        code
      }
    }
    `,
    { stopId },
    ({ data }) =>
      (dispatch) => {
        const { gtfsId, lat, lon } = data.stop
        dispatch(setViewedNearbyCoords({ gtfsId, lat, lon }))
      },
    () => () => {
      console.warn(`Error requesting data for stop ID ${stopId}.`)
    },
    {}
  )
}

export const fetchNearby = (
  position,
  radius,
  currentServiceWeek,
  omitCanceled = true
) => {
  const { lat, lon } = position

  return createGraphQLQueryAction(
    `query Nearby(
      $lat: Float!
      $lon: Float!
      $radius: Int
      $currentServiceWeek: LocalDateRangeInput
      $omitCanceled: Boolean
    ) {
      nearest(lat:$lat, lon:$lon, maxDistance: $radius, first: 100, filterByPlaceTypes: [STATION, STOP, VEHICLE_RENT, BIKE_PARK, CAR_PARK], maxResults: 100) {
        edges {
          node {
            id
            distance
            place {
              __typename
              id
              lat
              lon
              ...on RentalVehicle {
                network
                name
                lat
                lon
                allowPickupNow
                operative
                rentalUris {
                  android
                  ios
                  web
                }
                vehicleType {
                  formFactor
                }
              }
              ... on VehicleRentalStation {
                network
              }
              ...on BikeRentalStation {
                bikesAvailable
                spacesAvailable
                name
                networks
              }
              ... on VehicleParking {
                carPlaces
                bicyclePlaces
                lat
                lon
                name
              }
              ... on Stop {
                ...StopParts
                stops {
                  ...StopParts
                }
              }
            }
            distance
          }
        }
      }
    }
    
    fragment StopParts on Stop {
      name
      lat
      lon
      code
      gtfsId
      stopRoutes: routes (serviceDates: $currentServiceWeek) {
        gtfsId
      }
      stoptimesForPatterns (omitCanceled: $omitCanceled) {
        pattern {
          headsign
          desc: name
          route {
            gtfsId
            agency {
              name
              gtfsId
            }
            shortName
            type
            mode
            longName
            color
            textColor
          }
        }
        stoptimes {
          serviceDay
          departureDelay
          realtimeState
          realtimeDeparture
          scheduledDeparture
          headsign
          trip {
            route {
              shortName
            }
          }
        }
      }
    }`,
    { currentServiceWeek, lat, lon, omitCanceled, radius },
    fetchNearbyResponse,
    fetchNearbyError,
    {
      rewritePayload: (payload) => {
        // Handle GraphQL error
        if (payload.errors) {
          const error = new Error('GraphQL response error')
          error.message =
            'Check error.cause for more information. Are the OTP server and client on compatible versions?'
          error.cause = payload.errors
          // TODO: How to present this error to the user?
          console.error({ error })
        }
        return {
          coords: { lat, lon },
          data: mergeSameStops(payload.data?.nearest?.edges)
        }
      }
    }
  )
}

export const findStopTimesForStop = (params) =>
  function (dispatch, getState) {
    // If the stop is already in the store, don't fetch it again, unless we are forcing a refetch
    if (!params.forceFetch && getState().otp.transitIndex.stops[params.stopId])
      return

    dispatch(fetchingStopTimesForStop(params))
    const { date, stopId } = params
    const timeZone = getState().otp.config.homeTimezone

    // Create a service date timestamp from 3:30am local.
    const serviceDay = getServiceStart(date, timeZone).getTime() / 1000

    return dispatch(
      createGraphQLQueryAction(
        `query StopTimes(
          $serviceDay: Long!
          $stopId: String!
        ) {
            stop(id: $stopId) {
              ${stopForStopTimeGraphQLQuery}
              stoptimesForPatterns(numberOfDepartures: 1000, startTime: $serviceDay, omitNonPickups: true, omitCanceled: false) {
                pattern {
                  desc: name
                  headsign
                  id: code
                  route {
                    agency {
                      name
                      gtfsId
                    }
                    gtfsId
                  }
                }
                stoptimes {
                  headsign
                  departureDelay
                  realtimeDeparture
                  realtimeState
                  scheduledDeparture
                  serviceDay
                  trip {
                    blockId
                    id
                    pattern {
                      id
                    }
                    route {
                      gtfsId
                    }
                  }
                }
              }
            }
        }`,
        {
          serviceDay,
          stopId
        },
        findStopTimesForStopResponse,
        findStopTimesForStopError,
        {
          noThrottle: true,
          rewritePayload: (payload) => {
            if (payload.errors) {
              return dispatch(findStopTimesForStopError(payload.errors))
            }
            const stopData = payload.data?.stop
            return {
              ...stopData,
              // WHEN this snapshot was taken. Go Mode re-polls the boarding
              // stop the rider is walking toward every ~20 s, but the other
              // legs' boarding stops are fetched once at trip start and never
              // again — so a realtime row in one of those payloads can be an
              // hour old. Nothing could tell the two apart, which matters now
              // that the tick prefers a stop-level realtime departure over the
              // trip query's (util/go-mode/board-departure.ts, backlog 21.1).
              // On Go Mode's clock, the one board-departure ages it on
              // (75.29): a sped-up GPS simulation 3 min ahead of the wall
              // clock read every stop snapshot as stale.
              fetchedAtMs: goModeClockMs(),
              fetchStatus: FETCH_STATUS.FETCHED,
              stoptimesForPatterns: stopData?.stoptimesForPatterns
                // If this stop is the last stop on this pattern, don't include any stop times from that pattern.
                // (The schedule viewer doesn't show arrival times to a terminus stop.)
                .filter(({ pattern }) => !isLastStop(stopData?.gtfsId, pattern))
                // in some cases, the TriMet transit index will not return all routes
                // that serve a stop. Perhaps it doesn't return some routes if the
                // route only performs a drop-off at the stop... not quite sure. So a
                // check is needed to make sure we don't add data for routes not found
                // from the routes query.
                .filter(({ pattern }) => {
                  const routeId = pattern.route?.gtfsId
                  const route = stopData.routes.find((r) => r.id === routeId)
                  return routeIsValid(route, routeId)
                }),
              stopTimesLastUpdated: new Date().getTime()
            }
          }
        }
      )
    )
  }

/**
 * Fire a one-off GraphQL query and resolve with the raw parsed response
 * ({ data } or { errors }). Unlike the other helpers here it does NOT reduce
 * into the store — the caller consumes the data directly. Used by the onboard
 * "which trip am I on?" schedule resolver, which needs ad-hoc route/stop data.
 */
export const onboardGraphQLQuery = (query) =>
  function (dispatch) {
    return new Promise((resolve) => {
      dispatch(
        createGraphQLQueryAction(
          query,
          {},
          (payload) => () => resolve(payload),
          (err) => () => resolve({ errors: err }),
          { noThrottle: true }
        )
      )
    })
  }

/**
 * Look up static routes serving a given area stop by stop name
 */
export const findAreaStopAgencies = (params) =>
  function (dispatch, getState) {
    // If the stop is already in the store, don't fetch it again, unless we are forcing a refetch
    const { forceFetch, stopId, stopName } = params
    if (!forceFetch && getState().otp.transitIndex.areaStops[stopId]) {
      return
    }

    dispatch(fetchingAreaStopAgencies(params))

    return dispatch(
      createGraphQLQueryAction(
        `query AreaStopAgencies($stopName: String!) {
          stops(name: $stopName) {
            ${stopForStopTimeGraphQLQuery}
          }
        }`,
        {
          stopName
        },
        findAreaStopAgenciesResponse,
        findAreaStopAgenciesError,
        {
          noThrottle: true,
          rewritePayload: (payload) => {
            if (payload.errors) {
              return dispatch(findAreaStopAgenciesError(payload.errors))
            }
            const stopData = payload.data?.stops?.find(
              (s) => s.gtfsId === stopId
            )
            return {
              ...stopData,
              fetchStatus: FETCH_STATUS.FETCHED
            }
          }
        }
      )
    )
  }

// Whether the OTP server's VehiclePosition type carries the experimental
// carriage fields (GTFS-RT multi_carriage_details). Unknown until the first
// poll answers; a server without them (any OTP predating the multi-carriage
// support) makes the WHOLE vehiclePositions query fail validation, which
// left the go-mode "which bus?" prompt silently empty — so the fields are
// dropped from the query after the first refusal and never asked again.
let otpSupportsCarriageFields = null

// Test seam: the module remembers a server's refusal between polls, so each
// test case resets it to start from a clean slate.
export function resetVehiclePositionsCarriageSupport() {
  otpSupportsCarriageFields = null
}

const carriageFieldsSelection = `
              carriageCount
              carriages {
                id
                label
                occupancyStatus
                occupancyPercentage
                carriageSequence
              }`

export const getVehiclePositionsForRoute = (routeId) =>
  function (dispatch, getState) {
    const includeCarriages = otpSupportsCarriageFields !== false
    return dispatch(
      createGraphQLQueryAction(
        `{
          route(id: "${routeId}") {
           patterns {
            vehiclePositions {
              vehicleId
              label
              lat
              lon
              ${includeCarriages ? carriageFieldsSelection : ''}
              stopRelationship {
                 status
                stop {
                  name
                  gtfsId
                }
              }
              speed
              heading
              lastUpdated
              trip {
                gtfsId
                tripHeadsign
                directionId
                pattern {
                  id
                }
              }
            }
           }
         }
         }`,
        {},
        receivedVehiclePositions,
        receivedVehiclePositionsError,
        {
          noThrottle: true,
          rewritePayload: (payload) => {
            // A server without the carriage fields refuses the query above
            // with FieldUndefined on exactly those fields. Recognize that
            // refusal, remember it for every later poll, and re-run this poll
            // without the offending fields so the rider still gets their
            // vehicles (the interim empty dispatch below is carried by the
            // reducer's empty-poll guard).
            const carriageRefusal =
              includeCarriages &&
              Array.isArray(payload?.errors) &&
              payload.errors.some((error) => /carriage/i.test(error?.message))
            if (carriageRefusal) {
              otpSupportsCarriageFields = false
              dispatch(getVehiclePositionsForRoute(routeId))
              return { routeId, vehicles: [] }
            }
            // Null-guard every hop: a route with no realtime data can come back
            // with route/patterns/vehiclePositions null, and an unguarded
            // .reduce here used to throw — which (via createQueryAction's catch)
            // dispatched REALTIME_VEHICLE_POSITIONS_ERROR for the whole route,
            // so the onboard "which bus?" prompt got zero vehicles.
            const vehicles = (payload.data?.route?.patterns || [])
              .reduce((prev, cur) => {
                return prev.concat(
                  (cur?.vehiclePositions || []).map((position) => {
                    return {
                      // The train composition (GTFS-RT multi_carriage_details,
                      // one entry per carriage in the direction of travel) and
                      // the carriage count — the live train length.
                      carriageCount: position?.carriageCount ?? null,

                      carriages: position?.carriages || [],

                      // Fetched by the query above since it was written, and
                      // dropped right here until 2026-08-27 — so the only
                      // direction signal downstream was heading, which the
                      // matcher ignores below 3 m/s. That is how a rider
                      // standing still at a stop was bound to the INBOUND run
                      // of their route (transit-trust/vehicle-matching).
                      directionId: position?.trip?.directionId,

                      heading: position?.heading,

                      label: position?.label,

                      lat: position?.lat,

                      lon: position?.lon,

                      nextStopId: position?.stopRelationship?.stop?.gtfsId,

                      nextStopName: position?.stopRelationship?.stop?.name,

                      patternId: position?.trip?.pattern?.id,

                      routeId,

                      seconds: position?.lastUpdated,

                      speed: position?.speed || 0,

                      stopStatus: position?.stopRelationship?.status,

                      tripHeadsign: position?.trip?.tripHeadsign,

                      tripId: position?.trip?.gtfsId,
                      vehicleId: position?.vehicleId
                    }
                  })
                )
              }, [])
              .filter((vehicle) => !!vehicle)
            return { routeId, vehicles }
          }
        }
      )
    )
  }

// TODO: if we switch to alertsConnection, we can include the desired date in the query itself
const stopClosuresQuery = `
  query StopClosures {
    alerts(effect: NO_SERVICE) {
    activityPeriods {
      start
      end
    }
      entities {
        __typename
        ... on StopOnRoute {
          route {
            gtfsId
          }
          stop {
            gtfsId
          }
        }
      }
    }
  }
`

const stopClosuresError = createAction('STOP_CLOSURES_ERROR')
const stopClosuresResponse = createAction('STOP_CLOSURES_RESPONSE')

const activityPeriodsApplyForDate = (date, activityPeriods) => {
  return activityPeriods.some((ap) => {
    const start = ap.start ? new Date(ap.start) : undefined
    const end = ap.end ? new Date(ap.end) : undefined

    const afterStart = !start || date >= start
    const beforeEnd = !end || date < end

    return afterStart && beforeEnd
  })
}

export function getStopClosures(date) {
  return function (dispatch) {
    dispatch(
      createGraphQLQueryAction(
        stopClosuresQuery,
        {},
        stopClosuresResponse,
        stopClosuresError,
        {
          rewritePayload: (payload) => {
            const alerts = payload?.data?.alerts

            return alerts?.filter((alert) =>
              activityPeriodsApplyForDate(date, alert.activityPeriods)
            )
          }
        }
      )
    )
  }
}

const vehicleRentalStationsQuery = `
  query VehicleRentalStations {
    vehicleRentalStations {
      id
      name
      lat
      lon
      allowDropoff
      allowPickup
      rentalNetwork {
        networkId
      }
      availableVehicles {
        total
        byType {
          vehicleType {
            formFactor
          }
        }
      }
      availableSpaces {
        total
        byType {
          vehicleType {
            formFactor
          }
        }
      }
      realtime
    }
  }`

const vehicleRentalStationFilter = (formFactor) => (station) =>
  (station.availableVehicles &&
    station.availableVehicles.byType.some(
      (av) => av.vehicleType.formFactor === formFactor
    )) ||
  (station.availableSpaces &&
    station.availableSpaces.byType.some(
      (as) => as.vehicleType.formFactor === formFactor
    ))

const bikeRentalError = createAction('BIKE_RENTAL_ERROR')
const bikeRentalResponse = createAction('BIKE_RENTAL_RESPONSE')

export function findBikeRentalStations() {
  return function (dispatch) {
    dispatch(
      createGraphQLQueryAction(
        vehicleRentalStationsQuery,
        {},
        bikeRentalResponse,
        bikeRentalError,
        {
          rewritePayload: (payload) =>
            payload.data.vehicleRentalStations.filter(
              vehicleRentalStationFilter('BICYCLE')
            )
        }
      )
    )
  }
}

export const carRentalResponse = createAction('CAR_RENTAL_RESPONSE')
export const carRentalError = createAction('CAR_RENTAL_ERROR')

export function findCarRentalStations() {
  return function (dispatch) {
    dispatch(
      createGraphQLQueryAction(
        vehicleRentalStationsQuery,
        {},
        carRentalResponse,
        carRentalError,
        {
          rewritePayload: (payload) =>
            payload.data.vehicleRentalStations.filter(
              vehicleRentalStationFilter('CAR')
            )
        }
      )
    )
  }
}

const rentalVehiclesQuery = `
  query RentalVehicles {
    rentalVehicles {
      allowPickupNow
      id
      lat
      lon
      name
      operative
      rentalNetwork {
        networkId
      }
      vehicleType {
        formFactor
      }
    }
  }`

const vehicleRentalResponse = createAction('VEHICLE_RENTAL_RESPONSE')
const vehicleRentalError = createAction('VEHICLE_RENTAL_ERROR')

export function findRentalVehicles() {
  return function (dispatch) {
    dispatch(
      createGraphQLQueryAction(
        rentalVehiclesQuery,
        {},
        vehicleRentalResponse,
        vehicleRentalError,
        {}
      )
    )
  }
}

export const findRoute = (params) =>
  function (dispatch, getState) {
    const { routeId } = params
    if (!routeId) return

    return dispatch(
      createGraphQLQueryAction(
        `{
        route(id: "${routeId}") {
          id: gtfsId
          desc
          agency {
            id: gtfsId
            name
            url
            timezone
            lang
            phone
          }
          bikesAllowed
          color
          longName
          mode
          routeBikesAllowed: bikesAllowed
          shortName
          sortOrder
          textColor
          type
          url
      
          patterns {
            id
            headsign
            name
            patternGeometry {
              points
              length
            }
            stops {
              code
              id: gtfsId
              lat
              lon
              name
              locationType
              geometries {
                geoJson
              }
              routes {
                textColor
                color
              }
            }
          }
        }
      }
      `,
        {},
        findRouteResponse,
        findRouteError,
        {
          noThrottle: true,
          // TODO: avoid re-writing OTP2 route object to match OTP1 style
          rewritePayload: (payload) => {
            if (payload.errors) {
              return dispatch(findRouteError(payload.errors))
            }
            const { route } = payload?.data
            if (!route) return

            const newRoute = clone(route)
            const routePatterns = {}

            // Sort patterns by length to make algorithm below more efficient
            const patternsSortedByLength = newRoute.patterns.sort(
              (a, b) => a.stops.length - b.stops.length
            )

            // Remove all patterns that are subsets of larger patterns
            const filteredPatterns = patternsSortedByLength
              // Start with the largest for performance
              .reverse()
              .filter((pattern) => {
                // Compare to all other patterns TODO: make this beat O(n^2)
                return !patternsSortedByLength.find((p) => {
                  // Don't compare against ourself
                  if (p.id === pattern.id) return false

                  // If our pattern is longer, it's not a subset
                  if (p.stops.length <= pattern.stops.length) return false

                  return isValidSubsequence(
                    p.stops.map((s) => s.id),
                    pattern.stops.map((s) => s.id)
                  )
                })
              })

            // Fallback for if the filtering leaves us with a silly number of patterns
            // If this happens, it is not possible to know which pattern to keep
            ;(filteredPatterns.length > 1
              ? filteredPatterns
              : newRoute.patterns
            ).forEach((pattern) => {
              const patternStops = pattern.stops.map((stop) => {
                const color =
                  stop.routes?.length > 0 &&
                  `#${stop.routes[0]?.color || LIGHT_GRAY}`
                if (stop.routes) delete stop.routes
                return { ...stop, color }
              })
              routePatterns[pattern.id] = {
                ...pattern,
                desc: pattern.name,
                geometry: pattern?.patternGeometry || { length: 0, points: '' },
                stops: patternStops
              }
            })
            newRoute.origColor = newRoute.color
            newRoute.color = getRouteColorBasedOnSettings(
              getRouteOperator(
                {
                  agencyId: newRoute?.agency?.id,
                  id: newRoute?.id
                },
                getState().otp.config.transitOperators
              ),
              { color: newRoute?.color, mode: newRoute.mode }
            ).split('#')?.[1]

            newRoute.patterns = routePatterns
            // TODO: avoid explicit behavior shift like this
            newRoute.v2 = true
            newRoute.mode = checkForRouteModeOverride(
              newRoute,
              getState().otp.config?.routeModeOverrides
            )

            return newRoute
          }
        }
      )
    )
  }

const receivedStopsWithinBBoxResponse = createAction(
  'STOPS_WITHIN_BBOX_RESPONSE'
)
const receivedStopsWithinBBoxError = createAction('STOPS_WITHIN_BBOX_ERROR')

// TODO: implement bounding box functionality
export function findStopsWithinBBox() {
  return function (dispatch) {
    dispatch(
      createGraphQLQueryAction(
        `query Stops {
          stops {
            id
            code
            name
            lat
            lon
            geometries {
              geoJson
            }
          }
        }
        `,
        {},
        receivedStopsWithinBBoxResponse,
        receivedStopsWithinBBoxError,
        {
          appendBounds: true,
          noThrottle: true,
          rewritePayload: (payload) => payload.data,
          serviceId: 'stops'
        }
      )
    )
  }
}

export function findRoutes() {
  return function (dispatch, getState) {
    // Only calculate current service week if the setting for it is enabled
    const currentServiceWeek =
      getState().otp?.config?.routeViewer?.onlyShowCurrentServiceWeek === true
        ? getCurrentServiceWeek()
        : undefined

    dispatch(
      createGraphQLQueryAction(
        `query Routes(
          $currentServiceWeek: LocalDateRangeInput
         ) {
          routes (serviceDates: $currentServiceWeek) {
            id: gtfsId
            agency {
              id: gtfsId
              name
            }
            color
            longName
            mode
            shortName
            sortOrder
            type
          }
        }
      `,
        { currentServiceWeek },
        findRoutesResponse,
        findRoutesError,
        {
          noThrottle: true,
          // TODO: avoid re-writing OTP2 route object to match OTP1 style
          rewritePayload: (payload) => {
            if (payload.errors) {
              return dispatch(findRoutesError(payload.errors))
            }
            const { routes } = payload?.data
            if (!routes) return

            const { config } = getState().otp
            // To initialize the route viewer,
            // convert the routes array to a dictionary indexed by route ids.
            return routes.reduce((result, route) => {
              const {
                agency,
                color: origColor,
                id,
                longName,
                mode,
                shortName,
                sortOrder,
                type
              } = route
              // Set color overrides if present
              const color = getRouteColorBasedOnSettings(
                getRouteOperator(
                  {
                    agencyId: route?.agency?.id,
                    id: route?.id
                  },
                  config.transitOperators
                ),
                {
                  color: route?.color,
                  mode: route.mode
                }
              ).split('#')?.[1]

              result[id] = {
                agencyId: agency.id,
                agencyName: agency.name,
                color,
                id,
                longName,
                mode: checkForRouteModeOverride(
                  { id, mode },
                  config?.routeModeOverrides
                ),
                origColor,
                shortName,
                sortOrder,
                type,
                v2: true
              }
              return result
            }, {})
          }
        }
      )
    )
  }
}

export function findFeeds() {
  return function (dispatch, getState) {
    dispatch(
      createGraphQLQueryAction(
        `query FeedsQuery {
          feeds {
            feedId
            publisher {
              name
            }
          }
        }`,
        {},
        findFeedsResponse,
        findFeedsError,
        {
          noThrottle: true,
          rewritePayload: (payload) => {
            if (payload.errors) {
              return dispatch(findFeedsError(payload.errors))
            }
            return payload?.data?.feeds || []
          }
        }
      )
    )
  }
}

const timetableResponse = createAction('TIMETABLE_ROUTE_RESPONSE')
const timetableError = createAction('TIMETABLE_ROUTE_ERROR')

const timetableQuery = (dateString, routeGtfsId) => {
  return `
  {
    route(id: "${routeGtfsId}") {
      url
      shortName
      color
      mode
      longName
      desc
      patterns {
        directionId,
        name,
        tripsOnServiceDate(serviceDate: "${dateString}") {
          serviceDate
          trip {
            blockId,
            gtfsId,
            tripHeadsign,
            tripShortName
            notices {
              text
            }
          }
          stopCalls {
            stopLocation {
              ... on Stop {
                gtfsId
                name
              }
            }
            schedule {
              pickupType
              dropOffType
              time {
                ... on ArrivalDepartureTime {
                  arrival
                  departure
                  timePoint
                }
              }
            }
            notices {
              text
            }
          }
        }
      }
    }
  }
`
}

export function getTimetableData(params) {
  const { date, routeGtfsId } = params

  return function (dispatch) {
    dispatch(
      createGraphQLQueryAction(
        timetableQuery(date, routeGtfsId),
        {},
        timetableResponse,
        timetableError,
        {}
      )
    )
  }
}

export const findPatternsForRoute = (params) =>
  function (dispatch, getState) {
    const state = getState()
    const { routeId } = params
    const route = state?.otp?.transitIndex?.routes?.[routeId]
    if (!route.patterns) {
      // TODO: since grabbbing only patterns would basically be the same query and
      // most crucially re-writing as findRoute() already does, we just make that request
      //
      // A proper graphQL implementation will only grab what data is needed when it is needed
      return dispatch(findRoute(params))
    }
  }

const queryParamConfig = { modeButtons: DelimitedArrayParam }

/**
 * Convert a raw OTP2 GraphQL plan response into the filtered, legacy-shaped
 * itinerary array the rest of the app consumes. Extracted from routingQuery's
 * rewritePayload so background plans (e.g. the Go Mode onboard alight optimizer)
 * get the IDENTICAL strict-mode/valid-combo filtering and leg conversion
 * (convertGraphQLResponseToLegacy) as a normal rider search — otherwise the
 * onward legs land in raw GraphQL shape and the map/tracking code breaks.
 */
export function convertPlanResponseItineraries(
  response,
  { combo, config, query, strictModes, validModeCombinations }
) {
  // No plan (OTP answered `plan: null` with an error, backlog 52.1) is no
  // itineraries, never undefined: callers map over this.
  const itineraries = response?.data?.plan?.itineraries || []

  // Convert user-selected transit modes from mode selector into modes recognized by OTP.
  const activeModeStrings = combo.modes.map((am) => SIMPLIFICATIONS[am.mode])

  let filteredItineraries = itineraries
  // If "strictItineraryFiltering" is enabled, only return itineraries that contain at least one explicitly requested mode...
  if (strictModes) {
    filteredItineraries = itineraries?.filter((itin) =>
      itin.legs.some((leg) =>
        activeModeStrings.includes(SIMPLIFICATIONS[leg.mode])
      )
    )
    // If "acceptableValidModeCombos" is provided, filter out itineraries that do not match our list of valid mode combinations
    // (e.g. "WALK" + "DRIVE")
    // TODO: Remove this once we switch to planConnection API
    if (validModeCombinations?.length > 0) {
      filteredItineraries = (filteredItineraries || []).filter((itin) => {
        const modeCombo = Array.from(
          new Set(itin.legs.map((leg) => SIMPLIFICATIONS[leg.mode]))
        )
        return validModeCombinations.find(
          (vc) =>
            modeCombo.length === vc.length &&
            vc.every((m) => modeCombo.includes(m))
        )
      })
    }
    // ... Otherwise return all itineraries.
  }

  // Filter itineraries to collapse short names and hide unnecessary errors.
  return preferRoutesInPlace(
    (filteredItineraries || []).map((itin) => ({
      ...itin,
      legs: itin.legs
        ?.map((leg) => {
          const routeOperator = getRouteOperator(
            {
              agencyId: leg?.agency?.id,
              id: leg?.route?.id
            },
            config.transitOperators
          )
          const routeProperties = {
            color: leg?.route?.color,
            mode: leg.mode
          }

          return {
            ...leg,
            origColor: leg?.route?.color,
            route: {
              ...leg.route,
              color: getRouteColorBasedOnSettings(
                routeOperator,
                routeProperties
              ).split('#')?.[1],
              textColor: getRouteTextColorBasedOnSettings(
                routeOperator,
                routeProperties
              ).split('#')?.[1]
            }
          }
        })
        ?.map((leg) => ({
          ...convertGraphQLResponseToLegacy(leg),
          route: leg.transitLeg ? leg.route : undefined
        })),
      otp2QueryParams: query.variables
    })),
    combo?.preferred?.routes
  )
}

/**
 * Make an aggregated mode-button set valid for ONE plan() call. The batch UI
 * fans a set like [TRANSIT, BICYCLE, BICYCLE_RENT] out into separate queries,
 * but a single background plan (onboard alight optimizer, reroute snapshot)
 * sends it as-is and OTP rejects "Multiple non-walk modes provided
 * [BICYCLE, BICYCLE_RENT]". Keep the rider's personal mode and drop the
 * qualified (RENT/HAIL/...) duplicate of the same street mode.
 */
function sanitizeSinglePlanModes(modes) {
  if (!Array.isArray(modes)) return modes
  const bare = new Set(
    modes.filter((m) => m && !m.qualifier).map((m) => m.mode)
  )
  return modes.filter((m) => !(m && m.qualifier && bare.has(m.mode)))
}

/**
 * Attach OTP's `searchWindow` to already-generated plan variables.
 *
 * The client has never sent one, so OTP auto-sized it — 3000 s on the rider's
 * measured 07:23 commute, about five Orange Line departures, with everything
 * else discarded as `outside-search-window`. Two hours roughly doubles the
 * itineraries a search can offer (6 -> 12 on that query, measured against the
 * live server 2026-09-02); Go Mode's background plans get half that, because
 * "how do I finish this trip now" has no use for a departure two hours out and
 * every extra departure is response bytes over a cell link on a moving bus.
 *
 * `background` picks the Go Mode window. Both are overridable from config
 * (`itinerary.searchWindowSeconds` / `itinerary.goModeSearchWindowSeconds`) and
 * clamped, so a bad config value can never reach the routing engine.
 */
function withSearchWindow(variables, config, background = false) {
  const itinerary = config?.itinerary
  const configured = background
    ? itinerary?.goModeSearchWindowSeconds
    : itinerary?.searchWindowSeconds
  const seconds = clampSearchWindow(
    configured,
    background ? GO_MODE_SEARCH_WINDOW_SECONDS : DEFAULT_SEARCH_WINDOW_SECONDS
  )
  return {
    ...variables,
    // planConnection's searchWindow is a Duration scalar (lenient ISO-8601);
    // raw seconds must be spelled "7200s", not the bare number plan() took.
    searchWindow: `${seconds}s`
  }
}

/**
 * The mode/preference parts of a plan query that don't depend on from/to/time.
 * Lets a background plan reuse the rider's active mode settings, numItineraries,
 * and the configured planQuery/strict-mode flags without going through
 * setQueryParam (which mutates the shared currentQuery and the URL).
 */
export function getBasePlanParts(state) {
  const { config, currentQuery, modeSettingDefinitions } = state.otp
  const { planQuery } = config.api
  const strictModes = !!config?.itinerary?.strictItineraryFiltering
  const validModeCombinations = config?.itinerary?.validModeCombinations
  const urlSearchParams = new URLSearchParams(getUrlParams())

  // The rider's effective modes, derived exactly as routingQuery does
  // (currentQuery.modes when set, else the enabled mode buttons). Returned as a
  // single explicit mode list so a candidate plan honors the rider's choice
  // (e.g. bike+transit) without fanning out into 2^k combinations.
  const activeModeKeys =
    decodeQueryParams(queryParamConfig, {
      modeButtons: urlSearchParams.get('modeButtons')
    }).modeButtons ||
    config?.modes?.initialState?.enabledModeButtons ||
    {}
  const activeModeButtons =
    config.modes?.modeButtons?.filter((mb) =>
      activeModeKeys.includes(mb.key)
    ) || []
  const activeModes = aggregateModes(activeModeButtons)

  const modeSettingValues = generateModeSettingValues(
    urlSearchParams,
    modeSettingDefinitions,
    config?.modes?.initialState?.modeSettingValues
  )
  const modeSettings = modeSettingDefinitions?.map(
    populateSettingWithValue(modeSettingValues)
  )
  return {
    modes: sanitizeSinglePlanModes(currentQuery.modes || activeModes),
    modeSettings,
    // A constraint the rider set outlives the search it was set in, the same
    // way the route lock does: a background re-plan that quietly dropped "no
    // transfers" would answer a question nobody asked.
    noTransfers: currentQuery.noTransfers,
    numItineraries: getDefaultNumItineraries(config),
    planQuery,
    strictModes,
    validModeCombinations,
    viaStop: currentQuery.viaStop
  }
}

/**
 * Run a single onward plan for the Go Mode onboard alight optimizer as an
 * ISOLATED background request: build the OTP2 query directly from `combo` and
 * fetch it, WITHOUT touching the shared currentQuery, the URL, the active
 * search, or state.otp.searches (i.e. none of routingQuery's side effects).
 * Resolves to { itineraries, error } with itineraries already converted to the
 * legacy shape via convertPlanResponseItineraries. Never rejects.
 * `replayPlanKey` says which recorded series a replay answers it from (75.31,
 * see resolveReplayQuery); a live ride ignores it.
 *
 * @param {any} combo
 * @param {import('../util/go-mode/replay/replay-engine').ReplayPlanKey | null} [replayPlanKey]
 */
export function fetchOnboardCandidatePlan(combo, replayPlanKey = null) {
  return async function (dispatch, getState) {
    const { config } = getState().otp
    const { planQuery } = config.api
    const strictModes = !!config?.itinerary?.strictItineraryFiltering
    const validModeCombinations = config?.itinerary?.validModeCombinations

    const query = generateOtp2Query(
      // Go Mode's onboard plan: honors the rider's transit-mode toggles the
      // same way routingQuery does, so a reroute cannot put them back on a bus
      // they switched off.
      {
        ...combo,
        modes: toPlanModesInputWithTransitFilter(
          combo.modes,
          combo.modeSettings
        )
      },
      config.homeTimezone
    )
    const variables = {
      ...withSearchWindow(
        applyRoutingPreferences(query.variables, combo.routingPreferences),
        config,
        true
      ),
      // See the fan-out above: query-gen 16.1.2 drops numItineraries.
      numItineraries: combo.numItineraries,
      // Background: no stop cap of our own, the server's default applies.
      ...stopCapVariables(
        combo.maxStopCount,
        config?.itinerary?.maxStopCount,
        true
      ),
      ...planConstraintVariables(combo)
    }

    const payload = await new Promise((resolve) => {
      dispatch(
        createGraphQLQueryAction(
          planQuery || extendPlanQueryWithLevers(query.query),
          variables,
          (p) => () => resolve(p),
          (err) => () => resolve({ errors: err }),
          // noThrottle: all candidates hit the same /gtfs/v1 URL and would
          // otherwise be deduped by the request throttle.
          //
          // timeoutMs: five of these go out at once and the caller waits on all
          // of them. Before 2026-09-02 a candidate that never came back never
          // resolved this promise either, and the whole optimize hung with it —
          // 9m11s of empty panel on 2026-08-31. Now the slow one fails and the
          // rest are still ranked.
          //
          // replayPlanKey: what this plan is (a quiet access re-plan, an
          // onboard alight candidate), so a replay can answer it with the
          // ride's own answer to the same question (75.31). Ignored live.
          {
            noThrottle: true,
            replayPlanKey,
            timeoutMs: config.api?.goModeTimeoutMs ?? GO_MODE_FETCH_TIMEOUT_MS
          }
        )
      )
    })

    normalizePlanConnectionResponse(payload)
    const itineraries =
      (payload?.data?.plan
        ? convertPlanResponseItineraries(payload, {
            combo,
            config,
            query,
            strictModes,
            validModeCombinations
          })
        : []) || []

    // The RAW payload comes back too, for trip recording. Without it the five
    // candidate plans an onboard optimize issues are unrecoverable: this
    // function resolves them through a local promise and never dispatches
    // ROUTING_RESPONSE, so build-fixture.js never saw them and the 8/9 fixture
    // cannot replay the optimizer that produced the bug it was recorded for.
    // See ONBOARD_CANDIDATE_SNAPSHOT in actions/go-mode.ts.
    return {
      error: !!payload?.errors,
      itineraries,
      query: planQuery || extendPlanQueryWithLevers(query.query),
      response: payload,
      variables
    }
  }
}

/**
 * Fire an ISOLATED reroute plan (current position → destination) and return the
 * RAW request + response, without touching currentQuery / the URL / the active
 * search (same isolation as fetchOnboardCandidatePlan). Used by Go Mode trip
 * recording to periodically capture "the alternatives to finish the trip" as a
 * self-contained request/response pair: the raw `response` is exactly what the
 * reroute path's responseAction consumes on replay, and the `query`+`variables`
 * are what a future primed-OTP re-issues to reproduce it. Never rejects.
 */
export function fetchRerouteSnapshotPlan(combo) {
  return async function (dispatch, getState) {
    const { config } = getState().otp
    const { planQuery } = config.api
    const generated = generateOtp2Query(
      {
        ...combo,
        modes: toPlanModesInputWithTransitFilter(
          combo.modes,
          combo.modeSettings
        )
      },
      config.homeTimezone
    )
    const variables = {
      ...withSearchWindow(
        applyRoutingPreferences(generated.variables, combo.routingPreferences),
        config,
        true
      ),
      // See the fan-out above: query-gen 16.1.2 drops numItineraries.
      numItineraries: combo.numItineraries,
      // Background: no stop cap of our own, the server's default applies.
      ...stopCapVariables(
        combo.maxStopCount,
        config?.itinerary?.maxStopCount,
        true
      )
    }
    const query = planQuery || extendPlanQueryWithLevers(generated.query)
    const response = await new Promise((resolve) => {
      dispatch(
        createGraphQLQueryAction(
          query,
          variables,
          (p) => () => resolve(p),
          (err) => () => resolve({ errors: err }),
          {
            noThrottle: true,
            timeoutMs: config.api?.goModeTimeoutMs ?? GO_MODE_FETCH_TIMEOUT_MS
          }
        )
      )
    })
    normalizePlanConnectionResponse(response)
    return { query, response, variables }
  }
}

/** A short, bounded description of why a diagnostic never got an answer. */
function describeDiagnosticFailure(errors) {
  if (!errors) return 'no plan in response'
  if (errors instanceof Error) return errors.message.slice(0, 300)
  try {
    return JSON.stringify(errors).slice(0, 300)
  } catch {
    return String(errors).slice(0, 300)
  }
}

/**
 * Ask OTP why a transit-bearing plan came back with no transit — once, in the
 * background, for the debug stream only (backlog 22.2).
 *
 * ISOLATED in the sense `fetchRerouteSnapshotPlan` is: it builds its own
 * request and resolves through a local promise, so it never touches
 * `currentQuery`, the URL, `activeSearchId`, `state.otp.searches` or the
 * rider's result list. Nothing it learns changes what is on screen. The only
 * thing it emits is the ROUTING_DIAGNOSTIC record below.
 *
 * The record, as the ride-watch daemon reads it out of the day file
 * (`kind: "action"`, `type: "ROUTING_DIAGNOSTIC"`, `payload:`):
 *
 *   searchId     the search that came back without transit
 *   reason       always "zero-transit-no-routing-error" for now — the trigger
 *   request      { index, modes, variables } — the fan-out slot that was
 *                silent, its mode list, and the EXACT variables re-sent
 *                (the rider's own, plus debugItineraryFilter: true)
 *   original     { itineraries, transitItineraries, routingErrors } — what
 *                that same call answered the rider with. routingErrors are
 *                OTP's RAW codes, before the NO_TRANSIT_CONNECTION strip.
 *   diagnostic   ok:false -> { error, ms, ok } and nothing else; otherwise
 *                { itineraries, ms, noticeCounts, ok, rows, rowsOmitted,
 *                  routingErrors, transitItineraries }
 *                  noticeCounts  tag -> count over every itinerary returned,
 *                                complete even when rows are capped
 *                  rows          up to DIAGNOSTIC_MAX_ROWS (12), transit
 *                                first: { cost, minutes, notices, routes,
 *                                transit }
 *                  rowsOmitted   how many itineraries have no row
 *
 * How to read it: `noticeCounts["transit-vs-street-filter"] > 0` means OTP
 * BUILT transit chains and the cost filter deleted them — the row's mechanism
 * (a), and the one place `removeTransitWithHigherCostThanBestOnStreetOnly`
 * would be implicated. `transitItineraries: 0` with the debug flag on means
 * RAPTOR built nothing for the filters to delete, which is a routing-side
 * question, not a filter one.
 */
export function runMissingTransitDiagnostic({ original, plan, searchId }) {
  return async function (dispatch, getState) {
    // The exact document the rider's own plan was sent with — `plan.query` is
    // generateOtp2Query's { query, variables } pair, and what goes over the
    // wire is the levers-extended string (or config.api.planQuery when a
    // deployment overrides it). Deriving the diagnostic from anything else
    // would be deriving it from a query nobody sent.
    const { config } = getState().otp
    const riderQuery =
      config.api?.planQuery ||
      (typeof plan.query?.query === 'string'
        ? extendPlanQueryWithLevers(plan.query.query)
        : '')
    const query = buildDiagnosticPlanQuery(riderQuery)
    if (!query) {
      // Better to record nothing than to send a re-plan that cannot carry the
      // debug flag: it would answer the same silence a second time.
      console.warn(
        '[plan] transit diagnostic skipped: unrecognised plan query shape'
      )
      return
    }
    // planConnection's debug flag is an ItineraryFilterDebugProfile enum,
    // not plan()'s Boolean: LIST_ALL makes the filter chain TAG itineraries
    // with systemNotices instead of deleting them.
    const variables = {
      ...plan.variables,
      debugItineraryFilter: 'LIST_ALL'
    }
    const startedAt = Date.now()
    const payload = await new Promise((resolve) => {
      dispatch(
        createGraphQLQueryAction(
          query,
          variables,
          (p) => () => resolve(p),
          (err) => () => resolve({ errors: err }),
          { batchId: searchId, noThrottle: true }
        )
      )
    })
    const ms = Date.now() - startedAt
    normalizePlanConnectionResponse(payload)
    const answered = !payload?.errors && !!payload?.data?.plan
    dispatch(
      routingDiagnostic({
        diagnostic: answered
          ? { ...summariseDiagnosticPlan(payload), ms, ok: true }
          : {
              error: describeDiagnosticFailure(payload?.errors),
              ms,
              ok: false
            },
        original,
        reason: 'zero-transit-no-routing-error',
        request: { index: plan.index, modes: plan.combo?.modes, variables },
        searchId
      })
    )
  }
}

/**
 * The "stay on this bus" bias a search carries while the rider is aboard: the
 * ridden route preferred, everything else 900 s worse. Undefined when there is
 * no riding fact — and when the rider has stepped off at the leg's alight stop
 * and the bus has moved on (`riderLeftRiddenLeg`, 70.3): at a transfer stop
 * the fact still names the bus just left until the next leg begins, and
 * biasing toward it ranks the bus they got off first.
 */
export function ridingRoutePreferred(state, nowMs) {
  const routeId = state?.otp?.goMode?.riding?.routeId
  if (!routeId || riderLeftRiddenLeg(state, nowMs)) return undefined
  return { otherThanPreferredRoutesPenalty: 900, routes: routeId }
}

export function routingQuery(searchId = null, updateSearchInReducer) {
  // eslint-disable-next-line complexity
  return function (dispatch, getState) {
    const state = getState()
    const { config, currentQuery, modeSettingDefinitions } = state.otp
    const { homeTimezone } = config
    const { getCustomQueryParams, planQuery } = config.api
    const persistenceMode = getPersistenceMode(config.persistence)
    const activeItinerary =
      getActiveItinerary(state) ||
      (config.itinerary?.showFirstResultByDefault ? 0 : null)

    const isNewSearch = !searchId
    if (isNewSearch) searchId = randId()
    // Don't permit a routing query if the query is invalid
    if (!queryIsValid(state)) {
      console.debug('Query is invalid. Aborting routing query', currentQuery)
      return RoutingQueryCallResult.INVALID_QUERY
    }

    const { date, departArrive, modes, numItineraries, routingType, time } =
      currentQuery
    const { omitCanceledTrips = true } = config.itinerary || {}
    const arriveBy = departArrive === 'ARRIVE'

    // Retrieve active mode keys from URL parameters or configuration defaults
    const urlSearchParams = new URLSearchParams(getUrlParams())
    const activeModeKeys =
      decodeQueryParams(queryParamConfig, {
        modeButtons: urlSearchParams.get('modeButtons')
      }).modeButtons ||
      config?.modes?.initialState?.enabledModeButtons ||
      {}

    const strictModes = !!config?.itinerary?.strictItineraryFiltering
    const validModeCombinations = config?.itinerary?.validModeCombinations

    // Filter mode definitions based on active mode keys
    const activeModeButtons =
      config.modes?.modeButtons?.filter((mb) =>
        activeModeKeys.includes(mb.key)
      ) || []
    const activeModes = aggregateModes(activeModeButtons)

    // Get mode setting values from the url, or initial state config, or default value in definition
    const modeSettingValues = generateModeSettingValues(
      urlSearchParams,
      modeSettingDefinitions,
      config?.modes?.initialState?.modeSettingValues
    )
    // TODO: walkReluctance is in here, but not when set via setQueryParam
    const modeSettings = modeSettingDefinitions?.map(
      populateSettingWithValue(modeSettingValues)
    )
    // Get the raw query param strings to save for the rider's search history
    const rawModeButtonQP = urlSearchParams.get('modeButtons')
    const queryParamData = {
      modeButtons: rawModeButtonQP,
      ...modeSettingValues
    }

    const excludedRoutes =
      config.routeModeOverrides &&
      getBannedRoutesFromSubmodes(modeSettings, config.routeModeOverrides)

    const baseQuery = {
      arriveBy,
      bannedRoutes: toBannedRoutesArray(
        currentQuery.banned?.routes ?? excludedRoutes
      ),
      date,
      from: currentQuery.from,
      modeSettings,
      omitCanceled: omitCanceledTrips,
      // This is currently not supported by OTP.
      requiredRoutes: undefined,
      time,
      to: currentQuery.to,
      // TODO: Does this break everything?
      ...currentQuery,
      // Computed after the spread: the route lock's banned.routes (or the
      // submode overrides above) as the planConnection bannedRoutes array —
      // query-gen turns it into a transitFilter exclude.
      bannedRoutes: toBannedRoutesArray(
        currentQuery.banned?.routes ?? excludedRoutes
      ),
      // Likewise after the spread: currentQuery carries `modes` as an explicit
      // key once anything has ever set it, and setQueryParam merges rather than
      // deletes — so clearing it back to undefined (releasing a route lock)
      // would otherwise spread undefined over the enabled-mode-button default
      // and leave generateCombinations with no modes to combine.
      modes: modes || activeModes,
      numItineraries: numItineraries || getDefaultNumItineraries(config),
      // While the rider is aboard a bus (sticky Go Mode riding state), bias
      // every search toward their current route so "stay on this bus" ranks
      // first. Read from goMode (not stored on currentQuery) so the bias
      // evaporates the moment the riding fact clears — no URL/query residue.
      preferred:
        currentQuery.preferred ?? ridingRoutePreferred(state, goModeClockMs())
    }

    const injectedQueryVariables =
      typeof getCustomQueryParams === 'function'
        ? getCustomQueryParams(state)
        : {}
    // Generate combinations if the modes for query are not specified in the query
    // FIXME: BICYCLE_RENT does not appear in this list unless TRANSIT is also enabled.
    // This is likely due to the fact that BICYCLE_RENT is treated as a transit submode.
    let combinations = modes ? [baseQuery] : generateModeSubsets(baseQuery)

    // Pre-planConnection API hack: FLEX should always be bundled together.
    // The real solution is to change how we generate mode selections, but for now
    // this removes superfluous flex requests.
    combinations = combinations.filter((c) => {
      const flexCount = countFlexModes(c.modes)
      // We need either all 3 flex modes or none! Anything in-between is invalid
      return flexCount === 0 || flexCount === 3
    })

    // Rider ask #48: hide walk + transit results. Every one of them comes from
    // the single transit-with-no-personal-access-mode call, so this drops that
    // call outright instead of filtering its results after the fact.
    combinations = filterWalkAccessCombinations(
      combinations,
      currentQuery.hideWalkTransitOptions
    )

    if (combinations.length === 0) {
      return RoutingQueryCallResult.INVALID_MODE_SELECTION
    }

    // The rider's stops (backlog 43.1), as `via` visits in every transit plan
    // (planConstraintVariables). Measured 2026-10-08 against production OTP: a
    // street-only plan with a via comes back EMPTY with no routing error, so
    // that one combination is planned as a chain of direct segments instead
    // (dispatchSegmentChain) — otherwise the bike-only card silently vanishes.
    const stops = queryStops(currentQuery)
    // The rider's minimum stay at each stop, in minutes (backlog 58.3).
    const stays = queryStopStays(currentQuery)

    // Backlog 38.3: bike + transit is asked twice on a rider's own search —
    // first at FIRST_PASS_STOP_CAP (~2 s), shown at once, then at their full
    // cap with the new trips merged in (runFullBikeTransitPass below). Not in
    // Go Mode, not field trip's batches; `isActive` is read again once the
    // quick pass has settled.
    const goModeAtStart = state.otp.goMode
    const progressiveGate = {
      firstPassCap: FIRST_PASS_STOP_CAP,
      goModeActive:
        !!goModeAtStart?.isActive ||
        (searchId != null && goModeAtStart?.reRoute?.searchId === searchId),
      routingType,
      updateSearchInReducer
    }

    // Build every request BEFORE dispatching any of them. Two reasons: the
    // duplicate-search latch (backlog 17.8) needs the actual variables to know
    // whether this is the same question already in flight, and it has to refuse
    // before ROUTING_REQUEST creates a search in the reducer.
    const plans = combinations.map((combo, index) => {
      // The fan-out reasons over the legacy TransportMode[] subsets; the
      // planConnection query takes a PlanModesInput, so convert at the wire.
      const query = generateOtp2Query(
        // A deselected transit-mode toggle (Bus, Tram...) rides on the plan as a
        // modes.transit.transit preference list of the modes still enabled —
        // core-utils' generateCombinations used to inject it; the fork's subset
        // fan-out (below) had lost it, so OTP kept answering with every mode.
        {
          ...combo,
          modes: toPlanModesInputWithTransitFilter(
            combo.modes,
            combo.modeSettings
          )
        },
        homeTimezone
      )
      // A combination whose plan runs OTP's transit search is the expensive
      // one: the stop cap (backlog 14.1) only caps an access/egress stop
      // search, and a bike-only or walk-only plan has none. Sending the cap
      // only where it means something is what leaves the common
      // transit+bicycle search (two transit combinations plus a street-only
      // one) waiting on nothing under a bound of 2.
      const capBearing = combinationHasTransit(combo)
      const fullCap = capBearing
        ? effectiveStopCap(combo.maxStopCount, config?.itinerary?.maxStopCount)
        : null
      const quickPass =
        capBearing &&
        pendingComboKind(combo) === 'BICYCLE_TRANSIT' &&
        isProgressiveBikeTransitSearch({
          ...progressiveGate,
          effectiveCap: fullCap
        })
      // Apply routing-preference levers (profiles / NL overrides / live re-route)
      // after generateOtp2Query: that helper re-derives the 5 named levers from
      // modeSettingValues and would otherwise shadow values set via the query.
      // Undeclared variables are ignored by OTP, so new levers stay inert until
      // the planQuery declares them.
      // The rider's hard constraints (no transfers, must pass through a stop)
      // ride on the query as bookkeeping keys and become real plan() arguments
      // here — applyRoutingPreferences has just stripped the bookkeeping names.
      // The rider's stop cap (backlog 14.1) rides on the query as
      // `maxStopCount`, the name OTP takes, so it needs no stripping — but
      // generateOtp2Query does not carry it, so it is attached here.
      const variables = {
        ...withSearchWindow(
          applyRoutingPreferences(query.variables, combo.routingPreferences),
          config
        ),
        // core-utils 16.1.2's generateOtp2Query drops numItineraries from the
        // variables it builds (the planConnection query wires first:
        // $numItineraries but never populates it) — carry it ourselves, the
        // fan-out sizes it per pass (segment chains ask for exactly 1).
        numItineraries: combo.numItineraries,
        ...(capBearing
          ? quickPass
            ? { maxStopCount: FIRST_PASS_STOP_CAP }
            : stopCapVariables(
                combo.maxStopCount,
                config?.itinerary?.maxStopCount,
                false,
                !!config?.itinerary?.enableMaxStopCount
              )
          : null),
        ...planConstraintVariables(combo)
      }
      return {
        capBearing,
        combo,
        fullCap,
        index,
        modes: combo.modes,
        query,
        quickPass,
        streetChain: stops.length > 0 && !capBearing,
        variables
      }
    })

    // Backlog 22.2: OTP's routing errors per fan-out slot, as OTP sent them.
    // `rewritePayload` below deletes NO_TRANSIT_CONNECTION out of the stored
    // response, and the diagnostic's whole trigger is "no transit AND no
    // routing error" — after that strip, OTP saying "I found nothing" and OTP
    // saying nothing at all are the same empty array.
    const rawRoutingErrors = []

    // The second of the ride's 0.4-0.9 s pairs is the same question asked
    // twice: the Plan tap runs this action, and the location change the same
    // tap makes (syncCurrentLocationOrigin) kicks formChanged's debounced
    // auto-replan. That holds on desktop (ONE_LOCATION_CHANGED); on the phone
    // (BOTH_LOCATIONS_CHANGED) a from-only change does not auto-plan, and
    // formChanged leaves a search planned for the same from/to alone (45.1).
    // Field trip's multi-request path is exempt — it appends to
    // one search on purpose.
    const releaseSearchLatch = updateSearchInReducer
      ? noop
      : beginForegroundSearch(
          planRequestSignature(plans.map((p) => p.variables))
        )
    if (!releaseSearchLatch) {
      console.info(
        '[plan] refusing a duplicate foreground search; one identical to it is still in flight'
      )
      return RoutingQueryCallResult.DUPLICATE_SEARCH_IN_FLIGHT
    }

    dispatch(
      routingRequest({
        activeItinerary,
        pending: combinations.length,
        // Backlog 38.3: which combination each fan-out index is, so the
        // results list can say what is still out ("Bike + transit still
        // searching…") instead of a bare spinner under the list.
        pendingCombos: combinations.map(pendingComboKind),
        routingType,
        searchId,
        updateSearchInReducer
      })
    )

    dispatch(addToRecentSearches(searchId, baseQuery.modes))

    /**
     * A combination through the rider's stops planned as a chain (43.1): one
     * plan per segment with the combination's own modes and no `via`, in
     * order (backwards for arrive-by), each departing when the previous one
     * arrives, stitched into one itinerary. Settles the fan-out slot exactly
     * as a plan response would.
     *
     * Street-only (`transit` false): OTP answers a street-only plan with a
     * via with nothing, so that combination always comes here; legs are
     * shifted end to end and a missing segment leaves the slot empty.
     *
     * Transit (`transit` true, backlog 52.1): the fallback when OTP refused
     * the via plan outright (`failure`, a PLAN_UNAVAILABLE error). Each
     * segment keeps its scheduled times — the gap between them is the rider
     * waiting at the stop — and when a segment cannot be planned either, the
     * slot gets OTP's original refusal, never an empty "no trips".
     */
    const dispatchSegmentChain = async ({
      combo,
      failure = null,
      index,
      transit = false
    }) => {
      const points = [combo.from, ...stops, combo.to]
      const arriveBy = !!combo.arriveBy
      const order = points.slice(1).map((_, k) => k)
      if (arriveBy) order.reverse()
      const pieces = []
      let when = { date: combo.date, time: combo.time }
      for (const k of order) {
        const { itineraries } = await dispatch(
          fetchOnboardCandidatePlan({
            ...combo,
            ...when,
            from: points[k],
            intermediatePlaces: [],
            numItineraries: 1,
            to: points[k + 1]
          })
        )
        const piece = itineraries?.[0]
        if (!piece) break
        pieces[k] = piece
        // The next segment leaves once the stay at this one's stop is over
        // (58.3): forward, segment k ends at stop k; backward, segment k
        // starts from stop k-1, so the segment before must arrive that much
        // earlier.
        const nextMs = arriveBy
          ? epochMs(piece.startTime) - (k > 0 ? stays[k - 1] || 0 : 0) * 60000
          : epochMs(piece.endTime) + (stays[k] || 0) * 60000
        if (!Number.isFinite(nextMs)) break
        const zoned = utcToZonedTime(nextMs, config.homeTimezone)
        when = {
          date: format(zoned, coreUtils.time.OTP_API_DATE_FORMAT),
          time: format(zoned, coreUtils.time.OTP_API_TIME_FORMAT)
        }
      }
      const stitched =
        pieces.filter(Boolean).length === points.length - 1
          ? stitchSegments(pieces, { keepTimes: transit, stays })
          : null
      if (transit && !stitched) {
        return dispatch(
          routingError({
            error: failure || planUnavailableError(null),
            index,
            searchId
          })
        )
      }
      rawRoutingErrors[index] = []
      return dispatch(
        routingResponse({
          index,
          response: {
            plan: {
              itineraries: stitched
                ? [markStopLegs(stitched, stops, stays)]
                : [],
              routingErrors: []
            },
            requestId: searchId,
            transitRequested: transit
          },
          searchId
        })
      )
    }

    // Backlog 38.3: a failed quick bike + transit pass, held back while the
    // full pass may still answer for it (see the error callback below).
    let heldQuickPassError = null
    // Backlog 52.1: a transit combination OTP refused through the rider's
    // stops was planned as a per-segment chain instead. The quick bike +
    // transit pass doing so means the full pass would only be refused again;
    // any of them doing so means 14.2's widen would be too.
    let quickPassFellBack = false
    let transitChainUsed = false
    // Responses that are not one of the fan-out's combinations (the full pass,
    // 14.2's widen) go after them, one index each.
    let nextExtraIndex = plans.length

    const dispatchOnePlan = ({
      capBearing,
      combo,
      fullPass,
      index,
      lowBikePass,
      query,
      quickPass,
      timeoutMs,
      variables
    }) =>
      dispatch(
        createGraphQLQueryAction(
          planQuery ||
            extendPlanQueryWithLevers(query.query, {
              enableMaxStopCount: !!config?.itinerary?.enableMaxStopCount
            }),
          {
            ...variables,
            ...injectedQueryVariables
          },
          (response) => {
            const dispatchedRoutingResponse = routingResponse(response)
            // If tracking is enabled, store locations and search after successful
            // search is completed. Anything fired while Go Mode is live is trip
            // machinery (reroutes, and the form auto-replan they trigger), not
            // the user planning a trip — one 7/12 trip re-saved the destination
            // 36 times, "Current location" 24 times, a mid-trip station 8 times.
            const goModeState = getState().otp.goMode
            const isGoModeInternal =
              goModeState?.isActive ||
              (searchId != null && goModeState?.reRoute?.searchId === searchId)
            // Planned trips (cycle 30): every rider planning — a fresh search
            // or a reprise of a saved trip — is recorded in the phone's
            // planned-trip history (own retention, independent of the recents
            // toggle), and its query snapshot is kept for the panel's "Save
            // this trip" button. Trip machinery (Go Mode reroutes) is not a
            // planning. The snapshot comes from formatRecentSearch's shape so
            // saving and history entries agree with recentSearches.
            if (
              !isGoModeInternal &&
              claimSearchForPlannedTripHistory(searchId)
            ) {
              const plannedSnapshot = formatRecentSearch(
                state,
                queryParamData,
                baseQuery.modes
              )
              storeLastPlannedSearch(plannedSnapshot.query)
              recordPlannedTripInHistory(plannedSnapshot.query)
            }
            if (
              !isGoModeInternal &&
              persistenceMode.isLocalStorage &&
              state.user?.localUser?.storeTripHistory &&
              claimSearchForRecents(searchId)
            ) {
              const { from, to } = currentQuery
              if (shouldRememberPlace(from)) {
                dispatch(
                  rememberPlace({
                    location: formatRecentPlace(from),
                    type: 'recent'
                  })
                )
              }
              if (shouldRememberPlace(to)) {
                dispatch(
                  rememberPlace({
                    location: formatRecentPlace(to),
                    type: 'recent'
                  })
                )
              }
              dispatch(
                rememberSearch(
                  formatRecentSearch(state, queryParamData, baseQuery.modes)
                )
              )
            }
            return dispatchedRoutingResponse
          },
          (response) => {
            // Backlog 52.1: OTP refused this transit plan through the rider's
            // stops (`plan: null`). Plan it as a chain of segments without the
            // via instead, in this same slot. Only for the fan-out's own
            // combinations — never the full pass or 14.2's widen.
            if (
              isPlanUnavailable(response) &&
              stops.length > 0 &&
              capBearing &&
              !fullPass &&
              index < plans.length
            ) {
              console.warn(
                '[plan] OTP refused the plan through the stops; planning each segment instead:',
                response.message
              )
              transitChainUsed = true
              if (quickPass) quickPassFellBack = true
              return () =>
                dispatchSegmentChain({
                  combo,
                  failure: response,
                  index,
                  transit: true
                })
            }
            // Backlog 38.3: the bike + transit passes fail silently while the
            // other one stands for them. The quick pass's failure is held
            // until the full pass has had its say; the full pass's failure is
            // shown only when the quick pass failed too (today's card).
            if (quickPass) {
              heldQuickPassError = { error: response, index }
              return routingSilentError({
                failure: describeFailure(response),
                index,
                pass: 'quick',
                searchId
              })
            }
            if (fullPass && !heldQuickPassError) {
              return routingSilentError({
                failure: describeFailure(response),
                index,
                pass: 'full',
                searchId
              })
            }
            // Backlog 55.1: the low-bike plan only ever adds to a list that
            // already answered; its failure is never the rider's to see.
            if (lowBikePass) {
              return routingSilentError({
                failure: describeFailure(response),
                index,
                pass: 'lowBike',
                searchId
              })
            }
            return routingError({ error: response, index, searchId })
          },
          {
            batchId: searchId,
            ...(Number.isFinite(timeoutMs) ? { timeoutMs } : null),
            rewritePayload: (response, dispatch, getState) => {
              // Backlog 52.1: no plan is OTP saying no — the error callback
              // gets OTP's own message (and, through the rider's stops, the
              // per-segment fallback), never a TypeError off a missing list.
              normalizePlanConnectionResponse(response)
              if (!response?.data?.plan) throw planUnavailableError(response)
              // Each stop named on the legs that reach and leave it, and
              // recorded on the itinerary for the card and Go Mode (43.1).
              const converted = convertPlanResponseItineraries(response, {
                combo,
                config,
                query,
                strictModes,
                validModeCombinations
              }).map((itin) =>
                stops.length ? markStopLegs(itin, stops, stays) : itin
              )
              // Backlog 38.3: the full pass adds only trips the list does not
              // already show — realtime moves the clock between the two
              // answers, so the list's own object-hash dedupe cannot.
              // Backlog 55.1: so does the low-bike plan — the same vehicle
              // trips come back with a different cost at another reluctance.
              const withCollapsedShortNames =
                fullPass || lowBikePass
                  ? dropRidesAlreadyListed(
                      converted,
                      getState().otp.searches?.[searchId]?.response
                    )
                  : converted

              /* It is possible for a NO_TRANSIT_CONNECTION error to be
                returned even if trips were returned, since it is on a mode-by-mode basis.
                there is a chance for user confusion! 
                
               We'll reintroduce this error later once all the results are compiled */

              rawRoutingErrors[index] = (
                response.data?.plan?.routingErrors || []
              )
                .map((re) => re?.code)
                .filter(Boolean)

              if (response.data?.plan) {
                response.data.plan.routingErrors =
                  response.data.plan.routingErrors?.filter(
                    (re) => re?.code !== 'NO_TRANSIT_CONNECTION'
                  )
              }
              if (withCollapsedShortNames.length > 0 && response?.data?.plan) {
                if (!response.data.plan?.routingErrors) {
                  response.data.plan.routingErrors = []
                }
                // Add configurable errors, if they're turned on.
                const state = getState()
                const {
                  displayA11yError,
                  displayMicromobilityRentalError,
                  displayTripInPastError
                } = state.otp.config?.itinerary
                if (displayA11yError) {
                  if (
                    withCollapsedShortNames.find(
                      (itin) => !!itin?.accessibilityScore
                    )
                  ) {
                    response.data.plan.routingErrors.push({
                      code: 'OTP_RR_A11Y_ROUTING_ENABLED'
                    })
                  }
                }
                if (displayMicromobilityRentalError) {
                  if (
                    withCollapsedShortNames.find((itin) =>
                      itin.legs.find((leg) => leg.rentedBike)
                    )
                  ) {
                    response.data.plan.routingErrors.push({
                      code: 'OTP_RR_MICROBILITY_SUBJECT_TO_CHANGE'
                    })
                  }
                }
                if (displayTripInPastError !== false) {
                  if (
                    response.data.plan.itineraries.some(
                      (itin) => itin.endTime < Date.now()
                    )
                  ) {
                    response.data.plan.routingErrors.push({
                      code: 'OTP_RR_TRIP_IN_PAST'
                    })
                  }
                }
              }

              return {
                index,
                response: {
                  plan: {
                    ...response.data?.plan,
                    itineraries: withCollapsedShortNames
                  },
                  requestId: searchId,
                  // Backlog 22.2: did this call run OTP's transit search at
                  // all? The stored response is the only place the results
                  // panel can learn it — the search's `query` is a clone of
                  // currentQuery, which carries no mode list unless something
                  // set one, so "the rider asked for transit and got none"
                  // is otherwise indistinguishable from a bike-only search.
                  transitRequested: !!capBearing
                },
                searchId
              }
            }
          }
        )
      )

    const dispatchPlan = (plan) =>
      plan.streetChain ? dispatchSegmentChain(plan) : dispatchOnePlan(plan)

    // The fan-out, bounded. Before 2026-09-15 this was a bare forEach with no
    // await, so every combination went out at once and two searches 0.8 s
    // apart put six cap-10000 plans on a 4-thread pool — measured at 120 s wall
    // with 4 of 5 requests throwing OutOfMemoryError. Only the cap-bearing
    // combinations queue; the street-only plan is cheap and goes straight out.
    const maxConcurrent =
      config?.itinerary?.maxConcurrentPlanQueries ?? MAX_CONCURRENT_PLAN_QUERIES
    const inFlight = plans.map((plan) =>
      plan.capBearing
        ? runPlanQuery(() => dispatchPlan(plan), maxConcurrent)
        : Promise.resolve(dispatchPlan(plan))
    )

    /**
     * Backlog 38.3 — the second half of the rider's progressive search: once
     * the fan-out has settled (the quick bike + transit answer already on
     * screen), ask bike + transit ONCE more at the rider's own cap and merge
     * what is new. Always, not only on a thin first answer (rider 2026-10-12,
     * Q2: "always"). Through the same bound as everything else, and before
     * 14.2's widen so that judges the merged list.
     *
     * Silent: its failure never reaches the results (routingSilentError). The
     * one exception is when the quick pass failed too — then the rider gets
     * exactly the card they get today. And when the full pass does not go out
     * at all (every sub-query failed — offline, 20.1's card — or the rider has
     * moved on), a held quick-pass failure is stored as it always was.
     */
    let fullPassPlan = null
    const runFullBikeTransitPass = () => {
      const quick = plans.find((plan) => plan.quickPass)
      if (!quick) return
      // Backlog 52.1: the quick pass already answered with the per-segment
      // chain, because OTP refused the via. The full pass asks the same via.
      if (quickPassFellBack) return
      const latest = getState().otp
      const search = latest.searches?.[searchId]
      if (!search) return
      const held = heldQuickPassError
      const responses = search.response || []
      const goModeState = latest.goMode
      if (
        !shouldRunFullBikeTransitPass({
          allFailed: everySubQueryFailed(
            held ? [...responses, { error: held.error }] : responses
          ),
          goModeActive:
            !!goModeState?.isActive ||
            goModeState?.reRoute?.searchId === searchId,
          isActiveSearch: latest.activeSearchId === searchId
        })
      ) {
        if (held) {
          heldQuickPassError = null
          // One more "answer" on the books so ROUTING_ERROR's decrement pairs.
          dispatch(routingExtraRequest({ searchId }))
          dispatch(
            routingError({ error: held.error, index: held.index, searchId })
          )
        }
        return
      }
      fullPassPlan = {
        ...quick,
        fullPass: true,
        index: nextExtraIndex++,
        quickPass: false,
        timeoutMs: FULL_PASS_TIMEOUT_MS,
        variables: { ...quick.variables, maxStopCount: quick.fullCap }
      }
      // Pending again, and the results list says what for ("Looking for more
      // bike + transit trips…").
      dispatch(
        routingExtraRequest({
          index: fullPassPlan.index,
          pendingCombo: 'BICYCLE_TRANSIT_FULL',
          searchId
        })
      )
      return runPlanQuery(() => dispatchPlan(fullPassPlan), maxConcurrent)
    }

    /**
     * Backlog 55.1 — the rider's "less biking" plan (cycle 23 Q1 A, 2026-10-16:
     * "also run one 'less biking' search and add its results to your list").
     * The server prices biking at reluctance 0.5, so a chain with little
     * biking that arrives a few minutes after a long-bike one is dropped
     * inside the router as dominated (2026-10-15 21:16: Blue Line -> 539 never
     * offered). One more bike + transit plan, identical to the fan-out's but
     * at LOW_BIKE_RELUCTANCE, after the fan-out and the full pass have
     * settled; only rides the list does not already show are added, and
     * nothing already listed moves or goes (`dropRidesAlreadyListed`).
     *
     * Same cap as the fan-out's bike + transit plan (the quick pass's 2000
     * when the search is staged) — the cap the measurement found the chain
     * at; silent on failure; named "more bike + transit trips" while out.
     */
    const runLowBikePass = () => {
      const bikeTransit = plans.find(
        (plan) =>
          plan.capBearing && pendingComboKind(plan.combo) === 'BICYCLE_TRANSIT'
      )
      const latest = getState().otp
      const search = latest.searches?.[searchId]
      if (!search) return
      const goModeState = latest.goMode
      if (
        !shouldRunLowBikePass({
          bikeTransitRequested: !!bikeTransit,
          goModeActive:
            !!goModeState?.isActive ||
            goModeState?.reRoute?.searchId === searchId,
          hadError: (search.response || []).some((res) => res?.error),
          isActiveSearch: latest.activeSearchId === searchId,
          lowBikeReluctance: LOW_BIKE_RELUCTANCE,
          riderBikeReluctance: bikeTransit?.variables?.bikeReluctance,
          routingType,
          transitChainUsed,
          updateSearchInReducer
        })
      ) {
        return
      }
      const lowBikePlan = {
        ...bikeTransit,
        fullPass: false,
        index: nextExtraIndex++,
        lowBikePass: true,
        quickPass: false,
        streetChain: false,
        variables: {
          ...bikeTransit.variables,
          bikeReluctance: LOW_BIKE_RELUCTANCE
        }
      }
      dispatch(
        routingExtraRequest({
          index: lowBikePlan.index,
          pendingCombo: 'BICYCLE_TRANSIT_FULL',
          searchId
        })
      )
      return runPlanQuery(() => dispatchPlan(lowBikePlan), maxConcurrent)
    }

    /**
     * Backlog 14.2 — the rider's "I'd prefer to get 5+ routes always", typed
     * under a one-card list. When a settled search holds fewer than five
     * transit itineraries, ask ONCE more with a wider window.
     *
     * What this deliberately is not: it is not a second fan-out (one query, the
     * combination that actually produced transit results), it is not
     * concurrent (it runs only after everything else has settled, and through
     * the same bound), and it does not carry the rider's stop cap — a
     * cap-10000 plan measured 8-11 s on its own, and doubling its window on
     * the box that ran out of heap is the load shape 17.8 is about. The cheap
     * shape (`STOP_CAP_RANGE[0]`, which is also the server's own default)
     * measured 2 s serial on ride A's O/D and 4.4 s at this window on 14.1's
     * pair, where it took the list from 2 itineraries to 6.
     *
     * The rider's modes, time and constraints are the ones they chose: only
     * `searchWindow` and the cap change (`feedback_no_forced_route_changes`).
     */
    const widenThinSearch = () => {
      // Backlog 52.1: OTP refused the via for this search; a wider window
      // would be refused the same way.
      if (transitChainUsed) return
      const latest = getState().otp
      const search = latest.searches?.[searchId]
      if (!search) return
      const responses = search.response || []
      const goModeState = latest.goMode
      if (
        !shouldWidenThinSearch({
          arriveByMs: arriveByEpochMs(
            search.query,
            latest.config?.homeTimezone
          ),
          currentWindow: plans[0]?.variables?.searchWindow,
          goModeActive:
            !!goModeState?.isActive ||
            goModeState?.reRoute?.searchId === searchId,
          hadError: responses.some((res) => res?.error),
          isActiveSearch: latest.activeSearchId === searchId,
          nowMs: Date.now(),
          routingType: latest.currentQuery?.routingType,
          transitCount: countTransitItineraries(responses),
          updateSearchInReducer
        })
      ) {
        return
      }
      const target = pickWidenTarget(
        fullPassPlan ? [...plans, fullPassPlan] : plans,
        responses
      )
      if (!target) return
      const widened = {
        // pickWidenTarget only ever returns a cap-bearing plan, and the stored
        // response has to say so or 22.2's copy would read a widened answer as
        // a search that never asked for transit.
        capBearing: true,
        combo: target.combo,
        index: nextExtraIndex++,
        query: target.query,
        variables: {
          ...target.variables,
          maxStopCount: STOP_CAP_RANGE[0],
          // planConnection's Duration spelling of the widened window.
          searchWindow: `${clampSearchWindow(WIDENED_SEARCH_WINDOW_SECONDS)}s`
        }
      }
      // The search is pending again while this runs, or the results panel
      // would announce "no transit connection" over a query still in flight
      // (util/state.js reads `pending` as a boolean).
      dispatch(routingExtraRequest({ searchId }))
      return runPlanQuery(() => dispatchPlan(widened), maxConcurrent)
    }

    /**
     * Backlog 22.2 — the rider's Bloomington -> Lakeville search, 2026-09-21
     * 09:25:58. Three plans went out; the [TRANSIT, BICYCLE] one came back
     * with the same direct 25 km bike the bike-only call returned and
     * `routingErrors: []`, and the rider got one card. Nine serial probes
     * against production 80 minutes later returned 12 transit itineraries for
     * the identical variables, so the failure lives in server state that only
     * the moment itself can show — and nothing was recorded that could name it.
     *
     * So the next occurrence names itself: one more plan, the identical
     * question with `debugItineraryFilter: true`, and a ROUTING_DIAGNOSTIC
     * record of the `systemNotices` tags the filter chain hangs on each
     * itinerary. Fire-and-forget — it is dispatched AFTER the latch is
     * released (so it can never make the rider's next tap look like a
     * duplicate) and after 14.2's widening (which may itself turn up the
     * transit that makes the whole question moot), it is not awaited by
     * anything the UI reads, and it never touches the results.
     */
    const diagnoseMissingTransit = () => {
      const latest = getState().otp
      const search = latest.searches?.[searchId]
      if (!search || search.pending) return
      const responses = search.response || []
      const goModeState = latest.goMode
      if (
        !shouldDiagnoseMissingTransit({
          goModeActive:
            !!goModeState?.isActive ||
            goModeState?.reRoute?.searchId === searchId,
          replayActive: isReplayActive(),
          routingType: latest.currentQuery?.routingType,
          transitCount: countTransitItineraries(responses),
          updateSearchInReducer
        })
      ) {
        return
      }
      const picked = pickDiagnosticTarget(plans, responses, rawRoutingErrors)
      if (!picked) return
      // Backlog 38.3: a quick bike + transit pass is diagnosed at the rider's
      // own cap — the full pass asked that too, and found no transit either
      // (or this search would hold some).
      const target = picked.quickPass
        ? {
            ...picked,
            variables: { ...picked.variables, maxStopCount: picked.fullCap }
          }
        : picked
      if (!claimRoutingDiagnostic(searchId)) return
      const answered = responses[target.index]?.plan?.itineraries || []
      // Through the same bound as the fan-out: this re-sends the rider's own
      // stop cap, and a cap-10000 plan is the expensive one (backlog 17.8).
      return runPlanQuery(
        () =>
          dispatch(
            runMissingTransitDiagnostic({
              original: {
                itineraries: answered.length,
                routingErrors: rawRoutingErrors[target.index] || [],
                transitItineraries: 0
              },
              plan: target,
              searchId
            })
          ),
        maxConcurrent
      )
    }

    // `Promise.all` over settled-either-way promises rather than allSettled:
    // this is the only place in lib/ that would need it, and the app ships into
    // a WebView, so the ES6 spelling keeps one less polyfill question open.
    Promise.all(inFlight.map(settled))
      .then(runFullBikeTransitPass)
      .catch((err) =>
        console.warn('[plan] full bike + transit pass skipped', err)
      )
      .then(runLowBikePass)
      .catch((err) => console.warn('[plan] low-bike pass skipped', err))
      .then(widenThinSearch)
      .catch((err) => console.warn('[plan] widening skipped', err))
      .then(releaseSearchLatch, releaseSearchLatch)
      .then(diagnoseMissingTransit)
      .catch((err) => console.warn('[plan] transit diagnostic skipped', err))
    // Update OTP URL params if a new search. In other words, if we're
    // performing a search based on query params taken from the URL after a back
    // button press, we don't need to update the OTP URL.
    // TODO: For old searches that we are re-running, should we be **replacing**
    //  the URL params here (instead of **pushing** a new path to history like
    //  what currently happens in updateOtpUrlParams)? That way we could ensure
    //  that the path absolutely accurately reflects the app state.
    const params = getUrlParams()
    if (isNewSearch || params.ui_activeSearch !== searchId) {
      dispatch(updateOtpUrlParams(state, searchId))
    }

    return RoutingQueryCallResult.SUCCESS
  }
}

const requestingServiceTimeRange = createAction('SERVICE_TIME_RANGE_REQUEST')
const receivedServiceTimeRange = createAction('SERVICE_TIME_RANGE_RESPONSE')
const receivedServiceTimeRangeError = createAction('SERVICE_TIME_RANGE_ERROR')

/** Queries for service time range. */
const retrieveServiceTimeRangeIfNeeded = () =>
  function (dispatch, getState) {
    if (getState().otp.serviceTimeRange) return
    dispatch(requestingServiceTimeRange)
    return dispatch(
      createGraphQLQueryAction(
        `{
          serviceTimeRange {
            start
            end
          }
        }`,
        {},
        receivedServiceTimeRange,
        receivedServiceTimeRangeError,
        {}
      )
    )
  }

export default {
  fetchNearby,
  findAreaStopAgencies,
  findBikeRentalStations,
  findCarRentalStations,
  findFeeds,
  findPatternsForRoute,
  findRentalVehicles,
  findRoute,
  findRoutes,
  findStopsWithinBBox,
  findStopTimesForStop,
  findTrip,
  getStopClosures,
  getTimetableData,
  getVehiclePositionsForRoute,
  retrieveServiceTimeRangeIfNeeded,
  routingQuery
}
