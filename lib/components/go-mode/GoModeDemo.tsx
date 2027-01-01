// @ts-expect-error @opentripplanner/icons ships no type declarations
import { ClassicLegIcon } from '@opentripplanner/icons'
import { IntlProvider } from 'react-intl'
import { Provider } from 'react-redux'
import React from 'react'

import { ComponentContext } from '../../util/contexts'
import DefaultItinerary from '../narrative/default/default-itinerary'
import type { TripProgress } from '../../util/go-mode/progress-calculator'

import { NotificationToast } from './GoModeNotifications'
import {
  RerouteActions,
  RerouteBar,
  RerouteCard,
  RerouteCardTitle,
  RerouteSummary,
  RerouteSwitchButton,
  SheetHandle,
  SheetHandleLabel
} from './styled'
import AlightRecommendation from './AlightRecommendation'
import AutoSwitchCard from './AutoSwitchCard'
import FasterRouteCard from './FasterRouteCard'
import MultiStopArrivalCard from './MultiStopArrivalCard'
import ReturnCountdownCard from './ReturnCountdownCard'
import TransitProgress from './TransitProgress'
import TripSheet from './TripSheet'
import WalkingNavigation from './WalkingNavigation'

/**
 * Static, self-contained gallery of every Go Mode card state, mounted with mock
 * data so the UI can be reviewed (and screenshotted) WITHOUT the GPS simulation,
 * the OTP backend, or the real Redux store. Reached at any app URL with the
 * `?goModeDemo=1` query param (see lib/app.js).
 *
 * This exists purely as a review harness. It deliberately brings its own Intl
 * and minimal Redux providers so it renders in isolation.
 */

const NOW = Date.now()
const SERVICE_DAY = Math.floor(NOW / 1000) - 4 * 3600 // ~service-day start

// A stop-time as returned by findStopTimesForStop, shaped for mergeAndSortStopTimes.
const stoptime = (depInMs: number, realtime: boolean, schedSkewMs = 0) => {
  const depSecs = Math.round((NOW + depInMs) / 1000) - SERVICE_DAY
  const schedSecs = depSecs + Math.round(schedSkewMs / 1000)
  return {
    headsign: 'Downtown',
    realtimeDeparture: realtime ? depSecs : null,
    realtimeState: realtime ? 'UPDATED' : 'SCHEDULED',
    scheduledDeparture: schedSecs,
    serviceDay: SERVICE_DAY,
    trip: {
      blockId: 'b1',
      pattern: { id: '1:21:0' },
      route: { gtfsId: '1:21' }
    }
  }
}

// boardingStopData for the boarding card: route 1:21 with a soon live departure
// plus later ones (mix of live + scheduled) to exercise the alternatives list.
const makeBoardingStopData = (live: boolean) => ({
  gtfsId: '1:1001',
  name: 'Lake St & Hennepin Ave',
  routes: [{ id: '1:21' }],
  stoptimesForPatterns: [
    {
      pattern: {
        desc: '21 to Downtown',
        id: '1:21:0',
        route: { gtfsId: '1:21' }
      },
      stoptimes: [
        stoptime(7 * 60000, live, 60000), // soonest catchable (~7 min)
        stoptime(19 * 60000, true), // later, live
        stoptime(31 * 60000, false), // later, scheduled
        stoptime(43 * 60000, true)
      ]
    }
  ]
})

// A transfer (58.1): the rider is walking to their SECOND bus, with room to
// spare (first run 14 min out), so the tight "Next:" list stays closed and the
// "how often it runs" line shows instead. Each run carries a trip id, so the
// cached runs are re-timed from this stop poll by trip.
const TRANSFER_RUN_MINUTES = [14, 26, 38, 50]
const makeTransferStopData = () => ({
  ...makeBoardingStopData(true),
  stoptimesForPatterns: [
    {
      pattern: {
        desc: '21 to Downtown',
        id: '1:21:0',
        route: { gtfsId: '1:21' }
      },
      stoptimes: TRANSFER_RUN_MINUTES.map((min, i) => {
        const st = stoptime(min * 60000, i < 2)
        return { ...st, trip: { ...st.trip, gtfsId: `1:demo-${min}` } }
      })
    }
  ]
})
const transferFrequency = (minutes: number[]) =>
  ({
    fetchedAt: NOW,
    runs: minutes.map((min, i) => ({
      live: i < 2,
      ms: NOW + min * 60000,
      tripId: `1:demo-${min}`
    })),
    status: 'done',
    windowEndMs: NOW + 120 * 60000
  } as const)

const baseProgress: TripProgress = {
  currentLegIndex: 0,
  currentLegProgress: 0,
  currentTime: new Date(NOW),
  estimatedArrival: new Date(NOW + 25 * 60000),
  overallProgress: 10,
  plannedDepartureTime: NOW + 8 * 60000,
  status: 'onTime' as TripProgress['status'],
  timeRemaining: 1500,
  timeUntilNextDeparture: 420
}

