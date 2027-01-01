import { compareTwoStrings } from 'string-similarity'
import { createSelector } from 'reselect'
import { format } from 'date-fns-tz'
import { FormattedList, FormattedMessage } from 'react-intl'
import { itineraryToTransitive } from '@opentripplanner/transitive-overlay'
import coreUtils from '@opentripplanner/core-utils'
import isEqual from 'lodash.isequal'
import qs from 'qs'
import React from 'react'
import styled from 'styled-components'

import {
  countTransitItineraries,
  THIN_TRANSIT_ITINERARY_COUNT
} from '../actions/api-utils'
import FormattedMode from '../components/util/formatted-mode'
import Strong from '../components/util/strong-text'

import {
  addCarbonInfoToAll,
  addSortingCosts,
  collectItinerariesWithoutDuplicates
} from './itinerary'
import {
  applyExploreVariants,
  nicestExploreIndex,
  normalizeExploreMode
} from './bike-explore'
import { isDefined } from './ui'

// For lowercase context
const LowerCase = styled.span`
  text-transform: lowercase;
`

/**
 * Get the active search object
 * @param {Object} state the redux state object
 * @returns {Object} an search object, or null if there is no active search
 */
export function getActiveSearch(state) {
  return state.otp.searches[state.otp.activeSearchId]
}

function compareItineraryFare(a, b, direction = 'ASC') {
  const aMissing = a === undefined || a === null
  const bMissing = b === undefined || b === null
  // Always sort missing values (null/undefined) to the end of the array.
  if (aMissing && bMissing) return 0
  if (aMissing) return 1
  if (bMissing) return -1
  // If both fares are defined, compare them according to direction
  return direction === 'ASC' ? a - b : b - a
}

/**
 * Array sort function for itineraries (in batch routing context) that attempts
 * to sort based on the type/direction specified.
 */
export function sortItineraries(type, direction, a, b, config) {
  const dirFactor = direction === 'ASC' ? 1 : -1
  switch (type) {
    case 'WALKTIME':
      return dirFactor * (a.walkTime - b.walkTime)
    case 'ARRIVALTIME':
      return dirFactor * (a.endTime - b.endTime)
    case 'DEPARTURETIME':
      return dirFactor * (a.startTime - b.startTime)
    case 'DURATION':
      return dirFactor * (a.duration - b.duration)
    case 'COST':
      return dirFactor * (a.totalFare - b.totalFare)
    case 'FARE':
      return compareItineraryFare(a.transitFare, b.transitFare, direction)
    case 'EMISSIONS':
      return dirFactor * (a.co2 - b.co2)
    default:
      if (type !== 'BEST')
        console.warn(`Sort (${type}) not supported. Defaulting to BEST.`)
      // FIXME: Fully implement default sort algorithm.
      return dirFactor * (a.rank - b.rank)
  }
}

/**
 * Helper to get the active search's non-realtime response
 *
 * This is not actively used, but may be again in the future to
 * facilitate trip monitoring, which requires a non-realtime
 * trip
 */
function getActiveSearchNonRealtimeResponse(state) {
  const search = getActiveSearch(state)
  return search && search.nonRealtimeResponse
}

/**
 * Helper to get the active search's realtime response
 */
function getActiveSearchRealtimeResponse(state) {
  const search = getActiveSearch(state)
  return search && search.response
}

/**
 * Get the active itineraries for the active search, which is dependent on
 * whether realtime or non-realtime results should be displayed
 * @param {Object} state the redux state object
 * @return {Array}      array of itinerary objects from the OTP plan response,
 *                      or null if there is no active search
 */
export const getActiveOtpItineraries = createSelector(
  (state) => state.otp.config,
  getActiveSearchNonRealtimeResponse,
  getActiveSearchRealtimeResponse,
  (config, nonRealtimeResponse, realtimeResponse) => {
    const response = realtimeResponse || nonRealtimeResponse
    const itineraries = collectItinerariesWithoutDuplicates(response).map(
      (itin) => addSortingCosts(itin, config)
    )
    // Add carbon info, if available.
    if (config.co2?.enabled) {
      return addCarbonInfoToAll(itineraries, config.co2)
    }
    return itineraries
  }
)

/**
 * The rider's bike routing choice, Direct / Calm / Wander (backlog 76.2).
 * Direct is the old routing and the default.
 */
