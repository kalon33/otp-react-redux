import { Leg } from '@opentripplanner/types'
import React from 'react'

import { LegAlightCarriageDetails } from './leg-carriage-details'

interface Props {
  leg: Leg
}

/**
 * The itinerary-body's TransitLegFooter: what renders at the END of a
 * transit leg's body, right before the arrival stop's row. Carries the
 * leg's ALIGHT positionnement advice — where to be in the train to come
 * out right, and the exit to take there — so the rider reads it where they
 * get off, not above the leg they are about to ride (rider request
 * 2026-12-05). Renders nothing when the referential documents nothing.
 */
export default function TransitLegFooterWithAdvices({
  leg
}: Props): JSX.Element | null {
  if (!leg?.transitLeg) return null
  return <LegAlightCarriageDetails leg={leg} />
}