const walkLeg = {
  duration: 360,
  from: { name: 'Your location' },
  mode: 'WALK',
  to: { name: 'Lake St & Hennepin Ave' }
} as any

const busNextLeg = {
  from: { name: 'Lake St & Hennepin Ave', stop: { gtfsId: '1:1001' } },
  headsign: 'Uptown',
  mode: 'BUS',
  route: { id: '1:21' },
  routeColor: '0053A0',
  routeShortName: '21',
  routeTextColor: 'FFFFFF',
  transitLeg: true
} as any

const onBusLeg = {
  duration: 900,
  from: { name: 'Lake St & Hennepin Ave' },
  headsign: 'Uptown',
  mode: 'BUS',
  route: { id: '1:21', shortName: '21' },
  routeColor: '0053A0',
  routeShortName: '21',
  routeTextColor: 'FFFFFF',
  to: { name: 'Nicollet Mall' },
  transitLeg: true
} as any

const transitProgress: TripProgress = {
  ...baseProgress,
  currentLegProgress: 45,
  nextStopName: '5th St S',
  stopsRemaining: 4
}

// A minimal Redux store so the connected AlightRecommendation can render with a
// fixed goMode state. dispatch is a no-op — buttons are inert in the gallery.
// The config is not empty: the options list renders each row through the
// planner's own connected ItineraryBody, which reads config off the store.
const mockStore = (onboard: any) =>
  ({
    dispatch: () => undefined,
    getState: () => ({
      otp: {
        config: {
          homeTimezone: 'America/Chicago',
          itinerary: { hideViewTripButton: true },
          transitOperators: []
        },
        goMode: { onboard },
        ui: {
          diagramLeg: null,
          stopClosures: { closedStops: undefined, error: undefined }
        }
      }
    }),
    subscribe: () => () => undefined
  } as any)

// Same idea for TransitProgress, which reads goMode.vehicleMatch.
// `routes` is transitIndex.routes: the card's "No live bus data" reads the
// route's per-response emptyVehiclePolls there (27.2), not vehicleMatch.
const vehicleMatchStore = (vehicleMatch: any, routes: any = {}) =>
  ({
    dispatch: () => undefined,
    getState: () => ({
      otp: { config: {}, goMode: { vehicleMatch }, transitIndex: { routes } }
    }),
    subscribe: () => () => undefined
  } as any)

// Multi-leg journey for the trip-overview sheet: walking to the stop → METRO
// Orange Line → walk. The rider is on the first walk leg, so the bus row shows
// a live wait before boarding. Shaped for the REAL ItineraryBody the sheet now
// renders, so walk legs carry `steps` and places carry lat/lon.
const walkStep = (relativeDirection: string, streetName: string) => ({
  absoluteDirection: 'NORTH',
  distance: 120,
  lat: 44.948,
  lon: -93.278,
  relativeDirection,
  streetName
})

const place = (name: string, lat: number, lon: number) => ({ lat, lon, name })

// --- Onboard "where do you want to get off?" options -----------------------
//
// These have to be WHOLE itineraries, not summary numbers. The onboard list
// renders each option through the planner's own ItineraryBody and groups the
// rows by `transitRouteSignature` of the displayed itinerary
// (groupAlightOptionsByRoute), so an option with no `legs` array takes the
// whole gallery down with it — which is exactly what happened between 3.7
// shipping the grouping (2026-09-02) and 2026-09-04. Nothing wraps GoModeDemo
// in an error boundary, so the page went blank entirely: measured 2026-09-04
// against the unfixed tree on :9967, not even the <h1> survived. The live list
// never sees that shape: rankAlightOptions builds its options from settled
// candidate plans.
//
// `itinerary` is the onward plan FROM the alight stop (the ranking input) and
// `displayItinerary` is what a tap actually starts — the bus the rider is on
// plus those onward legs — mirroring decorateAlightOptions.

const onboardBusLeg = (
  routeId: string,
  shortName: string,
  fromName: string,
  toName: string,
  startTime: number,
  endTime: number,
  distance: number
) => ({
  distance,
  duration: Math.round((endTime - startTime) / 1000),
  endTime,
  from: place(fromName, 44.948, -93.278),
  intermediateStops: [],
  mode: 'BUS',
  route: { id: routeId, shortName },
  routeId,
  routeShortName: shortName,
  startTime,
  steps: [],
  to: place(toName, 44.977, -93.271),
  transitLeg: true
})

