import { connect } from 'react-redux'
import { FormattedMessage, useIntl } from 'react-intl'
import { Itinerary, Leg } from '@opentripplanner/types'
import coreUtils from '@opentripplanner/core-utils'
import React, { useContext } from 'react'
import styled from 'styled-components'

import { AppReduxState } from '../../../util/state-types'
import { boardingPlatformOf } from '../../../util/leg-platform'
import { ComponentContext } from '../../../util/contexts'
import { getFormattedMode } from '../../../util/i18n'
import FlexDecoration from '../../util/flex-decoration'
import FormattedDuration, {
  formatDuration
} from '../../util/formatted-duration'
import InvisibleA11yLabel from '../../util/invisible-a11y-label'
import type { BoardPlatforms } from '../../../util/leg-platform'

import {
  getItineraryRoutes,
  removeInsignificantWalkLegs
} from './attribute-utils'
import RouteBlock from './route-block'

/** A transit leg whose boarding stop carries the GTFS platformCode. */
type BoardingPlatformLeg = Leg & {
  from?: { stop?: { platformCode?: string } }
}

const Routes = styled.div<{ enableDot?: boolean }>`
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 10px !important;

  svg {
    /* Fix for safari, where svg needs explicit width to render */
    width: 28px;
    /* Fix for our svg icons, which tend to be slightly off-center */
    &:not(.no-centering-fix) {
      margin-left: 0px;
    }
  }

  ${(props) =>
    !props?.enableDot &&
    `
    .route-block-wrapper {
      background: rgba(0,0,0,0.05);
      border-radius: 10px;
      padding: 6px;
    }
    /* Slight margin adjustments for "bubble" */
    .route-block-wrapper svg:first-of-type {
      margin-left: 5px;
    }
    .route-block-wrapper section:first-of-type {
      margin-left: -4px;
    }
  `}
`

/**
 * One leg of the chain (its divider dot, icon and pill). `display: contents`
 * leaves every existing layout of the chain as it was; the results card
 * (metro-itinerary.tsx) makes it an inline-flex unit so a long chain wraps a
 * whole leg at a time rather than between a bus icon and its route pill.
 */
const ChainItem = styled.span`
  display: contents;
`

// Invisible header rendered for screen readers and a11y technologies.
// HACK: This grid/column places the invisible header into an unused
// grid-cell to stop it from adding an additional row.
const InvisibleHeader = styled(InvisibleA11yLabel)`
  grid-column: 2;
  grid-row: 2;
`

type Props = {
  // TODO: create and reuse type for LegIcon.
  /** Optional override; callers that don't pass it get the context's LegIcon. */
  LegIcon?: ({
    height,
    leg
  }: {
    height: number
    leg: Leg
  }) => React.ReactElement
  /** Lets a caller restyle the chain (styled(MetroItineraryRoutes)). */
  className?: string
  enableDot?: boolean
  /** This is true when there is only one itinerary being shown and the itinerary-body is visible */
  expanded: boolean
  itinerary: Itinerary
  showAllWalkLegs?: boolean
  showLegDurations?: boolean
}

const MetroItineraryRoutes = ({
  boardPlatforms,
  className,
  enableDot,
  expanded,
  itinerary,
  LegIcon: LegIconProp,
  showAllWalkLegs,
  showLegDurations
}: Props & { boardPlatforms?: BoardPlatforms }): JSX.Element => {
  const intl = useIntl()
  // @ts-expect-error No type on ComponentContext
  const { LegIcon: ContextLegIcon } = useContext(ComponentContext)
  // Callers that pass the prop (go-mode overhaul callers) win; the rest
  // (map overlays, saved trips, summary panes) ride the component context.
  const LegIcon = LegIconProp ?? ContextLegIcon
  const routeLegs = itinerary.legs
    .filter(showAllWalkLegs ? () => true : removeInsignificantWalkLegs)
    .filter((leg) => !leg.interlineWithPreviousLeg)
  const transitRoutes = getItineraryRoutes(itinerary, intl)

  return (
    <>
      <InvisibleHeader as={expanded ? 'h1' : undefined}>
        {String(transitRoutes) ? (
          <FormattedMessage
            id="components.MetroUI.itineraryDescription"
            values={{
              routes: transitRoutes,
              time: formatDuration(itinerary.duration, intl, false)
            }}
          />
        ) : (
          <FormattedMessage
            id="components.MetroUI.singleModeItineraryDescription"
            values={{
              mode: getFormattedMode(itinerary.legs[0].mode, intl),
              time: formatDuration(itinerary.duration, intl, false)
            }}
          />
        )}
      </InvisibleHeader>
      <Routes aria-hidden className={className} enableDot={enableDot}>
        {routeLegs.map((leg: Leg, index: number, filteredLegs: Leg[]) => {
          let previousLegMode
          let previousLegNeedsReservation

          if (index > 0) {
            const prevLeg = filteredLegs[index - 1]
            previousLegMode = prevLeg.mode
            previousLegNeedsReservation =
              coreUtils.itinerary.isReservationRequired(prevLeg)
          }

          const needsReservation =
            coreUtils.itinerary.isReservationRequired(leg)
          // The boarding track (voie/quai) of a transit leg, stated right in
          // the list when the feed carries one — the detail's place rows have
          // it too (components.PlacePlatform.track).
          // The realtime voie ltw resolved wins over the GTFS platformCode.
          const platform = leg.transitLeg
            ? boardingPlatformOf(boardPlatforms, leg as BoardingPlatformLeg)
            : undefined
          return (
            <ChainItem className="route-chain-item" key={index}>
              <RouteBlock
                aria-hidden
                footer={
                  (showLegDurations || platform) && (
                    <>
                      {showLegDurations && (
                        <FormattedDuration
                          duration={leg.duration}
                          includeSeconds={false}
                        />
                      )}
                      {platform && (
                        <FormattedMessage
                          id="components.PlacePlatform.track"
                          values={{ platform }}
                        />
                      )}
                    </>
                  )
                }
                hideLongName
                leg={leg}
                LegIcon={LegIcon}
                modeIconDecoration={needsReservation && <FlexDecoration />}
                previousLegMode={
                  needsReservation === previousLegNeedsReservation
                    ? previousLegMode
                    : undefined
                }
                showDivider={enableDot}
              />
            </ChainItem>
          )
        })}
      </Routes>
    </>
  )
}

const mapStateToProps = (state: AppReduxState) => ({
  boardPlatforms:
    state.otp.activeSearchId != null
      ? state.otp.searches?.[state.otp.activeSearchId]?.boardPlatforms?.byLeg
      : undefined,
  enableDot: !state.otp.config.itinerary?.disableMetroSeperatorDot,
  showAllWalkLegs: state.otp.config.itinerary?.showAllWalkLegs
})

export default connect(mapStateToProps)(MetroItineraryRoutes)
