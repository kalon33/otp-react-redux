import '../../test-utils/mock-window-url'
import { readFileSync } from 'fs'
import path from 'path'

import yaml from 'js-yaml'

import {
  getMockInitialState,
  mockWithProvider
} from '../../test-utils/mock-data/store'
import { performVehicleMatching } from '../../../lib/actions/go-mode'
import { resetTripSightings } from '../../../lib/util/go-mode/waiting-at-stop'
import createOtpReducer from '../../../lib/reducers/create-otp-reducer'
import TransitProgress from '../../../lib/components/go-mode/TransitProgress'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function flatten(node: any, prefix = '', out: Record<string, string> = {}) {
  Object.entries(node || {}).forEach(([key, value]) => {
    const id = prefix ? `${prefix}.${key}` : key
    if (typeof value === 'string') out[id] = value
    else flatten(value, id, out)
  })
  return out
}
const messages = flatten(
  yaml.safeLoad(
    readFileSync(path.join(__dirname, '../../../i18n/en-US.yml'), 'utf8')
  )
)

/**
 * Backlog 80.2 + 27.2, ride `mxyzc53q-w0czax` (2026-12-22, DEV 2026.1121.1).
 *
 * 12:15:15 the leg change put the waiting card up for the Orange Line at 46th
 * St. The phone's last record of the held trip's bus, 8228, was the 12:12:42
 * poll's — feed time 12:12:05, so 190 s old, past VEHICLE_RECORD_STALE_SEC —
 * and the four polls that should have refreshed it (12:15:24 ×2, 12:15:32 ×2)
 * came back empty because production OTP's Metro fetch got a 404. The card
 * said "Bus not broadcasting yet" beside a live "3 min · 12:18 PM" (that time
 * comes from the stop's predictions, a different feed). Rider 12:15:59: "How
 * is bus time live if it's not broadcasting?". The rider's ruling, cycle 41
 * Q1 = B: nothing about the bus until it shows up again; "not broadcasting
 * yet" only for a trip never seen this trip.
 *
 * 27.2: the "No live bus data — tracking by GPS" line read the matcher's
 * per-tick counter; it now reads the route's per-response count.
 */
const ROUTE = '1:904'
const TRIP_ID = '1:873889'
// 2026-12-22 12:15:15 CST, when the waiting card came up.
const T_CARD = 1797963315000
// The held record's feed time, 12:12:05 — 190 s before the card.
const FEED_1212 = 1797963125
// 12:16:00's good poll: feed time 12:15:26.
const FEED_1215 = 1797963326
// SET_LIVE_LEG_TIMES leg 1, 12:15:24: board 12:18:42, live, from the stop.
const LIVE_BOARD = 1797963522000

const STOPS = ['A', 'B', 'C', 'D', 'E', '46TH', 'F'].map((id) => ({
  stop: { gtfsId: `1:${id}` }
}))
const LEG = {
  from: {
    lat: 44.9203,
    lon: -93.2884,
    name: 'I-35W & 46th St Station',
    stop: { gtfsId: '1:46TH' }
  },
  mode: 'BUS',
  route: { id: ROUTE },
  routeShortName: 'METRO Orange Line',
  startTime: LIVE_BOARD - 60_000,
  to: { name: 'Marquette Ave & 5th St' },
  transitLeg: true,
  trip: { gtfsId: TRIP_ID }
}
const PROGRESS = { currentLegIndex: 1, stopsRemaining: 6 }

const BUS_8228 = {
  heading: 0,
  label: '8228',
  lat: 44.971,
  lon: -93.2766,
  nextStopId: '1:B',
  patternId: 'p',
  seconds: FEED_1212,
  speed: 10,
  stopStatus: 'IN_TRANSIT_TO',
  tripId: TRIP_ID,
  vehicleId: '8228'
}

