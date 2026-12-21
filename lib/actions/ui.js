import { createAction } from 'redux-actions'
import { matchPath } from 'react-router'
import { push } from 'connected-react-router'
import coreUtils from '@opentripplanner/core-utils'
import isEqual from 'lodash.isequal'

import { FETCH_STATUS } from '../util/constants'
import {
  getActiveItineraries,
  getModesForActiveAgencyFilter,
  getUiUrlParams
} from '../util/state'
import {
  getConfigLocales,
  getDefaultLocale,
  getMatchingLocaleString
} from '../util/i18n'
import {
  getItineraryView,
  getMapToggleNewItineraryView,
  getPathFromParts,
  isBlank,
  isDefined,
  isDefinedAndNotEqual,
  ItineraryView
} from '../util/ui'
import { loadLocaleData } from '../util/i18n-loader'
import { resolveUrlItineraryIndex } from '../util/itinerary'
import { setNotifyLocale } from '../util/go-mode/notify-i18n'
import { userExistsInDatabase } from '../util/user'
import { writeRaw } from '../util/safe-storage'

import {
  clearActiveSearch,
  clearLocation,
  parseUrlQueryString,
  setActiveSearch
} from './form'
import { createOrUpdateUser } from './user'
import { fetchNearbyFromStopId } from './apiV2'
import { findRouteIfNeeded, findRoutesIfNeeded, setUrlSearch } from './api'
import { MainPanelContent, MobileScreens } from './ui-constants'
import { setActiveItinerary } from './narrative'
import { setMapCenter } from './map'
import { setRouterId } from './config'

const updateLocale = createAction('UPDATE_LOCALE')

const setPanel = createAction('SET_MAIN_PANEL_CONTENT')
export const setMobileScreen = createAction('SET_MOBILE_SCREEN')
export const clearPanel = createAction('CLEAR_MAIN_PANEL')
const viewStop = createAction('SET_VIEWED_STOP')
export const viewNearby = createAction('SET_NEARBY_COORDS')
export const setHoveredStop = createAction('SET_HOVERED_STOP')
export const setHighlightedLocation = createAction('SET_HIGHLIGHTED_LOCATION')
export const viewTrip = createAction('SET_VIEWED_TRIP')
const viewRoute = createAction('SET_VIEWED_ROUTE')
export const toggleAutoRefresh = createAction('TOGGLE_AUTO_REFRESH')
const settingItineraryView = createAction('SET_ITINERARY_VIEW')
export const setPopupContent = createAction('SET_POPUP_CONTENT')
export const setNetworkConnectionLost = createAction(
  'SET_NETWORK_CONNECTION_LOST'
)
export const injectUrlParams = createAction('INJECT_URL_PARAMS')
export const subtractUrlParams = createAction('SUBTRACT_URL_PARAMS')

// This code-less action calls the reducer code
// and thus resets the session timeout.
export const resetSessionTimeout = createAction('RESET_SESSION_TIMEOUT')

export const setMapPickMode = createAction('SET_MAP_PICK_MODE')

/**
 * Rider ask (backlog 3.9): put the map into "pick a point" mode for one end of
 * the trip, so a place with no name — a trailhead, a park entrance, the far
 * side of a lot — can be set by tapping the map instead of typing an address.
 *
 * The mode is redux state rather than component state on purpose: on a phone
 * the location picker is a full screen of its own (mobile/location-search),
 * so the screen that started the pick is gone by the time the rider taps the
 * map. Leaving the full-screen picker is part of starting the pick.
 */
export function startMapPick(locationType) {
  return function (dispatch, getState) {
    const { mobileScreen } = getState().otp.ui
    dispatch(setMapPickMode({ locationType }))
    if (
      mobileScreen === MobileScreens.SET_FROM_LOCATION ||
      mobileScreen === MobileScreens.SET_TO_LOCATION ||
      mobileScreen === MobileScreens.SET_INITIAL_LOCATION
    ) {
      // The map only exists behind the search form screen.
      dispatch(setMobileScreen(MobileScreens.SEARCH_FORM))
    }
  }
}

/**
 * Leave map-pick mode without setting anything.
 */
