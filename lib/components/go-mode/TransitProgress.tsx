import { connect } from 'react-redux'
import { FormattedMessage, useIntl } from 'react-intl'
import { humanizeDistanceStringImperial } from '@opentripplanner/humanize-distance'
import React, { useRef } from 'react'
import type { Leg } from '@opentripplanner/types'

import * as goModeActions from '../../actions/go-mode'
import { alightBannerLevel } from '../../util/go-mode/progress-calculator'
import {
  displayVehicleLabel,
  NO_LIVE_VEHICLE_POLLS
} from '../../util/go-mode/vehicle-matching'
import { formatMinutes } from '../../util/go-mode/countdown'
import { getLegRouteId } from '../../util/go-mode/departure-anchor'
import { getModeIcon } from '../../util/go-mode/mode-icon'
import {
  isWaitingForDeparture,
  lastTripSighting,
  noteTripSighting,
  waitingBusStatus
} from '../../util/go-mode/waiting-at-stop'
import { legBlockingDisruption } from '../../util/service-disruptions'
import { legBoard } from '../../util/go-mode/live-itinerary'
import {
  tripStopIdsInOrder,
  VEHICLE_MATCH_FRESH_MS,
  VEHICLE_RECORD_STALE_SEC
} from '../../util/go-mode/transit-trust'
import type { LiveLegTime } from '../../util/go-mode/types'
import type { TripProgress } from '../../util/go-mode/progress-calculator'
import type {
  VehicleMatchResult,
  VehiclePosition
} from '../../util/go-mode/vehicle-matching'

import {
  AlertBanner,
  CardBackButton,
  ChooseBusLink,
  LocatingIndicator,
  NavCard,
  NavExtras,
  NavEyebrow,
  NavEyebrowRow,
  NavHero,
  NavRoutePill,
  NextStopLine,
  ProgressBarFill,
  ProgressBarTrack,
  ResetButton,
  RouteDirection,
  routePillColors,
  StatusChipRow,
  StopsCount,
  StopsHero,
  StopsLabel,
  TransitContainer,
  VehicleTrackingBadge
} from './styled'
import GoModeCarriagePositionAdvice from './CarriagePositionAdvice'
import InterruptedServiceBanner from '../narrative/interrupted-service-banner'
import RealtimeTime from './RealtimeTime'

/**
 * The least crowded carriage of a live vehicle, from the GTFS-RT
 * per-carriage occupancy (occupancyPercentage: how full that carriage is).
 * Null when the feed publishes no occupancy for this vehicle's carriages —
 * the caller renders nothing rather than a guess.
 */
function leastBusyCarriage(
  vehicle?: {
    carriages?: Array<{
      carriageSequence?: number | null
      id?: string | null
      label?: string | null
      occupancyPercentage?: number | null
      occupancyStatus?: string | null
    } | null>
  } | null
): {
  label: string | null
  occupancyPercentage: number | null
} | null {
  const withPercentage = (vehicle?.carriages || [])
    .filter(
      (c) =>
        c &&
        typeof c.occupancyPercentage === 'number' &&
        Number.isFinite(c.occupancyPercentage)
    )
    .map((c) => ({
      label:
        c?.label ??
        (c?.carriageSequence != null
          ? String(c.carriageSequence)
          : c?.id ?? null),
      occupancyPercentage: c?.occupancyPercentage ?? null
    }))
  if (withPercentage.length === 0) return null
  return withPercentage.reduce((best, cur) =>
    (cur.occupancyPercentage ?? Infinity) <
    (best.occupancyPercentage ?? Infinity)
      ? cur
      : best
  )
}

/**
 * The GTFS platform code (track/voie) of a leg stop, when the feed carries
 * one — the Stop type does not declare it yet, the plan query does request
 * it (rider report 2026-12-21: state the departure and arrival tracks).
 */
const stopPlatformCode = (stop?: unknown): string | undefined =>
  (stop as { platformCode?: string } | null | undefined)?.platformCode