const onboardWalkLeg = (
  fromName: string,
  toName: string,
  startTime: number,
  endTime: number,
  distance: number
) => ({
  distance,
  duration: Math.round((endTime - startTime) / 1000),
  endTime,
  from: place(fromName, 44.977, -93.271),
  intermediateStops: [],
  mode: 'WALK',
  startTime,
  steps: [walkStep('DEPART', 'S 6th St'), walkStep('RIGHT', 'Nicollet Mall')],
  to: place(toName, 44.978, -93.269),
  transitLeg: false
})

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const onboardItinerary = (legs: any[], transfers: number) => {
  const duration = Math.round(
    (legs[legs.length - 1].endTime - legs[0].startTime) / 1000
  )
  // walkTime and transitTime are not decoration: DefaultItinerary's summary
  // row runs walkTime through toHoursMinutesSeconds, which renders "NaN hr NaN
  // min" for an itinerary that omits it. OTP always sends all three.
  const walkTime = legs
    .filter((leg) => !leg.transitLeg)
    .reduce((sum, leg) => sum + leg.duration, 0)
  const transitTime = legs
    .filter((leg) => leg.transitLeg)
    .reduce((sum, leg) => sum + leg.duration, 0)
  return {
    duration,
    endTime: legs[legs.length - 1].endTime,
    legs,
    startTime: legs[0].startTime,
    transfers,
    transitTime,
    waitingTime: Math.max(0, duration - walkTime - transitTime),
    walkDistance: legs
      .filter((leg) => !leg.transitLeg)
      .reduce((sum, leg) => sum + leg.distance, 0),
    walkTime
  }
}

const alightOption = (
  stopId: string,
  stopName: string,
  busArrivalEpoch: number,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onwardLegs: any[],
  transfers: number,
  realtime: boolean
) => ({
  busArrivalEpoch,
  displayItinerary: onboardItinerary(
    [
      // The leg the rider is ALREADY riding, which every displayed option opens
      // with — this is what gives all three rows the same leading `1:21`.
      onboardBusLeg(
        '1:21',
        '21',
        'Lake St & Hennepin Ave',
        stopName,
        NOW - 4 * 60000,
        busArrivalEpoch,
        4200
      ),
      ...onwardLegs
    ],
    transfers + 1
  ),
  itinerary: onboardItinerary(onwardLegs, transfers),
  realtime,
  stopId,
  stopName
})

const readyOnboard = (realtime: boolean) => {
  // A ranked list of onward options (earliest arrival first), each a stop the
  // rider can pick to get off at. Two of them ride the SAME chain
  // (21 > 6) from different alight stops, so the gallery also shows the
  // stacked row and its "2 options" drill-down — the shape the rider asked for
  // on 2026-08-27 and the reason the grouping exists at all.
  const alightOptions = [
    alightOption(
      '1:9',
      'Nicollet Mall',
      NOW + 11 * 60000,
      [
        onboardWalkLeg(
          'Nicollet Mall',
          'Your destination',
          NOW + 11 * 60000,
          NOW + 15 * 60000,
          140
        )
      ],
      0,
      realtime
    ),
    alightOption(
      '1:12',
      'Government Plaza',
      NOW + 13 * 60000,
      [
        onboardBusLeg(
          '1:6',
          '6',
          'Government Plaza',
          'Hennepin Ave & 10th St',
          NOW + 15 * 60000,
          NOW + 19 * 60000,
          1800
        ),
        onboardWalkLeg(
          'Hennepin Ave & 10th St',
          'Your destination',
          NOW + 19 * 60000,
          NOW + 22 * 60000,
          220
        )
      ],
      1,
      realtime
    ),
    alightOption(
      '1:15',
      'Target Field',
      NOW + 16 * 60000,
      [
        onboardBusLeg(
          '1:6',
          '6',
          'Target Field',
          'Hennepin Ave & 10th St',
          NOW + 18 * 60000,
          NOW + 22 * 60000,
          2100
        ),
        onboardWalkLeg(
          'Hennepin Ave & 10th St',
          'Your destination',
          NOW + 22 * 60000,
          NOW + 26 * 60000,
          300
        )
      ],
      1,
      realtime
    )
  ]
  return {
    alightOptions,
    answeredCandidates: alightOptions.length,
    bestAlightStop: alightOptions[0],
    candidates: [],
    keepRouteId: '1:21',
    pendingCandidates: 0,
    status: 'ready',
    trip: null,
    vehicle: null
  }
}

/**
 * The same ready list, with the rider LOOKING at its second option — the
 * preview screen 17.1 added. Second option on purpose: it is the one with a
 * transfer, so the frame shows the leg rows and the wait between them.
 */
const previewOnboard = () => {
  const onboard = readyOnboard(true)
  return {
    ...onboard,
    preview: {
      control: 'row' as const,
      openedAtMs: NOW,
      option: onboard.alightOptions[1]
    }
  }
}