export function cancelMapPick() {
  return setMapPickMode({ locationType: null })
}
const loadModules = createAction('LOAD_MODULES')
const loadingMessages = createAction('LOADING_MESSAGES')

/**
 * Wrapper function for history#push (or, if specified, replace, etc.)
 * that preserves the current search or, if
 * replaceSearch is provided (including an empty string), replaces the search
 * when routing to a new URL path.
 * @param  {string} url path to route to
 * @param  {string} [replaceSearch] optional search string to replace current one
 * @param  {func}   [routingMethod] the connected-react-router method to execute (defaults to push).
 */
export function routeTo(url, replaceSearch, routingMethod = push) {
  return function (dispatch, getState) {
    // Get search to preserve when routing to new path.
    const { router } = getState()
    const search = router ? router.location.search : window.location.search
    let path = url
    if (replaceSearch || replaceSearch === '') {
      path = `${path}${replaceSearch}`
    } else {
      path = `${path}${search}`
    }
    if (
      routingMethod === push &&
      router &&
      `${router.location.pathname}${router.location.search}` === path
    ) {
      return
    }
    dispatch(routingMethod(path))
  }
}

export function setViewedRoute(payload) {
  return function (dispatch, getState) {
    const { otp } = getState()
    const { viewedRoute } = otp.ui
    if (
      viewedRoute &&
      payload?.routeId === viewedRoute.routeId &&
      (payload?.patternId === viewedRoute.patternId ||
        (!payload?.patternId && !viewedRoute.patternId))
    ) {
      return
    }

    dispatch(viewRoute(payload))

    if (payload?.routeId) {
      const path = getPathFromParts(
        'route',
        payload?.routeId,
        // If a pattern is supplied, include pattern in path
        payload?.patternId && 'pattern',
        payload?.patternId
      )
      dispatch(routeTo(path))
    }
  }
}

export function setViewedTrip(payload) {
  return function (dispatch, getState) {
    const { otp } = getState()
    const { viewedTrip } = otp.ui

    dispatch(viewTrip({ ...viewedTrip, ...payload }))

    if (payload?.tripId) {
      const path = getPathFromParts('trip', payload.tripId)
      dispatch(routeTo(path))
    }
  }
}

/**
 * Sets the main panel content according to the payload (one of the enum values
 * of MainPanelContent) and routes the application to the correct path.
 * @param {number|null} payload MainPanelContent value
 */
export function setMainPanelContent(payload) {
  return function (dispatch, getState) {
    const { otp, router } = getState()
    if (
      otp.ui.mainPanelContent === payload &&
      (payload || router.location.pathname === '/')
    ) {
      // Do nothing if the panel is already set (but do something if changing to main panel
      // and the router path is not at the root (/#/?ui_activeSearch=...).
      // This will guard against over-enthusiastic routing and overwriting current/nested states.
      //
      // null -> null at the root is not an over-enthusiastic route; it is app
      // start-up asking for the panel it is already on, and it happens on every
      // load that restores a query. Warning about it made "Attempt to route
      // from null to null" a fixture of every ride log, where it read as a
      // fault. Say something only when a real transition was refused.
      if (payload != null || otp.ui.mainPanelContent != null) {
        console.warn(
          `Attempt to route from ${otp.ui.mainPanelContent} to ${payload}. Doing nothing`
        )
      }
      return
    }
    dispatch(setPanel(payload))
    switch (payload) {
      case MainPanelContent.ROUTE_VIEWER:
        dispatch(routeTo('/route'))
        break
      case MainPanelContent.NEARBY_VIEW:
        dispatch(routeTo('/nearby'))
        dispatch(viewNearby(null))
        break
      case MainPanelContent.STOP_VIEWER:
        dispatch(routeTo('/stop'))
        break
      case MainPanelContent.TRIP_VIEWER:
      case MainPanelContent.PATTERN_VIEWER:
        break
      default:
        // Clear route, stop, and trip viewer focus and route to root
        dispatch(viewRoute(null))
        dispatch(viewStop(null))
        dispatch(viewTrip(null))
        if (router.location.pathname !== '/') dispatch(routeTo('/'))
        break
    }
  }
}

