/* eslint-disable react/prop-types */
import { connect, useSelector } from 'react-redux'
import { createSelector } from 'reselect'
import { differenceInDays } from 'date-fns'
import { FormattedMessage, injectIntl } from 'react-intl'
import { isFlex, isTransitLeg } from '@opentripplanner/core-utils/lib/itinerary'
import clone from 'clone'
import coreUtils from '@opentripplanner/core-utils'
import PropTypes from 'prop-types'
import React, { Component, useEffect, useState } from 'react'
import Skeleton, { SkeletonTheme } from 'react-loading-skeleton'

import * as uiActions from '../../actions/ui'
import {
  applyRouteLockToItineraries,
  itineraryMatchesLock,
  routeLockIds,
  routeLockScope,
  routeLockText
} from '../../util/route-lock'
import {
  catchableCard,
  catchableFromMinute,
  catchableRows,
  departedBeforeMinute,
  earliestNonFill,
  everyTripHasLeft,
  makeStartTime,
  sameTransitStops,
  sortArriveByRows
} from '../../util/arrive-by-catchable'
import { ComponentContext } from '../../util/contexts'
import {
  demoteTokenTransitHops,
  getFirstLegStartTime,
  itinerariesAreEqual,
  resolveUrlItineraryIndex,
  sortStartTimes
} from '../../util/itinerary'
import { fetchBoardPlatforms } from '../../actions/leg-platform'
import { fillRouteRowTimetables } from '../../actions/route-row-timetable'
import {
  getActiveFieldTripRequest,
  getActiveItineraries,
  getActiveSearch,
  getActiveSearchErrors,
  getRealtimeEffects,
  getVisibleItineraryIndex,
  sortItineraries,
  sortItinerariesInPlaceIfNeeded
} from '../../util/state'
import { getItineraryView, isDefined, ItineraryView } from '../../util/ui'
import { grey } from '../util/colors'
import { isTnDark } from '../../util/tn-theme'
import {
  logItineraryVariantRows,
  setActiveItinerary,
  setActiveLeg,
  setActiveStep,
  setVisibleItinerary,
  updateItineraryFilter
} from '../../actions/narrative'
import { summarizeQuery } from '../form/user-settings-i18n'
import InvisibleA11yLabel from '../util/invisible-a11y-label'
import PageTitle from '../util/page-title'

import * as S from './styled'
import { getFirstTransitLegStop } from './metro/attribute-utils'
import { getItineraryDescription } from './default/itinerary-description'
import ArriveByEmptyState from './arrive-by-empty-state'
import BikeExploreSwitch from './bike-explore-switch'
import ErrorRenderer from './metro/metro-error-renderer'
import Loading from './loading'
import MapExpansionButton from './map-expansion-button'
import NarrativeItinerariesHeader from './narrative-itineraries-header'
import SearchPendingLine, { getSearchPendingKind } from './search-pending-line'

