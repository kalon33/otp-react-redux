import { Itinerary, Leg } from '@opentripplanner/types'
import { useIntl } from 'react-intl'
import React, { useEffect, useState } from 'react'

import {
  CarriagePositionAdvice,
  getPositionnementAdvice
} from '../../util/idfm-positionnement'

const TRANSIT_MODES = new Set(['BUS', 'FERRY', 'RAIL', 'SUBWAY', 'TRAM'])

export interface LegAdvices {
  /** How to get off by the arrival station's exit. */
  alight?: CarriagePositionAdvice
  /** Where to stand on the boarding platform, for the rider's exit. */
  board?: CarriagePositionAdvice
  fromName?: string
  line?: string
  toName?: string
}

/**
 * The positionnement-dans-la-rame advices of every transit leg of an
 * itinerary: boarding (which part of the train to board to reach the exit)
 * and alighting (which carriages lead to the arrival station's exit).
 * Legs the referential does not document are absent from the result.
 */
export function useLegCarriageAdvices(
  itinerary?: Itinerary | null
): LegAdvices[] {
  const [advices, setAdvices] = useState<LegAdvices[]>([])

  useEffect(() => {
    let active = true
    const legs = (itinerary?.legs || []).filter((leg: Leg) =>
      TRANSIT_MODES.has(leg.mode)
    )
    if (legs.length === 0) {
      setAdvices([])
      return
    }
    let pending = legs.length
    const collected: LegAdvices[] = legs.map((leg: Leg) => ({
      fromName: leg.from?.name,
      line: leg.routeShortName,
      toName: leg.to?.name
    }))
    // The itinerary's final destination: the exit nearest the remaining walk
    // is the one closest to it (geometry, not name aggregation).
    const finalLeg = (itinerary?.legs || []).at(-1)
    const destinationPoint =
      finalLeg?.to?.lat != null && finalLeg?.to?.lon != null
        ? { lat: finalLeg.to.lat, lon: finalLeg.to.lon }
        : null
    const settle = () => {
      if (!active) return
      pending -= 1
      if (pending === 0) {
        setAdvices(collected.filter((entry) => entry.board || entry.alight))
      }
    }
    collected.forEach((entry, index) => {
      const leg = legs[index]
      // The referential is keyed on the ALIGHT station (from_name = where the
      // rider gets off, to_name = the exit or connection there), so the
      // lookup names the alight stop for both station and destination — the
      // boarding-stop key (the previous bug, rider report 2026-12-04)
      // matched nothing. One lookup: the boarding and alighting wordings
      // describe the same single fact (which carriage to be in).
      // The connection the rider continues on is the NEXT transit leg's
      // boarding platform: its arrêt de référence (to_id) names the exact
      // connection row. The last transit leg has no next one — the rider
      // exits the station — so the station's exits are summarized.
      const nextLeg = legs[index + 1]
      getPositionnementAdvice({
        destination: nextLeg ? leg.to?.name : undefined,
        destinationPoint: nextLeg ? null : destinationPoint,
        line: leg.routeShortName,
        // The alight platform's GTFS id names the direction (each direction's
        // platform has its own arrêt de référence, which the referential's
        // from_id uses), so the advice matches the direction the rider rides.
        platformId: leg.to?.stop?.gtfsId ?? leg.to?.stopId ?? null,
        station: leg.to?.name,
        targetPlatformId: nextLeg
          ? nextLeg.from?.stop?.gtfsId ?? nextLeg.from?.stopId ?? null
          : null
      })
        .then((advice) => {
          if (active) {
            entry.board = advice
            entry.alight = advice
          }
        })
        .catch(() => undefined)
        .finally(() => {
          settle()
        })
    })
    return () => {
      active = false
    }
  }, [itinerary])

  return advices
}

export function carriageAdviceMessageId(
  advice: CarriagePositionAdvice | undefined,
  kind: 'alight' | 'board'
): string | null {
  if (!advice) return null
  const position =
    advice.position === 'Avant'
      ? 'front'
      : advice.position === 'Milieu'
      ? 'middle'
      : 'back'
  return kind === 'alight'
    ? `components.GoMode.alightPosition.${position}`
    : `components.CarriagePositionAdvice.${position}`
}

/**
 * The advices as plain localized text lines, one per documented leg — the
 * format the copy-as-text button appends to the itinerary text and the
 * printable view lists under the itinerary.
 */
export function carriageAdviceTextLines(
  intl: ReturnType<typeof useIntl>,
  advices: LegAdvices[]
): string[] {
  const lines: string[] = []
  for (const entry of advices) {
    const pieces: string[] = []
    const boardId = carriageAdviceMessageId(entry.board, 'board')
    if (boardId) {
      pieces.push(
        `${intl.formatMessage(
          { id: 'components.CarriagePositionAdvice.boardAt' },
          { station: entry.fromName }
        )} ${intl.formatMessage(
          { id: boardId },
          { carriage: entry.board?.carriageNumber || undefined }
        )}`
      )
    }
    const alightId = carriageAdviceMessageId(entry.alight, 'alight')
    if (alightId) {
      pieces.push(
        `${intl.formatMessage(
          { id: 'components.CarriagePositionAdvice.alightAt' },
          { station: entry.toName }
        )} ${intl.formatMessage(
          { id: alightId },
          { carriage: entry.alight?.carriageNumber || undefined }
        )}`
      )
    }
    if (pieces.length > 0) {
      lines.push(`${entry.line} — ${pieces.join(' · ')}`)
    }
  }
  return lines
}

/**
 * The printable and copyable summary of a trip's positionnement advices:
 * one line per documented transit leg.
 */
export default function CarriageAdvicesBlock({
  itinerary
}: {
  itinerary?: Itinerary | null
}): JSX.Element | null {
  const intl = useIntl()
  const advices = useLegCarriageAdvices(itinerary)
  const lines = carriageAdviceTextLines(intl, advices)
  if (lines.length === 0) return null
  return (
    <div className="carriage-advices">
      <h3>
        {intl.formatMessage(
          {
            defaultMessage: 'Where to stand in the train',
            id: 'components.CarriagePositionAdvice.summaryTitle'
          },
          undefined
        )}
      </h3>
      <ul>
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  )
}
