/* globals afterEach, beforeEach, describe, expect, it, jest */
import '../../test-utils/mock-window-url'

import fs from 'fs'
import path from 'path'

import { applyMiddleware, combineReducers, createStore } from 'redux'
import FakeTimers from '@sinonjs/fake-timers'
import thunk from 'redux-thunk'

import {
  alongTransitLeg,
  BOARD_STOP,
  boardingItinerary,
  fixAt,
  installBoardClock,
  makeGoModeStore,
  ORIGIN
} from '../../test-utils/go-mode-board-dwell'
import {
  COARSE_FIX_HOLD_M,
  FIX_ACCURACY_MAX_M,
  isCoarseFix
} from '../../../lib/util/go-mode/transit-trust'
import {
  endGoMode,
  handlePositionUpdate,
  replayTrip,
  startGoModeTracking,
  stopReplay
} from '../../../lib/actions/go-mode'
import { getReplayClock } from '../../../lib/util/go-mode/replay/replay-engine'
import { getVehiclePositionsForRoute } from '../../../lib/actions/apiV2'
import { matchPositionToRoute } from '../../../lib/util/go-mode/position-matching'
import { recordedSessionEvents } from '../../test-utils/mock-data/debug-log'
import createOtpReducer from '../../../lib/reducers/create-otp-reducer'
import goModeReducer from '../../../lib/reducers/go-mode'

jest.mock('../../../lib/actions/apiV2', () => ({
  ...jest.requireActual('../../../lib/actions/apiV2'),
  fetchRerouteSnapshotPlan: jest.fn(() => () => Promise.resolve(null)),
  findStopTimesForStop: jest.fn(() => () => Promise.resolve({})),
  getBasePlanParts: jest.fn(() => ({
    modes: [{ mode: 'TRANSIT' }, { mode: 'WALK' }],
    modeSettings: [],
    numItineraries: 5
  })),
  getVehiclePositionsForRoute: jest.fn(() => () => Promise.resolve(null))
}))

// Wrapped, not replaced: every call runs the real matcher, and the test can
// read the step (`movedSinceFixM`) the tick handed it.
jest.mock('../../../lib/util/go-mode/position-matching', () => {
  const actual = jest.requireActual(
    '../../../lib/util/go-mode/position-matching'
  )
  return {
    ...actual,
    matchPositionToRoute: jest.fn(actual.matchPositionToRoute)
  }
})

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
 * Backlog 80.1 — a fix too coarse to move the trip.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * 2026-12-22, session `mxyzc53q-w0czax` (DEV 2026.1121.1). The rider had biked
 * to 46th St Station (stop 1:53543) and stood there, leg 0 at 99.3 %, every
 * fix under 110 m within 39 m of the stop for 8 min 45 s. Each location-watcher
 * restart opened with one cell-tower fix:
 *
 *   12:12:41  1129 m, 226 m from the stop → `deviated`, held 2 min 34 s
 *   12:15:15  1414 m, 596 m from the stop, 22 m from the Orange shape →
 *             TRANSITION_LEG 1, "Board Orange", 4 min 44 s before boarding
 *   12:15:35 / :50  1414 m → leg 1 progress 4.6 % → 7.4 % (987 m down I-35W)
 *   12:16:30  1414 m
 *
 * Nothing between the watcher and those decisions read the accuracy:
 * `handlePositionUpdate` turned away only unusable fixes, `isOnRoute` is a
 * perpendicular distance, and `hasReachedBoardingStop` passes on stored
 * access-leg progress ≥ 0.95 before it looks at the fix at all. The fix:
 * above COARSE_FIX_HOLD_M a fix is stored and keeps the GPS watchdog fed, but
 * the trip holds still — and the live board timer keeps polling, because the
 * tick that would have polled is the thing being held.
 */

// ─── The constant ────────────────────────────────────────────────────────────