function mergeItineraries(
  itineraries,
  defaultFareType,
  mergeByRouteSignature = false
) {
  const mergedItineraries = itineraries
    // Every row in the accumulator is this merge's own copy (each input is
    // cloned on the way in, just below), so the accumulator is mutated in
    // place. It used to be deep-cloned once per input, legs and geometry
    // included: O(n²) whole itineraries, 44 s (jest) for a 185-itinerary
    // search, re-run on every timetable fill (66.1). That clone kept the
    // sharing between rows intact, so dropping it changes nothing.
    .reduce((updatedItineraries, cur) => {
      const updatedItinerary = clone(cur)

      // A departure folds into a row only when it leaves within a day of the
      // row's own departure: a time a day away is not another time for that
      // row, so it starts a row of its own. This used to be measured from NOW
      // (upstream's "only process itineraries less than 24 hours in the
      // future"), and a duplicate that failed it was neither folded nor kept
      // as a row — dropped. Every search more than a day ahead lost all but
      // one departure per route: 44 of 48 transit itineraries for a Saturday
      // 10:00 search made on Thursday (75.6). The day test runs first because
      // it is the cheap one (66.1).
      const duplicateIndex = updatedItineraries.findIndex(
        (itin) =>
          differenceInDays(cur.startTime, itin.startTime) === 0 &&
          itinerariesAreEqual(itin, cur, defaultFareType, mergeByRouteSignature)
      )
      // If no duplicate, push full itinerary to output
      if (duplicateIndex === -1 || cur.legs.some(isFlex)) {
        updatedItineraries.push(updatedItinerary)
      } else {
        const duplicateFoundItin = updatedItineraries[duplicateIndex]
        // TODO: MERGE ROUTE NAMES

        // Add only new start time to existing itinerary.
        // The existing itinerary is the earliest between
        // this itinerary (updatedItinerary) and duplicateItin.
        // This is because alternate routes are only added to the first non-duplicate itinerary,
        // and we show alternate routes for the first (i.e. earliest) non-duplicate itinerary found.
        let duplicateItin = duplicateFoundItin
        let itinCopyToAdd = updatedItinerary
        // A run the row's "Other stops" looked up (backlog 21.5) is an
        // alternative TO the row, never the row: a get-on stop further up
        // the line leaves earlier and would otherwise take the row over
        // under the rider's thumb, right after they tapped it.
        // The same holds for a departure the stop's timetable filled in
        // (backlog 36.1): the row's shown arrival stays a returned one.
        if (
          duplicateFoundItin.startTime > updatedItinerary.startTime &&
          !updatedItinerary.otherStopsLookup &&
          !updatedItinerary.timetableFill
        ) {
          duplicateItin = updatedItinerary
          // The row changed hands; the group it had collected comes along,
          // with the new representative at its head.
          duplicateItin.sameShapeVariants = [
            updatedItinerary,
            ...(
              duplicateFoundItin.sameShapeVariants || [duplicateFoundItin]
            ).filter((variant) => variant.index !== updatedItinerary.index)
          ]
          // ...and so do its departure times, re-chosen against the NEW
          // representative's stops: the old list was filtered against the
          // old representative, which may have alighted elsewhere (28.4).
          // The old representative itself is itinCopyToAdd, added below.
          duplicateItin.allStartTimes = []
          duplicateItin.sameShapeVariants.forEach((variant) => {
            if (
              variant !== duplicateFoundItin &&
              sameTransitStops(duplicateItin, variant) &&
              !duplicateItin.allStartTimes.find(
                (time) => getFirstLegStartTime(time.legs) === variant.startTime
              )
            ) {
              duplicateItin.allStartTimes.push(makeStartTime(variant))
            }
          })
          updatedItineraries[duplicateIndex] = updatedItinerary
          itinCopyToAdd = duplicateFoundItin
        }

        if (!duplicateItin.allStartTimes) {
          duplicateItin.allStartTimes = [makeStartTime(duplicateItin)]
        }
        // Every itinerary that folded into this row, representative first.
        // allStartTimes above keeps at most one entry per departure minute,
        // which is right for a list of times but loses same-shape variants
        // that leave together and differ only in where they put the rider
        // down (a 4.2 vs 6.3 mile closing bike). Those are exactly what the
        // drill-down exists to show, so they are kept here unfiltered.
        if (!duplicateItin.sameShapeVariants) {
          duplicateItin.sameShapeVariants = [duplicateItin]
        }
        if (
          !duplicateItin.sameShapeVariants.some(
            (variant) => variant.index === itinCopyToAdd.index
          )
        ) {
          duplicateItin.sameShapeVariants.push(itinCopyToAdd)
        }
        // Only add new time if it doesn't already exist. It would be better to use
        // the uniqueness feature of Set, but unfortunately objects are never equal.
        // A run that boards or alights at another stop is not another time
        // for this row: it stays in sameShapeVariants only (backlog 28.4).
        // This compares against duplicateItin, which is the NEW
        // representative when the row changed hands above.
        if (
          sameTransitStops(duplicateItin, itinCopyToAdd) &&
          !duplicateItin.allStartTimes.find(
            (time) =>
              getFirstLegStartTime(time.legs) === itinCopyToAdd.startTime
          )
        ) {
          duplicateItin.allStartTimes.push(makeStartTime(itinCopyToAdd))
        }

        // Some legs will be the same, but have a different route
        // This map catches those and stores the alternate routes so they can be displayed
        duplicateItin.legs = duplicateItin.legs.map((leg, index) => {
          const newLeg = clone(leg)
          const curLeg = itinCopyToAdd.legs[index]
          const curLegRouteId = curLeg?.routeId
          if (
            curLegRouteId &&
            leg?.routeId &&
            leg?.routeId !== curLegRouteId &&
            // Shape-based merging (mergeByRouteSignature) no longer requires
            // the two leg arrays to line up index-for-index, so a differing
            // number of access legs can put a bus opposite a train here.
            // Only a same-mode pair is a real alternate route.
            curLeg?.mode === leg?.mode
          ) {
            if (!newLeg.alternateRoutes) {
              newLeg.alternateRoutes = {}
            }
            newLeg.alternateRoutes[curLegRouteId] = {
              // We save the entire leg to the alternateRoutes object so in
              // the future, we can draw the leg on the map as an alternate route
              ...curLeg
            }
          }
          return newLeg
        })
      }
      return updatedItineraries
    }, [])
    .map((itin) => {
      // Sort allStartTimes if defined,
      // and display the earliest itinerary in each group.
      if (itin.allStartTimes?.length) {
        const sortedTimes = sortStartTimes(itin.allStartTimes)
        // The earliest departure OTP returned represents the row, never one
        // the timetable filled in ahead of it (backlog 36.1).
        const firstItinerary = earliestNonFill(sortedTimes).itinerary
        firstItinerary.allStartTimes = sortedTimes
        return firstItinerary
      } else {
        return itin
      }
    })

  // Add allStartTime info from mergedItineraries to the original itineraries.
  //
  // Every itinerary that folded into a row gets the row's variants (so the
  // "Other stops" control is still there once the rider has switched the
  // card to another pair) and, as its own "You leave" links, the departures
  // of ITS get-on / get-off pair — not the representative's. Before this a
  // run reached from "Other stops" had no allStartTimes at all and the card
  // showed a single time (found on the 2026-09-23 build of backlog 21.5).
  const allItineraries = itineraries.map((itin, index) => {
    const row = mergedItineraries.find(
      (itn) =>
        itn.sameShapeVariants?.some((variant) => variant.index === index) ||
        itn.allStartTimes?.some((st) => st.itinerary.index === index)
    )
    if (!row) return { ...itin, index }
    const self =
      row.sameShapeVariants?.find((variant) => variant.index === index) ||
      (row.index === index ? row : null)
    let allStartTimes = row.allStartTimes
    if (self && row.sameShapeVariants?.length) {
      const times = []
      row.sameShapeVariants.forEach((variant) => {
        if (
          sameTransitStops(self, variant) &&
          !times.find(
            (time) => getFirstLegStartTime(time.legs) === variant.startTime
          )
        ) {
          times.push(makeStartTime(variant))
        }
      })
      if (times.length) allStartTimes = sortStartTimes(times)
    }
    return {
      ...itin,
      allStartTimes,
      index,
      sameShapeVariants: row.sameShapeVariants
    }
  })

  return {
    allItineraries,
    mergedItineraries
  }
}

