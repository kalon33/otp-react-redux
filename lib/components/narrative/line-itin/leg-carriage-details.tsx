import { FormattedMessage, useIntl } from 'react-intl'
import { Leg } from '@opentripplanner/types'
import React, { useContext, useEffect, useState } from 'react'
import styled from 'styled-components'

import { CARRIAGE_MESSAGE_IDS, carriageExitLine } from '../carriage-advices'
import {
  CarriagePositionAdvice,
  getLineCarriageCount,
  getPositionnementAdvice
} from '../../../util/idfm-positionnement'

import ItineraryLegsContext from './itinerary-legs-context'

/**
 * The advice lines sit in the leg's own text flow (rider request
 * 2026-12-05: the 85% size read as fine print next to the "Ride 5 minutes"
 * line): no smaller font, just a little air above.
 */
const Container = styled.div`
  margin-top: 4px;
`

const Length = styled.span`
  white-space: nowrap;
`

interface PositionTextProps {
  carriage: number | undefined
  messages: { carriage: string; noCarriage: string }
}

/** One position wording, so the renders below stay linear. */
function PositionText({ carriage, messages }: PositionTextProps): JSX.Element {
  // No carriage to name (neither the referential nor the fleet table
  // documents this line's train length): the wording omits "(voiture …)"
  // rather than showing an empty one (rider report 2026-12-05).
  return (
    <FormattedMessage
      id={carriage ? messages.carriage : messages.noCarriage}
      values={{ carriage }}
    />
  )
}

const TRANSIT_MODES = new Set(['BUS', 'FERRY', 'RAIL', 'SUBWAY', 'TRAM'])

/**
 * Whether the referentials this module consults describe the leg's own
 * network: the positionnement-dans-la-rame dataset is IDFM's, and a line
 * LABEL can exist in several networks of a merged graph (rider report
 * 2027-01-01: a Cap Cotentin bus 2 leg showed "Rame de 5 voitures" —
 * métro 2's length, resolved from the bare label "2"). The GTFS ids of
 * IDFM stops carry the IDFM scope, whatever the feed id of the build.
 */
function isIdfmLeg(leg: Leg): boolean {
  const ids = [
    leg.from?.stop?.gtfsId ?? leg.from?.stopId,
    leg.to?.stop?.gtfsId ?? leg.to?.stopId
  ].filter((id): id is string => typeof id === 'string' && id.length > 0)
  // No id evidence at all (a bare test leg, or an exotic feed): keep the
  // legacy label-based lookup rather than dropping the advice.
  if (ids.length === 0) return true
  return ids.some((id) => /(^|:)IDFM:/.test(id))
}

interface Props {
  leg: Leg
}

/**
 * The leg's positionnement advice (IDFM positionnement-dans-la-rame) and
 * train length, resolved once per leg.
 *
 * The hook receives only its own leg, so the itinerary legs it lives in
 * come from the context the itinerary body provides: they name the next
 * transit leg's boarding platform (the exact connection join, through its
 * stop id) and, for the last transit leg, the itinerary's final destination
 * (the exit geometrically closest to the remaining walk is chosen).
 */
function useLegCarriageAdvice(
  leg: Leg
): [CarriagePositionAdvice | undefined, number | undefined] {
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
    // A leg of another network (a merged graph runs several) never
    // consults IDFM's referential at all: its line label can collide with
    // an IDFM line's ("2" is a Cap Cotentin bus AND métro 2) and the
    // referential would answer the wrong network's train.
    if (!isIdfmLeg(leg)) return () => undefined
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

  return [advice, carriageCount]
}

/**
 * Where to stand on the BOARDING platform of a transit leg of an itinerary
 * (to be positioned for the rider's exit at the end of the leg, or the
 * connection they continue on), plus the line's train length. Rendered in
 * the leg's subheader: the advice sits where the rider boards.
 * Renders nothing when the referential documents neither — outside the
 * IDFM metro/RER network this is always the case.
 */
export function LegBoardCarriageDetails({ leg }: Props): JSX.Element | null {
  const [advice, carriageCount] = useLegCarriageAdvice(leg)
  const knownLength = carriageCount != null && carriageCount >= 2
  if (!advice && !knownLength) return null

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
            messages={CARRIAGE_MESSAGE_IDS[advice.position].board}
          />
          {advice.estimated && (
            <>
              {' '}
              <FormattedMessage id="components.CarriagePositionAdvice.estimated" />
            </>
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

/**
 * Where to be in the train to come out right at the leg's ARRIVAL station,
 * and the exit to take there. Rendered at the end of the leg body — the
 * rider reads it where they get off, not above the leg they are about to
 * ride (rider request 2026-12-05).
 */
export function LegAlightCarriageDetails({ leg }: Props): JSX.Element | null {
  const [advice] = useLegCarriageAdvice(leg)
  const intl = useIntl()
  if (!advice) return null
  const exitLine = carriageExitLine(intl, advice)

  return (
    <Container className="leg-carriage-details">
      <div data-testid="leg-carriage-alight-advice">
        <FormattedMessage
          defaultMessage="Get off at {station}:"
          id="components.CarriagePositionAdvice.alightAt"
          values={{ station: leg.to?.name }}
        />{' '}
        <PositionText
          carriage={advice.carriageNumber || undefined}
          messages={CARRIAGE_MESSAGE_IDS[advice.position].alight}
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
    </Container>
  )
}

export default LegBoardCarriageDetails