describe('COARSE_FIX_HOLD_M', () => {
  it('sits above the stop-count accuracy bar and below every coarse fix the 12-22 ride saw', () => {
    expect(COARSE_FIX_HOLD_M).toBeGreaterThan(FIX_ACCURACY_MAX_M)
    // The ride's worst fine fixes were 182/183 m (12:16:33-35) — usable.
    expect(isCoarseFix(fixAt(BOARD_STOP, 0, { accuracy: 183 }))).toBe(false)
    expect(isCoarseFix(fixAt(BOARD_STOP, 0, { accuracy: 300 }))).toBe(false)
    expect(isCoarseFix(fixAt(BOARD_STOP, 0, { accuracy: 1129 }))).toBe(true)
    expect(isCoarseFix(fixAt(BOARD_STOP, 0, { accuracy: 1414 }))).toBe(true)
    expect(isCoarseFix(null)).toBe(false)
  })
})

// ─── The ride, replayed through the real tick (committed slice) ──────────────

const FIXTURES = path.join(
  __dirname,
  '../../../lib/util/go-mode/replay/fixtures'
)
const slice = JSON.parse(
  fs.readFileSync(
    path.join(FIXTURES, 'slices/orange-46th-1222-coarse-slice.json'),
    'utf8'
  )
)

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
  'SET_RIDING',
  'TRANSITION_LEG',
  'UPDATE_POSITION',
  'UPDATE_PROGRESS',
  'UPDATE_ROUTE_MATCH'
])

interface Recorded {
  p: any
  t: number
  type: string
}

async function replay(fx: any): Promise<Recorded[]> {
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
  for (let i = 0; i < 4000; i++) {
    await clock.tickAsync(1000)
    if (store.getState().otp.goMode.simulation.status !== 'running') break
  }
  store.dispatch(stopReplay() as any)
  clock.uninstall()
  return events
}

const utc = (iso: string) => Date.parse(iso)

jest.setTimeout(600000)

// FIRST in the file on purpose: the held-fix count, like 75.1's rejected-fix
// count, is per page load (module state), and this is the page's first.
describe('2026-12-22 46th St, replayed (slice 18:11:14Z-18:17:00Z)', () => {
  let ev: Recorded[]
  const of = (type: string) => ev.filter((e) => e.type === type)

  it('replays the slice', async () => {
    recordedSessionEvents.length = 0
    ev = await replay(slice)
    jest.restoreAllMocks()
  })

  it('stores all five coarse fixes, and acts on none of them', () => {
    const coarse = ev.filter(
      (e) =>
        e.type === 'UPDATE_POSITION' && e.p.coords.accuracy > COARSE_FIX_HOLD_M
    )
    expect(coarse.map((e) => Math.round(e.p.coords.accuracy))).toEqual([
      1129, 1414, 1414, 1414, 1414
    ])
    // Nothing between a held fix and the next stored position: no match, no
    // progress, no leg change, no riding decision.
    for (const held of coarse) {
      const i = ev.indexOf(held)
      const next = ev.findIndex((e, j) => j > i && e.type === 'UPDATE_POSITION')
      const between = ev.slice(i + 1, next < 0 ? ev.length : next)
      expect(between.map((e) => e.type)).toEqual([])
    }
  })

  it('says so in the diagnostics stream, once — not once per fix', () => {
    const held = recordedSessionEvents.filter(
      (e: any) => e.event === 'position-held-coarse'
    )
    expect(held).toEqual([
      {
        accuracy: expect.any(Number),
        count: 1,
        event: 'position-held-coarse',
        source: 'replay'
      }
    ])
    expect(Math.round(held[0].accuracy)).toBe(1129)
  })

  it('never marks the rider at the stop deviated (was 12:12:41)', () => {
    const deviated = of('UPDATE_PROGRESS').filter(
      (e) => e.p.status === 'deviated'
    )
    expect(deviated).toEqual([])
  })

  it('does not step onto the Orange Line leg before 12:16:33 (was 12:15:15)', () => {
    const early = of('TRANSITION_LEG').filter(
      (e) => e.t < utc('2026-12-22T18:16:33Z')
    )
    expect(early).toEqual([])
  })

  it('holds the rider on the bike leg at the stop, on track, through the window', () => {
    const progress = of('UPDATE_PROGRESS')
    expect(progress.length).toBeGreaterThan(0)
    // Leg 0 at 99 %+ from the first fix to 12:17:00; never put on leg 1 by a
    // fix 600-990 m down I-35W (was leg 1 at 4.6 % → 7.4 %, 12:15:35-50).
    for (const e of progress) {
      expect(e.p.currentLegIndex).toBe(0)
      expect(e.p.currentLegProgress).toBeGreaterThan(95)
    }
  })

  it('makes no riding decision on the platform', () => {
    expect(of('SET_RIDING')).toEqual([])
  })
})