// Merged lists by the itineraries array they were built from (66.4). This was
// lodash.memoize, whose Map never evicts: every ROUTING_RESPONSE and timetable
// fill is a new array, so the session kept every merged list it ever built
// (5-5.75 MB each, ~17 per search). A WeakMap lets a list go with the array
// that keyed it. Like memoize, only the first argument is the key.
const mergedByItineraries = new WeakMap()

export function doMergeItineraries(
  itineraries,
  defaultFareType,
  mergeByRouteSignature = false
) {
  if (itineraries === null || typeof itineraries !== 'object') {
    return mergeItineraries(itineraries, defaultFareType, mergeByRouteSignature)
  }
  let merged = mergedByItineraries.get(itineraries)
  if (!merged) {
    merged = mergeItineraries(
      itineraries,
      defaultFareType,
      mergeByRouteSignature
    )
    mergedByItineraries.set(itineraries, merged)
  }
  return merged
}

/**
 * Count, for the debug stream, what the rows on screen are actually offering:
 * how many result rows there are, how many of them carry a variants control,
 * how many itineraries folded into each, and how many rows offer a CHOICE OF
 * BOARDING STOP — the thing the rider was hunting for on 2026-09-15 (16.6).
 *
 * Integers only, and no stop names: this goes out on every search of every
 * ride, the payload must stay far under the log's size cap, and a stop name is
 * the rider's location.
 */
export function summariseVariantRows(mergedItineraries) {
  const rows = mergedItineraries || []
  const variantCounts = rows.map((itin) => itin?.sameShapeVariants?.length || 0)
  let rowsWithStopChoice = 0
  rows.forEach((itin) => {
    const variants = itin?.sameShapeVariants
    if (!variants || variants.length < 2) return
    const stops = new Set(
      variants.map((variant) => getFirstTransitLegStop(variant)).filter(Boolean)
    )
    if (stops.size > 1) rowsWithStopChoice++
  })
  return {
    rows: rows.length,
    rowsWithStopChoice,
    rowsWithVariants: variantCounts.filter((count) => count > 1).length,
    variantCounts
  }
}

// Lives in util/itinerary so the popstate restorer (actions/ui.js) can use the
// same resolution without importing this component (backlog 37.1).
export { resolveUrlItineraryIndex }

// FIXME: move to typescript once shared types exist
class NarrativeItineraries extends Component {
  static propTypes = {
    activeItinerary: PropTypes.number,
    activeLeg: PropTypes.object,
    activeSearch: PropTypes.object,
    activeStep: PropTypes.object,
    closedStops: PropTypes.object,
    containerStyle: PropTypes.object,
    customBatchUiBackground: PropTypes.bool,
    departedBefore: PropTypes.number,
    enabledSortModes: PropTypes.object,
    fetchBoardPlatforms: PropTypes.func,
    fillRouteRowTimetables: PropTypes.func,
    itineraries: PropTypes.array,
    itineraryIsExpanded: PropTypes.bool,
    logVariantRows: PropTypes.func,
    mapExpanded: PropTypes.bool,
    modes: PropTypes.object,
    pending: PropTypes.bool,
    popupTarget: PropTypes.string,
    realtimeEffects: PropTypes.object,
    renderSkeletons: PropTypes.bool,
    searchPendingKind: PropTypes.string,
    setActiveItinerary: PropTypes.func,
    setActiveLeg: PropTypes.func,
    setActiveStep: PropTypes.func,
    setItineraryView: PropTypes.func,
    setPopupContent: PropTypes.func,
    setVisibleItinerary: PropTypes.func,
    showDetails: PropTypes.bool,
    showHeaderText: PropTypes.bool,
    sort: PropTypes.object,
    timeFormat: PropTypes.string,
    updateItineraryFilter: PropTypes.func,
    visibleItinerary: PropTypes.number
  }

  static contextType = ComponentContext

  /** Last variant-count signature written to the debug stream. */
  _loggedVariantSignature = null

  /** One-entry memo for _catchableCard. */
  _card = { input: null, keepStart: null, minute: null, output: null }

  /**
   * The minute the open card was opened and the departure it was on, or null
   * when no leave-now / depart-at card for today is open. Kept here, not on
   * the card: a tap on a time re-mounts the card (82.2).
   */
  _opened = null

  /**
   * The selected card without the departures that have already left. On an
   * arrive-by search for today they go as they leave (79.1). On a leave-now
   * or depart-at search only those gone when the card opened are left out:
   * one that leaves while it is open stays in its place, greyed, until the
   * card is opened again, so no button moves under the finger (82.2). The
   * same object comes back until the card or the cutoff changes, so the card
   * is not re-rendered for nothing.
   */
  _catchableCard = (itinerary) => {
    const { departedBefore, itineraryIsExpanded, nowMinute } = this.props
    if (!itineraryIsExpanded || departedBefore == null) {
      this._opened = null
    } else if (!this._opened && itinerary?.legs?.length) {
      this._opened = {
        keepStart: getFirstLegStartTime(itinerary.legs),
        minute: departedBefore
      }
    }
    const minute = this._opened ? this._opened.minute : nowMinute
    const keepStart = this._opened?.keepStart
    const memo = this._card
    if (
      memo.input !== itinerary ||
      memo.minute !== minute ||
      memo.keepStart !== keepStart
    ) {
      this._card = {
        input: itinerary,
        keepStart,
        minute,
        output: catchableCard(itinerary, minute, keepStart)
      }
    }
    return this._card.output
  }

