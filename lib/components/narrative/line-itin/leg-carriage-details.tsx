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

  const [alightAdvice, setAlightAdvice] = useState<
    CarriagePositionAdvice | undefined
  >()

  useEffect(() => {
    let active = true
    const station = leg.from?.name
    // The destination that matters here is the rider's own exit: the advice
    // positions them on the platform for where they get off this leg.
    const destination = leg.to?.name
    getPositionnementAdvice({ destination, line: leg.routeShortName, station })
      .then((result) => {
        if (active) setAdvice(result)
      })
      .catch(() => {
        if (active) setAdvice(undefined)
      })
    // How to get off by the exit of the arrival station: the same referential,
    // looked up at the arrival station for the station's own exit.
    getPositionnementAdvice({
      destination: leg.to?.name,
      line: leg.routeShortName,
      station: leg.to?.name
    })
      .then((result) => {
        if (active) setAlightAdvice(result)
      })
      .catch(() => {
        if (active) setAlightAdvice(undefined)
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
  if (!advice && !knownLength && !alightAdvice) return null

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
      {alightAdvice && (
        <div data-testid="leg-carriage-alight-advice">
          <FormattedMessage
            defaultMessage="Get off at {station}:"
            id="components.CarriagePositionAdvice.alightAt"
            values={{ station: leg.to?.name }}
          />{' '}
          {alightAdvice.position === 'Avant' ? (
            <FormattedMessage
              defaultMessage="through the carriages at the front of the train (car {carriage})"
              id="components.GoMode.alightPosition.front"
              values={{ carriage: alightAdvice.carriageNumber || undefined }}
            />
          ) : alightAdvice.position === 'Milieu' ? (
            <FormattedMessage
              defaultMessage="through the carriages in the middle of the train (car {carriage})"
              id="components.GoMode.alightPosition.middle"
              values={{ carriage: alightAdvice.carriageNumber || undefined }}
            />
          ) : (
            <FormattedMessage
              defaultMessage="through the carriages at the back of the train (car {carriage})"
              id="components.GoMode.alightPosition.back"
              values={{ carriage: alightAdvice.carriageNumber || undefined }}
            />
          )}
        </div>
      )}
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
