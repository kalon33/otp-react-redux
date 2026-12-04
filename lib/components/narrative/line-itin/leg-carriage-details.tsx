import { FormattedMessage } from 'react-intl'
import { Leg } from '@opentripplanner/types'
import React, { useEffect, useState } from 'react'
import styled from 'styled-components'

import {
  CarriagePositionAdvice,
  getLineCarriageCount,
  getPositionnementAdvice
} from '../../../util/idfm-positionnement'

const Container = styled.div`
  font-size: 85%;
  margin-top: 4px;
`

const Length = styled.span`
  white-space: nowrap;
`

interface Props {
  leg: Leg
}

/**
 * The train composition of a transit leg of an itinerary, from the IDFM
 * open-data "positionnement-dans-la-rame" referential (the same source
 * IDFM_GTFS-RT matches server-side to publish the GTFS-RT
 * multi_carriage_details): where to stand on the platform to be positioned
 * for the rider's exit at the end of the leg, and the line's train length.
 * Renders nothing when the referential documents neither — outside the
 * IDFM métro/RER network this is always the case.
 */
export default function LegCarriageDetails({ leg }: Props): JSX.Element | null {
  const [advice, setAdvice] = useState<CarriagePositionAdvice | undefined>()
  const [carriageCount, setCarriageCount] = useState<number | undefined>()

  useEffect(() => {
    let active = true
    // The referential (IDFM positionnement-dans-la-rame) is keyed on the
    // ALIGHT station: from_name is the station where the rider gets off,
    // to_name the exit or connection they take there. So both the lookup's
    // station and its destination name the leg's alight stop — keying on
    // the boarding stop (the previous bug, rider report 2026-12-04)
    // matched nothing and the advice never rendered in the itinerary
    // details either.
    const station = leg.to?.name
    const destination = leg.to?.name
    getPositionnementAdvice({ destination, line: leg.routeShortName, station })
      .then((result) => {
        if (active) setAdvice(result)
      })
      .catch(() => {
        if (active) setAdvice(undefined)
      })
    getLineCarriageCount(leg.routeShortName)
      .then((count) => {
        if (active) setCarriageCount(count)
      })
      .catch(() => {
        if (active) setCarriageCount(undefined)
      })
    return () => {
      active = false
    }
  }, [leg])

  const knownLength = carriageCount != null && carriageCount >= 2
  if (!advice && !knownLength) return null

  // The same boarding-advice sentences the stop schedule shows, reused for
  // the leg: where to stand to be positioned for the rider's exit.
  const adviceId =
    advice?.position === 'Avant'
      ? 'components.CarriagePositionAdvice.front'
      : advice?.position === 'Milieu'
      ? 'components.CarriagePositionAdvice.middle'
      : advice?.position === 'Arrière'
      ? 'components.CarriagePositionAdvice.back'
      : null

  return (
    <Container className="leg-carriage-details">
      {adviceId && (
        <FormattedMessage
          id={adviceId}
          values={{ carriage: advice?.carriageNumber || undefined }}
        />
      )}
      {advice && knownLength && ' · '}
      {knownLength && (
        <Length>
          <FormattedMessage
            defaultMessage="{count, plural, one {train of # carriage} other {train of # carriages}}"
            id="components.GoMode.trainCarriages"
            values={{ count: carriageCount }}
          />
        </Length>
      )}
    </Container>
  )
}
