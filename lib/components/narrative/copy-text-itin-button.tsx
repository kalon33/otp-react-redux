import { Button } from 'react-bootstrap'
import { Check } from '@styled-icons/fa-solid/Check'
import { connect } from 'react-redux'
import { FileText } from '@styled-icons/fa-solid/FileText'
import { FormattedMessage, IntlShape, useIntl } from 'react-intl'
import { Itinerary } from '@opentripplanner/types'
import { textOnlyItineraryString } from '@opentripplanner/itinerary-body'
import copyToClipboard from 'copy-to-clipboard'
import React, { useState } from 'react'

import { AppConfig } from '../../util/config-types'
import { AppReduxState } from '../../util/state-types'

import {
  carriageAdviceLinesForLeg,
  LegAdvices,
  useLegCarriageAdvices
} from './carriage-advices'
import { getActiveItinerary } from '../../util/state'
import { IconWithText } from '../util/styledIcon'
import InvisibleA11yLabel from '../util/invisible-a11y-label'

/**
 * Each documented transit leg's positionnement advice attached to that leg's
 * own block of the text-only itinerary — per-leg integration (rider request
 * 2026-12-04): a summary block appended at the end made the advice
 * impractical to read along the steps. textOnlyItineraryString joins leg
 * blocks with a blank line and no leg's own text contains one, so the
 * split maps blocks to legs one-to-one.
 */
export function attachLegAdvicesToText(
  baseText: string,
  advices: LegAdvices[],
  intl: IntlShape
): string {
  const blocks = baseText.split('\n\n')
  for (const entry of advices) {
    const lines = carriageAdviceLinesForLeg(intl, entry)
    if (lines.length === 0 || entry.legIndex < 0) continue
    const block = blocks[entry.legIndex]
    if (block == null) continue
    blocks[entry.legIndex] = `${block}\n${lines.join('\n')}`
  }
  return blocks.join('\n\n')
}

function CopyItineraryTextButton({
  config,
  itinerary
}: {
  config: AppConfig
  itinerary: Itinerary
}) {
  const intl = useIntl()
  const [showCopied, setShowCopied] = useState(false)
  const legAdvices = useLegCarriageAdvices(itinerary)

  const onClick = (text: string) => {
    setShowCopied(true)
    copyToClipboard(text)
    window.setTimeout(() => setShowCopied(false), 2000)
  }

  // textOnlyItineraryString calls useIntl() as a hook: it runs during the
  // component's render, the advice attachment itself is pure.
  const fullText = attachLegAdvicesToText(
    textOnlyItineraryString(itinerary, config),
    legAdvices,
    intl
  )

  return (
    <div>
      <InvisibleA11yLabel aria-live="assertive">
        {showCopied && (
          <FormattedMessage id="components.TripTools.linkCopied" />
        )}
      </InvisibleA11yLabel>
      <Button className="tool-button" onClick={() => onClick(fullText)}>
        {showCopied ? (
          <span>
            <IconWithText Icon={Check}>
              <FormattedMessage id="components.TripTools.linkCopied" />
            </IconWithText>
          </span>
        ) : (
          <span>
            <IconWithText Icon={FileText}>
              <FormattedMessage id="components.TripTools.copyItineraryText" />
            </IconWithText>
          </span>
        )}
      </Button>
    </div>
  )
}

// connect to the redux store
const mapStateToProps = (state: AppReduxState) => {
  const itinerary = getActiveItinerary(state) as Itinerary
  const { config } = state.otp
  return {
    config,
    itinerary
  }
}

export default connect(mapStateToProps)(CopyItineraryTextButton)