/**
 * The whole recorded ride, where it is present (6.6 MB, not committed). On
 * main `788b655cc` it replays `deviated` at 12:12:41 and TRANSITION_LEG 1 at
 * 12:15:15.224, both on coarse fixes; with the hold the only leg change is
 * 12:20:04, five seconds after the rider was recorded aboard (12:19:59).
 */
const wholePath = path.join(FIXTURES, 'orange-46th-1222-1211.json')
const whole = fs.existsSync(wholePath)
  ? JSON.parse(fs.readFileSync(wholePath, 'utf8'))
  : null

;(whole ? describe : describe.skip)(
  'orange-46th-1222-1211, replayed whole: the bus leg starts with the bus',
  () => {
    let ev: Recorded[]
    it('replays the whole track', async () => {
      ev = await replay(whole)
      jest.restoreAllMocks()
    })

    it('is never deviated at the stop, and steps onto leg 1 only once aboard', () => {
      const deviated = ev.filter(
        (e) =>
          e.type === 'UPDATE_PROGRESS' &&
          e.p.status === 'deviated' &&
          e.t < utc('2026-12-22T18:20:00Z')
      )
      expect(deviated).toEqual([])
      const first = ev.find((e) => e.type === 'TRANSITION_LEG')
      expect(first?.p?.legIndex).toBe(1)
      expect(first!.t).toBeGreaterThanOrEqual(utc('2026-12-22T18:19:59Z'))
    })
  }
)

// ─── The tick, case by case ──────────────────────────────────────────────────

const initial = goModeReducer(undefined, { type: '@@INIT' } as any)
const matcher = matchPositionToRoute as unknown as jest.Mock
const vehiclePolls = getVehiclePositionsForRoute as unknown as jest.Mock

/** A point `fraction` of the way along the bike leg, ORIGIN → BOARD_STOP. */
const alongAccessLeg = (fraction: number): [number, number] => [
  ORIGIN[0] + (BOARD_STOP[0] - ORIGIN[0]) * fraction,
  ORIGIN[1] + (BOARD_STOP[1] - ORIGIN[1]) * fraction
]

/** ~230 m due north-west of the boarding stop, off both legs' lines. */
const OFF_ROUTE: [number, number] = [
  BOARD_STOP[0] + 0.0015,
  BOARD_STOP[1] - 0.002
]