const demoSheetItinerary = {
  endTime: NOW + 28 * 60000,
  legs: [
    {
      distance: 400,
      duration: 300,
      endTime: NOW + 2 * 60000,
      from: place('Your location', 44.948, -93.278),
      intermediateStops: [],
      mode: 'WALK',
      startTime: NOW - 3 * 60000,
      steps: [
        walkStep('DEPART', 'Blaisdell Ave'),
        walkStep('LEFT', 'E Lake St')
      ],
      to: place('I-35W & Lake St Station', 44.948, -93.269)
    },
    {
      distance: 9000,
      duration: 900,
      // Bus departs 3 min after the rider reaches the stop.
      endTime: NOW + 20 * 60000,
      from: place('I-35W & Lake St Station', 44.948, -93.269),
      intermediateStops: [
        place('I-35W & 46th St Station', 44.919, -93.269),
        place('I-35W & 66th St Station', 44.891, -93.278)
      ],
      mode: 'BUS',
      routeShortName: 'METRO Orange Line',
      startTime: NOW + 5 * 60000,
      steps: [],
      to: place('I-35W & 82nd St Station', 44.86, -93.285),
      transitLeg: true
    },
    {
      distance: 300,
      duration: 240,
      endTime: NOW + 28 * 60000,
      from: place('I-35W & 82nd St Station', 44.86, -93.285),
      intermediateStops: [],
      mode: 'WALK',
      startTime: NOW + 20 * 60000,
      steps: [walkStep('DEPART', 'American Blvd')],
      to: place('Your destination', 44.859, -93.29)
    }
  ],
  startTime: NOW - 3 * 60000
} as any

// The trip sheet renders the trip through the real ItineraryBody, which pulls
// config and ui state off the store — so the demo store has to look enough like
// the app's for that whole subtree to mount.
const demoSheetStore = {
  dispatch: () => undefined,
  getState: () => ({
    otp: {
      config: {
        homeTimezone: 'America/Chicago',
        itinerary: { hideViewTripButton: true },
        transitOperators: []
      },
      goMode: {
        activeItinerary: demoSheetItinerary,
        // Live GTFS-realtime for the upcoming bus leg (index 1): running a
        // couple minutes late vs the plan, sourced by refreshLiveLegTimes.
        liveLegTimes: {
          1: {
            alightEpoch: NOW + 23 * 60000,
            alightRealtime: true,
            boardEpoch: NOW + 6 * 60000,
            boardRealtime: true,
            realtime: true
          }
        },
        progress: {
          ...transitProgress,
          // Walking to the stop; the next bus has a live 3-min wait.
          currentLegIndex: 0,
          waitTimeAtStop: 180
        },
        ui: { activeLeg: null, backgrounded: false, mapFollowUser: true }
      },
      ui: {
        diagramLeg: null,
        stopClosures: { closedStops: undefined, error: undefined }
      }
    }
  }),
  subscribe: () => () => undefined
} as any

// LegIconWithA11y (inside the real ItineraryBody) pulls LegIcon off the
// component context that lib/app.js normally supplies — and OnboardItineraryList
// pulls the ItineraryBody itself off it, returning null without one, so the
// alight frames need the same component lib/app.js hands the running app.
const demoComponentContext = {
  // ItinerarySummary (inside DefaultItinerary) calls this per transit leg and
  // does not guard it — lib/app.js:179 supplies exactly this.
  getTransitiveRouteLabel: (leg: any) =>
    leg.routeShortName || leg.route?.shortName,
  ItineraryBody: DefaultItinerary,
  LegIcon: ClassicLegIcon
} as any

// Round trip: the rider has arrived at the destination and is counting down to
// the return departure, 42 minutes out. `startReturnTrip` is inert here — the
// gallery's dispatch is a no-op.
const demoRoundTripPlan = {
  destination: { lat: 44.859, lon: -93.29, name: 'American Blvd & 34th Ave' },
  leaveByMs: NOW + 42 * 60000,
  origin: { lat: 44.948, lon: -93.288, name: 'Lake St & Hennepin Ave' },
  plannedDepartMs: NOW + 42 * 60000,
  refreshedAtMs: null,
  returnItinerary: {
    endTime: NOW + 78 * 60000,
    legs: [
      {
        mode: 'WALK',
        startTime: NOW + 42 * 60000,
        to: place('American Blvd Station', 44.86, -93.291),
        transitLeg: false
      },
      {
        mode: 'BUS',
        routeShortName: '539',
        startTime: NOW + 48 * 60000,
        transitLeg: true
      }
    ],
    startTime: NOW + 42 * 60000
  },
  stayMinutes: 120
} as any

const roundTripStore = {
  dispatch: () => undefined,
  getState: () => ({
    otp: {
      config: { homeTimezone: 'America/Chicago' },
      goMode: { arrivedAt: NOW, roundTrip: demoRoundTripPlan }
    }
  }),
  subscribe: () => () => undefined
} as any

// The faster-route card (56.1): the offer itself is injected, so the store
// only has to satisfy connect(). Itineraries are not drawn by the card.
const fasterRouteStore = {
  dispatch: () => undefined,
  getState: () => ({ otp: { goMode: { fasterRoute: null } } }),
  subscribe: () => () => undefined
} as any

