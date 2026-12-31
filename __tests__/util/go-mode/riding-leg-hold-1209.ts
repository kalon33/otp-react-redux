/* globals afterEach, describe, expect, it, jest */
import '../../test-utils/mock-window-url'

import fs from 'fs'
import path from 'path'

import { applyMiddleware, combineReducers, createStore } from 'redux'
import { encode } from '@mapbox/polyline'
import FakeTimers from '@sinonjs/fake-timers'
import thunk from 'redux-thunk'

import {
  calculateDistance,
  RIDDEN_LEG_GET_OFF_ZONE_M,
  shouldTransitionToNextLeg
} from '../../../lib/util/go-mode/position-matching'
import { getReplayClock } from '../../../lib/util/go-mode/replay/replay-engine'
import { replayTrip, stopReplay } from '../../../lib/actions/go-mode'
import { ridingVehicleStillMatched } from '../../../lib/util/go-mode/vehicle-company'
import { vehiclePassedLegEnd } from '../../../lib/util/go-mode/riding'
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
 * ─────────────────────────────────────────────────────────────────────────────
 * Backlog 77.2(a), and 51.1's leg-jump half — "Staying on your bus".
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * 2026-12-09, session `mxgfreod-33mc2s` (DEV 2026.1121.1). The rider rode the
 * 539 (SL-60149, trip 1:883023) toward MOA Transit Station Gate H for a bike
 * hop to the 12:40 Blue Line. At 12:35:39 — SL-60149 `high` on its 44th
 * frame, 858 consecutive matches, the rider 437 m short of Gate H at bus
 * speed — the trip stepped from the 539 leg straight to the Blue Line leg
 * (2 → 4, skipping the bike leg) because 82nd St crosses the Blue Line shape
 * by 30th Ave Station. Clearing the vehicle match there is what let a 94-s-old
 * train frame be "boarded" a second later (77.2b, branch D) and a
 * boarded-earlier swap throw away the rest of the plan (77.3).
 *
 * The mechanism, read on main `ad583a173`: `shouldTransitionToNextLeg`
 * (position-matching.ts) passed every transit check — the board window had
 * opened, and 0.27 × 3,785 m along the Blue leg is past
 * TRANSIT_BOARD_PAST_STOP_M — and nothing in it asked whether the rider still
 * held a riding fact on the leg being LEFT. Its "aboard is aboard" short
 * circuit was not involved: `isRiding` compares the fact with the TARGET leg
 * (2 vs 4, false).
 *
 * 51.1 (2026-10-13 09:55:41, session `mv6ret6s-h5he2i`) is the other half of
 * the same gap: no riding fact at all, the rider on an unplanned 546 down 98th
 * St W, and the trip went from the bike leg to Gate C straight to the closing
 * bike leg — over the 539 leg nobody rode — on position alone.
 *
 * MEASURED, every replay fixture on main swept through the real tick
 * (89 fixtures): 42 transitions left a transit leg whose riding fact and
 * `high`/`confirmed` bus were both live. 37 were a rider getting off, 0-88 m
 * from the alight stop. The other five were the defect: 12-09 12:14:16
 * (237 m, 14.6 m/s), 12-09 12:35:39 (437 m), 08-31 22:35:57 (263 m), 09-15
 * 15:19:05 (264 m), 09-30 21:26:25 (793 m, a fix 760 m off the track). Hence
 * RIDDEN_LEG_GET_OFF_ZONE_M = 150.
 */

// ─── The gate, on its own ────────────────────────────────────────────────────

const enc = (pts: [number, number][]) => encode(pts)

/** A west-to-east line: bus, then a short bike hop, then a train, then bike. */
const P0: [number, number] = [44.85, -93.3]
const BUS_END: [number, number] = [44.85, -93.24] // the bus's alight stop
const TRAIN_START: [number, number] = [44.8505, -93.24]
const TRAIN_END: [number, number] = [44.87, -93.22]
const DEST: [number, number] = [44.872, -93.22]
const NOW = 1_796_841_339_000 // 2026-12-09 18:35:39Z