export function getBikeExploreMode(state) {
  return normalizeExploreMode(state?.otp?.bikeExplore?.mode)
}

/**
 * The active search's stored explore entries for the current mode (keyed by
 * util/bike-explore exploreItineraryKey), or undefined in Direct.
 */
export function getActiveBikeExploreEntries(state) {
  const mode = getBikeExploreMode(state)
  if (mode === 'direct') return undefined
  const searchId = state?.otp?.activeSearchId
  return state?.otp?.bikeExplore?.searches?.[searchId]?.[mode]
}

/**
 * The active search's itineraries AS SHOWN: OTP's answer
 * (`getActiveOtpItineraries`), with each itinerary that has a Calm / Wander
 * variant in the current mode replaced by it at the same position (backlog
 * 76.2). This is the one substitution point: the result rows, the map
 * preview (getActiveItinerary, getItineraryToRender), the selected card and
 * Start Trip all read through here, so they all show — and Go Mode starts —
 * the ride the switch says. Positions never change (23.5), and in Direct this
 * returns the very array getActiveOtpItineraries does.
 */
export const getActiveItineraries = createSelector(
  getActiveOtpItineraries,
  (state) => state.otp.config,
  getBikeExploreMode,
  getActiveBikeExploreEntries,
  (itineraries, config, mode, entries) => {
    const shown = applyExploreVariants(itineraries, mode, entries, (itin) =>
      addSortingCosts(itin, config)
    )
    if (shown !== itineraries && config.co2?.enabled) {
      return addCarbonInfoToAll(shown, config.co2)
    }
    return shown
  }
)

/**
 * Where the "Nicest ride" marker goes (rider's decision 3): the itinerary
 * index of the best-scored explore ride among the options that arrive no
 * later than the earliest, or null.
 */
export const getNicestExploreIndex = createSelector(
  getActiveItineraries,
  getBikeExploreMode,
  (itineraries, mode) =>
    mode === 'direct' ? null : nicestExploreIndex(itineraries)
)

/**
 * Backlog 14.2, rider's answer (b) 2026-09-26. The 00:02 Friday-night search
 * came back with one route-4 card and a bike card; route 4 was the only real
 * transit between those points for four hours, and 14.2's 14400 top-up
 * (`widenThinSearch`, actions/apiV2.js) had already fired and found only more
 * route-4 departures. Nothing on screen said why the list was short: the
 * window-ran-dry code is hidden by metro-error-renderer on purpose.
 *
 * So: a settled, non-Go-Mode search that asked for transit and holds at least
 * one but fewer than THIN_TRANSIT_ITINERARY_COUNT distinct transit
 * itineraries — the same count, over the same stored responses, that decides
 * the top-up — gets one line saying few routes run. `pending` covers the
 * top-up in flight (ROUTING_EXTRA_REQUEST increments it). Zero transit is
 * 22.2's NO_TRANSIT_OPTION_FOUND, and any combination that errored means the
 * short list is the server's doing, not the timetable's, so it says nothing.
 * Not gated by clock hour: the threshold is time-agnostic, and "at this hour"
 * is true of whatever hour the rider asked about.
 */
export function searchIsThinOnTransit(state, activeSearch) {
  if (!activeSearch || activeSearch.pending) return false
  const responses = activeSearch.response || []
  if (!responses.some((res) => res?.transitRequested)) return false
  if (responses.some((res) => res?.error)) return false
  const goMode = state?.otp?.goMode
  if (
    goMode?.isActive ||
    (goMode?.reRoute?.searchId &&
      goMode.reRoute.searchId === state?.otp?.activeSearchId)
  ) {
    return false
  }
  const transitCount = countTransitItineraries(responses)
  return transitCount > 0 && transitCount < THIN_TRANSIT_ITINERARY_COUNT
}