describe('handlePositionUpdate holds the trip on a coarse fix (80.1)', () => {
  const BOARD_TIME = Date.UTC(2026, 11, 22, 18, 17, 18)
  let clock: ReturnType<typeof installBoardClock>

  const liveStore = () =>
    makeGoModeStore({
      activeItinerary: boardingItinerary(BOARD_TIME),
      isActive: true,
      tracking: { ...initial.tracking, isTracking: true }
    })

  /** Ride the bike leg in to 99 % (good fixes), as 12:11:14-12:11:43 did. */
  const arriveAtStop = (store: ReturnType<typeof liveStore>) => {
    for (const f of [0.9, 0.95, 0.97, 0.99, 0.99]) {
      store.run(
        handlePositionUpdate(
          fixAt(alongAccessLeg(f), Date.now(), { accuracy: 10, speed: 2 })
        )
      )
      clock.tick(5_000)
    }
  }

  beforeEach(() => {
    makeGoModeStore({ isActive: true }).run(endGoMode())
    // Inside the board window (board − 5 min), as 12:15:15 was.
    clock = installBoardClock(BOARD_TIME - 4 * 60_000)
  })

  afterEach(() => {
    makeGoModeStore({ isActive: true }).run(endGoMode())
    clock.uninstall()
  })

  it('the access leg is at 99 % before every case below (setup sanity)', () => {
    const store = liveStore()
    arriveAtStop(store)
    const gm = store.getGoMode()
    expect(gm.routeMatch.legIndex).toBe(0)
    expect(gm.routeMatch.progressAlongLeg).toBeGreaterThan(0.95)
    expect(gm.progress.status).not.toBe('deviated')
  })

  it('a coarse fix on the bus line at 99 % of the access leg does not advance the leg', () => {
    const store = liveStore()
    arriveAtStop(store)
    const before = store.actions().length
    const matchBefore = store.getGoMode().routeMatch

    // 12:15:15's shape: on the next leg's line, ~470 m past its stop.
    store.run(
      handlePositionUpdate(
        fixAt(alongTransitLeg(0.06), Date.now(), { accuracy: 1414 })
      )
    )

    expect(store.types().slice(before)).toEqual(['UPDATE_POSITION'])
    expect(store.getGoMode().routeMatch).toBe(matchBefore)
    expect(store.getGoMode().tracking.lastPosition.coords.accuracy).toBe(1414)
  })

  it('CONTROL: the same fix at 10 m accuracy does advance it', () => {
    const store = liveStore()
    arriveAtStop(store)
    const before = store.actions().length
    store.run(
      handlePositionUpdate(
        fixAt(alongTransitLeg(0.06), Date.now(), { accuracy: 10 })
      )
    )
    expect(store.types().slice(before)).toContain('TRANSITION_LEG')
  })

  it('a coarse fix off the route does not flip the status', () => {
    const store = liveStore()
    arriveAtStop(store)
    const progressBefore = store.getGoMode().progress
    const before = store.actions().length

    // 12:12:41's shape: 1129 m accuracy, ~230 m off the line.
    store.run(
      handlePositionUpdate(fixAt(OFF_ROUTE, Date.now(), { accuracy: 1129 }))
    )

    expect(store.types().slice(before)).toEqual(['UPDATE_POSITION'])
    expect(store.getGoMode().progress).toBe(progressBefore)
    expect(store.getGoMode().progress.status).not.toBe('deviated')
  })

  it('CONTROL: the same fix at 10 m accuracy reads as off the route', () => {
    const store = liveStore()
    arriveAtStop(store)
    store.run(
      handlePositionUpdate(fixAt(OFF_ROUTE, Date.now(), { accuracy: 10 }))
    )
    expect(store.getGoMode().routeMatch.isOnRoute).toBe(false)
  })

  it('the first good fix after a coarse one is credited with its real step, not the coarse jump', () => {
    const store = liveStore()
    arriveAtStop(store)
    // A kilometre away, coarse.
    store.run(
      handlePositionUpdate(
        fixAt(alongTransitLeg(0.15), Date.now(), { accuracy: 1414 })
      )
    )
    clock.tick(1_000)
    matcher.mockClear()
    // Back at the stop: the rider never left it.
    store.run(
      handlePositionUpdate(
        fixAt(alongAccessLeg(0.99), Date.now(), { accuracy: 10 })
      )
    )
    const moved = matcher.mock.calls[0][4].movedSinceFixM
    // Measured from the last usable fix (the same 99 % point): ~0 m. From
    // the coarse fix it would have been ~1.2 km.
    expect(moved).toBeLessThan(5)
  })

  it('before the first usable fix a coarse fix runs the tick as it always has (51.3 owns that case)', () => {
    const store = liveStore()
    store.run(
      handlePositionUpdate(
        fixAt(alongAccessLeg(0.5), Date.now(), { accuracy: 1414 })
      )
    )
    // Matched and scored as before 80.1 — the trip-start coarse fix keeps
    // its missed-bus notice and re-plan-origin wait (replan-origin-accuracy).
    expect(store.types()).toContain('UPDATE_ROUTE_MATCH')
    expect(store.types()).toContain('UPDATE_PROGRESS')
    clock.tick(1_000)
    store.run(
      handlePositionUpdate(
        fixAt(alongAccessLeg(0.52), Date.now(), { accuracy: 10 })
      )
    )
    // ...and once a usable fix has landed, the next coarse one is held.
    const before = store.actions().length
    clock.tick(1_000)
    store.run(
      handlePositionUpdate(
        fixAt(alongTransitLeg(0.2), Date.now(), { accuracy: 1414 })
      )
    )
    expect(store.types().slice(before)).toEqual(['UPDATE_POSITION'])
  })

  it('without coarse fixes the step is still measured from the stored fix (unchanged)', () => {
    const store = liveStore()
    arriveAtStop(store)
    const last = store.getGoMode().tracking.lastPosition
    clock.tick(1_000)
    matcher.mockClear()
    store.run(
      handlePositionUpdate(
        fixAt(alongAccessLeg(0.995), Date.now(), { accuracy: 10 })
      )
    )
    expect(last.coords.accuracy).toBe(10)
    expect(matcher.mock.calls[0][4].movedSinceFixM).toBeGreaterThan(0)
    expect(matcher.mock.calls[0][4].movedSinceFixM).toBeLessThan(20)
  })
})