interface Props {
  advanceToLeg: (legIndex: number) => void
  /**
   * The itinerary's final destination (lat/lon) when this leg is the last
   * transit one: picks the alight station's exit nearest the remaining walk.
   */
  destinationPoint?: { lat: number; lon: number } | null
  emptyPolls: number
  leg: Leg
  liveLegTimes?: Record<number, LiveLegTime>
  /** "On a different bus?" (51.1) — offered only while waiting at the stop. */
  onChooseBus?: () => void
  onExit?: () => void
  /** "Pick another stop" (54.1) — the get-off list over the live trip. */
  pickAnotherAlightStop?: () => void
  /** goMode.planStopOffer — set when "I'm on the bus" went straight to the
   * plan's stop; names the trip it is about. */
  planStopOffer?: { tripId: string } | null
  /**
   * The leg's previous stop (lat/lon): the travel bearing the placement
   * estimation needs when the referential does not document the station.
   */
  previousPoint?: { lat: number; lon: number } | null
  progress: TripProgress
  /** goMode.riding — the evidenced fact that the rider is aboard this leg. */
  riding?: { legIndex: number } | null
  /**
   * transitIndex.routes[legRoute].emptyVehiclePolls — consecutive EMPTY vehicle
   * responses for this leg's route, counted once per response by the reducer
   * (27.2). Not goMode.vehicleMatch.emptyPolls: the matcher bumps that on
   * every tick (~1/s) as well as every poll, so one empty response used to
   * push it past NO_LIVE_VEHICLE_POLLS and flash "No live bus data".
   */
  routeEmptyPolls: number
  /**
   * The GTFS id of the platform the rider continues on at their alight stop
   * (the next transit leg's boarding stop), when any: its connection row is
   * used exactly, without name ambiguity.
   */
  targetPlatformId?: string | null
  /** transitIndex.trips[tripId] — the trip's stop order, when fetched. */
  tripRecord?: {
    stopTimes?: Array<{ stop?: { gtfsId?: string; id?: string } }>
  } | null
  /**
   * The planned trip's own vehicle, found by trip id in the route's vehicle
   * feed — NOT the rider-proximity match below. See waitingBusStatus (26.4).
   */
  tripVehicle?: VehiclePosition | null
  vehicleMatch?: VehicleMatchResult | null
}

/** The leg's GTFS trip id, as the tick reads it (boardTripId). */
function legTripId(leg: Leg | null | undefined): string | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const l = leg as any
  return l?.trip?.gtfsId || l?.tripId || null
}

