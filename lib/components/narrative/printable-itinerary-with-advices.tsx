import { AccessibilityRating } from '@opentripplanner/itinerary-body'
import { FormattedMessage, useIntl } from 'react-intl'
import { Itinerary, Leg } from '@opentripplanner/types'
import React, { Fragment } from 'react'

// The lib ships no type declarations: its internal leg components are
// composed here so each leg's positionnement advice can sit under its own
// leg instead of a summary block at the end of the printed page (the loose
// declarations live in lib/types/printable-itinerary-internals.d.ts).
import * as Styled from '@opentripplanner/printable-itinerary/lib/styled'
import AccessLeg from '@opentripplanner/printable-itinerary/lib/access-leg'
import TncLeg from '@opentripplanner/printable-itinerary/lib/tnc-leg'
import TransitLeg from '@opentripplanner/printable-itinerary/lib/transit-leg'

import { AppConfig } from '../../util/config-types'

import {
  carriageAlightLinesForLeg,
  carriageBoardLinesForLeg,
  LegAdvices,
  useLegCarriageAdvices
} from './carriage-advices'

/** The lib's strongText helper: bold chunks inside a formatted message. */
const strongText = (chunks: React.ReactNode): React.ReactNode => (
  <strong>{chunks}</strong>
)

interface Props {
  /** The mode icon component (ComponentContext LegIcon). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  LegIcon: any
  config: AppConfig
  itinerary: Itinerary
}

/**
 * The printable itinerary with each documented transit leg's
 * positionnement-dans-la-rame advice attached to that leg (per-leg
 * integration, rider request 2026-12-04): the advice used to sit in a
 * summary block after the whole itinerary, away from the steps it is about.
 *
 * The composition mirrors @opentripplanner/printable-itinerary's own
 * (access/TNC/transit legs inside the same styled containers) because the
 * lib offers no injection point; the advice lines render as a continuation
 * of their leg (CollapsedTop carries no top border).
 */
export default function PrintableItineraryWithAdvices({
  config,
  itinerary,
  LegIcon
}: Props): JSX.Element {
  const intl = useIntl()
  const advices = useLegCarriageAdvices(itinerary)
  const advicesByLegIndex = new Map<number, LegAdvices>(
    advices.map((entry) => [entry.legIndex, entry])
  )
  // The itinerary's accessibility score is not on the fork's Itinerary
  // type; the lib renders it when OTP sends one.
  const accessibilityScore = (
    itinerary as unknown as { accessibilityScore?: number }
  ).accessibilityScore
  const gradationMap = config?.accessibilityScore
    ?.gradationMap as unknown as undefined
  const legs = itinerary?.legs || []
  if (legs.length === 0) return <Styled.PrintableItinerary />

  return (
    <Styled.PrintableItinerary>
      {accessibilityScore != null && (
        <Styled.TripAccessibilityScoreWrapper>
          <AccessibilityRating
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            gradationMap={gradationMap as any}
            grayscale
            isLeg={false}
            score={accessibilityScore}
          />
        </Styled.TripAccessibilityScoreWrapper>
      )}
      <Styled.CollapsedTop>
        <Styled.LegBody>
          <Styled.LegHeader as="h1">
            <FormattedMessage
              id="otpUi.PrintableItinerary.depart"
              values={{ place: legs[0].from?.name, strong: strongText }}
            />
          </Styled.LegHeader>
        </Styled.LegBody>
      </Styled.CollapsedTop>
      {legs.map((leg: Leg, k: number) => {
        // The BOARD advice renders BEFORE its leg — where the rider boards;
        // the ALIGHT advice after it — where they get off (rider request
        // 2026-12-05: the descent advice belongs at the arrival stop, not
        // above the leg).
        const entry = advicesByLegIndex.get(k)
        const boardLines = entry ? carriageBoardLinesForLeg(intl, entry) : []
        const alightLines = entry ? carriageAlightLinesForLeg(intl, entry) : []
        return (
          <Fragment key={k}>
            {boardLines.length > 0 && (
              <Styled.CollapsedTop>
                <Styled.LegBody>
                  {boardLines.map((line) => (
                    <Styled.LegDetail key={line}>{line}</Styled.LegDetail>
                  ))}
                </Styled.LegBody>
              </Styled.CollapsedTop>
            )}
            {leg.transitLeg ? (
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              <TransitLeg
                accessibilityScoreGradationMap={gradationMap}
                headingAs="h2"
                interlineFollows={
                  k < legs.length - 1 &&
                  Boolean(legs[k + 1].interlineWithPreviousLeg)
                }
                leg={leg}
                LegIcon={LegIcon}
              />
            ) : leg.rideHailingEstimate ? (
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              <TncLeg
                accessibilityScoreGradationMap={gradationMap}
                headingAs="h2"
                leg={leg}
                LegIcon={LegIcon}
              />
            ) : (
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              <AccessLeg
                accessibilityScoreGradationMap={gradationMap}
                config={config}
                headingAs="span"
                leg={leg}
                LegIcon={LegIcon}
              />
            )}
            {alightLines.length > 0 && (
              <Styled.CollapsedTop>
                <Styled.LegBody>
                  {alightLines.map((line) => (
                    <Styled.LegDetail key={line}>{line}</Styled.LegDetail>
                  ))}
                </Styled.LegBody>
              </Styled.CollapsedTop>
            )}
          </Fragment>
        )
      })}
    </Styled.PrintableItinerary>
  )
}