function computeActiveSearchErrors(activeSearch, itineraries, state) {
  if (!activeSearch) return {}
  const errorsByCode = activeSearch?.response?.reduce((acc, cur) => {
    const { routingErrors } = cur?.plan || {}
    if (routingErrors) {
      routingErrors.forEach((routingError) => {
        const { code, inputField } = routingError
        if (!acc[code]) {
          acc[code] = new Set()
        }
        acc[code].add(inputField)
      })
    }
    return acc
  }, {})
  const additionalErrors = {}
  if (itineraries.length === 0 && !activeSearch?.pending) {
    additionalErrors.NO_TRANSIT_CONNECTION = new Set()
  }
  // Backlog 22.2. A settled search that DID run OTP's transit search, came
  // back with options, and has not one transit leg among them. The rider's
  // 2026-09-21 09:25:58 Bloomington -> Lakeville search was exactly this: one
  // 25 km bike card, and the only thing the panel said about transit was the
  // walk-only call's NO_STOPS_IN_RANGE — "Destination is not near any transit
  // stops", which nine probes against production that same morning showed to
  // be false (249 served stops within 15 km, nearest 5.2 km, and a
  // bike -> Orange Line -> bike chain at 74 min). So the panel says what is
  // true of the search and nothing about the address.
  //
  // `transitRequested` is stamped on each stored response by routingQuery's
  // rewritePayload; without it a rider who simply turned transit off would be
  // told no transit was found for a search that never looked.
  if (
    itineraries.length > 0 &&
    !activeSearch?.pending &&
    activeSearch?.response?.some((res) => res?.transitRequested) &&
    !itineraries.some((itin) =>
      (itin?.legs || []).some((leg) => coreUtils.itinerary.isTransitLeg(leg))
    )
  ) {
    additionalErrors.NO_TRANSIT_OPTION_FOUND = new Set()
  }
  if (searchIsThinOnTransit(state, activeSearch)) {
    additionalErrors.FEW_TRANSIT_ROUTES = new Set()
  }
  if (activeSearch?.response?.some((res) => res.error)) {
    // Log detailed error information for debugging
    activeSearch.response.forEach((res, index) => {
      if (res.error) {
        console.error(
          `[OTP Routing Error #${index}]`,
          '\nError object:',
          res.error,
          '\nRequest URL:',
          res.url,
          '\nFull response:',
          res
        )
      }
    })
    additionalErrors.SYSTEM_ERROR = new Set()
  }

  return { ...errorsByCode, ...additionalErrors }
}

/**
 * Errors (and the "nothing found" conditions derived from the answers) of the
 * active search, keyed by code. Memoized (66.2): the results list calls this
 * from `mapStateToProps` on EVERY dispatch, and a fresh object per call made
 * react-redux re-render the whole list for dispatches that never touch the
 * search (a position poll). It reads exactly: the active search, the active
 * itineraries (config + the search's responses), the active search id and
 * Go Mode's `isActive` / `reRoute.searchId` (searchIsThinOnTransit).
 * @param {Object} state the redux state object
 * @return {Object} code -> Set of input fields; the same object while those
 *                  inputs are unchanged
 */
export const getActiveSearchErrors = createSelector(
  getActiveSearch,
  getActiveItineraries,
  (state) => state.otp.activeSearchId,
  (state) => state.otp.goMode?.isActive,
  (state) => state.otp.goMode?.reRoute?.searchId,
  (
    activeSearch,
    itineraries,
    activeSearchId,
    goModeIsActive,
    reRouteSearchId
  ) =>
    computeActiveSearchErrors(
      activeSearch,
      itineraries,
      // searchIsThinOnTransit only looks at these three fields.
      {
        otp: {
          activeSearchId,
          goMode: {
            isActive: goModeIsActive,
            reRoute: { searchId: reRouteSearchId }
          }
        }
      }
    )
)

/**
 * Helper method to sort itineraries.
 * As the name indicates, it will mutate the order in the specified array.
 */
export function sortItinerariesInPlaceIfNeeded(itineraries, state) {
  const { config, filter } = state.otp
  const { sort } = filter
  const { direction, type } = sort

  // If no sort type is provided (e.g., because batch routing is not enabled),
  // do not sort itineraries (default sort from API response is used).
  // Also, do not sort itineraries if a field trip request is active
  return !type
    ? itineraries
    : itineraries.sort((a, b) => sortItineraries(type, direction, a, b, config))
}

/**
 * The active field trip request, if a call-taker session holds one.
 * Kept in this file (not util/call-taker.js) to avoid the circular reference
 * that would fail the a11y build, and restored here for the go-mode merge:
 * the arrive-by row sort must not reorder a field trip's plan.
 */
export const getActiveFieldTripRequest = createSelector(
  (state) => state.callTaker?.fieldTrip?.activeId,
  (state) => state.callTaker?.fieldTrip?.requests,
  (activeId, requests) => {
    if (!activeId || !requests) return
    return requests.data.find((req) => req.id === activeId)
  }
)