export function setViewedNearbyCoords(payload) {
  return function (dispatch, getState) {
    const { router } = getState()
    const { search } = router.location
    if (!payload) return
    dispatch(viewNearby(payload))
    const path = getPathFromParts(
      'nearby',
      [payload.lat, payload.lon].join(',')
    )
    const searchPath =
      search !== ''
        ? `${search}&entityId=${payload.gtfsId || payload.id}`
        : `?entityId=${payload.gtfsId || payload.id}`
    dispatch(
      routeTo(path, payload.gtfsId || payload.id ? searchPath : undefined)
    )
  }
}

// Stop/Route/Trip Viewer actions
export function setViewedStop(payload, viewer = 'nearby') {
  return function (dispatch, getState) {
    // payload.stopId may be undefined, which is ok as will be ignored by getPathFromParts
    // redirect to the nearby view if we want to view this stop in the nearby view
    if (payload) {
      if (viewer === 'nearby') {
        if (payload?.lat && payload?.lon) {
          dispatch(setViewedNearbyCoords(payload))
        } else {
          dispatch(fetchNearbyFromStopId(payload?.stopId))
        }
      } else {
        dispatch(viewStop(payload))
        const path = getPathFromParts('schedule', payload?.stopId)
        dispatch(routeTo(path))
      }
    } else {
      // A null payload means "close the stop viewer", and until now it did
      // nothing at all: every caller that passed null (go-mode's
      // returnToGoMode among them) left ui.viewedStop exactly as it found it.
      dispatch(viewStop(null))
    }
  }
}

/**
 * A stop tapped from inside an itinerary (TransitLegSubheader's "View stop").
 *
 * Normally the app closes the main panel and hands the rider the nearby view.
 * Under Go Mode that is unreachable: the tracking screen is a fixed
 * full-screen layer (z-index 1000) and the desktop layout does not render the
 * main panel at all while a trip is running, so the rider taps their next
 * boarding stop and nothing appears to happen. Rider ask #39, 2026-08-27:
 * a "next bus" view on the trip when a connection is missed.
 *
 * So mid-trip, set `ui.viewedStop` directly — the state the app's own
 * StopScheduleViewer reads — and let the Go Mode layer render that viewer over
 * the trip. Deliberately NOT setViewedStop(payload, 'stop'): that also pushes
 * `/schedule/<id>` onto the history, and re-routing the URL out from under a
 * live trip is how a mid-ride tap turns into a re-mounted trip. `inGoMode`
 * marks who asked, so the mobile shell leaves the trip screen up instead of
 * replacing it (a stop reached from the app menu still opens full-screen, as
 * it always has).
 */
export function viewStopFromItinerary(payload) {
  return function (dispatch, getState) {
    const { goMode } = getState().otp
    if (goMode?.isActive && !goMode?.ui?.backgrounded) {
      dispatch(viewStop({ ...payload, inGoMode: true }))
      return
    }
    dispatch(setMainPanelContent(null))
    dispatch(setViewedStop(payload))
  }
}

/**
 * A trip tapped from inside an itinerary (a transit leg's "View trip").
 *
 * Normally the app opens the trip viewer through setMainPanelContent
 * (TRIP_VIEWER) and routes to /trip/<id>. Under Go Mode that is unreachable:
 * the tracking screen is a fixed full-screen layer and the desktop layout
 * does not render the main panel at all while a trip runs, so the rider taps
 * "info trajet" in the trip sheet, nothing appears, and the panel latches on
 * TRIP_VIEWER — every later tap then hits the setMainPanelContent guard
 * ("Attempt to route from 9 to 9. Doing nothing") and is ignored.
 *
 * Mirroring viewStopFromItinerary: mid-trip, set ui.viewedTrip directly, marked
 * inGoMode, and let the Go Mode layer render the trip viewer over the live
 * trip. Deliberately no setMainPanelContent and no routeTo: re-routing the URL
 * out from under a live trip is how a mid-ride tap turns into a re-mounted
 * trip, and leaving the main panel alone keeps the app's normal trip viewer
 * untouched for when Go Mode is over.
 */
export function viewTripFromItinerary(payload) {
  return function (dispatch, getState) {
    const { goMode } = getState().otp
    if (goMode?.isActive && !goMode?.ui?.backgrounded) {
      dispatch(viewTrip({ ...payload, inGoMode: true }))
      return
    }
    dispatch(setViewedTrip(payload))
    dispatch(setMainPanelContent(MainPanelContent.TRIP_VIEWER))
  }
}