  _setActiveLeg = (index, leg) => {
    const { activeLeg, setActiveLeg, setItineraryView } = this.props
    const isSameLeg = activeLeg === index
    if (isSameLeg) {
      // If clicking on the same leg again, reset it to null,
      // and show the full itinerary (both desktop and mobile view)
      setActiveLeg(null, null)
      setItineraryView(ItineraryView.ITINERARY_OPEN)
    } else {
      // Focus on the newly selected leg.
      setActiveLeg(index, leg)
      setItineraryView(ItineraryView.LEG)
    }
  }

  _toggleDetailedItinerary = () => {
    const { setActiveLeg, setItineraryView, showDetails } = this.props
    const newView = showDetails
      ? ItineraryView.LIST
      : ItineraryView.ITINERARY_OPEN
    setItineraryView(newView)
    // Reset the active leg.
    setActiveLeg(null, null)
  }

  _onSortChange = (type) => {
    const { sort, updateItineraryFilter } = this.props
    updateItineraryFilter({ sort: { ...sort, type } })
  }

  _onSortDirChange = () => {
    const { sort, updateItineraryFilter } = this.props
    const direction = sort.direction === 'ASC' ? 'DESC' : 'ASC'
    updateItineraryFilter({ sort: { ...sort, direction } })
  }

  _onViewAllOptions = () => {
    const { itineraryIsExpanded, setActiveItinerary } = this.props

    setActiveItinerary({ index: -1 })

    if (itineraryIsExpanded) {
      this._toggleDetailedItinerary()
    }
  }

  _renderLoadingSpinner = () => {
    const { pending, renderSkeletons } = this.props
    if (!renderSkeletons) {
      return pending ? <Loading /> : null
    }
  }

  _renderLoadingDivs = () => {
    const { itineraries, modes, pending, renderSkeletons } = this.props

    // If renderSkeletons is off, don't render the skeleton-type loading divs
    if (!renderSkeletons) {
      return null
    }

    if (!pending) return null

    // Construct loading divs as placeholders while all itineraries load.
    const count = modes.combinations
      ? modes.combinations.length - itineraries.length
      : 0
    return Array.from({ length: count }, (v, i) => (
      <div className="option default-itin" key={i}>
        <SkeletonTheme
          color={isTnDark() ? '#242831' : grey[100]}
          highlightColor={isTnDark() ? '#2e333d' : grey[50]}
        >
          <Skeleton count={3} />
        </SkeletonTheme>
      </div>
    ))
  }

  _renderItineraryRow = (itinerary, mini = false) => {
    const {
      activeItinerary,
      activeLeg,
      activeStep,
      departedBefore,
      itineraryIsExpanded,
      noTripMatchesLock,
      realtimeEffects,
      routeLock,
      setActiveItinerary,
      setActiveStep,
      setVisibleItinerary,
      showDetails,
      sort,
      timeFormat,
      visibleItinerary
    } = this.props

    if (!itinerary) return null
    // Hide non-active itineraries.
    const active = itinerary.index === activeItinerary
    const visible = itinerary.index === visibleItinerary
    if (!active && itineraryIsExpanded) return null

    const { ItineraryBody, LegIcon } = this.context
    const ListItem = itineraryIsExpanded ? 'div' : 'li'

    const showRealtimeAnnotation =
      realtimeEffects.isAffectedByRealtimeData &&
      (realtimeEffects.exceedsThreshold || realtimeEffects.routesDiffer)

    // When NO row honours the lock, one line above the list says so instead
    // (cycle 27 Q4) — the same sentence on every row is noise.
    const skipsLockedRoute =
      routeLock &&
      !noTripMatchesLock &&
      !itineraryMatchesLock(itinerary, routeLock)

    return (
      <ListItem
        className="result"
        // Ensure we update if the active itinerary changes.
        key={itinerary.index}
      >
        {skipsLockedRoute && (
          <S.OffRouteNote>
            <FormattedMessage
              id={
                routeLockScope(routeLock) === 'starting'
                  ? 'components.BatchSearchScreen.routeLockNotStarted'
                  : 'components.BatchSearchScreen.routeLockNotUsed'
              }
              values={{ route: routeLockText(routeLock) }}
            />
          </S.OffRouteNote>
        )}
        <ItineraryBody
          active={active}
          activeLeg={activeLeg}
          activeStep={activeStep}
          departedBefore={departedBefore}
          expanded={showDetails}
          index={itinerary.index}
          itinerary={itinerary}
          LegIcon={LegIcon}
          mini={mini}
          onClick={active ? this._toggleDetailedItinerary : undefined}
          // This row is a result of the active search: its "Other stops" may
          // look the other stops up (backlog 21.5).
          otherStopsLookup
          role="listitem"
          routingType="ITINERARY"
          setActiveItinerary={setActiveItinerary}
          setActiveLeg={this._setActiveLeg}
          setActiveStep={setActiveStep}
          setVisibleItinerary={setVisibleItinerary}
          showRealtimeAnnotation={showRealtimeAnnotation}
          sort={sort}
          timeFormat={timeFormat}
          toggleDetailedItinerary={this._toggleDetailedItinerary}
          visible={visible}
        />
      </ListItem>
    )
  }

