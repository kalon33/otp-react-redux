import { connect } from 'react-redux'
import { FormattedMessage, useIntl } from 'react-intl'
import React, { useEffect, useRef, useState } from 'react'

import {
  checkinLeg,
  deleteTrawellingStatus,
  isTransitLeg,
  travelynxCheckinPreferMotis,
  travelynxUndo,
  trawellingCheckin
} from '../../util/checkin'
import { liveRunStartMs } from '../../util/go-mode/checkin-run'
import { readCheckinSettings } from '../../util/checkin-settings'
import type { CheckinResult, LegForCheckin } from '../../util/checkin'

import { CheckinCardBanner } from './styled'

/**
 * Träwelling/travelynx inside Go Mode.
 *
 * - The AUTOMATIC check-in is armed HERE, per itinerary, with the switch on
 *   this card — it is never on just because a token exists. With it on, every
 *   transit run the rider is confirmed aboard is checked in as the boarding is
 *   confirmed (one check-in per boarded transport, both services in
 *   parallel).
 * - The MANUAL buttons check in the leg the rider is on (or, while still
 *   walking to it, the transit leg they are heading for) — one button per
 *   service, so the two can be used side by side.
 *
 * The card only appears when at least one service is enabled with a token in
 * Settings; the tokens are the authentication each API request carries
 * (Bearer for Träwelling, the token field for travelynx).
 */
interface Props {
  /** The leg the tick has the rider on (the walk counts, not just rides). */
  currentLegIndex: number
  /** goMode.departureOverride — the rider's own pick of a run. */
  departureOverride?: number | null
  /** goMode.departureOverrideTripId — the run that pick names (29.3). */
  departureOverrideTripId?: string | null
  /** The trip Go Mode is navigating; its identity resets the auto switch. */
  itinerary?: any
  /** The confirmed-aboard fact, when the rider is on a transit run. */
  riding?: { boardedAt?: any; legIndex?: number; tripId?: string } | null
  /** The boarding stops' stop-times (transitIndex.stops), by stop id. */
  transitStops?: Record<string, any> | null
}

interface ManualResult {
  ok: boolean
  /** The Träwelling status created, kept so it can be taken back. */
  statusId?: string
  text: string
}