const legs: any[] = [
  {
    distance: 4700,
    from: { lat: P0[0], lon: P0[1], name: 'Gate C', stopId: '1:100' },
    intermediateStops: [
      { lat: 44.85, lon: -93.28, stopId: '1:101' },
      { lat: 44.85, lon: -93.26, stopId: '1:102' }
    ],
    legGeometry: { points: enc([P0, BUS_END]) },
    mode: 'BUS',
    startTime: NOW - 900_000,
    to: { lat: BUS_END[0], lon: BUS_END[1], name: 'Gate H', stopId: '1:103' },
    transitLeg: true,
    tripId: '1:883023'
  },
  {
    distance: 66,
    from: { lat: BUS_END[0], lon: BUS_END[1], name: 'Gate H' },
    legGeometry: { points: enc([BUS_END, TRAIN_START]) },
    mode: 'BICYCLE',
    startTime: NOW - 60_000,
    to: { lat: TRAIN_START[0], lon: TRAIN_START[1], name: 'MOA Station' }
  },
  {
    distance: 3785,
    from: {
      lat: TRAIN_START[0],
      lon: TRAIN_START[1],
      name: 'MOA Station',
      stopId: '1:200'
    },
    legGeometry: { points: enc([TRAIN_START, TRAIN_END]) },
    mode: 'TRAM',
    startTime: NOW - 60_000,
    to: { lat: TRAIN_END[0], lon: TRAIN_END[1], name: 'Terminal 2' },
    transitLeg: true,
    tripId: '1:871215'
  },
  {
    distance: 500,
    from: { lat: TRAIN_END[0], lon: TRAIN_END[1], name: 'Terminal 2' },
    legGeometry: { points: enc([TRAIN_END, DEST]) },
    mode: 'BICYCLE',
    startTime: NOW + 600_000,
    to: { lat: DEST[0], lon: DEST[1], name: 'MSP' }
  }
]

/** A match on the TRAIN leg, well past its first stop (12:35:40's 0.269). */
const trainMatch = (over: any = {}): any => ({
  distanceFromRoute: 16.5,
  isOnRoute: true,
  legIndex: 2,
  progressAlongLeg: 0.269,
  ...over
})

/** `lon` metres east (+) or west (-) of the bus's alight stop, same latitude. */
const westOfAlight = (m: number): [number, number] => [
  BUS_END[0],
  BUS_END[1] - m / (111_320 * Math.cos((BUS_END[0] * Math.PI) / 180))
]

const gate = (over: any = {}) => ({
  legs,
  nowMs: NOW,
  riderPosition: westOfAlight(437),
  riderSpeedMps: 6.5,
  ridingLegIndex: 0,
  ridingVehicleMatched: true,
  ridingVehiclePassedAlight: false,
  targetLeg: legs[2],
  ...over
})