/**
 * Get the active itinerary/profile for the active search object
 * @param {Object} state the redux state object
 * @returns {Object} an itinerary object from the OTP plan response, or null if
 *   there is no active search or itinerary
 */
export function getActiveItinerary(state) {
  const search = getActiveSearch(state)
  const itineraries = getActiveItineraries(state)
  if (!itineraries || !search) return null
  return itineraries.length > search.activeItinerary &&
    search.activeItinerary >= 0
    ? itineraries[search.activeItinerary]
    : null
}

/**
 * From a set of re-route candidates, pick the one that keeps the rider on the
 * route they already chose: first transit leg on the given route, earliest
 * departure first (the "next bus", not the shortest trip). Returns null when
 * nothing boards that route — the caller should fall back to asking the rider
 * rather than forcing a route they didn't pick.
 */
export function pickSameRouteReroute(itineraries, routeId) {
  if (!routeId) return null
  const firstTransitLeg = (it) => (it.legs || []).find((l) => l.transitLeg)
  const legRouteId = (leg) =>
    leg?.route?.gtfsId || leg?.route?.id || leg?.routeId || null
  return (
    itineraries
      .filter((it) => legRouteId(firstTransitLeg(it)) === routeId)
      .sort(
        (a, b) =>
          Number(firstTransitLeg(a).startTime) -
          Number(firstTransitLeg(b).startTime)
      )[0] || null
  )
}

/**
 * From a set of quiet-replan candidates (rider drifted off a WALK/BICYCLE
 * access leg), pick the itinerary to swap in silently — or null to leave the
 * trip alone. Never forces a route change:
 * - With a transit boarding still ahead, only an itinerary that boards the
 *   SAME route qualifies (next departure, via pickSameRouteReroute).
 * - With no transit left (pure walk/bike to the destination), the fastest
 *   all-WALK/BICYCLE itinerary qualifies; when the rider is on a BICYCLE leg
 *   it must still include a bike leg (never silently downgrade to a long walk).
 */
export function pickAccessReplanCandidate(
  itineraries,
  { accessMode, nextTransitRouteId } = {}
) {
  if (!itineraries?.length) return null
  if (nextTransitRouteId) {
    return pickSameRouteReroute(itineraries, nextTransitRouteId)
  }
  const accessOnly = itineraries.filter(
    (it) =>
      (it.legs || []).length > 0 &&
      (it.legs || []).every(
        (l) => !l.transitLeg && ['BICYCLE', 'WALK'].includes(l.mode)
      ) &&
      (accessMode !== 'BICYCLE' ||
        (it.legs || []).some((l) => l.mode === 'BICYCLE'))
  )
  return accessOnly.sort((a, b) => a.duration - b.duration)[0] || null
}

/**
 * Get the active leg object
 * @param {Object} state the redux state object
 * @returns {Object} an search object, or null if there is no active search
 */
export function getActiveLeg(state) {
  const { activeLeg } = getActiveSearch(state) || {}
  // activeLeg is a number and can be zero, so check for null/undefined instead of truthy.
  if (activeLeg === undefined || activeLeg === null) return undefined

  const activeItinerary = getActiveItinerary(state)
  return activeItinerary?.legs?.[activeLeg]
}

/**
 * Get timestamp in the ISO-like format used by otp-datastore (call taker back end),
 * in the form 2021-07-10T13:46:12, expressed in the specified time zone. Defaults to now.
 */
export function getISOLikeTimestamp(timeZone, date = Date.now()) {
  return format(date, "yyyy-MM-dd'T'HH:mm:ss", { timeZone })
}

/**
 * Analyzes all rental networks provided in the response and returns a list of
 * those that have a FEED_WIDE error.
 */
export function getFeedWideRentalErrors(response) {
  // return empty array if the plan key is not available in the response
  if (!response) return []

  // get first available rental info (this assumes that there won't be
  // 2 rental info types (for example car rental access and vehicle
  // rental egress))
  const rentalInfo =
    response.bikeRentalInfo ||
    response.carRentalInfo ||
    response.vehicleRentalInfo
  if (!rentalInfo) return []

  // iterate through all networks and collect a list of feeds that have a feed-
  // wide error
  return Object.entries(rentalInfo)
    .filter(
      ([network, networkRentalInfo]) =>
        networkRentalInfo.errors &&
        networkRentalInfo.errors.some((error) => error.severity === 'FEED_WIDE')
    )
    .map(([network, networkRentalInfo]) => ({
      network,
      networkRentalInfo
    }))
}

