import { connect } from 'react-redux'
import { useIntl } from 'react-intl'
import React, { useEffect, useRef, useState } from 'react'

import * as goModeActions from '../../actions/go-mode'
import * as uiActions from '../../actions/ui'
import { aboardBeforeLegStart } from '../../util/go-mode/riding'
import {
  canOpenNativeLocationSettings,
  openNativeLocationSettings
} from '../../util/go-mode/native-gps'
import { fetchLegFrequency } from '../../actions/leg-frequency'
import { formatPlaceName } from '../../util/format-place-name'
import { hasNextSegment } from '../../util/multi-stop'
import { isReplayActive } from '../../util/go-mode/replay/replay-engine'
import {
  LegFrequencyEntry,
  legFrequencyQuestion,
  shouldFetchTransferFrequency,
  transferFrequencyLeg
} from '../../util/leg-frequency'
import { MobileScreens } from '../../actions/ui-constants'
import MobileNavigationBar from '../mobile/navigation-bar'
import type { GoModeState } from '../../reducers/go-mode'
import type { MapRenderRecovered } from '../../util/go-mode/map-render-guard'

import {
  ErrorMessage,
  FullScreenWrapper,
  GpsWarningBanner,
  LoadingMessage,
  RerouteActions,
  RerouteBar,
  RerouteCard,
  RerouteCardTitle,
  RerouteKeepButton,
  RerouteSummary,
  RerouteSwitchButton,
  RetryButton,
  ScreenMain,
  SheetHandle,
  SheetHandleLabel,
  SimButton,
  SimProgress,
  SimSpeedSelect,
  SimToggle,
  SimToolbar
} from './styled'
import AlightRecommendation from './AlightRecommendation'
import AutoSwitchCard from './AutoSwitchCard'
import AutoToggle from './AutoToggle'
import BoardingPrompt from './BoardingPrompt'
import CheckinCard from './CheckinCard'
import CurrentLegPanel from './CurrentLegPanel'
import FasterRouteCard from './FasterRouteCard'
import GoModeMap from './GoModeMap'
import GoModeNotifications from './GoModeNotifications'
import GoModeStopViewer from './GoModeStopViewer'
import GoModeTripViewer from './GoModeTripViewer'
import MultiStopArrivalCard from './MultiStopArrivalCard'
import ReturnCountdownCard from './ReturnCountdownCard'
import TripSheet from './TripSheet'
import useActiveTripGuards from './use-active-trip-guards'
import type { MapFollowGesture } from './GoModeMap'

interface Props {
  beginGoMode: (itinerary: any) => void
  boardingStopData: any
  clearOnboard: () => void
  closeOnboardAlightPreview: () => void
  departureOverride: number | null
  departureOverrideTripId: string | null
  endGoMode: () => void
  fetchLegFrequency: (leg: any) => void
  finishArrivedTrip: () => void
  goMode: GoModeState
  /** The app-wide leg-frequency cache (58.1). */
  legFrequency: Record<string, LegFrequencyEntry>
  /** config.mapillary — handed down to the walking card's imagery link. */
  mapillaryConfig?: any
  onDepartureMismatch: (info: {
    cardDepartureMs: number | null
    heldTripId: string | null
    reason: string
    tickDepartureMs: number | null
    /** The run the tick is on (38.1) — beside heldTripId. */
    tickTripId?: string | null
  }) => void
  /** "On a different bus?" on the waiting and access cards (51.1). */
  openChooseBusSheet: () => void
  pauseGpsSimulation: () => void
  recordMapFollowGesture: (gesture: MapFollowGesture) => void
  recordMapRenderRecovered: (record: MapRenderRecovered) => void
  resumeGpsSimulation: () => void
  setDepartureOverride: (epochMs: number | null, tripId?: string | null) => void
  setMapFollow: (value: boolean) => void
  setMobileScreen: (screen: number) => void
  startGpsSimulation: (speedMultiplier?: number) => void
  stopGpsSimulation: () => void
  toggleMapFollow: () => void
  units: 'imperial' | 'metric'
}

