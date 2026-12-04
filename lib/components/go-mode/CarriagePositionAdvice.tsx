import { FormattedMessage } from 'react-intl'
import React, { useEffect, useState } from 'react'
import styled from 'styled-components'

import {
  CarriagePositionAdvice,
  getPositionnementAdvice
} from '../../util/idfm-positionnement'

const AdviceLine = styled.div`
  color: inherit;
  font-size: 90%;
  margin: 6px 0 0;
`

interface Props {
  /**
   * Which end of the ride the advice is for: standing on the platform about
   * to board ('board'), or aboard approaching the stop where the rider gets
   * off ('alight').
   */
  kind: 'alight' | 'board'
  /** The route short name, e.g. "9" for métro line 9. */
  line?: string
  /**
   * The live train length of the vehicle being ridden or awaited
   * (GTFS-RT multi_carriage_details count through OTP2), when known: the
   * recommended carriage is clamped to it and it is stated next to the
   * advice, because the actual train can be shorter than the line's
   * documented length (short train on a RER, say).
   */
  liveCarriageCount?: number | null
  /**
   * The alight stop's GTFS id (leg.to.stop.gtfsId, or the legacy leg.to
   * stopId): when it is an IDFM arrêt de référence (each direction's
   * platform has its own, and the referential's from_id names it), the
   * direction-correct row is used instead of whichever row the export
   * happened to list first.
   */
  platformId?: string | null
  /**
   * The station the advice is keyed on in the IDFM referential
   * (positionnement-dans-la-rame): from_name is the ALIGHT station — where
   * the rider gets off — for both kinds, because the referential answers
   * "where in the train to be to come out by your exit at that station".
   */
  station?: string
  /**
   * The destinations to try, in order, when looking up the advice: the
   * alight stop's own exit (named like the station), then anything else the
   * caller can offer (e.g. the headsign) as a secondary guess.
   */
  targets?: Array<string | undefined>
}

/**
 * Where to stand in the train, from the IDFM open-data
 * "positionnement-dans-la-rame" referential: on the platform it tells the
 * rider which part of the train to board to reach their exit or connection
 * more easily; aboard, it tells them which carriages to move toward to get
 * off by their exit. Renders nothing when the referential has no advice.
 */
const GoModeCarriagePositionAdvice = ({
  kind,
  line,
  liveCarriageCount,
  platformId,
  station,
  targets
}: Props) => {
  const [advice, setAdvice] = useState<CarriagePositionAdvice | undefined>()
  // A new array instance every render would restart the lookup each time;
  // the effect keys on the joined targets instead.
  const targetsKey = (targets || []).filter(Boolean).join('\u0001')

  useEffect(() => {
    let active = true
    const candidateTargets = targetsKey ? targetsKey.split('\u0001') : []
    if (!line || !station || candidateTargets.length === 0) {
      setAdvice(undefined)
      return
    }
    // The referential lookup is tried target by target; the first hit wins.
    const tryTarget = (index: number): void => {
      if (!active || index >= candidateTargets.length) {
        setAdvice(undefined)
        return
      }
      getPositionnementAdvice({
        destination: candidateTargets[index],
        line,
        platformId,
        station
      })
        .then((result) => {
          if (!active) return
          if (result) setAdvice(result)
          else tryTarget(index + 1)
        })
        .catch(() => {
          if (active) setAdvice(undefined)
        })
    }
    tryTarget(0)
    return () => {
      active = false
    }
  }, [line, platformId, station, targetsKey])

  if (!advice) return null

  const liveCount =
    typeof liveCarriageCount === 'number' && liveCarriageCount > 0
      ? liveCarriageCount
      : null
  const position = advice.position
  const rawCarriage = advice.carriageNumber || undefined
  // A short train cannot have the line's recommended carriage: the advice
  // keeps its direction (front/middle/back) but is clamped to the real length.
  const carriage =
    rawCarriage && liveCount ? Math.min(rawCarriage, liveCount) : rawCarriage

  return (
    <AdviceLine data-testid={`carriage-position-${kind}`}>
      {kind === 'alight' ? (
        position === 'Avant' ? (
          <FormattedMessage
            id="components.GoMode.alightPosition.front"
            values={{ carriage }}
          />
        ) : position === 'Milieu' ? (
          <FormattedMessage
            id="components.GoMode.alightPosition.middle"
            values={{ carriage }}
          />
        ) : (
          <FormattedMessage
            id="components.GoMode.alightPosition.back"
            values={{ carriage }}
          />
        )
      ) : position === 'Avant' ? (
        <FormattedMessage
          id="components.CarriagePositionAdvice.front"
          values={{ carriage }}
        />
      ) : position === 'Milieu' ? (
        <FormattedMessage
          id="components.CarriagePositionAdvice.middle"
          values={{ carriage }}
        />
      ) : (
        <FormattedMessage
          id="components.CarriagePositionAdvice.back"
          values={{ carriage }}
        />
      )}
      {liveCount != null && (
        <AdviceLine data-testid="carriage-live-count">
          <FormattedMessage
            defaultMessage="Your train: {count, plural, one {# carriage} other {# carriages}}"
            id="components.GoMode.liveTrain"
            values={{ count: liveCount }}
          />
        </AdviceLine>
      )}
    </AdviceLine>
  )
}

export default GoModeCarriagePositionAdvice