/**
 * True when one stored planner error is "could not reach the server": the
 * client's own deadline fired (api.js timeoutError sets `timedOut`), or fetch
 * itself threw a TypeError ("Load failed", "Failed to fetch") because there was
 * no connection. An HTTP error carries `error.response` and is a server
 * answer, so it is not this.
 */
function isUnreachableError(error) {
  if (!error || typeof error !== 'object') return false
  if (error.response) return false
  return !!error.timedOut || error.name === 'TypeError'
}

/**
 * Backlog 20.1: true when EVERY sub-query of a planner search failed because
 * there was no connection, and none is still outstanding. Partial failures,
 * named OTP errors and real server errors (HTTP 4xx/5xx) keep today's wording.
 * Self-contained on purpose: it reads only the stored `response[]` entries.
 */
export function isNoConnectionSearch(search) {
  const response = search?.response
  if (!Array.isArray(response) || response.length === 0) return false
  if (search.pending > 0) return false
  return response.every((res) => res && isUnreachableError(res.error))
}

/**
 * Generates a list of issues/errors from a list of OTP responses.
 *
 * @param {Object} state the redux state object
 * @return {Array} An array of objects describing errors seen. These could also
 *   include an `id` and `modes` key for trip planning errors or `network` for
 *   errors with vehicle rentals.
 */
export function getResponsesWithErrors(state) {
  const search = getActiveSearch(state)
  const rentalFeedErrors = []
  const networksWithFeedWideErrors = {}
  const tripPlanningErrors = []
  const response = !search ? null : search.response
  const noConnection = isNoConnectionSearch(search)
  if (response) {
    const showModes = response.length > 1
    response.forEach((res) => {
      if (res) {
        if (res.error) {
          const params = qs.parse(res.url)
          const modeStr = res.requestParameters?.mode || params.mode || ''
          tripPlanningErrors.push({
            id: res.error.id,
            modes: modeStr.split(','),
            noConnection,
            showModes,
            url: res.url
          })
        }
        const feedWideRentalErrors = getFeedWideRentalErrors(res)
        feedWideRentalErrors.forEach((networkWithFeedWideError) => {
          const { network } = networkWithFeedWideError
          if (!networksWithFeedWideErrors[network]) {
            rentalFeedErrors.push({ network })
            networksWithFeedWideErrors[network] = true
          }
        })
      }
    })
  }

  // generate list so rental errors show up first
  return [...rentalFeedErrors, ...tripPlanningErrors]
}

/**
 * Gets the active error (either a planning error or a rental feed error). This
 * should only be used with itinerary routing, not batch routing.
 */
export function getActiveError(state) {
  const errors = getResponsesWithErrors(state)
  return errors[errors.length - 1]
}

/**
 * Get the appropriate message for a trip planning error given possibly pre-
 * configured message overrides from the config.
 */
/* eslint-disable-next-line complexity */
export function getErrorMessage(error, intl) {
  if (!error) return null

  let message
  if (error.network) {
    message = (
      <FormattedMessage
        id="util.state.networkUnavailable"
        values={{ network: error.network }}
      />
    )
  } else if (error.noConnection) {
    // Backlog 20.1: every sub-query failed to reach the server.
    return <FormattedMessage id="util.state.noConnection" />
  } else if (error.id === 404 || error.id === 400) {
    // Localized messages for OTP's 404 PATH_NOT_FOUND error.
    // OTP2 throws 400
    // include the modes if doing batch routing.
    const noTripFoundText =
      error.showModes && error.modes.length > 0 ? (
        <FormattedMessage
          id="util.state.noTripFoundForMode"
          values={{
            modes: (
              <FormattedList
                type="conjunction"
                value={error.modes.map(
                  // Styled component makes text lowercase
                  (mode) => (
                    <LowerCase key={mode}>
                      <FormattedMode mode={mode} />
                    </LowerCase>
                  )
                )}
              />
            )
          }}
        />
      ) : (
        <FormattedMessage id="util.state.noTripFound" />
      )

    message = (
      <FormattedMessage
        id="util.state.noTripFoundWithReason"
        values={{
          noTripFound: noTripFoundText,
          reason: (
            <FormattedMessage
              id="util.state.noTripFoundReason"
              values={{ strong: Strong }}
            />
          )
        }}
      />
    )
  }

  message = message || <FormattedMessage id="util.state.errorPlanningTrip" />

  // check for configuration-defined message override
  const localizedMsgId = `errorMessages.${error.id}.msg`
  const localizedMsg = intl.formatMessage({ id: localizedMsgId })

  const localizedModesId = `errorMessages.${error.id}.modes`
  const localizedModes = intl.formatMessage({ id: localizedModesId })

  if (localizedMsg !== localizedMsgId) {
    if (error.modes && localizedModes !== localizedModesId) {
      const modes = localizedModes.split(', ')
      for (let i = 0; i < modes.length; i++) {
        if (error.modes.includes(modes[i])) {
          message = localizedMsg
          break
        }
      }
    } else message = localizedMsg
  }

  return message
}