  /**
   * Put the variant summary in the debug stream once per distinct result set.
   * Keyed on the counts themselves rather than on the search id, because a
   * search's rows arrive in several batches (one per mode combination) and the
   * useful record is the list as the rider finally saw it. Two searches can of
   * course share a signature; that is fine, because mapStateToProps keys this
   * component on activeSearchId, so a new search remounts it and clears this.
   *
   * Nothing reduces ITINERARY_VARIANT_ROWS, so dispatching from
   * componentDidUpdate cannot feed back into a render.
   */
  _logVariantRows = () => {
    const { logVariantRows, mergedItineraries } = this.props
    if (!logVariantRows || !mergedItineraries?.length) return
    const summary = summariseVariantRows(mergedItineraries)
    const signature = summary.variantCounts.join(',')
    if (signature === this._loggedVariantSignature) return
    this._loggedVariantSignature = signature
    logVariantRows(summary)
  }

  /**
   * Once the search has settled, ask each qualifying route row's boarding
   * stop for the departures OTP did not return (backlog 36.1). The action
   * claims each row on the search, so calling it on every update asks each
   * stop once.
   */
  _fillRouteRowTimetables = () => {
    const { fillRouteRowTimetables, mergedItineraries, pending } = this.props
    if (pending || !fillRouteRowTimetables || !mergedItineraries?.length) {
      return
    }
    fillRouteRowTimetables(mergedItineraries)
  }

  /**
   * Once the search has settled, ask ltw for each row's realtime boarding
   * voie (actions/leg-platform.ts). The action claims the search, so calling
   * it on every update asks once per search.
   */
  _fetchBoardPlatforms = () => {
    const { fetchBoardPlatforms, mergedItineraries, pending } = this.props
    if (pending || !fetchBoardPlatforms || !mergedItineraries?.length) {
      return
    }
    fetchBoardPlatforms(mergedItineraries)
  }

  componentDidMount() {
    this._logVariantRows()
    this._fillRouteRowTimetables()
    this._fetchBoardPlatforms()
  }

  componentDidUpdate(prevProps) {
    this._logVariantRows()
    if (
      prevProps.pending !== this.props.pending ||
      prevProps.mergedItineraries !== this.props.mergedItineraries
    ) {
      this._fillRouteRowTimetables()
      this._fetchBoardPlatforms()
    }
    // If set in URL, set the active itinerary in the state, once.
    const {
      activeItinerary,
      activeSearch,
      itineraries,
      itineraryConfig,
      mergedItineraries,
      pending,
      setActiveItinerary,
      setVisibleItinerary,
      visibleItinerary
    } = this.props
    const {
      ui_activeItinerary: uiActiveItinerary,
      ui_activeItineraryKey: uiActiveItineraryKey
    } = coreUtils.query.getUrlParams() || {}
    if (
      activeSearch &&
      uiActiveItinerary !== undefined &&
      uiActiveItinerary !== '-1'
    ) {
      const restored = resolveUrlItineraryIndex({
        itineraries,
        key: uiActiveItineraryKey,
        pending,
        urlIndex: +uiActiveItinerary
      })
      if (restored !== null && restored !== activeItinerary) {
        // A restore rewrites the entry it restored from; see
        // actions/narrative.js setActiveItinerary (backlog 37.1).
        setActiveItinerary({ index: restored }, true)
        setVisibleItinerary({ index: restored })
      }
    }

    /**
     * Showing the first result by default is a lot more complicated now that we have
     * fixed indices. We must update the visible itinerary here instead of in the redux state.
     * Also, we need to update whenever new items arrive, to make sure that the highlighted
     * itinerary is indeed the first one.
     *
     * Finally, we need to make sure we only update if the data changes, not if the user actually
     * highlighted something else on their own.
     */
    if (itineraryConfig?.showFirstResultByDefault) {
      if (
        activeItinerary === -1 &&
        (visibleItinerary === null || visibleItinerary === false) &&
        prevProps.mergedItineraries.length !== mergedItineraries.length
      ) {
        setVisibleItinerary({
          index: mergedItineraries?.length > 0 && mergedItineraries?.[0].index
        })
      }
    }
  }

