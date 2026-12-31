/* globals afterEach, describe, expect, it, jest */
import '../../test-utils/mock-window-url'

import { applyMiddleware, combineReducers, createStore } from 'redux'
import FakeTimers from '@sinonjs/fake-timers'
import thunk from 'redux-thunk'

import {
  COMPANY_APART_M,
  COMPANY_TOGETHER_M
} from '../../../lib/util/go-mode/vehicle-company'
import {
  decideRiding,
  ESTABLISH_MIN_FRAMES,
  vehicleEstablishIsTimeAligned
} from '../../../lib/util/go-mode/riding'
import { getReplayClock } from '../../../lib/util/go-mode/replay/replay-engine'
import { replayTrip, stopReplay } from '../../../lib/actions/go-mode'
import createOtpReducer from '../../../lib/reducers/create-otp-reducer'

/** Same stub as replay-boarding-feeds-1019.ts: this replay runs the real tick. */
jest.mock('@opentripplanner/core-utils', () => {
  const actual = jest.requireActual('@opentripplanner/core-utils')
  const { parse } = jest.requireActual('graphql')
  const stub = parse('query Plan { plan { itineraries { duration } } }')
  const core = actual.default || actual
  const patched = {
    ...core,
    queryGen: {
      ...core.queryGen,
      generateOtp2Query: (params: unknown) =>
        core.queryGen.generateOtp2Query(params, stub)
    }
  }
  return { ...actual, __esModule: true, default: patched }
})