const demoOffer = (extra: Record<string, unknown>): any => ({
  addedBikeM: 0,
  baseline: null,
  bikeSavedM: 0,
  candidate: { legs: [] },
  expiresAtMs: NOW + 6 * 60000,
  kind: 'faster',
  laterMs: 0,
  offerId: 'demo',
  raisedAtMs: NOW,
  routeLabel: '14',
  routeSet: '1:14',
  savingMs: 6 * 60000,
  source: 'ordinary',
  ...extra
})

/** The card above the "View trip & other ways" handle, as on the screen. */
const FasterRouteFrame = ({ offer }: { offer: any }) => (
  <Provider store={fasterRouteStore}>
    <div
      style={{
        background: 'var(--tn-surface-2)',
        height: 250,
        position: 'relative'
      }}
    >
      <FasterRouteCard offer={offer} />
      <SheetHandle type="button">
        <SheetHandleLabel>View trip &amp; other ways</SheetHandleLabel>
      </SheetHandle>
    </div>
  </Provider>
)

const Frame = ({
  children,
  minHeight = 150,
  note,
  title
}: {
  children: React.ReactNode
  minHeight?: number
  note?: string
  title: string
}) => (
  <div style={{ marginBottom: 28 }}>
    <div
      style={{
        color: 'var(--tn-text)',
        fontSize: 14,
        fontWeight: 700,
        marginBottom: 2
      }}
    >
      {title}
    </div>
    {note && (
      <div style={{ color: 'var(--tn-text-2)', fontSize: 12, marginBottom: 6 }}>
        {note}
      </div>
    )}
    <div
      style={{
        background: 'var(--tn-bg)',
        border: '1px solid var(--tn-border)',
        borderRadius: 12,
        maxWidth: 390,
        minHeight,
        overflow: 'hidden',
        position: 'relative',
        width: '100%'
      }}
    >
      {children}
    </div>
  </div>
)

// Multi-stop arrival (43.1): at stop 1 of 2, a 20-minute planned stay.
const demoMultiStopPlan: any = {
  index: 0,
  segments: [
    { endTime: NOW, legs: [] },
    { legs: [{ startTime: NOW + 20 * 60000 }] },
    { legs: [] }
  ],
  stopNames: ['Perennial Cycle', 'Micro Center', 'Home']
}

// Auto's Undo card (65.2), as the switch leaves it.
const demoAutoUndo: any = {
  aboard: false,
  addedBikeM: 0,
  bikeSavedM: 0,
  changesSaved: 0,
  expiresAtMs: NOW + 5 * 60000,
  fromItinerary: { legs: [] },
  fromRouteSet: '1:A',
  headline: 'faster',
  laterMs: 0,
  preset: 'fastest',
  routeLabel: '14',
  savingMs: 6 * 60000,
  switchId: 'demo',
  toRouteSet: '1:14'
}