  // eslint-disable-next-line complexity
  render() {
    const {
      activeItinerary,
      activeSearch,
      customBatchUiBackground,
      enabledSortModes,
      errorsOtp2,
      everyTripLeft,
      groupItineraries,
      groupTransitModes,
      intl,
      itineraries,
      itineraryIsExpanded,
      mapExpanded,
      mergedItineraries,
      onClickExpansionButton,
      noTripMatchesLock,
      pending,
      popupTarget,
      routeLock,
      searchPendingKind,
      setPopupContent,
      showHeaderText,
      sort,
      user
    } = this.props

    if (!activeSearch) return null

    // render lists become divs if itinerary is expanded, to avoid rendering a list with list item
    const ListContainer = itineraryIsExpanded ? 'div' : S.ULContainer
    const itinerary = this._catchableCard(itineraries?.[activeItinerary])

    // This loop determines if an itinerary uses a single or multiple modes
    const groupedMergedItineraries = mergedItineraries.reduce(
      (modeItinMap, cur) => {
        // The buckets are this render's own (the initial value below), so
        // rows go into them as they are. Deep-cloning the buckets once per
        // row copied every row's folded variants too, on every render, and the
        // list renders on every dispatch: ~1.6 s of each one on a 26-row list
        // in desktop Chrome (66.1).
        // We generate a mode string description as this handles
        // a lot of the itinerary processing work for us
        const modeString = getItineraryDescription({
          combineTransitModes: groupTransitModes,
          intl,
          itinerary: cur
        })

        // Identify whether an itinerary uses transit & sort into appropriate bucket
        const transitLegs = cur.legs.filter(isTransitLeg)

        const modeContainer =
          transitLegs.length > 0 ? modeItinMap.multi : modeItinMap.single

        // Now that we know the mode container to place our itinerary in, we do so
        if (!modeContainer[modeString]) modeContainer[modeString] = []
        modeContainer[modeString].push(cur)
        return modeItinMap
      },
      { multi: {}, single: {} }
    )

    return (
      <S.NarrativeItinerariesContainer
        className={`options itinerary ${
          customBatchUiBackground && !itineraryIsExpanded && 'base-color-bg'
        }`}
        style={{ overflow: 'hidden' }}
      >
        <PageTitle
          title={summarizeQuery(activeSearch.query, intl, user.savedLocations)}
        />
        {onClickExpansionButton && (
          <MapExpansionButton
            intl={intl}
            mapExpanded={mapExpanded}
            onClickExpansionButton={onClickExpansionButton}
          />
        )}
        {/* "0 itineraries found" over the arrive-by empty state would
            contradict it: the search found trips, they have all left. */}
        {!(everyTripLeft && !itineraryIsExpanded) && (
          <NarrativeItinerariesHeader
            customBatchUiBackground={customBatchUiBackground}
            enabledSortModes={enabledSortModes}
            itineraries={mergedItineraries}
            itinerary={itinerary}
            itineraryIsExpanded={itineraryIsExpanded}
            onSortChange={this._onSortChange}
            onSortDirChange={this._onSortDirChange}
            onViewAllOptions={this._onViewAllOptions}
            pending={pending}
            popupTarget={popupTarget}
            setPopupContent={setPopupContent}
            showHeaderText={showHeaderText}
            sort={sort}
          />
        )}
        <div
          // FIXME: Change to a ul with li children?
          className="list"
          id="itinerary-menu"
          style={{
            flexGrow: '1',
            overflowY: 'auto'
          }}
        >
          <SearchPendingLine kind={searchPendingKind} />
          <BikeExploreSwitch />
          {noTripMatchesLock && (
            <S.OffRouteNote className="route-lock-none-note" role="status">
              <FormattedMessage
                id={
                  routeLockScope(routeLock) === 'starting'
                    ? 'components.BatchSearchScreen.routeLockNoneStarted'
                    : 'components.BatchSearchScreen.routeLockNoneUsed'
                }
                values={{ route: routeLockText(routeLock) }}
              />
            </S.OffRouteNote>
          )}
          {!pending && !everyTripLeft && (
            <ErrorRenderer
              errors={errorsOtp2}
              itineraries={mergedItineraries}
            />
          )}
          {everyTripLeft && !itineraryIsExpanded ? (
            <ArriveByEmptyState />
          ) : groupItineraries && !itineraryIsExpanded ? (
            Object.keys(groupedMergedItineraries.multi).map((mode) => {
              return (
                <S.ModeResultContainer
                  className="mode-results-container"
                  key={mode}
                >
                  {/* The header for each mode combination (e.g. "Walk + Transit") is an <h3> element
                          because it falls under the "n Itineraries Found" header, which is an <h2> element. */}
                  <h3>{mode}</h3>
                  <ListContainer className="mode-result-list">
                    {groupedMergedItineraries.multi[mode].map((itin) =>
                      this._renderItineraryRow(itin)
                    )}
                  </ListContainer>
                </S.ModeResultContainer>
              )
            })
          ) : itineraryIsExpanded ? (
            // This case is for the expanded view of one itinerary.
            <ListContainer>{this._renderItineraryRow(itinerary)}</ListContainer>
          ) : (
            // Let itineraries trickle in.
            <ListContainer>
              {mergedItineraries.map((itin) => this._renderItineraryRow(itin))}
            </ListContainer>
          )}
          {this._renderLoadingDivs()}
          {groupItineraries &&
            !itineraryIsExpanded &&
            Object.keys(groupedMergedItineraries.single).length > 0 && (
              <S.ModeResultContainer>
                {/* The non-transit a11y header is an <h3> element because
                        it falls under the "n Itineraries Found" header, which is an <h2> element. */}
                <InvisibleA11yLabel as="h3">
                  <FormattedMessage id="components.DefaultItinerary.nonTransit" />
                </InvisibleA11yLabel>
                <S.SingleModeRowContainer className="single-mode-container">
                  {Object.keys(groupedMergedItineraries.single).map((mode) =>
                    groupedMergedItineraries.single[mode].map((itin) =>
                      this._renderItineraryRow(itin, true)
                    )
                  )}
                </S.SingleModeRowContainer>
              </S.ModeResultContainer>
            )}
          {this._renderLoadingSpinner()}
        </div>
      </S.NarrativeItinerariesContainer>
    )
  }
}

/**
 * The rows the list shows: the merged itineraries sorted (in place, as the
 * merge's own array), a two-block bus ride the rider would rather have cycled
 * demoted below the same trip without it, and the route lock applied.
 *
 * A one-entry memo on every input (66.2). `demoteTokenTransitHops` and
 * `applyRouteLockToItineraries` return a NEW array whenever they reorder, so on
 * a search that demotes, `mergedItineraries` changed identity on every dispatch
 * and the list re-rendered for a position poll even with the rows themselves
 * untouched. Reads, besides the merge result: config and `filter.sort` (the
 * sort), the field-trip request (which switches the sort off), the two
 * token-hop settings, the route lock, and for an arrive-by search
 * (`arriveBy`) the minute from which a departure is still catchable
 * (`nowMinute`, util/arrive-by-catchable#catchableFromMinute: today only,
 * else null so the memo holds).
 *
 * An arrive-by search (79.1, 75.40; cycle 40 Q2 = A, Q5 = B) works on a COPY:
 * departures that have already left are removed from every row (a row with
 * none left is dropped, the rest are re-led by their next departure) and,
 * under the Arrive sort, rows go latest-arrival first. Every other search
 * takes the path below unchanged, sorting the merge's own array in place.
 */
