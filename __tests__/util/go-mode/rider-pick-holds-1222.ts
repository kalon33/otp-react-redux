/* globals afterEach, beforeEach, describe, expect, it, jest */
import FakeTimers from '@sinonjs/fake-timers'
import polyline from '@mapbox/polyline'

import '../../test-utils/mock-window-url'
import * as goModeActions from '../../../lib/actions/go-mode'
import {
  clearGoModeSession,
  loadGoModeSession,
  saveGoModeSession
} from '../../../lib/util/go-mode/session-persistence'
import { getRouteDepartures } from '../../../lib/util/go-mode/departure-anchor'
import { tripGtfsId, tripIdsMatch } from '../../../lib/util/go-mode/trip-id'
import goMode from '../../../lib/reducers/go-mode'

jest.mock('../../../lib/actions/apiV2', () => ({
  ...jest.requireActual('../../../lib/actions/apiV2'),
  fetchOnboardCandidatePlan: jest.fn(
    () => () => Promise.resolve({ error: false, itineraries: [] })
  ),
  findStopTimesForStop: jest.fn(() => () => Promise.resolve({})),
  findTrip: jest.fn(() => () => Promise.resolve({})),
  getBasePlanParts: jest.fn(() => ({
    modes: [{ mode: 'TRANSIT' }, { mode: 'BICYCLE' }],
    modeSettings: [],
    numItineraries: 5
  })),
  getVehiclePositionsForRoute: jest.fn(() => () => Promise.resolve({}))
}))

const {
  advanceToLeg,
  beginGoMode,
  currentRiderPickedTripId,
  endGoMode,
  resumeGoModeTrip,
  selectDeparture
} = goModeActions

/**
 * Backlog 82.1 — session `mxzc5fgg-vgf0z2`, 2026-12-22 17:49:30, "Use this
 * buttons not working". The rider, cycling to a 17:57 bus, tapped "Use this"
 * on later ones twelve times in ten seconds; each tap moved the plan and the
 * auto-anchor moved it back 13-23 ms later, on the tick the new plan's own
 * start runs, before the pick's lock was put back.
 *
 * Driven through the store and NOT as a replay: a replay is a simulation, and
 * a simulation skips exactly that first tick (startGoModeTracking).
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const fx: any = require('../../../lib/util/go-mode/replay/fixtures/slices/ride-1222-1749-use-this-slice.json')

const ROUTE = '1:904'
const BOARD_STOP = '1:56831'
/** The bus the trip was on, and the one the anchor kept putting back. */
const SOONEST = '1:920520'
/** The 18:13 — ten of the rider's twelve taps. */
const PICKED = '1:920059'
/** The 18:28 — the other two. */
const LATER = '1:918938'
/** `SET_DEPARTURE_OVERRIDE {source: rider}`, 17:49:30.720. */
const TAP_AT = 1797983370720

const PLAN = fx.itinerary
const planOn = (tripId: string) =>
  fx.itinerarySwaps.find((s: any) => s.itinerary.legs[1].trip.gtfsId === tripId)
    .itinerary

/** The stop poll the tap was made on: the last one before it. */
const STOP_DATA = fx.stopTimeSnapshots
  .filter((s: any) => s.tMs <= TAP_AT)
  .pop().payload
const row = (tripId: string) =>
  getRouteDepartures(STOP_DATA, ROUTE).find((d) =>
    tripIdsMatch(d.tripId, tripId)
  )!

const fixAt = (atMs: number) => {
  const p = fx.gpsTrack.filter((g: any) => g.tMs <= atMs).pop()
  return {
    coords: {
      accuracy: p.accuracy,
      heading: p.heading,
      latitude: p.lat,
      longitude: p.lon,
      speed: p.speed
    },
    timestamp: p.tMs
  }
}