const CheckinCard = ({
  currentLegIndex,
  departureOverride,
  departureOverrideTripId,
  itinerary,
  riding,
  transitStops
}: Props): JSX.Element | null => {
  const intl = useIntl()
  const settings = readCheckinSettings()

  const services = (['trawelling', 'travelynx'] as const).filter(
    (key) => settings[key].enabled && !!settings[key].token
  )

  // The rider's per-itinerary arming of the automatic check-in: on this card,
  // off at the start of every trip, reset when the trip changes.
  const [autoOn, setAutoOn] = useState(false)
  // The manual buttons live behind a "▾" disclosure so the card stays one
  // compact row during the ride (rider report 2027-01-01: the section took
  // too much of the Go Mode view). The marker drops its label once a
  // check-in (manual or automatic) has landed a result: the rider taps
  // the bare arrow to read it.
  const [manualOpen, setManualOpen] = useState(false)
  const [manualBusy, setManualBusy] = useState<string | null>(null)
  const [manualResults, setManualResults] = useState<
    Record<string, ManualResult>
  >({})
  const tripKey = itinerary?.startTime ?? null
  useEffect(() => {
    setAutoOn(false)
    setManualResults({})
  }, [tripKey])

  const legs: any[] = itinerary?.legs ?? []
  // What a manual check-in targets: the run being ridden, the transit leg
  // underway, or failing that the transit leg the rider is heading for.
  const targetLegIndex =
    riding?.legIndex != null && riding.legIndex >= 0
      ? riding.legIndex
      : currentLegIndex
  const currentLeg =
    targetLegIndex >= 0 && targetLegIndex < legs.length
      ? legs[targetLegIndex]
      : undefined
  const nextLegIndex = legs.findIndex(
    (leg, i) =>
      i > (targetLegIndex >= 0 ? targetLegIndex : -1) && isTransitLeg(leg)
  )
  const manualLeg = isTransitLeg(currentLeg ?? {})
    ? currentLeg
    : nextLegIndex >= 0
    ? legs[nextLegIndex]
    : undefined

  // The run the check-in must name: the leg the rider is on (or heading
  // for), anchored to the run in force — the riding fact's, else the rider's
  // pick — instead of the itinerary's scheduled startTime (rider report
  // 2027-01-02: planned 07:06 bus, live 11:40 ride, Träwelling recorded the
  // 07:06 trip).
  const effectiveLeg = manualLeg
    ? {
        ...manualLeg,
        startTime:
          liveRunStartMs({
            departureOverride,
            departureOverrideTripId,
            leg: manualLeg,
            ridingTripId: riding?.tripId ?? null,
            transitStops: transitStops ?? null
          }) ?? manualLeg.startTime
      }
    : undefined

  // The automatic check-in itself: once per confirmed boarding, on this
  // trip's switch only.
  const ridingKey = riding
    ? `${riding.tripId ?? ''}|${riding.legIndex ?? -1}|${String(
        riding.boardedAt ?? ''
      )}`
    : null
  const autoDoneRef = useRef<string | null>(null)
  useEffect(() => {
    if (!autoOn || !ridingKey || !effectiveLeg) return
    if (autoDoneRef.current === ridingKey) return
    autoDoneRef.current = ridingKey
    checkinLeg(settings, effectiveLeg)
      .then((results) => {
        setManualResults((previous) => ({
          ...previous,
          ...Object.fromEntries(
            Object.entries(results).map(([service, result]) => [
              service,
              {
                ok: result.ok,
                statusId: result.statusId,
                text: result.ok
                  ? intl.formatMessage({ id: 'components.GoMode.checkinOk' })
                  : result.error ||
                    intl.formatMessage({
                      id: 'components.CheckinButton.failed'
                    })
              }
            ])
          )
        }))
      })
      .catch(() => {
        // A failed automatic check-in must never disturb the ride; the manual
        // buttons are right there.
      })
    // The riding fact is the request; the run-resolved leg is read at
    // that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOn, ridingKey])

  const onManual = async (service: string) => {
    if (!effectiveLeg || manualBusy) return
    setManualBusy(service)
    let result: CheckinResult
    if (service === 'trawelling') {
      result = await trawellingCheckin(
        settings.trawelling,
        effectiveLeg as LegForCheckin
      ).catch(() => ({ ok: false } as CheckinResult))
    } else {
      result = await travelynxCheckinPreferMotis(
        settings,
        effectiveLeg as LegForCheckin
      ).catch(() => ({ ok: false } as CheckinResult))
    }
    setManualResults({
      ...manualResults,
      [service]: {
        ok: result.ok,
        statusId: result.statusId,
        text: result.ok
          ? result.sent
            ? intl.formatMessage({ id: 'components.CheckinButton.sent' })
            : intl.formatMessage({ id: 'components.GoMode.checkinOk' })
          : result.error ||
            intl.formatMessage({ id: 'components.CheckinButton.failed' })
      }
    })
    setManualBusy(null)
  }

  // Take one service's check-in back: the Träwelling status this trip
  // created (past or still to come), or travelynx' current journey.
  const onUndo = async (service: string) => {
    if (manualBusy) return
    setManualBusy(service)
    const result: CheckinResult =
      service === 'trawelling'
        ? await deleteTrawellingStatus(
            settings.trawelling,
            String(manualResults.trawelling?.statusId)
          ).catch(() => ({ ok: false } as CheckinResult))
        : await travelynxUndo(settings.travelynx).catch(
            () => ({ ok: false } as CheckinResult)
          )
    setManualResults({
      ...manualResults,
      [service]: {
        ok: false,
        text: result.ok
          ? intl.formatMessage({ id: 'components.CheckinButton.undone' })
          : result.error ||
            intl.formatMessage({ id: 'components.CheckinButton.failed' })
      }
    })
    setManualBusy(null)
  }

  if (services.length === 0) return null

  const anyManualResult = services.some((service) => manualResults[service])

  return (
    <CheckinCardBanner>
      <strong>
        <FormattedMessage id="components.GoMode.checkinTitle" />
      </strong>{' '}
      <label htmlFor="tn-checkin-auto">
        <input
          checked={autoOn}
          id="tn-checkin-auto"
          onChange={() => setAutoOn(!autoOn)}
          type="checkbox"
        />{' '}
        <FormattedMessage id="components.GoMode.checkinAutoLabel" />
      </label>{' '}
      <button
        aria-expanded={manualOpen}
        data-testid="checkin-manual-toggle"
        onClick={() => setManualOpen(!manualOpen)}
        type="button"
      >
        {manualOpen
          ? '▴'
          : `▾ ${
              anyManualResult
                ? ''
                : intl.formatMessage({ id: 'components.GoMode.checkinMore' })
            }`}
      </button>
      {manualOpen &&
        services.map((service) => {
          const result = manualResults[service]
          return (
            <span key={service}>
              <button
                disabled={!effectiveLeg || manualBusy === service}
                onClick={() => onManual(service)}
                type="button"
              >
                {manualBusy === service ? (
                  <FormattedMessage id="components.GoMode.checkinBusy" />
                ) : result ? (
                  result.text
                ) : (
                  intl.formatMessage(
                    {
                      defaultMessage: '{service}: check in now',
                      id: 'components.GoMode.checkinManual'
                    },
                    { service }
                  )
                )}
              </button>{' '}
              {result?.ok && (service !== 'trawelling' || result.statusId) && (
                <button
                  disabled={manualBusy !== null}
                  onClick={() => onUndo(service)}
                  type="button"
                >
                  <FormattedMessage id="components.CheckinButton.undo" />
                </button>
              )}
            </span>
          )
        })}
    </CheckinCardBanner>
  )
}

const mapStateToProps = (state: any) => {
  const goMode = state.otp?.goMode
  return {
    currentLegIndex: goMode?.progress?.currentLegIndex ?? -1,
    departureOverride: goMode?.departureOverride ?? null,
    departureOverrideTripId: goMode?.departureOverrideTripId ?? null,
    itinerary: goMode?.activeItinerary,
    riding: goMode?.riding ?? null,
    transitStops: state.otp?.transitIndex?.stops ?? null
  }
}

export default connect(mapStateToProps)(CheckinCard)