/**
 * Split the path id into its parts (according to specified delimiter). Parse
 * numbers if detected.
 */
function idToParams(id, delimiter = ',') {
  return id.split(delimiter).map((s) => (isNaN(s) ? s : Number(s)))
}

const updateRouteViewerFilter = createAction('UPDATE_ROUTE_VIEWER_FILTER')
/**
 * Updates the route viewer filter
 * @param {*} filter Object which includes either agency, mode, and/or search
 */
export function setRouteViewerFilter(filter) {
  return async function (dispatch, getState) {
    dispatch(updateRouteViewerFilter(filter))

    // If we're changing agency, and have a mode selected,
    // ensure that the mode filter doesn't select non-existent modes!
    const state = getState()
    const activeModeFilter = state.otp.ui.routeViewer.filter.mode
    const routesFetchStatus = state.otp.transitIndex.routesFetchStatus
    if (
      filter.agency &&
      activeModeFilter &&
      routesFetchStatus === FETCH_STATUS.FETCHED &&
      !getModesForActiveAgencyFilter(state).includes(
        activeModeFilter.toUpperCase()
      )
    ) {
      // If invalid mode is selected, reset mode
      dispatch(updateRouteViewerFilter({ mode: null }))
    }
  }
}

/**
 * Updates the route viewer filter from URL params.
 */
function setRouteViewerFilterFromUrl() {
  return function (dispatch, getState) {
    const { rvAgency, rvMode, rvSearch } = getState().router.location.query
    if (rvAgency || rvMode || rvSearch) {
      // The URL parameters need to be decoded, otherwise they will mismatch the dropdown contents.
      dispatch(
        setRouteViewerFilter({
          agency: rvAgency && decodeURIComponent(rvAgency),
          mode: rvMode && decodeURIComponent(rvMode),
          search: rvSearch && decodeURIComponent(rvSearch)
        })
      )
    }
  }
}

/**
 * Checks URL and redirects app to appropriate content (e.g., viewed
 * route or stop).
 */
export function matchContentToUrl(map, location) {
  // eslint-disable-next-line complexity
  return async function (dispatch, getState) {
    // This is a bit of a hack to make up for the fact that react-router does
    // not always provide the match params as expected.
    // https://github.com/ReactTraining/react-router/issues/5870#issuecomment-394194338
    const root = location.pathname.split('/')[1]
    const match = matchPath(location.pathname, {
      exact: false,
      path: `/${root}/:id`,
      strict: false
    })
    const id = match?.params?.id
    const [lat, lon] = root === 'nearby' && id ? idToParams(id) : []
    switch (root) {
      case 'route': {
        dispatch(setViewedStop(null))
        dispatch(setRouteViewerFilterFromUrl())
        await dispatch(findRoutesIfNeeded())

        if (id) {
          dispatch(findRouteIfNeeded({ routeId: id }))

          // Check for pattern "submatch"
          const subMatch = matchPath(location.pathname, {
            exact: true,
            path: `/${root}/:id/pattern/:patternId`,
            strict: false
          })
          const patternId = subMatch?.params?.patternId
          // patternId may be undefined, which is OK as the route will still be routed
          dispatch(setViewedRoute({ patternId, routeId: id }))
          dispatch(
            setMainPanelContent(
              patternId
                ? MainPanelContent.PATTERN_VIEWER
                : MainPanelContent.ROUTE_VIEWER
            )
          )
        } else {
          dispatch(setViewedRoute(null))
          dispatch(setMainPanelContent(MainPanelContent.ROUTE_VIEWER))
        }
        break
      }
      case 'schedule':
        if (id) {
          dispatch(setViewedStop({ stopId: id }, 'stop'))
        } else {
          dispatch(setViewedStop(null))
          dispatch(setMainPanelContent(MainPanelContent.STOP_VIEWER))
        }
        break
      case 'stop':
        if (id) {
          // this will cause nearby view to look up the stop lat and lon
          dispatch(fetchNearbyFromStopId(id))
          dispatch(setMainPanelContent(MainPanelContent.NEARBY_VIEW))
        }
        break
      case 'nearby':
        if (lat && lon) {
          dispatch(setViewedNearbyCoords({ lat, lon }))
        } else {
          const { from, to } = getState().otp.currentQuery
          if (from) {
            dispatch(setViewedNearbyCoords(from))
          } else if (to) {
            dispatch(setViewedNearbyCoords(to))
          }

          dispatch(setMainPanelContent(MainPanelContent.NEARBY_VIEW))
        }
        dispatch(setViewedRoute(null))
        break
      case 'trip':
        dispatch(setViewedStop(null))
        if (id) {
          dispatch(setViewedTrip({ tripId: id }))
          dispatch(setMainPanelContent(MainPanelContent.TRIP_VIEWER))
        } else {
          dispatch(setViewedTrip(null))
          dispatch(setMainPanelContent(null))
        }
        break
      case 'start':
      case '@': {
        // Parse comma separated params (ensuring numbers are parsed correctly).
        let [lat, lon, zoom, routerId] = id ? idToParams(id) : []
        if (!lat || !lon) {
          // Attempt to parse path if lat/lon not found. (Legacy UI otp.js used
          // slashes in the pathname to specify lat, lon, etc.)
          // prettier-ignore
          [, , lat, lon, zoom, routerId] = idToParams(location.pathname, '/')
        }
        console.log(lat, lon, zoom, routerId)
        // Update map location/zoom and optionally override router ID.
        if (+lat && +lon) dispatch(setMapCenter(map, { lat, lon }))
        // If router ID is provided, override the default routerId.
        if (routerId) dispatch(setRouterId(routerId))
        dispatch(setMainPanelContent(null))
        break
      }
      // For any other route path, just revert to default panel.
      default:
        dispatch(setMainPanelContent(null))
        break
    }
  }
}