const GoModeScreen = ({
  beginGoMode,
  boardingStopData,
  clearOnboard,
  closeOnboardAlightPreview,
  departureOverride,
  departureOverrideTripId,
  endGoMode,
  fetchLegFrequency,
  finishArrivedTrip,
  goMode,
  legFrequency,
  mapillaryConfig,
  onDepartureMismatch,
  openChooseBusSheet,
  pauseGpsSimulation,
  recordMapFollowGesture,
  recordMapRenderRecovered,
  resumeGpsSimulation,
  setDepartureOverride,
  setMapFollow,
  setMobileScreen,
  startGpsSimulation,
  stopGpsSimulation,
  toggleMapFollow,
  units
}: Props) => {
  const intl = useIntl()
  const [simSpeed, setSimSpeed] = useState(2)
  const [simToolbarOpen, setSimToolbarOpen] = useState(true)
  const [sheetOpen, setSheetOpen] = useState(false)

  const onboardActive = goMode.onboard.status !== 'idle'

  // The dev GPS-simulation toolbar overlays the bottom controls, so keep it
  // opt-in even in dev builds. Enable it with ?sim=1 in the URL (or set
  // localStorage.goModeSim = '1'); otherwise it stays hidden.
  const simToolsEnabled =
    process.env.NODE_ENV !== 'production' &&
    typeof window !== 'undefined' &&
    (window.location.search.includes('sim=1') ||
      window.localStorage?.getItem('goModeSim') === '1')

  // Only leave Go Mode once a trip has genuinely ended — never during the entry
  // transition. Bouncing on the first render was kicking riders straight back to
  // results the instant they hit "Start Trip".
  const hasBeenActiveRef = useRef(false)
  useEffect(() => {
    const active =
      goMode.isActive || goMode.activeItinerary != null || onboardActive
    if (active) {
      hasBeenActiveRef.current = true
      return
    }
    // Inactive: redirect back to results only if we were previously in a trip
    // (i.e. it actually ended), not on a spurious early/transient render.
    if (hasBeenActiveRef.current) {
      setMobileScreen(MobileScreens.RESULTS_SUMMARY)
    }
  }, [goMode.isActive, goMode.activeItinerary, onboardActive, setMobileScreen])

  // Wake lock + reload warning for the life of the trip (shared with the
  // ReturnToTripBanner so the guards survive backgrounding).
  useActiveTripGuards(goMode.isActive)

  // How often a transfer's route runs (58.1, cycle 26 Q1 C). Asked here, by
  // the screen, when the rider starts the walk to a transfer — never from the
  // tick: the state machine neither waits for this answer nor reads it.
  // Skipped when cached, in flight or replaying (see the util).
  const replaying = isReplayActive()
  const transferQuestion = goMode.isActive
    ? shouldFetchTransferFrequency({
        cache: legFrequency,
        currentLegIndex: goMode.progress?.currentLegIndex,
        legs: goMode.activeItinerary?.legs,
        // The tick's clock, the legs' (75.29).
        nowMs: goModeActions.goModeNowMs(),
        replay: replaying
      })
    : null
  const transferQuestionKey = transferQuestion?.key ?? null
  useEffect(() => {
    if (!transferQuestionKey || !goMode.activeItinerary || !goMode.progress) {
      return
    }
    fetchLegFrequency(
      goMode.activeItinerary.legs[goMode.progress.currentLegIndex + 1]
    )
    // The question's key is the request; the legs are read at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transferQuestionKey])

  // Every path that ENDS the trip asks first. Shared so the two of them cannot
  // drift — on 8/9 only one of them asked.
  const confirmStopTracking = () =>
    window.confirm(
      intl.formatMessage({
        defaultMessage: 'Are you sure you want to stop tracking this trip?',
        id: 'components.GoMode.confirmExit'
      })
    )

  const handleExit = () => {
    if (confirmStopTracking()) {
      endGoMode()
      setMobileScreen(MobileScreens.RESULTS_SUMMARY)
    }
  }

  const handleRetry = () => {
    if (goMode.activeItinerary) {
      endGoMode()
      beginGoMode(goMode.activeItinerary)
    }
  }

  // Back out of the onboard flow PRE-TRIP. BEGIN_ONBOARD_FLOW has already
  // nulled activeItinerary, so this ends Go Mode outright — it has to ask.
  // On 8/9 the rider hit back twice, 19:21:36 and 19:21:51, and Go Mode
  // stopped silently both times. (Mid-ride is a different branch below: back
  // there only dismisses the panel, and must stay silent.)
  const handleOnboardExit = () => {
    if (confirmStopTracking()) {
      endGoMode()
      setMobileScreen(MobileScreens.SEARCH_FORM)
    }
  }

  // Trip complete: the rider dismisses the arrival card — landing on the home
  // screen, not a stale results list. The same action the tick's auto-end
  // dispatches after AUTO_END_AFTER_ARRIVAL_MS, so the rider's exit and the
  // automatic one cannot diverge.
  const handleArrivedDone = finishArrivedTrip

  // "I'm on the bus" onboard flow: discovery, the bus picker, and the
  // alight-stop recommendation. Pre-trip there is no itinerary yet and back
  // exits Go Mode entirely; mid-trip (replanFromAboard's explicit path) the
  // live trip keeps running underneath, so back just clears the onboard
  // panel and returns to it untouched.
  if (onboardActive) {
    return (
      <FullScreenWrapper>
        <MobileNavigationBar
          headerText={intl.formatMessage({
            defaultMessage: 'On the bus',
            id: 'components.GoMode.onboardTitle'
          })}
          onBackClicked={
            // While the option preview is open, back means "back to options"
            // — the options list is still in state underneath it and must not
            // be destroyed on the way out (17.1). Only the list itself is a
            // level the flow can be left from.
            goMode.onboard.preview
              ? closeOnboardAlightPreview
              : goMode.activeItinerary
              ? () => clearOnboard()
              : handleOnboardExit
          }
          showAppMenu
          showBackButton
        />
        <ScreenMain>
          <AlightRecommendation />
        </ScreenMain>
        <BoardingPrompt />
      </FullScreenWrapper>
    )
  }

  // GPS error state with specific messages and retry
  if (goMode.tracking.error && !goMode.progress) {
    const error = goMode.tracking.error
    // Refused location inside the app shell (75.10): the way back is the OS
    // Settings page, which the shell can open — not the browser's settings.
    const offerSettings = error.code === 1 && canOpenNativeLocationSettings()
    let errorMessage: string
    if (offerSettings) {
      errorMessage = intl.formatMessage({
        defaultMessage:
          'Location permission denied. Please allow location access in Settings.',
        id: 'components.GoMode.errorPermissionDeniedApp'
      })
    } else if (error.code === 1) {
      errorMessage = intl.formatMessage({
        defaultMessage:
          'Location permission denied. Please enable location access in your browser settings.',
        id: 'components.GoMode.errorPermissionDenied'
      })
    } else if (error.code === 3) {
      errorMessage = intl.formatMessage({
        defaultMessage:
          'GPS signal timed out. Please ensure you are in an area with GPS coverage.',
        id: 'components.GoMode.errorTimeout'
      })
    } else {
      errorMessage = intl.formatMessage({
        defaultMessage:
          'Unable to determine your location. Please check your device settings.',
        id: 'components.GoMode.errorUnavailable'
      })
    }

    return (
      <FullScreenWrapper>
        <MobileNavigationBar
          headerText={intl.formatMessage({
            defaultMessage: 'GPS Error',
            id: 'components.GoMode.gpsErrorTitle'
          })}
          onBackClicked={handleExit}
          showAppMenu
          showBackButton
        />
        <LoadingMessage>
          <ErrorMessage>{errorMessage}</ErrorMessage>
          {offerSettings ? (
            // The Switch / Keep mine pair: Settings is the way out, Retry
            // follows it.
            <RerouteActions>
              <RerouteSwitchButton
                onClick={openNativeLocationSettings}
                type="button"
              >
                {intl.formatMessage({
                  defaultMessage: 'Open Settings',
                  id: 'components.GoMode.openSettings'
                })}
              </RerouteSwitchButton>
              <RerouteKeepButton onClick={handleRetry} type="button">
                {intl.formatMessage({
                  defaultMessage: 'Retry',
                  id: 'components.GoMode.retry'
                })}
              </RerouteKeepButton>
            </RerouteActions>
          ) : (
            <RetryButton onClick={handleRetry} type="button">
              {intl.formatMessage({
                defaultMessage: 'Retry',
                id: 'components.GoMode.retry'
              })}
            </RetryButton>
          )}
        </LoadingMessage>
      </FullScreenWrapper>
    )
  }

  if (!goMode.activeItinerary || !goMode.progress) {
    return (
      <FullScreenWrapper>
        <MobileNavigationBar
          headerText={intl.formatMessage({
            defaultMessage: 'Starting Trip...',
            id: 'components.GoMode.loading'
          })}
          onBackClicked={handleExit}
          showAppMenu
          showBackButton
        />
        <LoadingMessage>
          <p>
            {intl.formatMessage({
              defaultMessage: 'Acquiring GPS signal...',
              id: 'components.GoMode.waitingGPS'
            })}
          </p>
        </LoadingMessage>
      </FullScreenWrapper>
    )
  }

  const currentLeg =
    goMode.activeItinerary.legs[goMode.progress.currentLegIndex]
  const destinationName =
    goMode.activeItinerary.legs[goMode.activeItinerary.legs.length - 1]?.to
      ?.name || undefined
  // The transit legs after the current one: the rider continues on the first
  // one's boarding platform (the exact connection join of the placement
  // referential); without any, this is the last transit leg and the exit is
  // chosen geometrically — the one nearest the itinerary's final destination.
  const transitModes = new Set(['BUS', 'FERRY', 'RAIL', 'SUBWAY', 'TRAM'])
  const remainingLegs = goMode.activeItinerary.legs.slice(
    goMode.progress.currentLegIndex + 1
  )
  const nextTransitLeg = remainingLegs.find((leg) => transitModes.has(leg.mode))
  const finalDestinationPoint = (() => {
    if (nextTransitLeg) return null
    const to =
      goMode.activeItinerary.legs[goMode.activeItinerary.legs.length - 1]?.to
    return to?.lat != null && to?.lon != null
      ? { lat: to.lat, lon: to.lon }
      : null
  })()
  const targetPlatformId =
    nextTransitLeg?.from?.stop?.gtfsId ?? nextTransitLeg?.from?.stopId ?? null
  // This segment ends at one of the rider's stops, not the destination (43.1).
  const atStopSegment = hasNextSegment(goMode.multiStop)
  const transferKey = legFrequencyQuestion(
    transferFrequencyLeg({
      currentLegIndex: goMode.progress.currentLegIndex,
      legs: goMode.activeItinerary.legs,
      replay: replaying
    })
  )?.key
  const transferFrequencyEntry = transferKey
    ? legFrequency?.[transferKey] ?? null
    : null

  return (
    <FullScreenWrapper>
      {/* The tracking screen is a fixed, full-screen layer over the app, so the
          nav bar underneath it is unreachable. Carry the app menu here too, or
          the only way to the rest of the app mid-trip is to end the trip. */}
      <MobileNavigationBar
        headerText={
          destinationName &&
          (atStopSegment
            ? // One segment of a multi-stop trip (43.1): say which.
              intl.formatMessage(
                { id: 'components.MultiStop.headerStop' },
                {
                  destination: destinationName,
                  number: (goMode.multiStop?.index ?? 0) + 1,
                  total: (goMode.multiStop?.segments.length ?? 1) - 1
                }
              )
            : intl.formatMessage(
                {
                  defaultMessage: 'To {destination}',
                  id: 'components.GoMode.headerDestination'
                },
                { destination: destinationName }
              ))
        }
        showAppMenu
      />
      <ScreenMain>
        <CurrentLegPanel
          arrived={goMode.arrivedAt != null}
          boardingStopData={boardingStopData}
          departureOverride={departureOverride}
          departureOverrideTripId={departureOverrideTripId}
          finalDestinationPoint={finalDestinationPoint}
          leg={currentLeg}
          mapillaryConfig={mapillaryConfig}
          nextLeg={
            goMode.progress.currentLegIndex <
            goMode.activeItinerary.legs.length - 1
              ? goMode.activeItinerary.legs[goMode.progress.currentLegIndex + 1]
              : undefined
          }
          onChooseBus={openChooseBusSheet}
          onDepartureMismatch={onDepartureMismatch}
          onExit={handleExit}
          onSelectDeparture={setDepartureOverride}
          progress={goMode.progress}
          targetPlatformId={targetPlatformId}
          transferFrequency={transferFrequencyEntry}
          units={units}
        />

        {/* Träwelling/travelynx, when a service is enabled in Settings: the
            per-trip automatic check-in switch, and a manual check-in button
            per service for the leg the rider is on. */}
        <CheckinCard />

        {/* Between the card and the map, in the column's flow (75.16, chaos
            C27). After the map it was the column's last 40px — exactly where
            the absolute "View trip & other ways" tab sits: in the 2026-10-29
            stress test elementFromPoint at the strip's centre found the tab's
            label at 360 and 390 wide, and the rider would have seen an amber
            edge with "G" and "…". The bottom overlays (the tab, the faster-
            route and arrival cards) do not reach up here. */}
        {goMode.tracking.error && (
          <GpsWarningBanner>
            {intl.formatMessage({
              defaultMessage: 'GPS signal lost. Trying to reconnect...',
              id: 'components.GoMode.gpsError'
            })}
          </GpsWarningBanner>
        )}

        <GoModeMap
          /* Aboard the bus this leg belongs to, short of the stop the leg
             starts at (backlog 22.1). The same answer the status and the
             deviation card use — recomputed rather than stored, because it is
             a pure read of state the screen already holds. It suppresses the
             "Xm from route" banner (the rider's 09:24:56 screenshot read
             "2379m from route" with the header saying "On Bus #8228") and
             draws the leg from the rider instead of from the anchor. */
          aboardBeforeLeg={aboardBeforeLegStart({
            legs: goMode.activeItinerary.legs,
            riding: goMode.riding,
            routeMatch: goMode.routeMatch,
            vehicleNextStopId:
              goMode.vehicleMatch?.match?.tripId === goMode.riding?.tripId
                ? goMode.vehicleMatch?.match?.nextStopId ?? null
                : null
          })}
          activeLegIndex={goMode.ui.activeLeg}
          arrived={goMode.arrivedAt != null}
          currentLegIndex={goMode.progress.currentLegIndex}
          currentLegMode={currentLeg?.mode ?? null}
          currentPosition={goMode.tracking.lastPosition}
          distanceToNextTurn={goMode.progress.distanceToNextTurn ?? null}
          followUser={goMode.ui.mapFollowUser}
          itinerary={goMode.activeItinerary}
          nextTurnCue={goMode.progress.nextTurnCue ?? null}
          onFollowGesture={recordMapFollowGesture}
          onRenderRecovered={recordMapRenderRecovered}
          onSetFollow={setMapFollow}
          onToggleFollow={toggleMapFollow}
          routeMatch={goMode.routeMatch}
        >
          {/* Auto (65.2): its own connected component, over the map. */}
          {goMode.arrivedAt == null && <AutoToggle />}
        </GoModeMap>

        {/* Arrived on a ROUND TRIP: the countdown to the return replaces the
            plain arrival card. Same primitives, same place; see
            ReturnCountdownCard. */}
        {/* Arrived at one of the rider's STOPS: the trip goes on (43.1). */}
        {goMode.arrivedAt != null && atStopSegment && (
          <MultiStopArrivalCard onDone={handleArrivedDone} />
        )}

        {goMode.arrivedAt != null && !atStopSegment && goMode.roundTrip && (
          <ReturnCountdownCard onDone={handleArrivedDone} />
        )}

        {goMode.arrivedAt != null && !atStopSegment && !goMode.roundTrip && (
          <RerouteBar>
            <RerouteCard role="status">
              <RerouteCardTitle>
                {intl.formatMessage({
                  defaultMessage: "🎉 You've arrived!",
                  id: 'components.GoMode.arrivedTitle'
                })}
              </RerouteCardTitle>
              <RerouteSummary>
                {formatPlaceName(
                  goMode.activeItinerary.legs[
                    goMode.activeItinerary.legs.length - 1
                  ]?.to?.name || '',
                  intl
                )}
              </RerouteSummary>
              <RerouteActions>
                <RerouteSwitchButton onClick={handleArrivedDone} type="button">
                  {intl.formatMessage({
                    defaultMessage: 'Done',
                    id: 'components.GoMode.arrivedDone'
                  })}
                </RerouteSwitchButton>
              </RerouteActions>
            </RerouteCard>
          </RerouteBar>
        )}

        {/* "6 min faster · 14" (56.1): only an offer, above the handle. */}
        {!sheetOpen && goMode.arrivedAt == null && <FasterRouteCard />}
        {/* ...and in its place, once Auto has switched: Undo (65.2). */}
        {!sheetOpen && goMode.arrivedAt == null && <AutoSwitchCard />}

        {!sheetOpen && goMode.arrivedAt == null && (
          <SheetHandle
            aria-label={intl.formatMessage({
              defaultMessage: 'Open trip overview',
              id: 'components.GoMode.openTripSheet'
            })}
            onClick={() => setSheetOpen(true)}
            type="button"
          >
            <SheetHandleLabel>
              {intl.formatMessage({
                defaultMessage: 'View trip & other ways',
                id: 'components.GoMode.sheetHandleLabel'
              })}
            </SheetHandleLabel>
          </SheetHandle>
        )}
        {sheetOpen && <TripSheet onClose={() => setSheetOpen(false)} />}
        {/* Tapping a boarding stop in the sheet above opens its departures
            here, over the trip rather than instead of it (rider ask #39). */}
        <GoModeStopViewer />
        {/* The same for a leg's "View trip" ("info trajet") button: the trip
            viewer opens over the live trip instead of nowhere. */}
        <GoModeTripViewer />
        {simToolsEnabled && (
          <>
            <SimToggle
              aria-label="Toggle simulation toolbar"
              onClick={() => setSimToolbarOpen(!simToolbarOpen)}
            >
              {simToolbarOpen ? 'DEV ▼' : 'DEV ▲'}
            </SimToggle>
            {simToolbarOpen && (
              <SimToolbar aria-label="GPS simulation controls" role="toolbar">
                {goMode.simulation.status === 'idle' && (
                  <>
                    <SimSpeedSelect
                      aria-label="Simulation speed"
                      onChange={(e) => setSimSpeed(Number(e.target.value))}
                      value={simSpeed}
                    >
                      <option value={1}>1x</option>
                      <option value={2}>2x</option>
                      <option value={5}>5x</option>
                    </SimSpeedSelect>
                    <SimButton
                      $variant="start"
                      aria-label="Start GPS simulation"
                      onClick={() => startGpsSimulation(simSpeed)}
                    >
                      Simulate GPS
                    </SimButton>
                  </>
                )}
                {goMode.simulation.status === 'running' && (
                  <>
                    <SimButton
                      $variant="pause"
                      aria-label="Pause GPS simulation"
                      onClick={pauseGpsSimulation}
                    >
                      Pause
                    </SimButton>
                    <SimButton
                      $variant="stop"
                      aria-label="Stop GPS simulation"
                      onClick={stopGpsSimulation}
                    >
                      Stop
                    </SimButton>
                    <SimProgress>
                      point {goMode.simulation.pointIndex}/
                      {goMode.simulation.totalPoints} (
                      {goMode.simulation.speedMultiplier}x)
                    </SimProgress>
                    {goMode.progress?.currentTime && (
                      <SimProgress aria-label="Simulated clock">
                        {'\u{1F550}'}{' '}
                        {goMode.progress.currentTime.toLocaleTimeString()}
                      </SimProgress>
                    )}
                  </>
                )}
                {goMode.simulation.status === 'paused' && (
                  <>
                    <SimButton
                      $variant="resume"
                      aria-label="Resume GPS simulation"
                      onClick={resumeGpsSimulation}
                    >
                      Resume
                    </SimButton>
                    <SimButton
                      $variant="stop"
                      aria-label="Stop GPS simulation"
                      onClick={stopGpsSimulation}
                    >
                      Stop
                    </SimButton>
                    <SimProgress>
                      paused at {goMode.simulation.pointIndex}/
                      {goMode.simulation.totalPoints}
                    </SimProgress>
                    {goMode.progress?.currentTime && (
                      <SimProgress aria-label="Simulated clock">
                        {'\u{1F550}'}{' '}
                        {goMode.progress.currentTime.toLocaleTimeString()}
                      </SimProgress>
                    )}
                  </>
                )}
              </SimToolbar>
            )}
          </>
        )}
      </ScreenMain>
      <BoardingPrompt />
    </FullScreenWrapper>
  )
}

const mapStateToProps = (state: any) => {
  const goMode = state.otp.goMode
  let boardingStopData = null

  // When on a walking/biking leg approaching transit, look up stop data
  if (goMode?.isActive && goMode?.progress && goMode?.activeItinerary) {
    const legs = goMode.activeItinerary.legs
    const currentLegIndex = goMode.progress.currentLegIndex
    const currentLeg = legs[currentLegIndex]
    const nextLeg =
      currentLegIndex < legs.length - 1 ? legs[currentLegIndex + 1] : undefined

    // The boarding stop times are pre-fetched in beginGoMode keyed by the stop's
    // gtfsId (leg.from.stop.gtfsId) or stopId (leg.from.stopId). The plan query's leg
    // `from` block exposes the gtfsId under `from.stop.gtfsId`, but some responses may
    // only have `from.stopId`. We must look the store up by the same key used in
    // startGoModeTracking, else boardingStopData is always null and the card
    // silently falls back to OTP's planned (scheduled) time.
    const boardingStopId =
      (nextLeg as any)?.from?.stop?.gtfsId ||
      (nextLeg as any)?.from?.stopId ||
      (nextLeg as any)?.to?.stop?.gtfsId ||
      (nextLeg as any)?.to?.stopId
    // Check if next leg is a transit leg (either via transitLeg flag or mode check)
    const isNextLegTransit =
      nextLeg?.transitLeg ||
      ['BUS', 'RAIL', 'SUBWAY', 'TRAM', 'FERRY'].includes(nextLeg?.mode)
    if (
      currentLeg &&
      (currentLeg.mode === 'WALK' || currentLeg.mode === 'BICYCLE') &&
      isNextLegTransit &&
      boardingStopId
    ) {
      boardingStopData = state.otp.transitIndex?.stops?.[boardingStopId] || null
    }
  }

  return {
    boardingStopData,
    departureOverride: goMode?.departureOverride ?? null,
    departureOverrideTripId: goMode?.departureOverrideTripId ?? null,
    goMode,
    legFrequency: state.otp.legFrequency,
    mapillaryConfig: state.otp.config?.mapillary ?? null,
    units: state.otp.config?.units || 'imperial'
  }
}

const mapDispatchToProps = {
  beginGoMode: goModeActions.beginGoMode,
  clearOnboard: goModeActions.clearOnboard,
  closeOnboardAlightPreview: goModeActions.closeOnboardAlightPreview,
  endGoMode: goModeActions.endGoMode,
  fetchLegFrequency,
  finishArrivedTrip: goModeActions.finishArrivedTrip,
  onDepartureMismatch: goModeActions.recordCardDepartureMismatch,
  openChooseBusSheet: goModeActions.openChooseBusSheet,
  pauseGpsSimulation: goModeActions.pauseGpsSimulation,
  recordMapFollowGesture: goModeActions.recordMapFollowGesture,
  recordMapRenderRecovered: goModeActions.recordMapRenderRecovered,
  resumeGpsSimulation: goModeActions.resumeGpsSimulation,
  setDepartureOverride: goModeActions.selectDeparture,
  setMapFollow: goModeActions.setMapFollow,
  setMobileScreen: uiActions.setMobileScreen,
  startGpsSimulation: goModeActions.startGpsSimulation,
  stopGpsSimulation: goModeActions.stopGpsSimulation,
  toggleMapFollow: goModeActions.toggleMapFollow
}

export default connect(mapStateToProps, mapDispatchToProps)(GoModeScreen)
