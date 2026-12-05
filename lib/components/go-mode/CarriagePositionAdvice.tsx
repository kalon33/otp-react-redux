import { FormattedMessage, useIntl } from 'react-intl'
import React, { useEffect, useState } from 'react'
import styled from 'styled-components'

import { carriageExitLine } from '../narrative/carriage-advices'
import {
  CarriagePositionAdvice,
  getPositionnementAdvice
} from '../../util/idfm-positionnement'

/** The itinerary's final destination: the exit nearest the remaining walk. */
interface Point {
  lat: number
  lon: number
}

const AdviceLine = styled.div`
  color: inherit;
  font-size: 90%;
  margin: 6px 0 0;
`

interface Props {
  /**
   * The itinerary's final destination (lat/lon), when this leg is the last
   * transit one: the station's exit geometrically closest to the remaining
   * walk is chosen instead of aggregating the exits.
   */
  destinationPoint?: Point | null
  /**
   * Which end of the ride the advice is for: standing on the platform about
   * to board ('board'), or aboard approaching the stop where the rider gets
   * off ('alight').
   */
  kind: 'alight' | 'board'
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
   * The leg's previous stop (lat/lon): the travel bearing the placement
   * estimation needs when the referential does not document the station.
   */
  previousPoint?: Point | null
  /**
   * The station the advice is keyed on in the IDFM referential
   * (positionnement-dans-la-rame): from_name is the ALIGHT station — where
   * the rider gets off — for both kinds, because the referential answers
   * "where in the train to be to come out by your exit at that station".
   */
  station?: string
  /**
   * The GTFS id of the platform the rider continues on at their alight stop
   * (the next leg's boarding stop), when known: its connection row is used
   * exactly, without any name ambiguity.
   */
  targetPlatformId?: string | null
  /**
   * The destinations to try, in order, when looking up the advice: the
   * alight stop's own exit (named like the station), then anything else the
   * caller can offer (e.g. the headsign) as a secondary guess. When none
   * matches, the station's exits are summarized (the most frequently
   * documented position).
   */
  targets?: Array<string | undefined>
}

/**
 * Resolves the advice by trying the candidate targets in order, then the
 * station's exits (the rider's own exit is unknown: the most frequently
 * documented position serves both wordings). The first hit wins.
 */
async function resolveCarriageAdvice({
  destinationPoint,
  line,
  platformId,
  previousPoint,
  station,
  targetPlatformId,
  targets
}: {
  destinationPoint?: Point | null
  line: string
  platformId?: string | null
  /** The leg's previous stop: the travel bearing for the estimation. */
  previousPoint?: Point | null
  station: string
  targetPlatformId?: string | null
  targets: string[]
}): Promise<CarriagePositionAdvice | undefined> {
  for (const target of targets) {
    if (!target) continue
    const advice = await getPositionnementAdvice({
      destination: target,
      line,
      platformId,
      previousPoint,
      station,
      targetPlatformId
    })
    if (advice) return advice
  }
  return getPositionnementAdvice({
    destination: undefined,
    destinationPoint,
    line,
    platformId,
    previousPoint,
    station,
    targetPlatformId
  })
}

/**
 * Where to stand in the train, from the IDFM open-data
 * "positionnement-dans-la-rame" referential: on the platform it tells the
 * rider which part of the train to board to reach their exit or connection
 * more easily; aboard, it tells them which carriages to move toward to get
 * off by their exit. Renders nothing when the referential has no advice.
 */
const GoModeCarriagePositionAdvice = ({
  destinationPoint,
  kind,
  line,
  liveCarriageCount,
  platformId,
  previousPoint,
  station,
  targetPlatformId,
  targets
}: Props) => {
  const [advice, setAdvice] = useState<CarriagePositionAdvice | undefined>()
  // A new array instance every render would restart the lookup each time;
  // the effect keys on the joined targets instead.
  const targetsKey = (targets || []).filter(Boolean).join('\u0001')
  // A fresh point object every render would restart the lookup; key on it.
  const destinationPointKey = destinationPoint
    ? `${destinationPoint.lat},${destinationPoint.lon}`
    : ''
  // Same keying for the previous stop (the estimation's travel bearing).
  const previousPointKey = previousPoint
    ? `${previousPoint.lat},${previousPoint.lon}`
    : ''
  const previousPointResolved =
    previousPointKey && previousPoint ? previousPoint : undefined
  const point =
    destinationPointKey && destinationPoint ? destinationPoint : undefined

  useEffect(() => {
    let active = true
    const candidateTargets = targetsKey ? targetsKey.split('\u0001') : []
    if (!line || !station) {
      setAdvice(undefined)
      return
    }
    resolveCarriageAdvice({
      destinationPoint: point ?? null,
      line,
      platformId,
      previousPoint: previousPointResolved ?? null,
      station,
      targetPlatformId,
      targets: candidateTargets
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
  }, [
    destinationPointKey,
    line,
    platformId,
    previousPointKey,
    station,
    targetPlatformId,
    targetsKey
  ])

  const intl = useIntl()
  if (!advice) return null

  const exitLine = carriageExitLine(intl, advice)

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
      {advice.estimated && (
        <>
          {' '}
          <FormattedMessage id="components.CarriagePositionAdvice.estimated" />
        </>
      )}
      {kind === 'alight' && exitLine && (
        <AdviceLine data-testid="carriage-position-exit">{exitLine}</AdviceLine>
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