describe('shouldTransitionToNextLeg — the riding-leg hold (77.2a)', () => {
  it('measures the get-off zone as it should (fixture sanity)', () => {
    const [lat, lon] = westOfAlight(437)
    expect(
      Math.round(calculateDistance(lat, lon, BUS_END[0], BUS_END[1]))
    ).toBe(437)
  })

  it('refuses the train leg while the rider is 437 m short of the bus stop on a matched bus (12:35:39)', () => {
    expect(shouldTransitionToNextLeg(trainMatch(), 0, gate())).toBe(false)
  })

  it('refuses the bike hop too: the hold is about the leg being left, not the one nominated', () => {
    expect(
      shouldTransitionToNextLeg(
        trainMatch({ legIndex: 1, progressAlongLeg: 0.5 }),
        0,
        gate({ targetLeg: legs[1] })
      )
    ).toBe(false)
  })

  it('lets the rider go once inside the get-off zone', () => {
    expect(
      shouldTransitionToNextLeg(
        trainMatch({ legIndex: 1, progressAlongLeg: 0.5 }),
        0,
        gate({
          riderPosition: westOfAlight(RIDDEN_LEG_GET_OFF_ZONE_M - 10),
          targetLeg: legs[1]
        })
      )
    ).toBe(true)
  })

  it('holds just outside it', () => {
    expect(
      shouldTransitionToNextLeg(
        trainMatch({ legIndex: 1, progressAlongLeg: 0.5 }),
        0,
        gate({
          riderPosition: westOfAlight(RIDDEN_LEG_GET_OFF_ZONE_M + 10),
          targetLeg: legs[1]
        })
      )
    ).toBe(false)
  })

  it('lets the rider go once the bus has passed the alight stop', () => {
    expect(
      shouldTransitionToNextLeg(
        trainMatch({ legIndex: 1, progressAlongLeg: 0.5 }),
        0,
        gate({ ridingVehiclePassedAlight: true, targetLeg: legs[1] })
      )
    ).toBe(true)
  })

  it('does not hold once the bus is no longer matched (the rider got off; the match went)', () => {
    expect(
      shouldTransitionToNextLeg(
        trainMatch({ legIndex: 1, progressAlongLeg: 0.5 }),
        0,
        gate({ ridingVehicleMatched: false, targetLeg: legs[1] })
      )
    ).toBe(true)
  })

  it('outranks "aboard is aboard": a fact on the leg being left is not a fact on the target', () => {
    // isRiding is computed against the TARGET leg by both callers; it was
    // false on 12-09 (2 vs 4). Even if a caller said true, the bus the rider
    // is matched to holds them.
    expect(
      shouldTransitionToNextLeg(trainMatch(), 0, gate({ isRiding: true }))
    ).toBe(false)
  })

  it('says nothing without a fix (only positive evidence holds)', () => {
    expect(
      shouldTransitionToNextLeg(
        trainMatch({ legIndex: 1, progressAlongLeg: 0.5 }),
        0,
        gate({ riderPosition: null, targetLeg: legs[1] })
      )
    ).toBe(true)
  })

  it('is off for a caller that passes no legs (old behaviour)', () => {
    expect(
      shouldTransitionToNextLeg(trainMatch(), 0, gate({ legs: undefined }))
    ).toBe(true)
  })
})

describe('shouldTransitionToNextLeg — never skip a transit leg nobody rode (77.2 / 51.1)', () => {
  // 10-13 09:55:41: from the bike leg to the stop, over the bus leg, to the
  // closing bike leg. Here: from leg 1 (bike to the train) to leg 3.
  const closing = (over: any = {}): any => ({
    distanceFromRoute: 5,
    isOnRoute: true,
    legIndex: 3,
    progressAlongLeg: 0.1,
    ...over
  })

  it('refuses a step over the unridden train leg on position alone', () => {
    expect(
      shouldTransitionToNextLeg(
        closing(),
        1,
        gate({ ridingLegIndex: -1, targetLeg: legs[3] })
      )
    ).toBe(false)
  })

  it('allows the step when the riding fact names the leg in between', () => {
    expect(
      shouldTransitionToNextLeg(
        closing(),
        1,
        gate({
          ridingLegIndex: 2,
          ridingVehicleMatched: false,
          targetLeg: legs[3]
        })
      )
    ).toBe(true)
  })

  it('allows the step over a leg the rider rode and has since left (a cleared fact, an early alight)', () => {
    expect(
      shouldTransitionToNextLeg(
        closing(),
        1,
        gate({ riddenLegIndexes: [2], ridingLegIndex: -1, targetLeg: legs[3] })
      )
    ).toBe(true)
  })

  it('allows it when the riding fact is on the target leg itself (a real earlier boarding)', () => {
    expect(
      shouldTransitionToNextLeg(
        trainMatch(),
        0,
        gate({
          isRiding: true,
          // The fact moved to the train: no bus fact left to hold on.
          ridingLegIndex: 2,
          ridingVehicleMatched: true
        })
      )
    ).toBe(true)
  })

  it('does not touch adjacent legs or skips over non-transit legs', () => {
    // 0 → 2 skips only the bike hop; with no riding fact that is the old path.
    expect(
      shouldTransitionToNextLeg(trainMatch(), 0, gate({ ridingLegIndex: -1 }))
    ).toBe(true)
  })
})

