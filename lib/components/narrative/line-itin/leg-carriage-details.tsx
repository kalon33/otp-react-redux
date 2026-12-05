import { FormattedMessage, useIntl } from 'react-intl'
import { Leg } from '@opentripplanner/types'
import React, { useContext, useEffect, useState } from 'react'
import styled from 'styled-components'

import { carriageExitLine } from '../carriage-advices'
import {
  CarriagePositionAdvice,
  getLineCarriageCount,
  getPositionnementAdvice
} from '../../../util/idfm-positionnement'

import ItineraryLegsContext from './itinerary-legs-context'

const Container = styled.div`
  font-size: 85%;
  margin-top: 4px;
`

const Length = styled.span`
  white-space: nowrap;
`

/** The messages naming a carriage position, keyed by the referential's value. */
const BOARD_POSITION_MESSAGES = {
  Arrière: 'components.CarriagePositionAdvice.back',
  Avant: 'components.CarriagePositionAdvice.front',
  Milieu: 'components.CarriagePositionAdvice.middle'
} as const

const ALIGHT_POSITION_MESSAGES = {
  Arrière: 'components.GoMode.alightPosition.back',
  Avant: 'components.GoMode.alightPosition.front',
  Milieu: 'components.GoMode.alightPosition.middle'
} as const

interface PositionTextProps {
  carriage: number | undefined
  messages: Record<CarriagePositionAdvice['position'], string>
  position: CarriagePositionAdvice['position']
}

/** One position wording, so the render below stays linear. */
function PositionText({
  carriage,
  messages,
  position
}: PositionTextProps): JSX.Element {
  return <FormattedMessage id={messages[position]} values={{ carriage }} />
}

const TRANSIT_MODES = new Set(['BUS', 'FERRY', 'RAIL', 'SUBWAY', 'TRAM'])

interface Props {
  leg: Leg
}

/**
 * The train composition of a transit leg of an itinerary, from the IDFM
 * open-data "positionnement-dans-la-rame" referential: where to stand on the
 * boarding platform (to be positioned for the rider's exit at the end of the
 * leg, or the connection they continue on), and the line's train length.
 * Renders nothing when the referential documents neither — outside the IDFM
 * metro/RER network this is always the case.
 *
 * The component receives only its own leg, so the itinerary legs it lives in
 * come from the context the itinerary body provides: they name the next
 * transit leg's boarding platform (the exact connection join, through its
 * stop id) and, for the last transit leg, the itinerary's final destination
 * (the exit geometrically closest to the remaining walk is chosen).
 */
export default function LegCarriageDetails({ leg }: Props): JSX.Element | null {
  const legs = useContext(ItineraryLegsContext)
  const [advice, setAdvice] = useState<CarriagePositionAdvice | undefined>()
  const [carriageCount, setCarriageCount] = useState<number | undefined>()

  useEffect(() => {
    let active = true
    // The referential (IDFM positionnement-dans-la-rame) is keyed on the
    // ALIGHT station: from_name is the station where the rider gets off,
    // to_name the exit or connection they take there. The lookup names the
    // alight stop; the boarding wording describes the same single fact
    // (which carriage to be in to come out right).
    const transitLegs = (legs || []).filter(
      (legEntry) => legEntry && TRANSIT_MODES.has(legEntry.mode)
    )
    const position = transitLegs.indexOf(leg)
    const isLastTransitLeg = position === transitLegs.length - 1
    const nextTransitLeg =
      position >= 0 && !isLastTransitLeg ? transitLegs[position + 1] : null
    // The leg's previous stop before the alight one: the travel bearing
    // the placement estimation needs (front of the train = along it).
    const stops = (leg.intermediateStops || []).filter(
      (stop) => stop?.lat != null && stop?.lon != null
    )
    const previousStop = stops[stops.length - 1] ?? leg.from
    const previousPoint =
      previousStop?.lat != null && previousStop?.lon != null
        ? { lat: previousStop.lat, lon: previousStop.lon }
        : null
    const finalLeg = legs?.at(-1)
    const destinationPoint =
      isLastTransitLeg && finalLeg?.to?.lat != null && finalLeg?.to?.lon != null
        ? { lat: finalLeg.to.lat, lon: finalLeg.to.lon }
        : null
    getPositionnementAdvice({
      destination: nextTransitLeg ? leg.to?.name : undefined,
      destinationPoint,
      line: leg.routeShortName,
      // The alight platform's GTFS id names the direction (each direction's
      // platform has its own arrêt de référence, which the referential's
      // from_id uses), so the advice matches the direction the rider rides.
      platformId: leg.to?.stop?.gtfsId ?? leg.to?.stopId ?? null,

      previousPoint,
      station: leg.to?.name,
      // The connection the rider continues on: the next transit leg's
      // boarding platform, joined exactly through its stop id.
      targetPlatformId: nextTransitLeg
        ? nextTransitLeg.from?.stop?.gtfsId ??
          nextTransitLeg.from?.stopId ??
          null
        : null
    })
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
  }, [leg, legs])

  const intl = useIntl()
  const knownLength = carriageCount != null && carriageCount >= 2
  if (!advice && !knownLength) return null
  const exitLine = carriageExitLine(intl, advice)

  return (
    <Container className="leg-carriage-details">
      {advice && (
        <div data-testid="leg-carriage-board-advice">
          <FormattedMessage
            defaultMessage="Board at {station}:"
            id="components.CarriagePositionAdvice.boardAt"
            values={{ station: leg.from?.name }}
          />{' '}
          <PositionText
            carriage={advice.carriageNumber || undefined}
            messages={BOARD_POSITION_MESSAGES}
            position={advice.position}
          />
          {advice.estimated && (
            <>
              {' '}
              <FormattedMessage id="components.CarriagePositionAdvice.estimated" />
            </>
          )}
        </div>
      )}
      {advice && (
        <div data-testid="leg-carriage-alight-advice">
          <FormattedMessage
            defaultMessage="Get off at {station}:"
            id="components.CarriagePositionAdvice.alightAt"
            values={{ station: leg.to?.name }}
          />{' '}
          <PositionText
            carriage={advice.carriageNumber || undefined}
            messages={ALIGHT_POSITION_MESSAGES}
            position={advice.position}
          />
          {advice.estimated && (
            <>
              {' '}
              <FormattedMessage id="components.CarriagePositionAdvice.estimated" />
            </>
          )}
          {exitLine && (
            <div data-testid="leg-carriage-exit-advice">{exitLine}</div>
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
