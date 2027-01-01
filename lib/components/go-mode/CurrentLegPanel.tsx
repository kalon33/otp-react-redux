import React from 'react'
import type { Leg } from '@opentripplanner/types'

import type { LegFrequencyEntry } from '../../util/leg-frequency'
import type { TripProgress } from '../../util/go-mode/progress-calculator'

import { LegPanelContainer } from './styled'
import TransitProgress from './TransitProgress'
import WalkingNavigation from './WalkingNavigation'

interface Props {
  /**
   * The trip is over (goMode.arrivedAt is set). The card stays — the rider may
   * still be walking the last few metres and the map keeps drawing them — but
   * it stops issuing turns: on 2026-09-09 the walking card read "<1 min · Turn
   * right on alley · 39 ft" directly above the "You've arrived" card.
   */
  arrived?: boolean
  boardingStopData?: any
  departureOverride?: number | null
  /** The run that override names (29.3) — see WalkingNavigation. */
  departureOverrideTripId?: string | null
  /**
   * The itinerary's final destination (lat/lon) when this leg is the last
   * transit one: picks the alight station's exit nearest the remaining walk.
   */
  finalDestinationPoint?: { lat: number; lon: number } | null
  leg: Leg
  /** config.mapillary — handed to the walking card's street-imagery link. */
  mapillaryConfig?: any
  nextLeg?: Leg
  /** "On a different bus?" (51.1) — see WalkingNavigation / TransitProgress. */
  onChooseBus?: () => void
  /** Recording hook — see WalkingNavigation. */
  onDepartureMismatch?: (info: {
    cardDepartureMs: number | null
    heldTripId: string | null
    reason: string
    tickDepartureMs: number | null
    /** The run the tick is on (38.1) — beside heldTripId. */
    tickTripId?: string | null
  }) => void
  onExit?: () => void
  onSelectDeparture?: (epochMs: number | null, tripId?: string | null) => void
  progress: TripProgress
  /**
   * The GTFS id of the platform the rider continues on at their alight stop
   * (the next transit leg's boarding stop), when any.
   */
  targetPlatformId?: string | null
  /** How often the transfer's route runs (58.1) — see WalkingNavigation. */
  transferFrequency?: LegFrequencyEntry | null
  units: 'imperial' | 'metric'
}

const TRANSIT_MODES = new Set(['BUS', 'FERRY', 'RAIL', 'SUBWAY', 'TRAM'])

/**
 * The leg's previous stop before the alight one (the last intermediate stop,
 * or the boarding stop) as a lat/lon point: the travel bearing the placement
 * estimation needs. Null when the leg carries no coordinates.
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

const CurrentLegPanel = ({
  arrived,
  boardingStopData,
  departureOverride,
  departureOverrideTripId,
  finalDestinationPoint,
  leg,
  mapillaryConfig,
  nextLeg,
  onChooseBus,
  onDepartureMismatch,
  onExit,
  onSelectDeparture,
  progress,
  targetPlatformId,
  transferFrequency,
  units
}: Props) => {
  const isTransit = TRANSIT_MODES.has(leg.mode)
  const isWalking = leg.mode === 'WALK' || leg.mode === 'BICYCLE'

  return (
    <LegPanelContainer>
      {isTransit && (
        <TransitProgress
          destinationPoint={finalDestinationPoint ?? null}
          leg={leg}
          onChooseBus={onChooseBus}
          onExit={onExit}
          previousPoint={previousStopPoint(leg)}
          progress={progress}
          targetPlatformId={targetPlatformId ?? null}
        />
      )}
      {isWalking && (
        <WalkingNavigation
          arrived={arrived}
          boardingStopData={boardingStopData}
          departureOverride={departureOverride}
          departureOverrideTripId={departureOverrideTripId}
          leg={leg}
          mapillaryConfig={mapillaryConfig}
          nextLeg={nextLeg}
          onChooseBus={onChooseBus}
          onDepartureMismatch={onDepartureMismatch}
          onExit={onExit}
          onSelectDeparture={onSelectDeparture}
          progress={progress}
          transferFrequency={transferFrequency}
          units={units}
        />
      )}
      {/* Fallback: unknown modes get walking navigation */}
      {!isTransit && !isWalking && (
        <WalkingNavigation
          arrived={arrived}
          boardingStopData={boardingStopData}
          departureOverride={departureOverride}
          departureOverrideTripId={departureOverrideTripId}
          leg={leg}
          mapillaryConfig={mapillaryConfig}
          nextLeg={nextLeg}
          onChooseBus={onChooseBus}
          onDepartureMismatch={onDepartureMismatch}
          onExit={onExit}
          onSelectDeparture={onSelectDeparture}
          progress={progress}
          transferFrequency={transferFrequency}
          units={units}
        />
      )}
    </LegPanelContainer>
  )
}

export default CurrentLegPanel