/**
 * Returns true if the OTP state contains a response within the current active search.
 * @param {*} state The entire redux state used to obtain the response.
 */
function activeSearchHasResponse(state) {
  const activeSearch = getActiveSearch(state)
  return !!(activeSearch && activeSearch.response)
}

/**
 * Returns the raw OTP response for the current active search.
 * @param {*} state The entire redux state used to obtain the response.
 */
function getOtpResponse(state) {
  return getActiveSearch(state)?.response?.otp
}

/**
 * Returns true if the query routing type specifies 'ITINERARY' and an OTP response is available.
 * @param {*} state The entire redux state in which the query is stored.
 */
function itineraryResponseExists(state) {
  const activeSearch = getActiveSearch(state)
  return (
    activeSearch?.response?.length > 0 &&
    activeSearch?.query?.routingType === 'ITINERARY'
  )
}

/**
 * Returns the visible itinerary index to render on the map and in narrative components.
 * @param {*} state The entire redux state from which to retrieve the itinerary.
 */
export function getVisibleItineraryIndex(state) {
  return getActiveSearch(state)?.visibleItinerary
}

/**
 * Returns the itinerary to be passed to the transitive overlay for rendering.
 * @param {*} state The entire redux state from which to derive the itinerary.
 */
function getItineraryToRender(state) {
  const visibleItineraryIndex = getVisibleItineraryIndex(state)
  const activeItinerary = getActiveItinerary(state)
  const itins = getActiveItineraries(state)
  return itins[visibleItineraryIndex] || activeItinerary
}

const routeSelector = (state) => Object.values(state.otp.transitIndex.routes)
const routeViewerFilterSelector = (state) => state.otp.ui.routeViewer.filter

const getAgencyIdsForFilter = (name, transitOperators) => {
  return transitOperators
    .filter((operator) => operator?.name === name)
    .map((x) => x.agencyId)
}

/**
 * Determine if a string matches a query. Uses direct matching if the string is only numbers,
 * uses fuzzy matching otherwise.
 *
 * Fuzzy matching is based on string similarity, which can help with both typos and missing characters.
 * For example, fuzzy matching will allow "A-Line" to be matched by both "a line" and "z-line"
 *
 * If the fuzzy matching fails, the standard direct string matching used for strings of numbers
 * is used on the string. So "A" for "A-Line" may not have a high enough string similarity,
 * but will still return true as it is a direct substring.
 */
export const isFilterMatch = (string, query) => {
  const normalizedQuery = query?.toLowerCase() || ''
  const normalizedString = string?.toLowerCase() || ''

  if (
    string?.match(/^[0-9]+$/) == null &&
    compareTwoStrings(normalizedQuery, normalizedString) > 0.4
  ) {
    return true
  }

  return normalizedString.includes(normalizedQuery)
}

/**
 * Returns all routes that match the route viewer filters
 */
export const getFilteredRoutes = createSelector(
  routeSelector,
  routeViewerFilterSelector,
  (state) => state.otp.config.transitOperators,
  (routes, filter, transitOperators) =>
    routes
      .filter((route) => !!route.id)
      .filter(
        (route) =>
          (!filter.agency ||
            getAgencyIdsForFilter(filter.agency, transitOperators).includes(
              route.agency.id
            ) ||
            filter.agency === route.agency.name) &&
          (!filter.mode || filter.mode === route.mode) &&
          // If user search is active, filter by either the long/short name, or the route description
          (!filter.search ||
            (route.longName && isFilterMatch(route.longName, filter.search)) ||
            (route.desc && isFilterMatch(route.desc, filter.search)) ||
            (route.shortName && isFilterMatch(route.shortName, filter.search)))
      )
)

