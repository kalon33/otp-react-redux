import { connect } from 'react-redux'
import { useIntl } from 'react-intl'
import React, { useEffect, useRef } from 'react'
import styled from 'styled-components'

import { viewTrip } from '../../actions/ui'
import TripViewer from '../viewers/trip-viewer'

import {
  BoardingOverlay,
  BoardingSheet,
  BoardingTitle,
  SheetCloseButton,
  SheetHeader
} from './styled'

// This sheet opens ON TOP of the trip sheet (3000/3001), which is where the
// trip was tapped, so both layers step up by two — the same layering the stop
// viewer next door uses.
const TripOverlay = styled(BoardingOverlay)`
  z-index: 3002;
`

const TripSheet = styled(BoardingSheet)`
  max-height: 85vh;
  z-index: 3003;

  .trip-viewer-header {
    margin-top: 0;
  }
`

interface Props {
  onClose: () => void
  viewedTrip: { inGoMode?: boolean; tripId?: string } | null
}

/**
 * The live trip of a transit leg, opened from the trip sheet mid-ride — the
 * leg's "View trip" ("info trajet") button.
 *
 * Go Mode is a fixed full-screen layer, and the desktop layout does not render
 * the main panel at all while a trip runs, so the tap that dispatched
 * setMainPanelContent(TRIP_VIEWER) had been landing where nothing was mounted,
 * latching the panel on the trip viewer forever ("Attempt to route from 9 to
 * 9. Doing nothing"). Instead the tap marks ui.viewedTrip with inGoMode
 * (actions/ui#viewTripFromItinerary) and this sheet renders the app's own
 * TripViewer over the live trip, so the map, the GPS poll and the tracking
 * machinery all keep running underneath: this is a look at the trip, never a
 * departure from it.
 */
const GoModeTripViewer = ({ onClose, viewedTrip }: Props) => {
  const intl = useIntl()

  // Leaving the trip must not leave a trip viewer latched on behind it: the
  // same state drives the app's normal full-screen trip viewer once Go Mode is
  // gone. Only ours is cleared — a trip the rider opened from the app menu on
  // the way out of Go Mode is theirs to keep.
  const isOurs = !!viewedTrip?.inGoMode
  const isOursRef = useRef(isOurs)
  isOursRef.current = isOurs
  useEffect(
    () => () => {
      if (isOursRef.current) onClose()
    },
    [onClose]
  )

  if (!isOurs) return null

  return (
    <>
      <TripOverlay className="go-mode-trip-overlay" onClick={onClose} />
      <TripSheet
        aria-label={intl.formatMessage({
          defaultMessage: 'Trip details',
          id: 'components.GoMode.tripDetailsTitle'
        })}
        role="dialog"
      >
        <SheetHeader>
          <BoardingTitle>
            {intl.formatMessage({
              defaultMessage: 'Trip details',
              id: 'components.GoMode.tripDetailsTitle'
            })}
          </BoardingTitle>
          <SheetCloseButton
            aria-label={intl.formatMessage({ id: 'common.forms.close' })}
            onClick={onClose}
            type="button"
          >
            ×
          </SheetCloseButton>
        </SheetHeader>
        <TripViewer hideHeader />
      </TripSheet>
    </>
  )
}

const mapStateToProps = (state: any) => ({
  viewedTrip: state.otp.ui.viewedTrip || null
})

const mapDispatchToProps = {
  onClose: () => viewTrip(null)
}

export default connect(mapStateToProps, mapDispatchToProps)(GoModeTripViewer)