const recordPopstateItineraryRestore = createAction(
  'POPSTATE_ITINERARY_RESTORE'
)

/**
 * Event listener for responsive webapp that handles a back button press and
 * sets the active search and itinerary according to the URL query params.
 */
export function handleBackButtonPress(e) {
  return function (dispatch, getState) {
    const state = getState()
    const { activeSearchId } = state.otp
    const uiUrlParams = getUiUrlParams(state)
    // Get new search ID from URL after back button pressed.
    // console.log('back button pressed', e)
    const urlParams = coreUtils.query.getUrlParams()
    const previousSearchId = urlParams.ui_activeSearch
    const previousItinIndex = isDefined(urlParams.ui_activeItinerary)
      ? urlParams.ui_activeItinerary
      : -1
    const previousSearch = state.otp.searches[previousSearchId]
    if (previousSearch) {
      // If back button pressed and active search has changed, set search to
      // previous search ID.
      if (activeSearchId && activeSearchId !== previousSearchId) {
        dispatch(setActiveSearch(previousSearchId))
      } else {
        // Resolve the entry's itinerary BY KEY, the way the results list's own
        // restore does (narrative-itineraries componentDidUpdate). The raw
        // position is stale after any re-plan: on 2026-09-30 (muomy26h-g1zujp)
        // the entry read ui_activeItinerary=42 with key 1:1273254@29846746,
        // the re-planned list held that trip at 44 (as @29846751, its start
        // minute moved), the list restored 44 and this handler restored "42"
        // — 94 alternating SET_ACTIVE_ITINERARY in 130 s until the app died
        // (backlog 37.1). Comparing resolved positions makes the two agree.
        const activeSearch = state.otp.searches[activeSearchId || '']
        const rawIndex = Number(previousItinIndex)
        const resolved =
          previousItinIndex === -1 || previousItinIndex === '-1'
            ? -1
            : resolveUrlItineraryIndex({
                itineraries: getActiveItineraries(state),
                key: urlParams.ui_activeItineraryKey,
                pending: activeSearch?.pending > 0,
                urlIndex: rawIndex
              })
        // Recording only (no reducer): which history entry a popstate landed
        // on whenever its raw position disagrees with the selection. On 09-30
        // the stream could not say which write raised the loop's popstates —
        // the sink's href is per upload batch, not per record — so this
        // carries the entry and the history depth with it (37.1 part v).
        if (isDefinedAndNotEqual(uiUrlParams.ui_activeItinerary, rawIndex)) {
          dispatch(
            recordPopstateItineraryRestore({
              active: uiUrlParams.ui_activeItinerary,
              historyLength:
                typeof window !== 'undefined'
                  ? window.history?.length
                  : undefined,
              resolved,
              urlIndex: previousItinIndex,
              urlKey: urlParams.ui_activeItineraryKey
            })
          )
        }
        if (
          resolved !== null &&
          isDefinedAndNotEqual(uiUrlParams.ui_activeItinerary, resolved)
        ) {
          // Active itinerary has changed. The key travels with it so the
          // history entry keeps naming the trip the rider chose there, not
          // whatever that position holds now (backlog 23.5). A popstate has
          // already landed on its entry, so the URL write replaces it rather
          // than pushing a new one (37.1).
          dispatch(
            setActiveItinerary(
              {
                index: resolved,
                key:
                  resolved === -1 ? undefined : urlParams.ui_activeItineraryKey
              },
              true
            )
          )
        }
      }
    } else {
      // The back button was pressed, but there was no corresponding search
      // found for the previous search ID. Derive search from URL params.
      if (!previousSearchId && activeSearchId) {
        // There is no search ID. Clear active search and from/to
        dispatch(clearActiveSearch())
        dispatch(clearLocation({ type: 'from' }))
        dispatch(clearLocation({ type: 'to' }))
      } else if (previousSearchId) {
        console.warn(
          `No search found in state history for search ID: ${previousSearchId}. Replanning...`
        )
        // Set query to the params found in the URL and perform routing query
        // for search ID.
        // Also, we don't want to update the URL here because that will funk with
        // the browser history.
        dispatch(parseUrlQueryString(urlParams))
      }
    }
  }
}