describe('vehiclePassedLegEnd', () => {
  it('is false while the bus is heading for one of the leg’s own stops', () => {
    expect(vehiclePassedLegEnd({ nextStopId: '1:102' }, legs[0])).toBe(false)
    expect(
      vehiclePassedLegEnd(
        { nextStopId: '1:103', stopStatus: 'IN_TRANSIT_TO' },
        legs[0]
      )
    ).toBe(false)
  })
  it('is true when it is stopped at the alight stop, or heading past it', () => {
    expect(
      vehiclePassedLegEnd(
        { nextStopId: '1:103', stopStatus: 'STOPPED_AT' },
        legs[0]
      )
    ).toBe(true)
    expect(vehiclePassedLegEnd({ nextStopId: '1:999' }, legs[0])).toBe(true)
  })
  it('is silent on data the feed or the leg does not give', () => {
    expect(vehiclePassedLegEnd({ nextStopId: null }, legs[0])).toBe(false)
    expect(
      vehiclePassedLegEnd(
        { nextStopId: '1:999' },
        { ...legs[0], intermediateStops: [] }
      )
    ).toBe(false)
  })
})

describe('ridingVehicleStillMatched', () => {
  const riding: any = {
    legIndex: 0,
    routeId: '1:539',
    tripId: '1:883023',
    vehicleId: '1:SL-60149'
  }
  const match: any = {
    confidence: 'high',
    distanceMeters: 20,
    tripId: '1:883023',
    vehicleId: '1:SL-60149'
  }
  it('is true for a high or confirmed match naming the fact’s bus', () => {
    expect(ridingVehicleStillMatched({ company: null, match, riding })).toBe(
      true
    )
    expect(
      ridingVehicleStillMatched({
        company: null,
        match: { ...match, confidence: 'confirmed' },
        riding
      })
    ).toBe(true)
  })
  it('is false on a low match, another bus, a synthetic fact, or a company judged apart', () => {
    expect(
      ridingVehicleStillMatched({
        company: null,
        match: { ...match, confidence: 'low' },
        riding
      })
    ).toBe(false)
    expect(
      ridingVehicleStillMatched({
        company: null,
        match: { ...match, tripId: '1:1', vehicleId: '1:31170' },
        riding
      })
    ).toBe(false)
    expect(
      ridingVehicleStillMatched({
        company: null,
        match,
        riding: { ...riding, vehicleId: 'route:1:539' }
      })
    ).toBe(false)
    expect(
      ridingVehicleStillMatched({
        company: { vehicleId: '1:SL-60149', verdict: 'apart' } as any,
        match,
        riding
      })
    ).toBe(false)
  })
})

// ─── The rides, replayed through the real tick ───────────────────────────────

const FIXTURES = path.join(
  __dirname,
  '../../../lib/util/go-mode/replay/fixtures'
)
const load = (name: string): any => {
  const p = path.join(FIXTURES, name)
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null
}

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
  'AUTO_REPLAN',
  'SET_RIDING',
  'START_GO_MODE',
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
  for (let i = 0; i < 20000; i++) {
    await clock.tickAsync(1000)
    if (store.getState().otp.goMode.simulation.status !== 'running') break
  }
  store.dispatch(stopReplay() as any)
  clock.uninstall()
  const of = (type: string) => events.filter((e) => e.type === type)
  return {
    replans: of('AUTO_REPLAN'),
    ridings: of('SET_RIDING'),
    starts: of('START_GO_MODE'),
    transitions: of('TRANSITION_LEG')
  }
}

afterEach(() => {
  jest.restoreAllMocks()
})

jest.setTimeout(600000)

const utc = (iso: string) => Date.parse(iso)

/**
 * The committed slice: 18:19:30Z-18:39:00Z of ride-2026-12-09-1213, on the
 * trip's first plan minus its 546 leg — so leg 0 is the 539, 1 the bike hop,
 * 2 the Blue Line, 3 the bike to MSP. On main this replays the 12:35:39 jump
 * as TRANSITION_LEG 2 at 18:35:38.999Z, then `SET_RIDING 1:31170` and a
 * boarded-earlier swap.
 */
const slice = load('slices/ride-1209-539-moa-slice.json')