const makeStore = (restored: any = {}) => {
  const initial: any = goMode(undefined, { type: '@@INIT' } as any)
  let state: any = { ...initial, ...restored }
  const actions: any[] = []
  const getState = () => ({
    otp: {
      config: { homeTimezone: 'America/Chicago' },
      currentQuery: {},
      goMode: state,
      location: { currentPosition: { coords: null } },
      transitIndex: {
        // The 17:57 bus, still at its first stop: what let the app put a rider
        // 36 s late for it back on it ("bus-upstream").
        routes: { [ROUTE]: fx.vehicleSnapshots[0].payload },
        stops: { [BOARD_STOP]: STOP_DATA },
        trips: { [SOONEST]: fx.tripSnapshots[0].payload }
      }
    }
  })
  const dispatch: any = (action: any) => {
    if (typeof action === 'function') return action(dispatch, getState)
    actions.push(action)
    state = goMode(state, action)
    return action
  }
  return {
    count: (type: string, source?: string) =>
      actions.filter(
        (a) => a.type === type && (!source || a.payload?.source === source)
      ).length,
    goMode: () => state,
    mark: () => {
      actions.length = 0
    },
    /** The phone has a fix: what the seeded first tick of a plan re-runs. */
    placeAt: (atMs: number, at?: [number, number]) => {
      const fix = fixAt(atMs)
      if (at) [fix.coords.latitude, fix.coords.longitude] = at
      state = { ...state, tracking: { ...state.tracking, lastPosition: fix } }
    },
    run: (thunk: any) => thunk(dispatch, getState),
    trip: () =>
      state.activeItinerary.legs.find((l: any) => l.transitLeg).trip.gtfsId
  }
}