describe('the live board keeps polling through a run of coarse fixes (80.1)', () => {
  const BOARD_TIME = Date.UTC(2026, 11, 22, 18, 17, 18)
  const savedPermissions = (navigator as any).permissions
  let clock: ReturnType<typeof FakeTimers.install>

  beforeEach(() => {
    makeGoModeStore({ isActive: true }).run(endGoMode())
    ;(navigator as any).permissions = {
      query: () => Promise.resolve({ state: 'denied' })
    }
    clock = FakeTimers.install({
      now: BOARD_TIME - 4 * 60_000,
      toFake: ['Date', 'setInterval', 'clearInterval']
    })
  })

  afterEach(() => {
    makeGoModeStore({ isActive: true }).run(endGoMode())
    clock.uninstall()
    ;(navigator as any).permissions = savedPermissions
  })

  it('the timer takes the boarding-route poll while only coarse fixes arrive', async () => {
    const itinerary = boardingItinerary(BOARD_TIME)
    const store = makeGoModeStore({
      activeItinerary: itinerary,
      isActive: true,
      tracking: { ...initial.tracking, isTracking: true }
    })
    await store.run(startGoModeTracking(itinerary))
    // One good fix on the bike leg: the tick takes the poll and claims the
    // throttle, as it does while fixes flow.
    store.run(
      handlePositionUpdate(
        fixAt(alongAccessLeg(0.9), Date.now(), { accuracy: 10 })
      )
    )
    const progressCount = store
      .types()
      .filter((t) => t === 'UPDATE_PROGRESS').length
    vehiclePolls.mockClear()

    // 45 s of 1414 m fixes, one a second. The tick is held on every one of
    // them, so any poll in this stretch is the timer's — and before 80.1 the
    // timer stood aside, because each of these fixes counted as one flowing.
    for (let s = 0; s < 45; s++) {
      clock.tick(1_000)
      store.run(
        handlePositionUpdate(
          fixAt(alongTransitLeg(0.1), Date.now(), { accuracy: 1414 })
        )
      )
    }

    expect(store.types().filter((t) => t === 'UPDATE_PROGRESS').length).toBe(
      progressCount
    )
    expect(vehiclePolls).toHaveBeenCalled()
  })
})