const GoModeDemo = (): JSX.Element => (
  <IntlProvider
    defaultLocale="en-US"
    locale="en-US"
    // The gallery is deliberately standalone, so it carries its own copy of
    // just the ids it renders that have no `defaultMessage` — the app's real
    // catalogue arrives through i18n-loader's `import.meta.glob`, which is
    // vite-only and async. Verbatim from i18n/en-US.yml; the `components.*`
    // block below is what the alight frames' ItineraryBody and the same-shape
    // drill-down need. (The trip-sheet frame still shows raw `otpUi.*` ids for
    // the same reason — those come from @opentripplanner packages.)
    messages={{
      'common.forms.back': 'Back',
      'common.itineraryDescriptions.fareUnknown': 'No fare information',
      'common.modes.bus': 'Bus',
      'common.modes.walk': 'Walk',
      'common.time.tripDurationFormat':
        '{hours, plural, =0 {} other {# hr }}{minutes} min { seconds, plural, =0 {} other {# sec}}',
      'components.DefaultItinerary.clickDetails': 'Click to view details',
      'components.DefaultItinerary.multiModeSummary':
        '{accessMode} + {transitMode}',
      'components.GoMode.arrivedDone': 'Done',
      'components.GoMode.arrivedTitle': "\u{1F389} You've arrived!",
      'components.GoMode.returnCountdownLabel': 'Leave for return in',
      'components.GoMode.returnLeaveBy': 'Leave by {time}',
      'components.GoMode.returnLeaveNow': 'Leave now',
      'components.GoMode.returnMissed': 'Return departure passed',
      'components.GoMode.returnPlanNow': 'Plan return now',
      'components.GoMode.returnRouteDeparts': '{route} departs {time}',
      'components.GoMode.returnStart': 'Start return trip',
      'components.LegFrequency.every': 'Every {minutes} min, next {time}',
      'components.LegFrequency.nextOne': 'Next {time}',
      'components.LegFrequency.nextTwo': 'Next {first}, {second}',
      'components.LegFrequency.noneBefore': 'No later run before {time}',
      'components.MetroUI.otherStops': 'Other stops',
      'components.MetroUI.variantArrives': 'arrives {time}',
      'components.MetroUI.variantBiking': '{distance} biking',
      'components.MetroUI.variantLeaves': 'leaves {time}',
      'components.MetroUI.variantOff': 'Off',
      'components.MetroUI.variantOn': 'On',
      'components.MetroUI.variantShown': 'currently shown',
      'components.MetroUI.variantWalking': '{distance} walking',
      'components.MultiStop.arrivedAtStop':
        "You're at stop {number} of {total}",
      'components.MultiStop.continueTo': 'Continue to {destination}',
      'components.MultiStop.endTrip': 'End trip',
      'components.MultiStop.finding': 'Finding the next ride…',
      'components.MultiStop.plannedStay': 'Planned stay until {time}',
      'components.StopTimeCell.realtime': 'Realtime',
      'components.StopTimeCell.scheduled': 'Scheduled'
    }}
    onError={() => undefined}
  >
    <div
      className="tn-gomode"
      style={{
        background: 'var(--tn-surface)',
        color: 'var(--tn-text)',
        fontFamily: 'var(--tn-font)',
        minHeight: '100vh',
        padding: 16
      }}
    >
      <h1 style={{ fontSize: 20, marginBottom: 16 }}>Go Mode — card gallery</h1>

      <Frame
        note="Live realtime departure → green waves glyph left of the time; alternatives mix live + scheduled."
        title="Boarding (walk → bus), LIVE"
      >
        <WalkingNavigation
          boardingStopData={makeBoardingStopData(true)}
          leg={walkLeg}
          nextLeg={busNextLeg}
          onExit={() => undefined}
          onSelectDeparture={() => undefined}
          progress={baseProgress}
          units="imperial"
        />
      </Frame>

      <Frame
        note="No realtime → plain time, no glyph."
        title="Boarding (walk → bus), SCHEDULED"
      >
        <WalkingNavigation
          boardingStopData={makeBoardingStopData(false)}
          leg={walkLeg}
          nextLeg={busNextLeg}
          onExit={() => undefined}
          onSelectDeparture={() => undefined}
          progress={baseProgress}
          units="imperial"
        />
      </Frame>

      <Frame
        note="Turn-by-turn on a transit-bound access leg: the turn is the first foot, directly under 'arrives in'; the ride-to-stop line follows. Hero clock + waves untouched."
        title="Boarding (bike → bus), with turn"
      >
        <WalkingNavigation
          boardingStopData={makeBoardingStopData(true)}
          leg={{ ...walkLeg, mode: 'BICYCLE' }}
          nextLeg={busNextLeg}
          onExit={() => undefined}
          onSelectDeparture={() => undefined}
          progress={{
            ...baseProgress,
            distanceToNextTurn: 320,
            nextInstruction: 'Turn right on E Lake Nokomis Pkwy',
            nextTurnCue: {
              distanceMeters: 170,
              index: 1,
              instruction: 'Turn right on E Lake Nokomis Pkwy',
              lat: 44.9089,
              lon: -93.2249,
              offsetMeters: 822,
              relativeDirection: 'RIGHT',
              significant: true,
              streetName: 'E Lake Nokomis Pkwy'
            }
          }}
          units="imperial"
        />
      </Frame>

      <Frame
        note="Walking to a SECOND bus with time to spare: one line says how often the route runs after the run the card is on (58.1). Hidden on the first boarding and whenever the tight 'Next:' list shows."
        title="Transfer (walk → bus), regular runs"
      >
        <WalkingNavigation
          boardingStopData={makeTransferStopData()}
          leg={walkLeg}
          nextLeg={busNextLeg}
          onExit={() => undefined}
          onSelectDeparture={() => undefined}
          progress={{ ...baseProgress, plannedDepartureTime: NOW + 14 * 60000 }}
          transferFrequency={transferFrequency(TRANSFER_RUN_MINUTES)}
        />
      </Frame>

      <Frame
        note="Uneven gaps after the run the card is on: the next two times instead of 'every' (cycle 26 Q4)."
        title="Transfer (walk → bus), irregular runs"
      >
        <WalkingNavigation
          boardingStopData={makeTransferStopData()}
          leg={walkLeg}
          nextLeg={busNextLeg}
          onExit={() => undefined}
          onSelectDeparture={() => undefined}
          progress={{ ...baseProgress, plannedDepartureTime: NOW + 14 * 60000 }}
          transferFrequency={transferFrequency([14, 26, 53, 61])}
        />
      </Frame>

      <Frame
        note="Plain access leg, no transit next — turn-by-turn off leg.steps."
        title="Walking only"
      >
        <WalkingNavigation
          leg={walkLeg}
          onExit={() => undefined}
          progress={{
            ...baseProgress,
            distanceToNextTurn: 90,
            followingTurnCue: {
              distanceMeters: 300,
              index: 2,
              instruction: 'Turn right on East 40th Street',
              lat: 44.9251,
              lon: -93.2668,
              offsetMeters: 800,
              relativeDirection: 'RIGHT',
              significant: false,
              streetName: 'East 40th Street'
            },
            nextInstruction: 'Turn left on 2nd Avenue South',
            nextTurnCue: {
              distanceMeters: 160,
              index: 1,
              instruction: 'Turn left on 2nd Avenue South',
              lat: 44.9278,
              lon: -93.2704,
              offsetMeters: 500,
              relativeDirection: 'LEFT',
              significant: true,
              streetName: '2nd Avenue South'
            }
          }}
          units="imperial"
        />
      </Frame>

      <Frame
        note="On the bus, mid-leg progress, with a confirmed live vehicle match."
        title="Transit progress"
      >
        <Provider
          store={vehicleMatchStore({
            emptyPolls: 0,
            match: { confidence: 'confirmed', label: '2018', lastSeen: NOW }
          })}
        >
          <TransitProgress
            leg={onBusLeg}
            onExit={() => undefined}
            progress={transitProgress}
          />
        </Provider>
      </Frame>

      <Frame
        note="Route publishes no live vehicle positions (or its feed is down). Say so rather than spinning on 'Locating your bus...' forever — stop progress still comes from GPS."
        title="Transit progress, no live vehicle data"
      >
        <Provider
          store={vehicleMatchStore(
            { emptyPolls: 0, match: null },
            { [onBusLeg.route.id]: { emptyVehiclePolls: 12, vehicles: [] } }
          )}
        >
          <TransitProgress
            leg={onBusLeg}
            onExit={() => undefined}
            progress={transitProgress}
          />
        </Provider>
      </Frame>

      <Frame
        minHeight={420}
        note="Ranked list of onward options, earliest arrival first, rendered through the planner's own ItineraryBody. The two 21 > 6 options share a row with a '2 options' drill-down (groupAlightOptionsByRoute)."
        title="Alight recommendation, LIVE"
      >
        <Provider store={mockStore(readyOnboard(true))}>
          <ComponentContext.Provider value={demoComponentContext}>
            <AlightRecommendation />
          </ComponentContext.Provider>
        </Provider>
      </Frame>

      <Frame
        minHeight={420}
        note="Get-there time, no glyph."
        title="Alight recommendation, SCHEDULED"
      >
        <Provider store={mockStore(readyOnboard(false))}>
          <ComponentContext.Provider value={demoComponentContext}>
            <AlightRecommendation />
          </ComponentContext.Provider>
        </Provider>
      </Frame>

      <Frame
        minHeight={420}
        note="17.1: a tap on a row opens THIS instead of committing the trip. Its own screen for one option — legs, arrival, and the wait the row cannot show (15.9 scores that wait as free) — with Confirm this stop / Back to options. The options list stays in state underneath, so Back costs no re-plan."
        title="Alight preview (one option, not a commit)"
      >
        <Provider store={mockStore(previewOnboard())}>
          <ComponentContext.Provider value={demoComponentContext}>
            <AlightRecommendation />
          </ComponentContext.Provider>
        </Provider>
      </Frame>

      <Frame
        note="15.3: after a Stop, 'I'm on the bus' re-adopts the remembered vehicle with no picker. The screen used to read only 'Finding the best stop to get off...'. It now states the assumption and offers the deny path."
        title="Alight recommendation, assumed vehicle"
      >
        <Provider
          store={mockStore({
            bestAlightStop: null,
            candidates: [],
            status: 'optimizing',
            trip: null,
            vehicle: {
              label: 'METRO Green Line',
              nextStopId: null,
              routeId: '1:902',
              tripId: '1:879781',
              vehicleId: '1:32141'
            }
          })}
        >
          <AlightRecommendation />
        </Provider>
      </Frame>

      <Frame
        note="Discovery in progress."
        title="Alight recommendation, finding bus"
      >
        <Provider
          store={mockStore({
            bestAlightStop: null,
            candidates: [],
            status: 'discovering',
            trip: null,
            vehicle: null
          })}
        >
          <AlightRecommendation />
        </Provider>
      </Frame>

      <Frame
        note="Swipe-up sheet: a 'right now' card (current leg, its stops, the live wait) above the planner's own ItineraryBody, fed live board/off times. Tapping a leg zooms the map. 'Search from here' hands over to the real results screen. Overlay is confined to this frame via a transform containing-block."
        title="Trip sheet (overview + search from here)"
      >
        <div style={{ height: 600, transform: 'translateZ(0)', width: '100%' }}>
          <Provider store={demoSheetStore}>
            <ComponentContext.Provider value={demoComponentContext}>
              <TripSheet onClose={() => undefined} />
            </ComponentContext.Provider>
          </Provider>
        </div>
      </Frame>

      <Frame
        note="Background check found a route ≥ 3 min sooner (56.1). Only an offer: Switch is the one way it changes the trip; Keep mine latches; a tap on the words opens it beside the rider's own route."
        title="Faster route available"
      >
        <FasterRouteFrame offer={demoOffer({})} />
      </Frame>

      <Frame
        note="A faster route that adds ≥ 0.5 km of biking says so."
        title="Faster route, more biking"
      >
        <FasterRouteFrame
          offer={demoOffer({
            addedBikeM: 1800,
            routeLabel: 'METRO Blue Line → 539',
            routeSet: '1:901+1:539',
            savingMs: 9 * 60000
          })}
        />
      </Frame>

      <Frame
        note="Same arrival ±2 min with ≥ 1 km less biking; '+1 min' only when it lands later."
        title="Less biking"
      >
        <FasterRouteFrame
          offer={demoOffer({
            bikeSavedM: 1400,
            kind: 'lessBike',
            laterMs: 60000,
            savingMs: -60000
          })}
        />
      </Frame>

      <Frame
        note="Aboard, every 6 min from two stops in (56.1 B4): a better stop to get off this bus and continue. Switch splices the ride onto the same bus; the words are not a button."
        title="On the bus: get off sooner"
      >
        <FasterRouteFrame
          offer={demoOffer({
            aboard: { kind: 'faster', stopId: '1:30th', stopName: '30th Ave' },
            kind: 'aboard',
            routeSet: '1:30th|1:539',
            savingMs: 4 * 60000,
            stopName: '30th Ave'
          })}
        />
      </Frame>

      <Frame
        note="Aboard, about the same arrival with ≥ 1 km less biking."
        title="On the bus: less biking"
      >
        <FasterRouteFrame
          offer={demoOffer({
            aboard: {
              kind: 'lessBike',
              stopId: '1:moa',
              stopName: 'Mall of America Station'
            },
            bikeSavedM: 1400,
            kind: 'aboard',
            laterMs: 60000,
            routeSet: '1:moa|1:539',
            savingMs: -60000,
            stopName: 'Mall of America Station'
          })}
        />
      </Frame>

      <Frame
        note="Aboard, faster but with ≥ 0.5 km more biking: it says so."
        title="On the bus: faster, more biking"
      >
        <FasterRouteFrame
          offer={demoOffer({
            aboard: {
              kind: 'faster',
              stopId: '1:american',
              stopName: 'American Blvd'
            },
            addedBikeM: 1800,
            kind: 'aboard',
            routeSet: '1:american|1:534',
            savingMs: 5 * 60000,
            stopName: 'American Blvd'
          })}
        />
      </Frame>

      <Frame
        minHeight={320}
        note="Round trip, arrived: the countdown to the return departure replaces the plain arrival card, in the same RerouteCard primitives and the same place."
        title="Return countdown"
      >
        <Provider store={roundTripStore}>
          <ReturnCountdownCard onDone={() => undefined} />
        </Provider>
      </Frame>

      <Frame
        minHeight={200}
        note="One-way trip, arrived: the card GoModeScreen shows until Done."
        title="Arrived"
      >
        <RerouteBar>
          <RerouteCard role="status">
            <RerouteCardTitle>{"\u{1F389} You've arrived!"}</RerouteCardTitle>
            <RerouteSummary>Union Depot</RerouteSummary>
            <RerouteActions>
              <RerouteSwitchButton type="button">Done</RerouteSwitchButton>
            </RerouteActions>
          </RerouteCard>
        </RerouteBar>
      </Frame>

      <Frame
        minHeight={220}
        note="43.1: arrived at one of the rider's stops; the trip goes on."
        title="Multi-stop arrival"
      >
        <Provider store={fasterRouteStore}>
          <MultiStopArrivalCard
            onDone={() => undefined}
            plan={demoMultiStopPlan}
          />
        </Provider>
      </Frame>

      <Frame
        note="65.2: Auto switched the trip with no tap; OK keeps it, Undo puts the old plan back."
        title="Auto switched (Undo)"
      >
        <Provider store={fasterRouteStore}>
          <div
            style={{
              background: 'var(--tn-surface-2)',
              height: 250,
              position: 'relative'
            }}
          >
            <AutoSwitchCard undo={demoAutoUndo} />
            <SheetHandle type="button">
              <SheetHandleLabel>View trip &amp; other ways</SheetHandleLabel>
            </SheetHandle>
          </div>
        </Provider>
      </Frame>

      <Frame
        minHeight={180}
        note="Toasts from the notification service, by priority: high, medium, low. Tap dismisses."
        title="Notification toasts"
      >
        <div style={{ paddingBottom: 8 }}>
          <NotificationToast $dismissing={false} $priority="high">
            Get off at the next stop
          </NotificationToast>
          <NotificationToast $dismissing={false} $priority="medium">
            21 · 3 min · Lake St &amp; Hennepin Ave
          </NotificationToast>
          <NotificationToast $dismissing={false} $priority="low">
            Back on route
          </NotificationToast>
        </div>
      </Frame>
    </div>
  </IntlProvider>
)

export default GoModeDemo
