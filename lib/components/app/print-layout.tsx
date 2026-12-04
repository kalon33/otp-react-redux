import { connect } from 'react-redux'
import { FormattedMessage, injectIntl, IntlShape } from 'react-intl'
import { Itinerary } from '@opentripplanner/types'
import { useMap } from 'react-map-gl/maplibre'
import { util } from '@opentripplanner/base-map'
import coreUtils from '@opentripplanner/core-utils'
import polyline from '@mapbox/polyline'
import React, { Component, useEffect, useState } from 'react'

import * as formActions from '../../actions/form'
import * as narrativeActions from '../../actions/narrative'
import { AppReduxState } from '../../util/state-types'
import {
  getActiveItineraries,
  getActiveItinerary,
  getActiveSearch,
  getVisibleItineraryIndex
} from '../../util/state'
import { summarizeQuery } from '../form/user-settings-i18n'
import { User } from '../user/types'
import DefaultMap from '../map/default-map'

import TripPreviewLayoutBase from './trip-preview-layout-base'

type Props = {
  // TODO: Typescript activeSearch type
  activeSearch: any
  intl: IntlShape
  itinerary: Itinerary
  location?: { search?: string }
  parseUrlQueryString: (params?: any, source?: string) => void
  setVisibleItinerary: (params: { index: number }) => void
  user: User
}

/**
 * The outer [minLon, minLat, maxLon, maxLat] of every leg geometry of an
 * itinerary, or null when no leg carries a decodable polyline.
 *
 * Extracted (and exported) so the bounds math can be unit-tested without a
 * map: `polyline.decode` yields [lat, lon] pairs, and maplibre bounds want
 * [lon, lat] — the swap is where a quick fix would go quietly wrong.
 */
export function getItineraryBounds(
  itinerary: Itinerary | undefined | null
): [number, number, number, number] | null {
  if (!itinerary?.legs?.length) return null
  let minLon = Infinity
  let minLat = Infinity
  let maxLon = -Infinity
  let maxLat = -Infinity
  let anyPoint = false
  for (const leg of itinerary.legs) {
    const points = leg.legGeometry?.points
    if (!points) continue
    for (const [lat, lon] of polyline.decode(points)) {
      anyPoint = true
      if (lon < minLon) minLon = lon
      if (lat < minLat) minLat = lat
      if (lon > maxLon) maxLon = lon
      if (lat > maxLat) maxLat = lat
    }
  }
  return anyPoint ? [minLon, minLat, maxLon, maxLat] : null
}

/**
 * Fits the print view's map over the printed itinerary, as a child of
 * DefaultMap (so it renders inside react-map-gl's map context).
 *
 * Why this exists: the itinerary is drawn by the transitive overlay, whose
 * camera fitting only runs when its `transitiveData` prop CHANGES — never on
 * a map that mounts with the itinerary already in the store. The print view
 * is exactly that case: the planner's search has long settled by the time
 * the print layout mounts its own fresh/recycled map, so nothing ever frames
 * the trip and the rider prints a map centered wherever the map instance
 * happened to start. (The route-preview overlay that would otherwise fit to
 * the endpoints is hidden in the metro UI as soon as an itinerary is
 * selected — `showFirstResultByDefault: false`.) See the FIXME this replaces
 * in the render below.
 *
 * The fit runs once the map's style is loaded (a recycled instance comes
 * pre-loaded and re-fires 'load'; a fresh one fires it after fetching the
 * style), and whenever the itinerary to print changes.
 */
function FitItineraryBounds({ itinerary }: { itinerary?: Itinerary }) {
  const { current: map } = useMap()
  const [styleLoaded, setStyleLoaded] = useState(false)

  // Track style load for both mount paths: recycled (already loaded) and
  // fresh (fires 'load' once the style is in).
  useEffect(() => {
    if (!map) return
    if (map.isStyleLoaded()) {
      setStyleLoaded(true)
      return
    }
    const onLoad = () => setStyleLoaded(true)
    map.on('load', onLoad)
    return () => {
      // (maplibre's off() is chainable and returns the map; wrap so the
      // effect cleanup stays a void return.)
      map.off('load', onLoad)
    }
  }, [map])

  useEffect(() => {
    if (!map || !styleLoaded) return
    const bounds = getItineraryBounds(itinerary)
    if (!bounds) return
    // duration 0: this is a print view, no animation before window.print().
    map.fitBounds(bounds, {
      duration: 0,
      padding: util.getFitBoundsPadding(map, 0.1)
    })
    // Often the map is not updated right away; force a repaint.
    map.triggerRepaint()
  }, [map, itinerary, styleLoaded])

  return null
}

class PrintLayout extends Component<Props> {
  _close = () => {
    window.location.replace(String(window.location).replace('print/', ''))
  }

  componentDidMount() {
    const { itinerary, location, parseUrlQueryString } = this.props

    // Parse the URL query parameters, if present
    if (!itinerary && location && location.search) {
      parseUrlQueryString()
    }
  }

  componentDidUpdate() {
    const { activeSearch, itinerary, setVisibleItinerary } = this.props

    // Display the desired itinerary on map.
    if (!itinerary) {
      const { ui_activeItinerary: uiActiveItinerary } =
        coreUtils.query.getUrlParams() || {}
      if (
        activeSearch &&
        uiActiveItinerary !== undefined &&
        uiActiveItinerary !== '-1'
      ) {
        setVisibleItinerary({ index: +uiActiveItinerary })
      }
    }
  }

  render() {
    const { activeSearch, intl, itinerary, user } = this.props
    const printVerb = intl.formatMessage({ id: 'common.forms.print' })

    return (
      <TripPreviewLayoutBase
        header={<FormattedMessage id="components.PrintLayout.itinerary" />}
        itinerary={itinerary}
        mapElement={
          <div className="map-container">
            {/* Fit the map over the printed itinerary (see FitItineraryBounds
                for why the overlays' own fitting never runs here). */}
            <DefaultMap>
              <FitItineraryBounds itinerary={itinerary} />
            </DefaultMap>
          </div>
        }
        onClose={this._close}
        subTitle={
          activeSearch &&
          summarizeQuery(activeSearch.query, intl, user.savedLocations)
        }
        title={printVerb}
      />
    )
  }
}

// connect to the redux store

/**
 * The itinerary to print: the rider's visible one, or — when the flow that
 * opened the trip never called setVisibleItinerary (visibleItinerary stays
 * null while activeItinerary is set) — the active one. Without the fallback
 * the print view rendered only the map and the header, silently dropping the
 * trip detail (rider report 2026-12-04); the map overlay uses the same
 * fallback (state.js getItineraryToRender).
 */
export function getItineraryToPrint(state: AppReduxState): Itinerary | null {
  const visible = getVisibleItineraryIndex(state)
  const itineraries = getActiveItineraries(state)
  return (
    (visible != null ? itineraries[visible] : undefined) ||
    (getActiveItinerary(state) as Itinerary | null)
  )
}

const mapStateToProps = (state: AppReduxState) => {
  const activeSearch = getActiveSearch(state)
  const { localUser, loggedInUser } = state.user
  const user = loggedInUser || localUser
  return {
    activeSearch,
    itinerary: getItineraryToPrint(state) as Itinerary,
    user
  }
}

const mapDispatchToProps = {
  parseUrlQueryString: formActions.parseUrlQueryString,
  setVisibleItinerary: narrativeActions.setVisibleItinerary
}

export default connect(
  mapStateToProps,
  mapDispatchToProps
)(injectIntl(PrintLayout))
