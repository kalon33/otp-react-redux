import { defineMessages, useIntl } from 'react-intl'
import { Itinerary, Leg } from '@opentripplanner/types'
import React, { useEffect, useState } from 'react'

import {
  CarriagePositionAdvice,
  getPositionnementAdvice
} from '../../util/idfm-positionnement'

const TRANSIT_MODES = new Set(['BUS', 'FERRY', 'RAIL', 'SUBWAY', 'TRAM'])

/**
 * The leg's previous stop before the alight one (the last intermediate
 * stop, or the boarding stop), as a lat/lon point: the travel bearing for
 * the placement estimation. Undefined when the leg carries no coordinates.
 */
function previousStopPoint(leg: Leg): { lat: number; lon: number } | null {
  const stops = (leg.intermediateStops || []).filter(
    (stop) => stop?.lat != null && stop?.lon != null
  )
  const previous = stops[stops.length - 1] ?? leg.from
  return previous?.lat != null && previous?.lon != null
    ? { lat: previous.lat, lon: previous.lon }
    : null
}

export interface LegAdvices {
  /** How to get off by the arrival station's exit. */
  alight?: CarriagePositionAdvice
  /** Where to stand on the boarding platform, for the rider's exit. */
  board?: CarriagePositionAdvice
  fromName?: string
  /**
   * The leg's index in itinerary.legs: how the advice is attached to its leg
   * (per-leg integration in the copied text and the printed view), not
   * listed in a summary block at the end.
   */
  legIndex: number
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
      legIndex: (itinerary?.legs || []).indexOf(leg),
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
      // The leg's previous stop: the travel bearing the placement
      // estimation needs (front of the train = along it).
      const previousPoint = previousStopPoint(leg)
      getPositionnementAdvice({
        destination: nextLeg ? leg.to?.name : undefined,
        destinationPoint: nextLeg ? null : destinationPoint,
        line: leg.routeShortName,
        // The alight platform's GTFS id names the direction (each direction's
        // platform has its own arrêt de référence, which the referential's
        // from_id uses), so the advice matches the direction the rider rides.
        platformId: leg.to?.stop?.gtfsId ?? leg.to?.stopId ?? null,

        previousPoint,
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

// The twelve position wordings, declared through defineMessages so the
// formatjs extraction (the i18n checker) sees every id - they are selected
// at runtime by position and by whether a carriage can be named.
const POSITION_MESSAGES = defineMessages({
  alightBack: { id: 'components.GoMode.alightPosition.back' },
  alightBackNoCarriage: {
    id: 'components.GoMode.alightPosition.backNoCarriage'
  },
  alightFront: { id: 'components.GoMode.alightPosition.front' },
  alightFrontNoCarriage: {
    id: 'components.GoMode.alightPosition.frontNoCarriage'
  },
  alightMiddle: { id: 'components.GoMode.alightPosition.middle' },
  alightMiddleNoCarriage: {
    id: 'components.GoMode.alightPosition.middleNoCarriage'
  },
  boardBack: { id: 'components.CarriagePositionAdvice.back' },
  boardBackNoCarriage: {
    id: 'components.CarriagePositionAdvice.backNoCarriage'
  },
  boardFront: { id: 'components.CarriagePositionAdvice.front' },
  boardFrontNoCarriage: {
    id: 'components.CarriagePositionAdvice.frontNoCarriage'
  },
  boardMiddle: { id: 'components.CarriagePositionAdvice.middle' },
  boardMiddleNoCarriage: {
    id: 'components.CarriagePositionAdvice.middleNoCarriage'
  }
})

/**
 * The position wordings, keyed by the referential's value: with a named
 * carriage, and without one (lines whose train length is unknown - a line
 * neither the referential nor the fleet table documents - omit
 * "(voiture ...)" rather than showing an empty one, rider report
 * 2026-12-05).
 */
export const CARRIAGE_MESSAGE_IDS: Record<
  CarriagePositionAdvice['position'],
  {
    alight: { carriage: string; noCarriage: string }
    board: { carriage: string; noCarriage: string }
  }
> = {
  Arrière: {
    alight: {
      carriage: POSITION_MESSAGES.alightBack.id,
      noCarriage: POSITION_MESSAGES.alightBackNoCarriage.id
    },
    board: {
      carriage: POSITION_MESSAGES.boardBack.id,
      noCarriage: POSITION_MESSAGES.boardBackNoCarriage.id
    }
  },
  Avant: {
    alight: {
      carriage: POSITION_MESSAGES.alightFront.id,
      noCarriage: POSITION_MESSAGES.alightFrontNoCarriage.id
    },
    board: {
      carriage: POSITION_MESSAGES.boardFront.id,
      noCarriage: POSITION_MESSAGES.boardFrontNoCarriage.id
    }
  },
  Milieu: {
    alight: {
      carriage: POSITION_MESSAGES.alightMiddle.id,
      noCarriage: POSITION_MESSAGES.alightMiddleNoCarriage.id
    },
    board: {
      carriage: POSITION_MESSAGES.boardMiddle.id,
      noCarriage: POSITION_MESSAGES.boardMiddleNoCarriage.id
    }
  }
}

/**
 * The exit the rider should take at the alight station, as localized text:
 * the acces referential's official exit number and street ("Sortie 3 —
 * r. des Blagis"), when the advice names one. Null when the advice targets
 * a connection platform instead, or nothing.
 */
export function carriageExitLine(
  intl: ReturnType<typeof useIntl>,
  advice?: CarriagePositionAdvice
): string | null {
  if (!advice) return null
  const isExit =
    advice.targetType === 'access_point' ||
    (advice.estimated && advice.targetName)
  if (!isExit || !advice.targetName) return null
  if (advice.targetShortName) {
    return intl.formatMessage(
      { id: 'components.CarriagePositionAdvice.exit' },
      { exit: advice.targetShortName, name: advice.targetName }
    )
  }
  return intl.formatMessage(
    { id: 'components.CarriagePositionAdvice.exitName' },
    { name: advice.targetName }
  )
}

export function carriageAdviceMessageId(
  advice: CarriagePositionAdvice | undefined,
  kind: 'alight' | 'board'
): string | null {
  if (!advice) return null
  const ids = CARRIAGE_MESSAGE_IDS[advice.position][kind]
  // No carriage to name (neither the referential nor the fleet table
  // documents this line's train length): the wording omits "(voiture …)"
  // rather than showing an empty one (rider report 2026-12-05).
  return advice.carriageNumber ? ids.carriage : ids.noCarriage
}

/**
 * One leg's positionnement advice as plain localized text lines — the format
 * the copy-as-text button and the printed view attach to the leg itself
 * (per-leg integration, rider request 2026-12-04: a summary block appended at
 * the end of the text made the advice impractical to read along the steps).
 */
/**
 * The BOARD advice of one leg as plain localized text lines — where to
 * stand on the boarding platform. Rendered at the leg's departure stop.
 */
export function carriageBoardLinesForLeg(
  intl: ReturnType<typeof useIntl>,
  entry: LegAdvices
): string[] {
  // A DERIVED advice (station the RATP referential does not document) is
  // coarser than an official row: it says so, in every surface.
  const suffix =
    entry.board?.estimated || entry.alight?.estimated
      ? ` ${intl.formatMessage({
          id: 'components.CarriagePositionAdvice.estimated'
        })}`
      : ''
  const boardId = carriageAdviceMessageId(entry.board, 'board')
  if (!boardId) return []
  return [
    `${intl.formatMessage(
      { id: 'components.CarriagePositionAdvice.boardAt' },
      { station: entry.fromName }
    )} ${intl.formatMessage(
      { id: boardId },
      { carriage: entry.board?.carriageNumber || undefined }
    )}${suffix}`
  ]
}

/**
 * The ALIGHT advice of one leg as plain localized text lines — where to be
 * in the train to come out right, and the exit to take there. Rendered at
 * the leg's arrival stop (rider request 2026-12-05: the descent advice
 * belongs where the rider gets off, not above the leg).
 */
export function carriageAlightLinesForLeg(
  intl: ReturnType<typeof useIntl>,
  entry: LegAdvices
): string[] {
  const suffix =
    entry.board?.estimated || entry.alight?.estimated
      ? ` ${intl.formatMessage({
          id: 'components.CarriagePositionAdvice.estimated'
        })}`
      : ''
  const alightId = carriageAdviceMessageId(entry.alight, 'alight')
  if (!alightId) return []
  const lines = [
    `${intl.formatMessage(
      { id: 'components.CarriagePositionAdvice.alightAt' },
      { station: entry.toName }
    )} ${intl.formatMessage(
      { id: alightId },
      { carriage: entry.alight?.carriageNumber || undefined }
    )}`
  ]
  // The exit to take there, when the advice names one.
  const exitLine = carriageExitLine(intl, entry.alight)
  if (exitLine) lines.push(exitLine)
  return lines.map((line) => `${line}${suffix}`)
}

/**
 * One leg's full positionnement advice as plain localized text lines.
 */
export function carriageAdviceLinesForLeg(
  intl: ReturnType<typeof useIntl>,
  entry: LegAdvices
): string[] {
  return [
    ...carriageBoardLinesForLeg(intl, entry),
    ...carriageAlightLinesForLeg(intl, entry)
  ]
}