// Exported for unit tests.
export const getListedItineraries = createSelector(
  (merged) => merged,
  (_merged, mergeItineraries) => mergeItineraries,
  (_merged, _merge, config) => config,
  (_merged, _merge, _config, sort) => sort,
  (_merged, _merge, _config, _sort, fieldTripId) => fieldTripId,
  (_merged, _merge, _config, _sort, _id, fieldTripRequests) =>
    fieldTripRequests,
  (_m, _g, _c, _s, _i, _r, maxHopMeters) => maxHopMeters,
  (_m, _g, _c, _s, _i, _r, _h, toleranceMinutes) => toleranceMinutes,
  (_m, _g, _c, _s, _i, _r, _h, _t, routeLock) => routeLock,
  (_m, _g, _c, _s, _i, _r, _h, _t, _l, arriveBy) => !!arriveBy,
  (_m, _g, _c, _s, _i, _r, _h, _t, _l, _a, nowMinute) => nowMinute ?? null,
  (
    merged,
    mergeItineraries,
    config,
    sort,
    fieldTripId,
    fieldTripRequests,
    maxHopMeters,
    toleranceMinutes,
    routeLock,
    arriveBy,
    nowMinute
  ) => {
    let rows = mergeItineraries ? merged.mergedItineraries : [...merged]
    const sortState = {
      callTaker: {
        fieldTrip: { activeId: fieldTripId, requests: fieldTripRequests }
      },
      otp: { config, filter: { sort } }
    }

    if (arriveBy) {
      // Never sorted or edited in place: the merge is shared (66.4).
      rows = nowMinute != null ? catchableRows(rows, nowMinute) : [...rows]
      if (sort?.type && !getActiveFieldTripRequest(sortState)) {
        rows =
          sort.type === 'ARRIVALTIME'
            ? sortArriveByRows(rows, sort.direction)
            : rows.sort((a, b) =>
                sortItineraries(sort.type, sort.direction, a, b, config)
              )
      }
    } else {
      // Sort the merged (displayed) itineraries if needed. The helper reads
      // only these fields of the state.
      sortItinerariesInPlaceIfNeeded(rows, sortState)
    }

    // A two-block bus ride the rider would rather have cycled doesn't get to
    // sit above the same trip without it. Reorders only — nothing is dropped,
    // and the sort above still decides the order within each group. See
    // util/itinerary#demoteTokenTransitHops for the 2026-08-31 602 m case.
    const demoted = demoteTokenTransitHops(rows, {
      maxHopMeters,
      toleranceMs:
        toleranceMinutes != null ? toleranceMinutes * 60000 : undefined
    })

    // With routes named, the answer still contains trips that don't honour
    // them: "only these routes" is partitioned (the bike-the-whole-way option
    // OTP returns alongside is worth keeping, just not first) and "start on
    // this route" is filtered, because a first-leg constraint has no
    // server-side expression at all. See util/route-lock#applyRouteLockToItineraries.
    return applyRouteLockToItineraries(demoted, routeLock)
  }
)

