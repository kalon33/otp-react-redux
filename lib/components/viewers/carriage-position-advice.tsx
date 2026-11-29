import { FormattedMessage } from 'react-intl'
import React, { useEffect, useState } from 'react'
import styled from 'styled-components'

import {
  CarriagePositionAdvice,
  getPositionnementAdvice
} from '../../util/idfm-positionnement'

const Badge = styled.span`
  background-color: var(--main-base-color, #e6e6e6);
  border-radius: 3px;
  display: inline-block;
  font-size: 75%;
  margin-left: 4px;
  padding: 1px 4px;
  white-space: nowrap;
`

interface Props {
  /** Destination of the departure (typically the headsign), i.e. the exit or connection to reach. */
  destination?: string
  /** The route short name, e.g. "9" for métro line 9. */
  routeShortName?: string
  /** The name of the boarding station. */
  stopName?: string
}

/**
 * Renders the IDFM open-data "positionnement-dans-la-rame" advice for a departure:
 * where to stand on the platform ("front", "middle" or "back of the train") to reach
 * the given destination more easily. Renders nothing when the referential has no
 * advice for this (line, station, destination) combination.
 */
const CarriagePositionAdviceBadge = ({
  destination,
  routeShortName,
  stopName
}: Props) => {
  const [advice, setAdvice] = useState<CarriagePositionAdvice | undefined>()

  useEffect(() => {
    let active = true
    getPositionnementAdvice({
      destination,
      line: routeShortName,
      station: stopName
    })
      .then((result) => {
        if (active) setAdvice(result)
      })
      .catch(() => {
        if (active) setAdvice(undefined)
      })
    return () => {
      active = false
    }
  }, [destination, routeShortName, stopName])

  if (!advice) return null

  const values = { carriage: advice.carriageNumber || undefined }

  return (
    <Badge>
      {advice.position === 'Avant' ? (
        <FormattedMessage
          id="components.CarriagePositionAdvice.front"
          values={values}
        />
      ) : advice.position === 'Milieu' ? (
        <FormattedMessage
          id="components.CarriagePositionAdvice.middle"
          values={values}
        />
      ) : advice.position === 'Arrière' ? (
        <FormattedMessage
          id="components.CarriagePositionAdvice.back"
          values={values}
        />
      ) : null}
    </Badge>
  )
}

export default CarriagePositionAdviceBadge