const TransitProgress = ({
  advanceToLeg,
  destinationPoint,
  emptyPolls,
  leg,
  liveLegTimes,
  onChooseBus,
  onExit,
  pickAnotherAlightStop,
  planStopOffer,
  previousPoint,
  progress,
  riding,
  routeEmptyPolls,
  targetPlatformId,
  tripRecord,
  tripVehicle,
  vehicleMatch
}: Props) => {
  const intl = useIntl()

  // The tick's clock, which every epoch on this card was measured on (75.29,
  // as 10.4 did for ReturnCountdownCard): the wall clock on a ride, the
  // simulated one in a replay — where Date.now() put every board time in the
  // past, so the platform card never said "waiting".
  const nowMs = goModeActions.goModeNowMs()
  const tripId = legTripId(leg)
  // The trip's own bus, as this phone last held it (80.2). The sighting
  // memory outlives this card (it remounts at every leg change) and the
  // route's list (it empties once the reducer's 25.4 carry runs out), which
  // is what lets the wait tell "seen earlier this trip" from "never seen".
  noteTripSighting(tripId, tripVehicle, nowMs)
  const sighting = lastTripSighting(tripId, nowMs)
  // Past the carry, the remembered record still stands in for a short gap —
  // same rule as the tick's session.lastBoardVehicle: bounded by
  // VEHICLE_RECORD_STALE_SEC from when it was held, and waitingBusStatus
  // re-ages it from the feed's own timestamp.
  const heldRecord =
    tripVehicle && tripVehicle.tripId === tripId
      ? tripVehicle
      : sighting && nowMs - sighting.atMs <= VEHICLE_RECORD_STALE_SEC * 1000
      ? sighting.record
      : null

  /**
   * The rider is at the stop, not on the bus.
   *
   * The trip steps onto a transit leg before the bus leaves — it has to: the
   * transition is the only place startVehicleTracking runs for a mid-trip
   * transit leg (13.1) — so this card comes up for the whole platform wait and
   * used to spend it stating ride facts: stops remaining, "On Bus #1234", and
   * a button saying the rider got off. Every one of them keys on
   * currentLegIndex; none of them asks whether the rider is aboard. On
   * 2026-09-11 the rider typed their note standing 23 m from the stop, 2m11s
   * before the 08:27:31 bus, with the card already reading as a ride (13.9).
   *
   * The gate is a positive fact, not the absence of one: before the bus's own
   * departure time nobody can be riding it. Past that time the card keeps its
   * old wording even without a riding fact, so a rider genuinely aboard a bus
   * the feed never confirmed is never told they are waiting.
   */
  const aboard = riding != null && riding.legIndex === progress.currentLegIndex
  const boardTime = legBoard(
    progress.currentLegIndex ?? 0,
    leg,
    liveLegTimes || {}
  )
  const boardMs = Number(boardTime.epoch)
  // A floored epoch is "no earlier than this", not a prediction (17.6), so it
  // may not be shown as a departure time — but it is still a fact that the
  // departure has not happened.
  const departureMs = Number.isFinite(boardMs) ? boardMs : null
  // Lives in util/go-mode/waiting-at-stop since 2026-09-22: the backgrounded
  // banner makes the same claim on a different surface (13.9's second half)
  // and must not grow a second copy of this test.
  const waiting = isWaitingForDeparture({
    aboard,
    departureMs,
    leg,
    nowMs
  })

  // Only an assessed distrust suppresses (stopsTrusted is unset on legacy
  // trusted paths); a deviated route match means the count is being measured
  // against a leg the rider may not be on. On 7/29 a cascade of wrong replans
  // put a GET READY banner up off legIndex 0 / stopsRemaining 1 of an
  // itinerary the rider never chose.
  const stopsTrusted = progress.stopsTrusted !== false

  // Those gates are necessary but not sufficient. On 8/2 stopsRemaining was a
  // perfectly honest 1 for a 30-minute ride (both legs of the split were
  // single-hop), so nothing above could suppress the banner and "GET READY!
  // Next stop is yours!" stayed up the whole way. alightBannerLevel adds the
  // ETA test — the same move checkAlightAlerts already made for notifications.
  const alertLevel = alightBannerLevel(progress, nowMs)

  // The badge is a live claim ("On Bus…"), so it also needs a recent feed
  // sighting — a confirmed match whose vehicle left the feed keeps its
  // confidence but its lastSeen ages (see performVehicleMatching), and the
  // honest thing to show then is the locating/no-live-data line below.
  const isTracking =
    (vehicleMatch?.confidence === 'confirmed' ||
      vehicleMatch?.confidence === 'high') &&
    nowMs - (vehicleMatch?.lastSeen ?? 0) < VEHICLE_MATCH_FRESH_MS

  /**
   * On the platform the status line states the TRIP's bus, never the
   * rider-proximity matcher (26.4). On 2026-09-22 08:21:57 the card said
   * "Locating your bus..." — the matcher's `none`, correct for a bus 6 km
   * away — while the tick held that bus's position. The rider: "Why are you
   * locating my bus, I'm not on it".
   */
  const busStatus = waiting
    ? waitingBusStatus({
        boardStopId: leg.from?.stop?.gtfsId ?? null,
        boardStopLatLon: leg.from ?? null,
        nowMs,
        record: heldRecord,
        tripStopIds: tripStopIdsInOrder(tripRecord ?? null)
      })
    : null
  // "Before the bus leaves" is the same live board time the header prints —
  // not the plan's leg.startTime, which on 09-22 was 08:16:11 and already
  // past while the header said 8:24 (26.4).
  const beforeDeparture = departureMs != null && departureMs > nowMs

  /**
   * Minutes until the bus, on the platform (37.3). The walking card counts the
   * bus down right up to the leg change — and the gate allows that change 5
   * minutes before the live board time — so the countdown used to vanish at
   * the moment the rider needed it most: 2026-09-30 17:08:37, 2m32s before the
   * 17:11:09 Orange Line, the card swapped to a clock time and the rider wrote
   * "My bus time countdown went away! Right at the critical moment!".
   *
   * Same figure and the same live glyph as the walking card's departure. Only
   * while waiting, and so only before the departure itself — past it the card
   * is a ride card again, so there is no "departed" case here to state. A
   * floored epoch is not a prediction (17.6), so it gets no minutes either.
   */
  const waitCountdown =
    waiting && departureMs != null && !boardTime.isFloor
      ? formatMinutes((departureMs - nowMs) / 1000)
      : null

  // The card is the route's: its GTFS colour paints the left stripe, the
  // pill and the ride bar.
  const pill = routePillColors(leg)
  const routeLabel = leg.routeShortName || leg.routeLongName
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const legAny = leg as any
  const headsign: string = legAny?.headsign || legAny?.trip?.tripHeadsign || ''
  // Compact stops remaining — never shown from an untrusted count; an
  // approximate substitute would just be fake data.
  const showStops =
    !waiting &&
    stopsTrusted &&
    progress.stopsRemaining !== undefined &&
    progress.stopsRemaining > 0
  const stopsText = showStops
    ? intl.formatMessage(
        {
          defaultMessage:
            '{count, plural, one {1 stop} other {# stops}} remaining',
          id: 'components.GoMode.stopsRemainingCompact'
        },
        { count: progress.stopsRemaining }
      )
    : null
  // "4 stops remaining" as hero + label: the count phrase (number and the
  // word after it) at hero size, the rest beside it. The text the rider and
  // the tests read is unchanged; a locale that does not lead with the number
  // keeps the whole sentence at the label size.
  const stopsParts = stopsText
    ? /^(\S*\d\S*\s+\S+)\s+(.+)$/.exec(stopsText)
    : null
  const rideFraction = Math.max(
    0,
    Math.min(100, Number(progress.currentLegProgress) || 0)
  )
  const noLiveData =
    !(waiting && routeEmptyPolls < NO_LIVE_VEHICLE_POLLS) &&
    !(beforeDeparture && !boardTime.isFloor) &&
    routeEmptyPolls >= NO_LIVE_VEHICLE_POLLS
  /**
   * The trip's bus was seen earlier this trip and its record has since gone
   * stale (80.2): say nothing about the bus until it shows up again — the
   * rider's call, cycle 41. "Not broadcasting yet" would be false (it was),
   * and an aged sighting would read as a position. The board time above,
   * from the stop's predictions, stands on its own.
   */
  const seenThenQuiet = waiting && !busStatus && sighting != null

  // The IDFM perturbation alert may name an interrupted stretch this very
  // leg crosses, without the feeds carrying the course cancellations: the
  // rider is aboard a leg that cannot run — stated, not discovered at the
  // platform.
  const blockingDisruption = legBlockingDisruption(leg)
  return (
    <TransitContainer>
      {blockingDisruption && (
        <InterruptedServiceBanner
          from={blockingDisruption.from}
          to={blockingDisruption.to}
        />
      )}
      <NavCard $stripe={pill.bg}>
        <NavEyebrowRow>
          {onExit && (
            <CardBackButton
              // It ENDS the trip — GoModeScreen's handleExit, behind its
              // "stop tracking this trip?" confirm — so that is its name: a
              // screen reader announced "Back" (75.16, perf agent P9). The
              // words are the multi-stop card's own "End trip".
              aria-label={intl.formatMessage({
                id: 'components.MultiStop.endTrip'
              })}
              onClick={onExit}
              type="button"
            >
              ←
            </CardBackButton>
          )}
          {routeLabel && (
            <NavRoutePill $bg={pill.bg} $fg={pill.fg}>
              {routeLabel}
            </NavRoutePill>
          )}
          <NavEyebrow>{headsign || getModeIcon(leg.mode)}</NavEyebrow>
        </NavEyebrowRow>
        {/* The live train length of this leg's own vehicle, from the vehicle
            positions feed (GTFS-RT multi_carriage_details — IDFM_GTFS-RT
            publishes it for IDFM lines). Shown both while waiting for it and
            aboard it. */}
        {tripVehicle?.carriageCount != null &&
          tripVehicle.carriageCount > 0 && (
            <RouteDirection>
              <FormattedMessage
                defaultMessage="{count, plural, one {Train of # carriage} other {Train of # carriages}}"
                id="components.GoMode.trainCarriages"
                values={{ count: tripVehicle.carriageCount }}
              />
            </RouteDirection>
          )}
        {/* Live crowding of the same vehicle (GTFS-RT per-carriage
            occupancy). With the placement advice from the IDFM referential
            this is what tells the rider WHERE on the platform to be — the
            least busy carriage — before the train arrives. */}
        {leastBusyCarriage(tripVehicle) && (
          <RouteDirection>
            <FormattedMessage
              defaultMessage="Least busy: car {carriage} ({percent}% full)"
              id="components.GoMode.carriageOccupancy"
              values={{
                carriage: leastBusyCarriage(tripVehicle)?.label ?? '—',
                percent: leastBusyCarriage(tripVehicle)?.occupancyPercentage
              }}
            />
          </RouteDirection>
        )}
        {waitCountdown && (
          <NavHero>
            <RealtimeTime live={boardTime.realtime}>
              {waitCountdown}
            </RealtimeTime>
          </NavHero>
        )}
        {/* Standing at the stop: where the rider is and when the bus goes.
              The stop count below is a ride fact and says nothing true here —
              its "next stop" is the one after the boarding stop (13.9). */}
        {waiting && (
          <RouteDirection>
            {departureMs != null && !boardTime.isFloor
              ? intl.formatMessage(
                  {
                    defaultMessage: 'Waiting at {stop} · {time}',
                    id: 'components.GoMode.waitingAtStopTime'
                  },
                  {
                    stop: leg.from?.name,
                    time: intl.formatTime(departureMs, {
                      hour: 'numeric',
                      minute: '2-digit'
                    })
                  }
                )
              : intl.formatMessage(
                  {
                    defaultMessage: 'Waiting at {stop}',
                    id: 'components.GoMode.waitingAtStop'
                  },
                  { stop: leg.from?.name }
                )}
          </RouteDirection>
        )}
        {/* Standing at the stop: the GTFS platform code of the boarding
            stop (track/voie A, B, 1, 2…), when the feed carries one (rider
            report 2026-12-21). */}
        {waiting && stopPlatformCode(leg.from?.stop) && (
          <RouteDirection>
            <FormattedMessage
              defaultMessage="Board from track {platform}"
              id="components.GoMode.boardingPlatform"
              values={{ platform: stopPlatformCode(leg.from?.stop) }}
            />
          </RouteDirection>
        )}
        {/* Standing on the platform: where to stand in the incoming train
            to reach the exit or connection at the rider's alight stop more
            easily (IDFM positionnement-dans-la-rame referential). The
            referential is keyed on the ALIGHT station — from_name is the
            station where the rider gets off and to_name the exit or
            connection they take THERE — so the lookup names the alight stop
            for both, not the boarding stop (which matched nothing, rider
            report 2026-12-04: no placement advice anywhere). Shown only when
            the referential documents the (line, station, destination)
            combination — outside the métro/RER network this renders
            nothing. */}
        {waiting && (
          <GoModeCarriagePositionAdvice
            destinationPoint={destinationPoint ?? null}
            kind="board"
            line={leg.routeShortName}
            liveCarriageCount={tripVehicle?.carriageCount ?? null}
            platformId={leg.to?.stop?.gtfsId ?? leg.to?.stopId ?? null}
            previousPoint={previousPoint ?? null}
            station={leg.to?.name}
            targetPlatformId={targetPlatformId ?? null}
            targets={[leg.to?.name, headsign]}
          />
        )}
        {stopsText &&
          (stopsParts ? (
            <StopsHero>
              <StopsCount $alert={alertLevel === 'urgent'}>
                {stopsParts[1]}
              </StopsCount>{' '}
              <StopsLabel>{stopsParts[2]}</StopsLabel>
            </StopsHero>
          ) : (
            <RouteDirection>{stopsText}</RouteDirection>
          ))}
        {showStops && progress.nextStopName && (
          <NextStopLine>
            {intl.formatMessage(
              {
                defaultMessage: 'Next stop: {stop}',
                id: 'components.GoMode.nextStopLine'
              },
              { stop: progress.nextStopName }
            )}
          </NextStopLine>
        )}
        {!waiting && (
          <ProgressBarTrack aria-hidden>
            <ProgressBarFill $color={pill.bg} $width={rideFraction} />
          </ProgressBarTrack>
        )}
        <StatusChipRow>
          {/* The trip's own bus, while the rider waits for it (26.4).
              Same badge as "Tracking Bus #" — the claim is the same kind. */}
          {busStatus && (
            <VehicleTrackingBadge $confirmed={false}>
              {busStatus.stopsAway === 0
                ? intl.formatMessage(
                    {
                      defaultMessage: 'Bus #{label} is at the stop',
                      id: 'components.GoMode.waitingBusAtStop'
                    },
                    { label: displayVehicleLabel(busStatus.label) }
                  )
                : busStatus.stopsAway != null
                ? intl.formatMessage(
                    {
                      defaultMessage:
                        'Bus #{label} · {count, plural, one {1 stop away} other {# stops away}}',
                      id: 'components.GoMode.waitingBusStopsAway'
                    },
                    {
                      count: busStatus.stopsAway,
                      label: displayVehicleLabel(busStatus.label)
                    }
                  )
                : !busStatus.passed && busStatus.distanceM != null
                ? intl.formatMessage(
                    {
                      defaultMessage: 'Bus #{label} · {distance} away',
                      id: 'components.GoMode.waitingBusDistanceAway'
                    },
                    {
                      distance: humanizeDistanceStringImperial(
                        busStatus.distanceM,
                        true
                      ),
                      label: displayVehicleLabel(busStatus.label)
                    }
                  )
                : // Past the stop by its own run: that is the missed-bus
                  // classifier's call to make, not this line's. Name the bus.
                  intl.formatMessage(
                    {
                      defaultMessage: 'Tracking Bus #{label}',
                      id: 'components.GoMode.trackingBus'
                    },
                    { label: displayVehicleLabel(busStatus.label) }
                  )}
            </VehicleTrackingBadge>
          )}
          {/* Vehicle tracking status */}
          {!busStatus && isTracking && vehicleMatch?.label && (
            <VehicleTrackingBadge
              $confirmed={vehicleMatch.confidence === 'confirmed' && !waiting}
            >
              {/* "On Bus" is a claim about where the rider is, so it needs the
                  riding fact and not just a confirmed vehicle match: while
                  they are still on the platform the honest badge is that the
                  bus is being tracked (13.9). */}
              {vehicleMatch.confidence === 'confirmed' && !waiting
                ? intl.formatMessage(
                    {
                      defaultMessage: 'On Bus #{label}',
                      id: 'components.GoMode.onBus'
                    },
                    { label: displayVehicleLabel(vehicleMatch.label) }
                  )
                : intl.formatMessage(
                    {
                      defaultMessage: 'Tracking Bus #{label}',
                      id: 'components.GoMode.trackingBus'
                    },
                    { label: displayVehicleLabel(vehicleMatch.label) }
                  )}
            </VehicleTrackingBadge>
          )}
          {/* A fresh confirmed/high match renders the badge above; anything
              else — including a confirmed match gone stale — gets the honest
              status line. */}
          {!busStatus && !isTracking && !seenThenQuiet && leg.transitLeg && (
            <LocatingIndicator $tone={noLiveData ? 'warn' : undefined}>
              {waiting && routeEmptyPolls < NO_LIVE_VEHICLE_POLLS
                ? // Waiting, and the phone has never held a positioned record
                  // for this trip: the bus is not broadcasting yet. The header above already prints
                  // the departure time, so this line does not repeat it.
                  intl.formatMessage({
                    defaultMessage: 'Bus not broadcasting yet',
                    id: 'components.GoMode.busNotBroadcastingWaiting'
                  })
                : beforeDeparture && !boardTime.isFloor
                ? // Before the bus leaves the vehicle usually is not
                  // broadcasting AT ALL yet — an endless "Locating…" reads
                  // as a bug. Say what is actually happening.
                  intl.formatMessage(
                    {
                      defaultMessage:
                        'Bus not broadcasting yet — scheduled {time}',
                      id: 'components.GoMode.busNotBroadcasting'
                    },
                    {
                      time: intl.formatTime(departureMs as number, {
                        hour: 'numeric',
                        minute: '2-digit'
                      })
                    }
                  )
                : routeEmptyPolls >= NO_LIVE_VEHICLE_POLLS
                ? // The route publishes no live vehicle positions (or the
                  // feed is down). Stop promising a match that will never
                  // arrive — stop progress still comes from GPS.
                  intl.formatMessage({
                    defaultMessage: 'No live bus data — tracking by GPS',
                    id: 'components.GoMode.noLiveVehicleData'
                  })
                : intl.formatMessage({
                    defaultMessage: 'Locating your bus...',
                    id: 'components.GoMode.locatingBus'
                  })}
            </LocatingIndicator>
          )}
        </StatusChipRow>

        {/* Aboard and nearing the alight stop: which carriages lead to the
            exit the rider needs (same referential as the boarding advice
            above; looked up at the alight station for the station exit). */}
        {/* The GTFS platform code of the arrival stop, when the feed carries
            one — the rider can walk to the right end of the platform. */}
        {!waiting && stopPlatformCode(leg.to?.stop) && (
          <RouteDirection>
            <FormattedMessage
              defaultMessage="Arrives at track {platform}"
              id="components.GoMode.alightPlatform"
              values={{ platform: stopPlatformCode(leg.to?.stop) }}
            />
          </RouteDirection>
        )}
        {!waiting &&
          (progress.stopsRemaining === undefined ||
            progress.stopsRemaining <= 3) && (
            <GoModeCarriagePositionAdvice
              destinationPoint={destinationPoint ?? null}
              kind="alight"
              line={leg.routeShortName}
              liveCarriageCount={tripVehicle?.carriageCount ?? null}
              platformId={leg.to?.stop?.gtfsId ?? leg.to?.stopId ?? null}
              previousPoint={previousPoint ?? null}
              station={leg.to?.name}
              targetPlatformId={targetPlatformId ?? null}
              targets={[leg.to?.name]}
            />
          )}

        {/* Get Ready Alert — an alight warning is a ride fact. On the platform
          "GET READY! Next stop is yours!" is about a stop the rider has not
          boarded for yet (13.9). */}
        {!waiting && alertLevel && (
          <AlertBanner $severity={alertLevel}>
            {alertLevel === 'urgent'
              ? intl.formatMessage({
                  defaultMessage: '🔔 GET READY! Next stop is yours!',
                  id: 'components.GoMode.getReadyNow'
                })
              : intl.formatMessage({
                  defaultMessage: '⚠️ Get Ready - 2 stops away',
                  id: 'components.GoMode.getReady'
                })}
          </AlertBanner>
        )}

        {/* Getting off before the planned stop (an early transfer, say) leaves
          the app tracking a bus the rider is no longer on — position matching
          keeps them pinned to this leg while they walk along the same corridor,
          so no boarding alerts fire for the next bus. This is the rider saying
          so directly; it advances the trip to the next leg.

          Hidden while waiting: it reads as a statement that the rider was
          aboard (12.1's lesson), and its action would skip the leg — throwing
          away the very bus they are standing there for (13.9). It returns the
          moment the departure time passes, so a rider aboard a bus the feed
          never confirmed still has it. */}
        {/* Waiting at the stop, the rider can still board a different bus than
          the one this card is about (51.1: a 546 at 98th St Station while
          the card waited for the 539). The other half of the "I got off here"
          slot below, which is hidden for exactly this stretch. */}
        {waiting && onChooseBus && (
          <NavExtras>
            <ChooseBusLink
              data-testid="choose-bus-link"
              onClick={onChooseBus}
              type="button"
            >
              {intl.formatMessage({
                defaultMessage: 'On a different bus?',
                id: 'components.GoMode.chooseBusLink'
              })}
            </ChooseBusLink>
          </NavExtras>
        )}

        {!waiting && (
          <NavExtras>
            {/* 54.1: "I'm on the bus" on the plan's own train went straight to
              this card for the plan's stop instead of the get-off list; this
              is the rider's way to that list (their Q4 answer, 2026-10-16).
              Only on the ride it was offered for, and only aboard. */}
            {aboard &&
              pickAnotherAlightStop &&
              planStopOffer != null &&
              planStopOffer.tripId === tripId && (
                <ChooseBusLink
                  data-testid="pick-another-stop"
                  onClick={pickAnotherAlightStop}
                  style={{ marginRight: 16 }}
                  type="button"
                >
                  {intl.formatMessage({
                    defaultMessage: 'Pick another stop',
                    id: 'components.GoMode.pickAnotherStop'
                  })}
                </ChooseBusLink>
              )}
            <ResetButton
              onClick={() => advanceToLeg((progress.currentLegIndex ?? 0) + 1)}
              type="button"
            >
              {intl.formatMessage({
                defaultMessage: 'I got off here',
                id: 'components.GoMode.gotOffHere'
              })}
            </ResetButton>
          </NavExtras>
        )}
      </NavCard>
    </TransitContainer>
  )
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mapStateToProps = (state: any, ownProps: { leg: Leg }) => {
  const tripId = legTripId(ownProps.leg)
  const transitIndex = state.otp?.transitIndex
  const route = transitIndex?.routes?.[getLegRouteId(ownProps.leg) ?? '']
  const vehicles: VehiclePosition[] | undefined = route?.vehicles
  return {
    emptyPolls: state.otp?.goMode?.vehicleMatch?.emptyPolls || 0,
    liveLegTimes: state.otp?.goMode?.liveLegTimes || {},
    planStopOffer: state.otp?.goMode?.planStopOffer ?? null,
    riding: state.otp?.goMode?.riding || null,
    // Per response, the reducer's count (27.2) — see Props.routeEmptyPolls.
    routeEmptyPolls: route?.emptyVehiclePolls || 0,
    tripRecord: tripId ? transitIndex?.trips?.[tripId] ?? null : null,
    tripVehicle:
      tripId && Array.isArray(vehicles)
        ? vehicles.find((v) => v.tripId === tripId) ?? null
        : null,
    vehicleMatch: state.otp?.goMode?.vehicleMatch?.match || null
  }
}

const mapDispatchToProps = {
  advanceToLeg: goModeActions.advanceToLeg,
  pickAnotherAlightStop: goModeActions.pickAnotherAlightStop
}

export default connect(mapStateToProps, mapDispatchToProps)(TransitProgress)