describe('go-mode > a departure the rider picked holds (82.1)', () => {
  let clock: FakeTimers.InstalledClock
  let store: ReturnType<typeof makeStore> | any

  /** Go Mode running on the 17:57 bus, a second before the tap. */
  const riding = async (itinerary: any = PLAN) => {
    store = makeStore()
    store.placeAt(TAP_AT)
    await store.run(beginGoMode(itinerary, { originUnchanged: true }))
    store.mark()
  }
  const tap = async (tripId: string) => {
    const d = row(tripId)
    await store.run(selectDeparture(d.depMs, d.tripId))
  }
  /** One more tick, after the live-times throttle has run out. */
  const tickLater = () => {
    clock.tick(21000)
    ;(window as any).__pingPosition()
  }

  beforeEach(() => {
    window.localStorage.clear()
    clearGoModeSession()
    clock = FakeTimers.install({ now: TAP_AT, toFake: ['Date'] })
  })
  afterEach(() => {
    store?.run(endGoMode())
    clearGoModeSession()
    clock.uninstall()
  })

  it('the ride: a rider swap onto the 18:13, undone by the app 18 ms later', () => {
    const [pick, revert] = fx.itinerarySwaps
    expect(pick.by).toBe('rider')
    expect(pick.itinerary.legs[1].trip.gtfsId).toBe(PICKED)
    expect(revert.by).toBe('app')
    expect(revert.itinerary.legs[1].trip.gtfsId).toBe(SOONEST)
    expect(revert.tMs - pick.tMs).toBe(18)
    expect(tripGtfsId(row(PICKED).tripId)).toBe(PICKED)
  })

  it('"Use this" on the 18:13 stays on the 18:13', async () => {
    await riding()
    expect(store.trip()).toBe(SOONEST)
    await tap(PICKED)
    expect({
      anchorOverrides: store.count('SET_DEPARTURE_OVERRIDE', 'anchor'),
      starts: store.count('START_GO_MODE'),
      trip: store.trip()
    }).toEqual({ anchorOverrides: 0, starts: 1, trip: PICKED })
    // The plan's first tick did run: without it this test proves nothing.
    expect(store.count('UPDATE_POSITION')).toBe(1)
    // ...and the next live poll leaves it there.
    tickLater()
    expect(store.count('UPDATE_POSITION')).toBe(2)
    expect(store.trip()).toBe(PICKED)
  })

  it('a second pick replaces the first', async () => {
    await riding()
    await tap(PICKED)
    await tap(LATER)
    expect(store.trip()).toBe(LATER)
    expect(store.count('START_GO_MODE')).toBe(2)
  })

  it('a re-plan of the way there, on the same bus, keeps the pick', async () => {
    await riding()
    await tap(PICKED)
    store.mark()
    await store.run(
      beginGoMode(
        { ...store.goMode().activeItinerary },
        { originUnchanged: true }
      )
    )
    tickLater()
    expect({
      anchorOverrides: store.count('SET_DEPARTURE_OVERRIDE', 'anchor'),
      starts: store.count('START_GO_MODE'),
      trip: store.trip()
    }).toEqual({ anchorOverrides: 0, starts: 1, trip: PICKED })
  })

  it('a page reload keeps the pick', async () => {
    await riding()
    await tap(PICKED)
    saveGoModeSession(store.goMode(), 'sid', null, currentRiderPickedTripId())
    const saved = JSON.parse(JSON.stringify(store.goMode().activeItinerary))
    // The page goes away: the module's trip session with it.
    store.run(endGoMode())
    expect(loadGoModeSession()).not.toBeNull()
    store = makeStore({ activeItinerary: saved, isActive: true })
    await store.run(resumeGoModeTrip())
    store.placeAt(TAP_AT)
    tickLater()
    expect(store.count('UPDATE_POSITION')).toBe(1)
    expect({
      anchorOverrides: store.count('SET_DEPARTURE_OVERRIDE', 'anchor'),
      trip: store.trip()
    }).toEqual({ anchorOverrides: 0, trip: PICKED })
  })

  it('holds on a plan with a leg before the ride to the stop', async () => {
    // Walk to the bike, then ride. The new plan starts over at its first leg,
    // so its first tick also moves the trip on to the bike leg: the picked bus
    // is still ahead, and the pick with it.
    const [bike, ...rest] = PLAN.legs
    const start = Number(bike.startTime)
    const walk = {
      ...bike,
      distance: 222,
      duration: 160,
      endTime: start,
      from: { ...bike.from, lat: bike.from.lat + 0.002 },
      legGeometry: {
        length: 2,
        points: polyline.encode([
          [bike.from.lat + 0.002, bike.from.lon],
          [bike.from.lat, bike.from.lon]
        ])
      },
      mode: 'WALK',
      startTime: start - 160000,
      steps: [],
      to: bike.from
    }
    await riding({ ...PLAN, legs: [walk, bike, ...rest] })
    // A little way into the ride.
    store.placeAt(TAP_AT, polyline.decode(bike.legGeometry.points)[20])
    tickLater()
    expect(store.goMode().routeMatch.legIndex).toBe(1)
    store.placeAt(TAP_AT, polyline.decode(bike.legGeometry.points)[20])
    store.mark()
    await tap(PICKED)
    expect({
      anchorOverrides: store.count('SET_DEPARTURE_OVERRIDE', 'anchor'),
      starts: store.count('START_GO_MODE'),
      transitions: store.count('TRANSITION_LEG'),
      trip: store.trip()
    }).toEqual({ anchorOverrides: 0, starts: 1, transitions: 1, trip: PICKED })
  })

  describe('and does not outlive its boarding', () => {
    it('with no pick, the anchor still moves the plan to the sooner bus', async () => {
      await riding(planOn(PICKED))
      expect(store.trip()).toBe(SOONEST)
    })

    it('a new plan on a different bus is not locked by it', async () => {
      await riding()
      await tap(PICKED)
      store.mark()
      await store.run(beginGoMode(planOn(LATER), { originUnchanged: true }))
      expect(store.count('SET_DEPARTURE_OVERRIDE', 'anchor')).toBe(1)
      expect(store.trip()).toBe(SOONEST)
    })

    it('boarding, a reset, a new trip and trip end each clear it', async () => {
      await riding()
      await tap(PICKED)
      expect(currentRiderPickedTripId()).toBe(PICKED)
      store.run(advanceToLeg(1))
      expect(currentRiderPickedTripId()).toBeNull()

      await riding()
      await tap(PICKED)
      await store.run(selectDeparture(null))
      expect(currentRiderPickedTripId()).toBeNull()

      await riding()
      await tap(PICKED)
      await store.run(
        beginGoMode(planOn(PICKED), { newTrip: true, originUnchanged: true })
      )
      expect(currentRiderPickedTripId()).toBeNull()

      await riding()
      await tap(PICKED)
      store.run(endGoMode())
      expect(currentRiderPickedTripId()).toBeNull()
    })
  })
})
