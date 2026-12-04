import { FormattedMessage } from 'react-intl'
import React, { useEffect, useState } from 'react'
import styled from 'styled-components'

import { getLineCarriageCount } from '../../util/idfm-positionnement'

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
  /** The route short name, e.g. "9" for métro line 9. */
  routeShortName?: string
}

/**
 * Renders the IDFM open-data "positionnement-dans-la-rame" train length for
 * a departure's line. The position advice itself needs the rider's alight
 * station (the referential documents, at the station where they get off,
 * the carriage to be in to reach a given exit or connection) — a departure
 * headsign does not tell it, so the badge shows the line's documented train
 * length only. Renders nothing when the referential does not document the
 * line.
 */
const CarriagePositionAdviceBadge = ({ routeShortName }: Props) => {
  const [carriageCount, setCarriageCount] = useState<number | undefined>()

  useEffect(() => {
    let active = true
    getLineCarriageCount(routeShortName)
      .then((count) => {
        if (active) setCarriageCount(count)
      })
      .catch(() => {
        if (active) setCarriageCount(undefined)
      })
    return () => {
      active = false
    }
  }, [routeShortName])

  if (carriageCount == null || carriageCount < 2) return null

  return (
    <Badge>
      <FormattedMessage
        defaultMessage="{count, plural, one {train of # carriage} other {train of # carriages}}"
        id="components.GoMode.trainCarriages"
        values={{ count: carriageCount }}
      />
    </Badge>
  )
}

export default CarriagePositionAdviceBadge