/**
 * Sorts routes filtered by the selector which filters routes
 */
export const getSortedFilteredRoutes = createSelector(
  getFilteredRoutes,
  (state) => state.otp.config.transitOperators,
  (routes, transitOperators) =>
    routes.sort(coreUtils.route.makeRouteComparator(transitOperators))
)

/**
 * Get the modes available for the current agency filter. First filters only by agency,
 * then extracts each mode
 */
export const getModesForActiveAgencyFilter = createSelector(
  routeSelector,
  routeViewerFilterSelector,
  (state) => state.otp.config.transitOperators,
  (routes, filter, transitOperators) =>
    Array.from(
      new Set(
        routes
          .filter(
            (route) =>
              route.mode &&
              (!filter.agency ||
                getAgencyIdsForFilter(filter.agency, transitOperators).includes(
                  route.agency.id
                ) ||
                filter.agency === route.agency.name)
          )
          .map((route) => route.mode)
          .filter((mode) => mode !== undefined)
      )
    ).sort()
)

/**
 * Returns list of agencies present within all routes
 */
export const getAgenciesFromRoutes = createSelector(routeSelector, (routes) =>
  Array.from(
    new Set(routes.map((route) => route.agencyName || route?.agency?.name))
  )
    .filter((agency) => agency !== undefined)
    .sort()
)

/**
 * Converts an OTP itinerary to the transitive.js format,
 * using a selector to prevent unnecessary re-renderings of the transitive overlay.
 */
export const getTransitiveData = createSelector(
  activeSearchHasResponse,
  getOtpResponse,
  itineraryResponseExists,
  getItineraryToRender,
  (state) => state.otp.config.companies,
  (state) => state.otp.config.map.transitive?.disableFlexArc,
  (state, props) => props.getTransitiveRouteLabel,
  (state, props) => props.intl,
  (
    hasResponse,
    otpResponse,
    hasItineraryResponse,
    itineraryToRender,
    companies,
    disableFlexArc,
    getTransitiveRouteLabel,
    intl
  ) => {
    if (hasResponse) {
      if (hasItineraryResponse) {
        return itineraryToRender
          ? itineraryToTransitive(itineraryToRender, {
              companies,
              disableFlexArc,
              getRouteLabel: getTransitiveRouteLabel,
              intl
            })
          : null
      } else if (otpResponse) {
        return otpResponse
      }
    }
  }
)

/**
 * Determine if the current query has a valid location, including lat/lon
 * @param {Object} query an OTP query object
 * @param {string} locationKey the location key ('from' or 'to')
 * @returns {boolean}
 */
export function hasValidLocation(query, locationKey) {
  return query[locationKey] && query[locationKey].lat && query[locationKey].lon
}

/**
 * Determine if the current query is valid
 * @param {Object} state the redux state object
 * @returns {boolean}
 */
export function queryIsValid(state) {
  const { currentQuery } = state.otp
  return (
    hasValidLocation(currentQuery, 'from') &&
    hasValidLocation(currentQuery, 'to')
  )
  // TODO: add mode validation
  // TODO: add date/time validation
}
/* eslint-disable-next-line complexity */
function computeRealtimeEffects(
  response,
  nonRealtimeResponse,
  displayThreshold
) {
  const search = { nonRealtimeResponse, response }

  const realtimeItineraries =
    search && search.response && search.response.plan
      ? search.response.plan.itineraries
      : null

  /*
    This is not actively used, but may be again in the future to 
    facilitate trip monitoring, which requires a non-realtime
    trip 
  */
  const hasNonRealtimeItineraries =
    search && search.nonRealtimeResponse && search.nonRealtimeResponse.plan

  const nonRealtimeItineraries = hasNonRealtimeItineraries
    ? search.nonRealtimeResponse.plan.itineraries
    : null

  const isAffectedByRealtimeData = !!(
    realtimeItineraries &&
    hasNonRealtimeItineraries &&
    // FIXME: Are realtime impacts only indicated by a change in the duration
    // of the first itinerary
    realtimeItineraries[0].duration !== nonRealtimeItineraries[0].duration
  )

  const normalRoutes =
    isAffectedByRealtimeData && nonRealtimeItineraries
      ? nonRealtimeItineraries[0].legs
          .filter((leg) => !!leg.route)
          .map((leg) => leg.route)
      : []

  const realtimeRoutes =
    isAffectedByRealtimeData && realtimeItineraries
      ? realtimeItineraries[0].legs
          .filter((leg) => !!leg.route)
          .map((leg) => leg.route)
      : []

  const normalDuration =
    isAffectedByRealtimeData && nonRealtimeItineraries
      ? nonRealtimeItineraries[0].duration
      : 0

  const realtimeDuration =
    isAffectedByRealtimeData && realtimeItineraries
      ? realtimeItineraries[0].duration
      : 0
  return {
    exceedsThreshold:
      Math.abs(normalDuration - realtimeDuration) >= displayThreshold,
    isAffectedByRealtimeData,
    normalDuration,
    normalRoutes,
    realtimeDuration,
    realtimeRoutes,
    routesDiffer: !isEqual(normalRoutes, realtimeRoutes)
  }
  // // TESTING: Return this instead to simulate a realtime-affected itinerary.
  // return {
  //   isAffectedByRealtimeData: true,
  //   normalRoutes: ['10', '2', '10'],
  //   realtimeRoutes: ['1', '2'],
  //   routesDiffer: true,
  //   normalDuration: 1000,
  //   realtimeDuration: 800,
  //   exceedsThreshold: true
  // }
}