// connect to the redux store. ownProps is declared so the once-a-minute
// clock below (NarrativeItinerariesWithClock) re-runs this: it reads
// Date.now() for an arrive-by search's catchable minute.
const mapStateToProps = (state, ownProps) => {
  const { config, filter, ui } = state.otp
  const { co2, itinerary, modes } = config
  const { sort } = filter

  const activeSearch = getActiveSearch(state)
  const activeItinerary = activeSearch?.activeItinerary
  const pending = activeSearch?.pending > 0
  const searchPendingKind = getSearchPendingKind(activeSearch)
  const itinsWithCo2 = getActiveItineraries(state)
  const realtimeEffects = getRealtimeEffects(state)
  const urlParams = coreUtils.query.getUrlParams()
  const itineraryView = getItineraryView(urlParams)
  const showDetails =
    itineraryView === ItineraryView.ITINERARY_OPEN ||
    itineraryView === ItineraryView.LEG ||
    itineraryView === ItineraryView.LEG_HIDDEN
  const {
    customBatchUiBackground,
    defaultFareType,
    groupByMode: groupItineraries,
    groupTransitModes,
    mergeByRouteSignature,
    mergeItineraries,
    showHeaderText,
    sortModes
  } = config.itinerary || false
  // Default to true for backwards compatibility
  const renderSkeletons = !config.itinerary?.hideSkeletons
  const itineraryIsExpanded = isDefined(activeItinerary) && showDetails
  const { localUser, loggedInUser } = state.user
  const user = loggedInUser || localUser

  // Merge duplicate itineraries together and save multiple departure times
  const merged = mergeItineraries
    ? doMergeItineraries(itinsWithCo2, defaultFareType, mergeByRouteSignature)
    : itinsWithCo2
  const allItineraries = mergeItineraries ? merged.allItineraries : merged

  // Sort, then demote token transit hops (see getListedItineraries). The same
  // array comes back until the merge, the sort, the hop settings or the lock
  // change, so an unrelated dispatch hands the list identical props.
  // Arrive-by: the search the list shows, not the form (79.1). nowMinute is
  // null unless that search is for today, so another day's list keeps its memo.
  const arriveBy = activeSearch?.query?.departArrive === 'ARRIVE'
  const nowMinute = catchableFromMinute(
    activeSearch?.query,
    config.homeTimezone,
    Date.now()
  )
  const mergedItineraries = getListedItineraries(
    merged,
    mergeItineraries,
    config,
    filter.sort,
    state.callTaker?.fieldTrip?.activeId,
    state.callTaker?.fieldTrip?.requests,
    itinerary?.tokenTransitHopMeters,
    itinerary?.tokenTransitHopToleranceMinutes,
    state.otp.currentQuery.routeLock,
    arriveBy,
    nowMinute
  )
  // The opened card of a leave-now / depart-at search for today greys the
  // times that have left (82.2). Null for the list, so it keeps its memo.
  const departedBefore =
    itineraryIsExpanded && isDefined(activeItinerary) && activeItinerary !== -1
      ? departedBeforeMinute(
          activeSearch?.query,
          config.homeTimezone,
          Date.now()
        )
      : null
  // Everything this arrive-by search found has already left (Q3 = A): the
  // list shows the leave-now offer instead.
  const everyTripLeft =
    nowMinute !== null &&
    !pending &&
    mergedItineraries.length === 0 &&
    everyTripHasLeft(
      mergeItineraries ? merged.mergedItineraries : merged,
      nowMinute
    )

  const { routeLock } = state.otp.currentQuery
  // Every row misses the routes the rider named: a set the network cannot
  // join, so OTP answered with bike-the-whole-way rows (58.2, cycle 27 Q4).
  // Only once the search has settled: rows trickle in, and the first batch
  // missing the routes says nothing about the last.
  const noTripMatchesLock =
    !pending &&
    routeLockIds(routeLock).length > 0 &&
    mergedItineraries.length > 0 &&
    mergedItineraries.every((itin) => !itineraryMatchesLock(itin, routeLock))

  return {
    // swap out realtime itineraries with non-realtime depending on boolean
    activeItinerary,
    activeLeg: activeSearch?.activeLeg,
    activeSearch,
    activeStep: activeSearch?.activeStep,
    closedStops: ui.stopClosures.closedStops,
    co2Config: co2,
    customBatchUiBackground,
    departedBefore,
    enabledSortModes: sortModes,
    errorsOtp2: getActiveSearchErrors(state),
    everyTripLeft,
    groupItineraries,
    groupTransitModes,
    itineraries: allItineraries,
    itineraryConfig: itinerary,
    itineraryIsExpanded,
    // use a key so that the NarrativeItineraries component and its state is
    // reset each time a new search is shown
    key: state.otp.activeSearchId,
    mergedItineraries,
    modes,
    noTripMatchesLock,
    nowMinute,
    pending,
    popupTarget: config.popups?.launchers?.optionFilter,
    realtimeEffects,
    renderSkeletons,
    routeLock,
    searchPendingKind,
    showDetails,
    showHeaderText,
    sort,
    timeFormat: coreUtils.time.getTimeFormat(config),
    user,
    visibleItinerary: getVisibleItineraryIndex(state)
  }
}

const mapDispatchToProps = (dispatch) => {
  // FIXME: update signature of these methods,
  // so that only one argument is passed,
  // e.g. setActiveLeg({ index, leg })
  return {
    fetchBoardPlatforms: (rows) => dispatch(fetchBoardPlatforms(rows)),
    fillRouteRowTimetables: (rows) => dispatch(fillRouteRowTimetables(rows)),
    logVariantRows: (payload) => dispatch(logItineraryVariantRows(payload)),
    setActiveItinerary: (payload, replaceUrl) =>
      dispatch(setActiveItinerary(payload, replaceUrl)),
    // FIXME
    setActiveLeg: (index, leg) => {
      dispatch(setActiveLeg({ index, leg }))
    },
    // FIXME
    setActiveStep: (index, step) => {
      dispatch(setActiveStep({ index, step }))
    },
    setItineraryView: (payload) =>
      dispatch(uiActions.setItineraryView(payload)),
    setPopupContent: (payload) => dispatch(uiActions.setPopupContent(payload)),
    setVisibleItinerary: (payload) => dispatch(setVisibleItinerary(payload)),
    updateItineraryFilter: (payload) => dispatch(updateItineraryFilter(payload))
  }
}

const ConnectedNarrativeItineraries = connect(
  mapStateToProps,
  mapDispatchToProps
)(injectIntl(NarrativeItineraries))

/** Whether the list shows an arrive-by search for today (79.1). */
const showsArriveByToday = (state) =>
  catchableFromMinute(
    getActiveSearch(state)?.query,
    state.otp.config.homeTimezone,
    Date.now()
  ) !== null

/** Whether a card with departure times that can leave is open (82.2). */
const showsOpenCardToday = (state) => {
  const search = getActiveSearch(state)
  const active = search?.activeItinerary
  return (
    isDefined(active) &&
    active !== -1 &&
    departedBeforeMinute(
      search?.query,
      state.otp.config.homeTimezone,
      Date.now()
    ) !== null
  )
}

/**
 * The results list, re-read once a minute while it shows an arrive-by search
 * for today, so a departure drops off the list when it leaves even if nothing
 * else is dispatched (79.1), or an open card for today, so a departure greys
 * when it leaves (82.2). Anything else starts no timer.
 */
function NarrativeItinerariesWithClock(props) {
  const arriveByToday = useSelector(showsArriveByToday)
  const openCardToday = useSelector(showsOpenCardToday)
  const ticking = arriveByToday || openCardToday
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60000))
  useEffect(() => {
    if (!ticking) return undefined
    const id = setInterval(
      () => setMinute(Math.floor(Date.now() / 60000)),
      15000
    )
    return () => clearInterval(id)
  }, [ticking])
  return (
    <ConnectedNarrativeItineraries
      {...props}
      clockMinute={ticking ? minute : undefined}
    />
  )
}

export default NarrativeItinerariesWithClock