let nowSpy: jest.SpyInstance
function at(ms: number) {
  nowSpy.mockReturnValue(ms)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function render({
  emptyVehiclePolls = 0,
  liveBoard = LIVE_BOARD,
  matcherEmptyPolls = 0,
  riding = null,
  vehicles = [BUS_8228]
}: any = {}) {
  const state = getMockInitialState()
  state.otp.goMode = {
    ...(state.otp.goMode || {}),
    liveLegTimes: {
      1: { boardEpoch: liveBoard, boardRealtime: true, realtime: true }
    },
    riding,
    vehicleMatch: {
      consecutiveMatches: 0,
      emptyPolls: matcherEmptyPolls,
      match: null
    }
  }
  state.otp.transitIndex = {
    ...(state.otp.transitIndex || {}),
    routes: { [ROUTE]: { emptyVehiclePolls, vehicles } },
    trips: { [TRIP_ID]: { stopTimes: STOPS } }
  }
  return renderState(state)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function renderState(state: any): string {
  return mockWithProvider(
    TransitProgress,
    { leg: LEG, progress: PROGRESS },
    state,
    messages
  ).wrapper.text()
}

const BUS_LINE =
  /Bus #|Bus not broadcasting|Locating your bus|No live bus data|last seen/

beforeEach(() => {
  resetTripSightings()
  nowSpy = jest.spyOn(Date, 'now').mockReturnValue(T_CARD)
})
afterEach(() => nowSpy.mockRestore())

describe('80.2 — the waiting card and a bus seen earlier this trip', () => {
  it('12:15:15: a carried record 190 s old shows no bus line, the live time stays', () => {
    // Fresh mount (the leg change), nothing remembered — the record itself,
    // the reducer's 25.4 carry, is the evidence the bus broadcast this trip.
    const text = render()
    // 12:18 PM in Minneapolis; the minute is the timezone-free part.
    expect(text).toMatch(/Waiting at I-35W & 46th St Station · \d+:18 [AP]M/)
    expect(text).toContain('3 min')
    expect(text).not.toMatch(BUS_LINE)
  })

  it('the 12:16:00 refresh shows the bus again, "Bus #8228 · N stops away"', () => {
    render()
    at(T_CARD + 45_000)
    const text = render({
      vehicles: [{ ...BUS_8228, nextStopId: '1:C', seconds: FEED_1215 }]
    })
    // Next stop C, boarding at 46TH: C, D, E, 46TH → 4 stops.
    expect(text).toContain('Bus #8228 · 4 stops away')
    expect(text).not.toContain('Bus not broadcasting')
  })

  it('a trip never seen still says "Bus not broadcasting yet"', () => {
    const text = render({
      vehicles: [{ ...BUS_8228, tripId: '1:OTHER', vehicleId: '8150' }]
    })
    expect(text).toContain('Bus not broadcasting yet')
    expect(text).not.toContain('#8228')
  })

  it('a record at 0,0 (a block shell, no position) is not a sighting', () => {
    const text = render({ vehicles: [{ ...BUS_8228, lat: 0, lon: 0 }] })
    expect(text).toContain('Bus not broadcasting yet')
  })

  it('a remount after the route list empties still counts the trip as seen', () => {
    // Seen fresh at 12:12:42 (feed 12:12:05)…
    at(FEED_1212 * 1000 + 37_000)
    expect(render()).toContain('Bus #8228')
    // …then the carry runs out and the list is empty; the card remounts at
    // the leg change, 12:15:15. Not "not broadcasting": it was.
    at(T_CARD)
    const text = render({ emptyVehiclePolls: 7, vehicles: [] })
    expect(text).toContain('Waiting at I-35W & 46th St Station')
    expect(text).not.toMatch(BUS_LINE)
  })

  it('a remount inside the gap keeps naming the bus while its record is fresh', () => {
    at(FEED_1212 * 1000 + 10_000)
    expect(render()).toContain('Bus #8228')
    // 40 s later, list empty, remounted: the remembered record is 50 s old by
    // its own feed time — still a live position.
    at(FEED_1212 * 1000 + 50_000)
    expect(render({ emptyVehiclePolls: 7, vehicles: [] })).toContain(
      'Bus #8228'
    )
  })

  it("forgets another service day's run of the same trip id", () => {
    at(FEED_1212 * 1000 + 10_000)
    render()
    at(FEED_1212 * 1000 + 24 * 3600_000)
    const text = render({
      liveBoard: LIVE_BOARD + 24 * 3600_000,
      vehicles: []
    })
    expect(text).toContain('Bus not broadcasting yet')
  })
})

describe('27.2 — "No live bus data" counts responses, not matcher ticks', () => {
  // Aboard, past the departure: the card the line lives on.
  const ABOARD = { liveBoard: T_CARD - 60_000, riding: { legIndex: 1 } }

  const poll = (vehicles: unknown[]) => ({
    payload: { routeId: ROUTE, vehicles },
    type: 'REALTIME_VEHICLE_POSITIONS_RESPONSE'
  })

  /** The real reducer and the real matcher, ticking against the store. */
  function drive(emptyResponses: number, ticks: number): string {
    const reducer = createOtpReducer({})
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const state: any = getMockInitialState()
    state.otp.goMode = {
      ...state.otp.goMode,
      isActive: true,
      liveLegTimes: {
        1: { boardEpoch: ABOARD.liveBoard, boardRealtime: true, realtime: true }
      },
      riding: ABOARD.riding,
      tracking: {
        ...state.otp.goMode.tracking,
        lastPosition: {
          coords: { accuracy: 10, latitude: 44.95, longitude: -93.28 },
          timestamp: T_CARD
        }
      }
    }
    state.otp.transitIndex = {
      ...state.otp.transitIndex,
      trips: { [TRIP_ID]: { stopTimes: STOPS } }
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const dispatch = (a: any) => {
      state.otp = reducer(state.otp, a)
    }
    const getState = () => state
    for (let i = 0; i < emptyResponses; i++) dispatch(poll([]))
    for (let i = 0; i < ticks; i++) {
      performVehicleMatching(ROUTE)(dispatch, getState)
    }
    return renderState(state)
  }

  it('one empty response and 30 matcher ticks: still "Locating", no "No live bus data"', () => {
    const text = drive(1, 30)
    expect(text).not.toContain('No live bus data')
    expect(text).toContain('Locating your bus')
  })

  it('the matcher counter still climbs (the daemon reads it)', () => {
    const reducer = createOtpReducer({})
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const state: any = getMockInitialState()
    state.otp.goMode = {
      ...state.otp.goMode,
      isActive: true,
      tracking: {
        ...state.otp.goMode.tracking,
        lastPosition: {
          coords: { accuracy: 10, latitude: 44.95, longitude: -93.28 },
          timestamp: T_CARD
        }
      }
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const dispatch = (a: any) => {
      state.otp = reducer(state.otp, a)
    }
    for (let i = 0; i < 30; i++) {
      performVehicleMatching(ROUTE)(dispatch, () => state)
    }
    expect(state.otp.goMode.vehicleMatch.emptyPolls).toBe(30)
  })

  it('six empty responses: "No live bus data — tracking by GPS"', () => {
    const text = drive(6, 6)
    expect(text).toContain('No live bus data — tracking by GPS')
    expect(text).not.toContain('Locating your bus')
  })

  it('five empty responses: not yet', () => {
    expect(drive(5, 200)).not.toContain('No live bus data')
  })

  it('the waiting card does not read the route count as a sighting', () => {
    // Never seen, six empty responses, waiting: the pre-departure line, not
    // silence and not "No live bus data".
    const text = render({ emptyVehiclePolls: 6, vehicles: [] })
    expect(text).toContain('Bus not broadcasting yet')
    expect(text).not.toContain('No live bus data')
  })
})