;(slice ? describe : describe.skip)(
  '2026-12-09 12:35:39, replayed (slice): held on the 539 to MOA',
  () => {
    let run: Awaited<ReturnType<typeof replay>>
    it('replays the 12-09 slice', async () => {
      run = await replay(slice)
    })

    it('boards the 539 as the ride did', () => {
      expect(run.ridings[0]?.p?.vehicleId).toBe('1:SL-60149')
    })

    it('does not leave the 539 leg while the bus carries the rider past the Blue Line (18:35:30-18:36:15)', () => {
      const early = run.transitions.filter(
        (e) => e.t < utc('2026-12-09T18:36:15Z')
      )
      expect(early).toEqual([])
    })

    it('steps onto the bike hop first, at MOA — never straight to the train', () => {
      const first = run.transitions[0]
      expect(first?.p?.legIndex).toBe(1)
      // The bus stopped at MOA Transit Station at 18:36:10Z.
      expect(first!.t).toBeGreaterThan(utc('2026-12-09T18:36:10Z'))
    })

    it('never takes the 94-s-old 1:31170 frame for a boarding, and makes no boarded-earlier swap', () => {
      expect(run.ridings.filter((e) => e.p?.vehicleId === '1:31170')).toEqual(
        []
      )
      expect(
        run.replans.filter((e) => e.p?.reason === 'boarded-earlier')
      ).toEqual([])
      expect(run.starts.length).toBe(1)
    })

    it('if the rider boards the Blue Line, it is the planned 12:40 train', () => {
      const blue = run.ridings.filter((e) => e.p?.legIndex === 2)
      for (const e of blue) expect(e.p.tripId).toBe('1:871215')
    })
  }
)

/**
 * The whole recorded ride, where it is present (13 MB, not committed). On main
 * it replays TRANSITION_LEG 1 at 18:14:14.999Z (the 12:14:16 jump off the 546
 * at 14.6 m/s, 237 m past its stop) and TRANSITION_LEG 3 at 18:35:38.999Z.
 */
const whole = load('ride-2026-12-09-1213.json')

;(whole ? describe : describe.skip)(
  'ride-2026-12-09-1213, replayed whole: no jump off either bus',
  () => {
    let run: Awaited<ReturnType<typeof replay>>
    it('replays the whole track', async () => {
      run = await replay(whole)
    })

    it('does not leave the 546 at 14 m/s (12:14:16)', () => {
      expect(
        run.transitions.filter((e) => e.t < utc('2026-12-09T18:15:00Z'))
      ).toEqual([])
    })

    it('holds the 539 leg to MOA, then bike, then Blue — in order, none skipped', () => {
      const legsSeen = run.transitions.map((e) => e.p.legIndex)
      expect(legsSeen).toEqual([1, 2, 3])
      const toBike = run.transitions.find((e) => e.p.legIndex === 2)
      expect(toBike!.t).toBeGreaterThan(utc('2026-12-09T18:36:10Z'))
    })

    it('makes no boarded-earlier swap', () => {
      expect(
        run.replans.filter((e) => e.p?.reason === 'boarded-earlier')
      ).toEqual([])
    })
  }
)

/**
 * 51.1's jump, 2026-10-13 09:55:41 CDT (14:55:41Z), in the committed
 * h5he2i-0952-transit-pace slice. The 14:52:11 quiet re-plan installs bike →
 * 539 → bike; on main the replay steps 0 → 2 at 14:55:41.999Z with no riding
 * fact, over the 539 leg.
 */
const pace = load('h5he2i-0952-transit-pace.json')

;(pace ? describe : describe.skip)(
  '2026-10-13 09:55:41, replayed: no step over the unridden 539 leg (51.1)',
  () => {
    let run: Awaited<ReturnType<typeof replay>>
    it('replays the 10-13 slice', async () => {
      run = await replay(pace)
    })

    it('installs the bike → 539 → bike plan at 14:52:11 as the ride did', () => {
      expect(
        run.starts.filter((e) => e.t >= utc('2026-10-13T14:52:00Z')).length
      ).toBe(1)
    })

    it('never transitions onto the closing bike leg of that plan', () => {
      const after = run.transitions.filter(
        (e) => e.t >= utc('2026-10-13T14:52:11Z')
      )
      expect(after).toEqual([])
      expect(run.ridings).toEqual([])
    })
  }
)