/**
 * Sets the itinerary view state (see values above) in the URL params
 * (currently only used in batch results).
 */
export function setItineraryView(value) {
  return function (dispatch, getState) {
    if (coreUtils.ui.isMobile()) {
      const urlParams = coreUtils.query.getUrlParams()

      // If the itinerary value is changed,
      // set the desired ui query param (even if LIST, so it replaces the current value)
      // and store the current view as previousItineraryView.
      if (value !== getItineraryView(urlParams)) {
        urlParams.ui_itineraryView = value

        dispatch(setUrlSearch(urlParams))
        dispatch(settingItineraryView(value))
      }
    } else {
      // Don't set/use the ui_itineraryView in desktop mode.
      dispatch(settingItineraryView(value))
    }
  }
}

/**
 * Switch the mobile batch results view between full map view and the split state
 * (itinerary list or itinerary leg view) that was in place prior.
 */
export function toggleBatchResultsMap() {
  return function (dispatch, getState) {
    const urlParams = coreUtils.query.getUrlParams()
    const itineraryView = getItineraryView(urlParams)

    const newView = getMapToggleNewItineraryView(itineraryView)
    dispatch(setItineraryView(newView))
  }
}

/**
 * Takes the user back to the mobile search screen in mobile views (the
 * results screen's Edit button).
 *
 * The search is KEPT (backlog 70.1). Edit used to clear it, and on
 * 2026-10-20 16:02:26 and 16:02:40 (session mvh5pg8t-ypn5ph) the rider tapped
 * Edit only to look at what they had asked for: both times the search still
 * loading was thrown away — the follow-up passes skip a search that is not
 * the active one (api-utils.ts) — and had to be run again. The form offers
 * "Back to results" while its query still asks for this search; Plan with a
 * changed query replaces it, and a changed place clears it (formChanged).
 */
export function showMobileSearchScreen() {
  return function (dispatch, getState) {
    // Leave the results as a list, so "Back to results" lands on the list
    // rather than an expanded map.
    dispatch(setItineraryView(ItineraryView.LIST))
    dispatch(setMobileScreen(MobileScreens.SEARCH_FORM))
  }
}

/**
 * Sets the locale to the specified value and loads the corresponding messages.
 * If the specified locale is null, fall back to the defaultLocale
 * set in the configuration.
 * Also update the lang attribute on the root <html> element for accessibility.
 * If the locale is updated, reload the page to apply the new locale.
 * @param {string} locale The locale to set, e.g., 'en-US'.
 * @param {boolean} isUpdatingLocale If true, reload the page to apply the new locale.
 *                                   This is used when the locale is updated
 *                                   from the locale selector. This prevents
 *                                   an infinite loop of locale updates
 *                                   when the locale is set from the initial
 *                                   page load.
 */