/**
 * Realtime-vs-schedule differences of the active search. Memoized (66.2) like
 * getActiveSearchErrors: it reads only the search's `response` and
 * `nonRealtimeResponse` and `config.realtimeEffectsDisplayThreshold`, so the
 * same object comes back until one of those changes.
 */
export const getRealtimeEffects = createSelector(
  (state) => getActiveSearch(state)?.response,
  (state) => getActiveSearch(state)?.nonRealtimeResponse,
  (state) => state.otp.config.realtimeEffectsDisplayThreshold,
  (response, nonRealtimeResponse, displayThreshold) =>
    computeRealtimeEffects(response, nonRealtimeResponse, displayThreshold)
)

/**
 * Determine whether user settings panel is enabled.
 */
export function getShowUserSettings(state) {
  return state.otp.config?.persistence?.enabled
}

/**
 * Assemble any UI-state properties to be tracked via URL into a single object
 * TODO: Expand to include additional UI properties
 */
export function getUiUrlParams(state) {
  const activeSearch = getActiveSearch(state)
  const uiParams = {
    ui_activeItinerary: isDefined(activeSearch?.activeItinerary)
      ? activeSearch?.activeItinerary
      : -1,
    ui_activeSearch: state.otp.activeSearchId
  }
  return uiParams
}

export function getRouteOperator(routeObject, transitOperators) {
  return (
    coreUtils.route.getTransitOperatorFromOtpRoute(
      routeObject,
      transitOperators
    ) || undefined
  )
}

/** Helper method to get the user-friendly operator name (fallback on GTFS route agency name). */
export function getOperatorName(operator, routeObject) {
  const { agency, agencyName } = routeObject
  return operator?.name || agency?.name || agencyName
}

/** Helper method to get a localized string of type "<operator> Route <number>" in the desired locale. */
export function getOperatorAndRoute(routeObject, transitOperators, intl) {
  // Find operator based on agency_id (extracted from OTP route ID).
  const operator = getRouteOperator(routeObject, transitOperators)
  const { longName, shortName } = routeObject
  const operatorName = getOperatorName(operator, routeObject)

  return (
    // Simply append the operator to create telegraphic-style text.
    (operatorName ? `${operatorName} ` : '') +
    intl.formatMessage(
      { id: 'common.routing.routeAndNumber' },
      { routeId: shortName || longName }
    )
  )
}

/**
 * Helper method returns true if an array is a subsequence of another.
 *
 * More efficient than comparing strings as we don't need to look at the entire
 * array.
 */
export function isValidSubsequence(array, sequence) {
  // Find starting point
  let i = 0
  let j = 0
  while (array[i] !== sequence[j] && i < array.length) {
    i = i + 1
  }
  // We've found the starting point, now we test to see if the rest of the sequence is matched
  while (array[i] === sequence[j] && i < array.length && j < sequence.length) {
    i = i + 1
    j = j + 1
  }
  return j === sequence.length
}

/**
 * Add a search entry to the front of the given list, removes existing entries based on `name` field.
 */
export function addToSearches(searches, entry) {
  const { name } = entry
  return [entry, ...searches.filter((s) => s.name !== name)]
}