/**
 * BACKLOG 77.2(b) (with 35.1's establish half and 25.3's establish path) —
 * a boarding established on ONE feed frame scored on successive ticks.
 *
 * 2026-12-09, ride `mxgfreod-33mc2s` (DEV 2026.1121.1): the rider rode the
 * 539 (SL-60149, 858 consecutive matches) west on 82nd St. At 12:35:39 CST
 * the leg advance jumped 2 → 4 (77.2(a), branch C's) and cleared the riding
 * fact; Blue Line train 1:31170 (trip 1:872671, not the plan's 1:871215) then
 * matched `low` at 12:35:40 and `high` at 12:35:41 on the SAME frame
 * (12:34:08, 94 s old, speed 0, heading null, 312 m), riding was established
 * at 12:35:42 and a boarded-earlier re-plan, on its clock branch, replaced the
 * rest of the trip at 12:35:43 ("Trip updated · Blue · off at Terminal 2").
 *
 * Read against where the rider WAS at each of 1:31170's frames, the train was
 * 1,059 m (12:34:08), 746 m (12:34:38), 380 m (12:35:16) and 652 m (12:36:08)
 * away. Two changes, both measured on the slice below:
 *  - a first establishment from a match needs a time-aligned together frame,
 *    or two distinct frames none of which reads apart
 *    (vehicleEstablishIsTimeAligned);
 *  - the boarded-earlier clock proof needs a fact that has stood
 *    EARLY_BOARD_MIN_HOLD_MS, a confirmed match or a sustained run
 *    (transit-trust.ts) — the fact it fired on was one second old.
 *
 * The slice (slices/ride-2026-12-09-1213-boarding-slice.json, cut from the
 * 13 MB day fixture): 12:19:30-12:38:00 CST, the itinerary the rider picked at
 * 12:14:37, every feed answer in the window. Replayed on main `ad583a173` it
 * reproduces the ride: SET_RIDING 1:31170 12:35:40 (cf 1, cm 2, 312 m),
 * boarded-earlier START_REROUTE + AUTO_REPLAN accepted 12:35:41, TRIP_UPDATED
 * "Blue · off at Terminal 2 Station". The replay's clock starts at the slice
 * (12:19:30), so its events run ~2 s ahead of the phone's handling.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const slice: any = require('../../../lib/util/go-mode/replay/fixtures/slices/ride-2026-12-09-1213-boarding-slice.json')

const at = (hms: string) => Date.parse(`2026-12-09T${hms}-06:00`)
const hhmmss = (ms: number | null | undefined) =>
  ms == null
    ? 'n/a'
    : new Date(ms).toLocaleTimeString('en-US', {
        hour12: false,
        timeZone: 'America/Chicago'
      })

const TRAIN = '1:31170'
const TRAIN_TRIP = '1:872671'
const BUS_539 = '1:SL-60149'

// ─── the gate itself ────────────────────────────────────────────────────────

const match = (over: any = {}) => ({
  confidence: 'high' as const,
  distanceMeters: 312,
  label: '31170',
  lastSeen: at('12:35:41'),
  tripHeadsign: null,
  tripId: TRAIN_TRIP,
  vehicleId: TRAIN,
  ...over
})

const company = (over: any = {}) => ({
  apartFrames: 0,
  lastDistanceM: null,
  lastFrameSeconds: null,
  lastTogetherAtMs: null,
  matchedHigh: true,
  togetherFrames: 0,
  vehicleId: TRAIN,
  verdict: 'unknown' as const,
  ...over
})

describe('vehicleEstablishIsTimeAligned (77.2(b))', () => {
  it('refuses one frame the rider track cannot judge — the 12-09 tick count', () => {
    expect(
      vehicleEstablishIsTimeAligned({
        company: company(),
        consecutiveFrames: 1,
        match: match()
      })
    ).toBe(false)
  })

  it('accepts one frame that reads together at its own moment', () => {
    expect(
      vehicleEstablishIsTimeAligned({
        company: company({
          lastDistanceM: COMPANY_TOGETHER_M - 1,
          togetherFrames: 1,
          verdict: 'together'
        }),
        consecutiveFrames: 1,
        match: match()
      })
    ).toBe(true)
  })

  it(`accepts ${ESTABLISH_MIN_FRAMES} distinct frames the track cannot judge`, () => {
    expect(
      vehicleEstablishIsTimeAligned({
        company: null,
        consecutiveFrames: ESTABLISH_MIN_FRAMES,
        match: match()
      })
    ).toBe(true)
  })

  it('refuses any frame count when the latest frame read apart — 12-09 at 12:35:58', () => {
    // The train's second frame (12:34:38) came at 12:35:58: 746 m from where
    // the rider had been.
    expect(
      vehicleEstablishIsTimeAligned({
        company: company({
          apartFrames: 2,
          lastDistanceM: 746,
          verdict: 'apart'
        }),
        consecutiveFrames: 2,
        match: match()
      })
    ).toBe(false)
    expect(
      vehicleEstablishIsTimeAligned({
        company: company({
          apartFrames: 1,
          lastDistanceM: COMPANY_APART_M + 1,
          togetherFrames: 1,
          verdict: 'together'
        }),
        consecutiveFrames: 5,
        match: match()
      })
    ).toBe(false)
  })

  it('reads only the record of the vehicle the match names', () => {
    expect(
      vehicleEstablishIsTimeAligned({
        company: company({ vehicleId: BUS_539, verdict: 'together' }),
        consecutiveFrames: 1,
        match: match()
      })
    ).toBe(false)
  })

  it("takes the rider's word: a confirmed match", () => {
    expect(
      vehicleEstablishIsTimeAligned({
        company: null,
        consecutiveFrames: 0,
        match: match({ confidence: 'confirmed' })
      })
    ).toBe(true)
  })
})

describe('decideRiding: only a FIRST establishment from a match asks (77.2(b))', () => {
  const blueLeg = {
    from: { stopId: '1:51424' },
    headsign: 'Mpls-Target Field',
    mode: 'TRAM',
    routeId: '1:901',
    transitLeg: true,
    trip: { gtfsId: '1:871215' }
  }
  const routeMatch = {
    distanceFromRoute: 16.5,
    isOnRoute: true,
    legIndex: 4,
    nearestPoint: [44.85504, -93.2325] as [number, number],
    progressAlongLeg: 0.269,
    progressAlongSegment: 0,
    segmentIndex: 3
  }
  const decide = (over: any = {}) =>
    decideRiding({
      boardStopDwellMs: null,
      matchedLeg: blueLeg as any,
      nowMs: at('12:35:41'),
      offRouteClearMs: 90000,
      prevRiding: null,
      // The rider was being carried — by the 539.
      riderSpeedMps: 7.8,
      routeMatch,
      vehicleMatch: {
        consecutiveFrames: 1,
        consecutiveMatches: 2,
        match: match()
      },
      ...over
    } as any)

  it('12:35:41: one 94 s-old frame on two ticks establishes nothing', () => {
    expect(decide().kind).toBe('none')
    expect(decide({ establishCompany: company() }).kind).toBe('none')
  })

  it('the same tick establishes when the frame read together at its moment', () => {
    const d = decide({
      establishCompany: company({
        lastDistanceM: 20,
        togetherFrames: 1,
        verdict: 'together'
      })
    })
    expect(d.kind).toBe('set')
  })

  it('a held fact is refreshed exactly as before', () => {
    const prevRiding = {
      boardedAt: at('12:30:00'),
      headsign: 'Mpls-Target Field',
      legIndex: 3,
      offRouteSince: null,
      routeId: '1:901',
      routeShortName: 'Blue',
      tripId: TRAIN_TRIP,
      vehicleId: TRAIN
    }
    const d = decide({ prevRiding })
    expect(d.kind).toBe('set')
    expect((d as any).riding.boardedAt).toBe(at('12:30:00'))
  })
})

// ─── the ride, replayed ─────────────────────────────────────────────────────

const CONFIG = {
  api: { host: 'http://mock-host.com', path: '/api', port: 80 },
  homeTimezone: 'America/Chicago',
  itinerary: {},
  modes: {
    initialState: { enabledModeButtons: ['transit', 'bicycle'] },
    modeButtons: [
      { key: 'transit', modes: [{ mode: 'TRANSIT' }] },
      { key: 'bicycle', modes: [{ mode: 'BICYCLE' }] }
    ],
    transitModes: []
  },
  persistence: { enabled: false }
}

const KEEP = new Set([
  'ADD_NOTIFICATION',
  'AUTO_REPLAN',
  'CLEAR_RIDING',
  'SET_RIDING',
  'START_REROUTE',
  'TRANSITION_LEG'
])

interface Recorded {
  p: any
  t: number
  type: string
}

async function replay(fx: any) {
  const g: any = global
  g.fetch = jest.fn(() =>
    Promise.resolve({ json: () => Promise.resolve({}), ok: true, status: 200 })
  )
  jest.spyOn(console, 'info').mockImplementation(() => undefined)
  jest.spyOn(console, 'log').mockImplementation(() => undefined)
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  const clock = FakeTimers.install({ now: fx.meta.startMs })
  const events: Recorded[] = []
  const recorder = () => (next: any) => (action: any) => {
    if (action && typeof action === 'object' && KEEP.has(action.type)) {
      events.push({ p: action.payload, t: getReplayClock(), type: action.type })
    }
    return next(action)
  }
  const store = createStore(
    combineReducers({ otp: createOtpReducer(CONFIG as any) }),
    applyMiddleware(thunk, recorder)
  )
  await store.dispatch(replayTrip(fx, { speedMultiplier: 1 }) as any)
  for (let i = 0; i < 3000; i++) {
    await clock.tickAsync(1000)
    if (store.getState().otp.goMode.simulation.status !== 'running') break
    if (getReplayClock() > fx.meta.endMs) break
  }
  store.dispatch(stopReplay() as any)
  clock.uninstall()
  return events
}

afterEach(() => {
  jest.restoreAllMocks()
})

jest.setTimeout(600000)

describe('ride-2026-12-09-1213, replayed 12:19:30-12:38:00: the one-frame Blue Line boarding (77.2(b))', () => {
  it('the slice carries the defect: one 94 s-old frame of 1:31170, never beside the rider', () => {
    const frames = new Map<number, any>()
    for (const s of slice.vehicleSnapshots) {
      for (const v of s.payload?.vehicles ?? []) {
        if (v.vehicleId === TRAIN && v.seconds) frames.set(v.seconds, v)
      }
    }
    const first = [...frames.keys()].sort()[0]
    expect(hhmmss(first * 1000)).toBe('12:34:08')
    expect(frames.get(first).tripId).toBe(TRAIN_TRIP)
    expect(frames.get(first).speed).toBe(0)
    // The plan's train is a different run.
    const blue = slice.itinerary.legs[4]
    expect(blue.trip.gtfsId).toBe('1:871215')
  })

  let events: Recorded[]
  it('replays the window', async () => {
    events = await replay(slice)
  })

  it('still rides the 539 (12:22:11)', () => {
    const bus = events.find(
      (e) => e.type === 'SET_RIDING' && e.p?.vehicleId === BUS_539
    )
    expect(bus).toBeDefined()
    expect(hhmmss(bus!.t)).toBe('12:22:11')
  })

  it('declares nobody aboard 1:31170 (main: SET_RIDING 12:35:40, cf 1, 312 m)', () => {
    expect(
      events.filter((e) => e.type === 'SET_RIDING' && e.p?.vehicleId === TRAIN)
    ).toEqual([])
  })

  it('makes no boarded-earlier re-plan and sends no "Trip updated" (main: 12:35:41)', () => {
    const win = (e: Recorded) => e.t >= at('12:35:39') && e.t <= at('12:37:30')
    expect(
      events.filter(
        (e) =>
          win(e) &&
          e.type === 'START_REROUTE' &&
          e.p?.reason === 'boarded-earlier'
      )
    ).toEqual([])
    expect(
      events.filter(
        (e) => e.type === 'AUTO_REPLAN' && e.p?.reason === 'boarded-earlier'
      )
    ).toEqual([])
    expect(
      events.filter(
        (e) => e.type === 'ADD_NOTIFICATION' && e.p?.type === 'TRIP_UPDATED'
      )
    ).toEqual([])
  })

  it("names only the 539 or the plan's own train from the jump to the end", () => {
    // On this tree the 2 -> 4 jump (77.2(a), branch C) still happens at
    // 12:35:38; the next fact is the plan's train 1:871215 at Mall of America
    // (12:37:30, two frames, 129 m), which the rider did take.
    const named = events
      .filter((e) => e.type === 'SET_RIDING' && e.t >= at('12:35:38'))
      .map((e) => e.p?.tripId)
    expect(named.every((id) => id === '1:883023' || id === '1:871215')).toBe(
      true
    )
  })
})