export function setLocale(
  locale,
  isUpdatingLocale = false,
  forceUpdate = false
) {
  return async function (dispatch, getState) {
    const { otp, user } = getState()
    const { config, ui } = otp
    const { loggedInUser } = user
    const { language: customMessages } = config
    const configLocales = getConfigLocales(customMessages)
    const matchedLocale = getMatchingLocaleString(
      locale || getDefaultLocale(config, loggedInUser),
      'en-US',
      configLocales
    )
    if (matchedLocale !== ui.locale || forceUpdate) {
      const messages = await loadLocaleData(
        matchedLocale,
        customMessages,
        ui.loadedModules
      )

      // Update the redux state, only with a matched locale
      dispatch(updateLocale({ locale: matchedLocale, messages }))

      // Go Mode's alert copy formats outside React — the notification builders
      // are called from the Go Mode tick, which has no IntlProvider above it —
      // so the same pair is registered for it here (backlog 12.23). Beside the
      // dispatch on purpose: one place changes the locale, one place tells
      // both consumers.
      setNotifyLocale(matchedLocale, messages)

      // Update the lang attribute in the root <html> element.
      document.documentElement.lang = matchedLocale

      // Through safe-storage (75.12): a refused write threw here, before the
      // logged-in user's preferredLocale was saved and before the reload.
      writeRaw('lang', matchedLocale)

      if (userExistsInDatabase(loggedInUser)) {
        loggedInUser.preferredLocale = matchedLocale
        await dispatch(createOrUpdateUser(loggedInUser))
      }

      if (isUpdatingLocale) {
        window.location.reload()
      }
    }
  }
}

export function areModulesLoaded(state, appModules) {
  const { loadedModules, loadingMessages = false } = state.otp.ui
  return (
    !loadingMessages &&
    appModules.every((appModule) => loadedModules.has(appModule))
  )
}

export function loadAppModules(appModules) {
  return async function (dispatch, getState) {
    const state = getState()
    if (!state.otp.ui.loadingMessages && !areModulesLoaded(state, appModules)) {
      try {
        dispatch(loadingMessages(true))
        dispatch(loadModules(appModules))
        await dispatch(setLocale(state.otp.ui.locale, false, true))
      } finally {
        dispatch(loadingMessages(false))
      }
    }
  }
}

const updateNearbyViewFilter = createAction('UPDATE_NEARBY_VIEW_FILTER')

export function setNearbyViewFilter(filter) {
  return function (dispatch) {
    dispatch(updateNearbyViewFilter(filter))
  }
}

/**
 * Start over by setting the initial URL and resetting (reloading) the page.
 * Note: This code is slightly different from the code behind the "Start Over" menu/button
 * in the sense that it preserves the initial URL with original query parameters.
 */
export function startOverFromInitialUrl() {
  return function (dispatch, getState) {
    const { initialUrl } = getState().otp
    window.location.href = initialUrl
  }
}

export function syncUrlToParams(params) {
  return function (dispatch, getState) {
    // Append filter params to existing search params.
    const urlParams = coreUtils.query.getUrlParams()
    const previousParams = getState().otp.ui.injectedUrlParams

    // If the URL params are already present (e.g. user is reloading the page), do nothing.
    // If the props params have changed, update the URL.
    // If the value of a props parameter is null/undefined/blank, remove that from URL parameters.
    let altered = false
    Object.keys(params).forEach((key) => {
      const newValue = params[key]
      const newParam = isBlank(newValue) ? undefined : newValue
      const urlParamMissing =
        !(key in urlParams) && newParam !== undefined && newParam !== null
      const urlParamNeedsUpdating =
        key in urlParams &&
        key in previousParams &&
        previousParams[key] !== params[key]

      if (urlParamMissing || urlParamNeedsUpdating) {
        urlParams[key] = newParam
        altered = true
      }
    })

    if (altered) {
      dispatch(injectUrlParams(params))
      dispatch(setUrlSearch(urlParams, true))
    }
  }
}
