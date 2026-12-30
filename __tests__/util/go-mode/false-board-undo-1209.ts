/* globals describe, expect, it, jest */
import '../../test-utils/mock-window-url'

import { applyMiddleware, combineReducers, createStore } from 'redux'
import FakeTimers from '@sinonjs/fake-timers'
import thunk from 'redux-thunk'

import {
  buildBoardedEarlierStash,
  falseBoardRestoreVerdict,
  falseBoardUndoDue
} from '../../../lib/util/go-mode/false-board-undo'
import {
  checkAlightAlerts,
  classifyMissedBus,
  droppedRidingFactWasHeld
} from '../../../lib/util/go-mode/notification-service'
import {
  clearGoModeSession,
  saveGoModeSession
} from '../../../lib/util/go-mode/session-persistence'
import {
  replayTrip,
  setBoardedEarlierStash,
  setRiding,
  stopReplay
} from '../../../lib/actions/go-mode'
import createOtpReducer, {
  getInitialState
} from '../../../lib/reducers/create-otp-reducer'
import goModeReducer from '../../../lib/reducers/go-mode'
import slice from '../../../lib/util/go-mode/replay/fixtures/slices/ride-1209-1234-false-board-slice.json'

/** Same stub as missed-bus-truth-1029.ts: these replays run the real tick. */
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
 * Undoing a wrong boarding — backlog 77.3, cycle 40 branch E (rider's Q4 = A:
 * "Put back your trip if it still works, else re-plan").
 *
 * 2026-12-09, ride `mxgfreod-33mc2s`: the rider rode the 539 into Mall of
 * America for the 12:40 Blue Line. At 12:35:40 a one-frame Blue Line fact
 * (trip 1:872671, train 1:31170 — a train the rider was never on) set riding,
 * the boarded-earlier swap replaced the plan with "Blue 30th Ave -> Terminal
 * 2", and the off-route clock dropped the fact at 12:37:22. Nothing put the
 * trip back: "Off route · 463m" at 12:37:23, then "Your stop · Terminal 2
 * Station · 2 min" at 12:40:06 to a rider standing at MOA, not aboard.
 *
 * The slice `slices/ride-1209-1234-false-board-slice.json` is the recording
 * from 18:34:30Z (12:34:30 CST) to the end of the trip, starting on the plan
 * the rider had then (their 12:14:37 pick: 546 -> 539 -> Blue), with the OTP
 * reads of the window. Replayed on main it reproduces the ride exactly: the
 * 539 -> Blue leg jump (TRANSITION_LEG 4, 18:35:38.999Z), SET_RIDING
 * 1:872671 at 18:35:40.999Z, the swap at 18:35:41.999Z, CLEAR_RIDING at
 * 18:37:21.998Z, ROUTE_DEVIATION "463m from the route" at 18:37:22.998Z and
 * APPROACH_STOP "Terminal 2 Station · 2 min" at 18:40:06.764Z.
 *
 * Branches C and D of the same cycle stop the leg jump and the one-frame
 * fact, which takes this ride off the path. The SYNTHETIC replays below
 * inject the false fact and the swap's stash into the same window directly,
 * so what this branch does is still tested once they are merged; the real
 * window is checked for whichever path it takes.
 */

const s: any = slice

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

const iso = (ms: number) => new Date(ms).toISOString()

/** The plan the swap replaced: 546 -> bike -> 539 -> bike -> Blue -> bike. */
const PRE_SWAP = s.itinerary
/** Its Blue Line boarding at Mall of America Station (trip 1:871215, 12:40). */
const PRE_SWAP_BOARD = 4
/** The plan the swap put in: Blue 30th Ave -> Terminal 2 (trip 1:872671). */
const SWAPPED = s.itinerarySwaps[0].itinerary
const SWAP_MS = s.itinerarySwaps[0].tMs // 18:35:43.188Z
/** The false fact, as SET_RIDING carried it after the swap. */
const FALSE_FACT = {
  boardedAt: Date.parse('2026-12-09T18:35:40.999Z'),
  headsign: 'Mpls-Target Field',
  legIndex: 0,
  offRouteSince: null,
  routeId: '1:901',
  routeShortName: 'Blue',
  tripId: '1:872671',
  vehicleId: '1:31170'
}
/** The rider at 18:37:21.998Z: standing by MOA Gate H, 164 m from the platform. */
const RIDER_AT_CLEAR: [number, number] = [44.85523, -93.2373]
const CLEAR_MS = Date.parse('2026-12-09T18:37:21.998Z')

const stashFor = (over: { liveBoardEpochMs?: number | null } = {}) =>
  buildBoardedEarlierStash({
    liveBoardEpochMs: over.liveBoardEpochMs ?? null,
    nowMs: SWAP_MS,
    preSwap: PRE_SWAP,
    preSwapBoardLegIndex: PRE_SWAP_BOARD,
    riding: FALSE_FACT,
    swappedLegIndex: 0
  })

interface Recorded {
  p: any
  t: number
  type: string
}

/**
 * Replay a fixture through the real store, tick and replay engine; `inject`
 * runs once the trip has started and before the first fix plays.
 */
async function replay(fx: any, inject?: (dispatch: any) => void) {
  const globalScope: any = global
  globalScope.fetch = jest.fn(() =>
    Promise.resolve({ json: () => Promise.resolve({}), ok: true, status: 200 })
  )
  const clock = FakeTimers.install({ now: fx.meta.startMs })
  const events: Recorded[] = []
  let fixT = 0
  const recorder = () => (next: any) => (action: any) => {
    if (action && typeof action === 'object') {
      if (action.type === 'UPDATE_POSITION') fixT = action.payload?.timestamp
      events.push({ p: action.payload, t: fixT, type: action.type })
    }
    return next(action)
  }
  const store = createStore(
    combineReducers({ otp: createOtpReducer(CONFIG as any) }),
    applyMiddleware(thunk, recorder)
  )
  try {
    await store.dispatch(replayTrip(fx, { speedMultiplier: 4 }) as any)
    if (inject) inject(store.dispatch)
    for (let i = 0; i < 10000; i++) {
      await clock.tickAsync(1000)
      if (store.getState().otp.goMode.simulation.status !== 'running') break
    }
    store.dispatch(stopReplay() as any)
  } finally {
    clock.uninstall()
  }
  const of = (type: string) => events.filter((e) => e.type === type)
  const pushes = of('ADD_NOTIFICATION').map((e) => ({
    message: e.p?.message,
    t: e.t,
    title: e.p?.title,
    type: e.p?.type
  }))
  return {
    autoReplans: of('AUTO_REPLAN'),
    clears: of('CLEAR_RIDING'),
    events,
    pushes,
    reroutes: of('START_REROUTE'),
    starts: of('START_GO_MODE')
  }
}

type Run = Awaited<ReturnType<typeof replay>>

/** The window from the swap on, with the swapped plan in hand. */
const fromSwap = () => ({
  ...s,
  gpsTrack: s.gpsTrack.filter((g: any) => g.tMs >= SWAP_MS),
  itinerary: SWAPPED,
  itinerarySwaps: [],
  meta: { ...s.meta, startMs: SWAP_MS }
})

const alightPushesAfter = (r: Run, t: number) =>
  r.pushes.filter(
    (p) =>
      p.t >= t && (p.type === 'APPROACH_STOP' || p.type === 'ARRIVING_STOP')
  )

jest.setTimeout(600000)

/* ─── The pure parts ──────────────────────────────────────────────────── */

describe('what the boarded-earlier swap keeps (buildBoardedEarlierStash)', () => {
  it('keeps the replaced plan from the bike leg to its own Blue Line boarding', () => {
    const stash = stashFor()
    expect(stash).not.toBeNull()
    // Starts at the MOA Gate H -> platform bike leg the 77.2 jump skipped,
    // not at the Blue Line leg: put back without it, the rider would be on a
    // transit leg with no way to its stop — the trap the swap left.
    expect(stash?.itinerary.legs.map((l: any) => l.mode)).toEqual([
      'BICYCLE',
      'TRAM',
      'BICYCLE'
    ])
    expect(stash?.itinerary.legs[0].from.name).toBe(
      'MOA Transit Station Gate H'
    )
    expect(stash?.boardLegIndex).toBe(1)
    expect((stash?.itinerary.legs[1] as any).trip.gtfsId).toBe('1:871215')
    expect(stash).toMatchObject({
      boardedAt: FALSE_FACT.boardedAt,
      swappedLegIndex: 0,
      tripId: '1:872671',
      vehicleId: '1:31170'
    })
  })

  it('a boarding with no street leg before it is kept on its own', () => {
    const stash = buildBoardedEarlierStash({
      liveBoardEpochMs: null,
      nowMs: SWAP_MS,
      preSwap: PRE_SWAP,
      preSwapBoardLegIndex: 0,
      riding: FALSE_FACT,
      swappedLegIndex: 0
    })
    expect(stash?.itinerary.legs).toHaveLength(PRE_SWAP.legs.length)
    expect(stash?.boardLegIndex).toBe(0)
  })

  it('nothing to keep: not a transit boarding, no trip, or not in the new plan', () => {
    const base = {
      liveBoardEpochMs: null,
      nowMs: SWAP_MS,
      preSwap: PRE_SWAP,
      preSwapBoardLegIndex: PRE_SWAP_BOARD,
      riding: FALSE_FACT,
      swappedLegIndex: 0
    }
    expect(buildBoardedEarlierStash({ ...base, preSwapBoardLegIndex: 3 })).toBe(
      null
    )
    expect(
      buildBoardedEarlierStash({
        ...base,
        riding: { ...FALSE_FACT, tripId: null }
      })
    ).toBe(null)
    expect(buildBoardedEarlierStash({ ...base, swappedLegIndex: -1 })).toBe(
      null
    )
  })
})

describe('when it is undone (falseBoardUndoDue)', () => {
  const due = (over: Record<string, any> = {}) =>
    falseBoardUndoDue({
      arrived: false,
      currentLegIndex: 0,
      progress: { currentLegProgress: 3, stopsRemaining: 6 },
      reRouteStatus: 'idle',
      riding: null,
      stash: stashFor(),
      ...over
    })

  it('the fact is gone and the matcher is still on the swapped-in leg', () => {
    expect(due()).toBe(true)
    expect(due({ reRouteStatus: 'none' })).toBe(true)
  })

  it('not while any riding fact stands', () => {
    expect(due({ riding: FALSE_FACT })).toBe(false)
  })

  it('not once the rider has ridden that leg to its end', () => {
    expect(due({ progress: { currentLegProgress: 100 } })).toBe(false)
    expect(due({ progress: { stopsRemaining: 0 } })).toBe(false)
  })

  it('not on another leg, over a re-plan in flight, after arrival, or with nothing kept', () => {
    expect(due({ currentLegIndex: 1 })).toBe(false)
    expect(due({ reRouteStatus: 'searching' })).toBe(false)
    expect(due({ arrived: true })).toBe(false)
    expect(due({ stash: null })).toBe(false)
  })
})

describe('whether the kept plan still works (falseBoardRestoreVerdict)', () => {
  const verdict = (over: Record<string, any> = {}) =>
    falseBoardRestoreVerdict({
      nowMs: CLEAR_MS,
      observedBikeMps: null,
      rider: RIDER_AT_CLEAR,
      stash: stashFor() as any,
      ...over
    })

  it('12:37:22, 164 m from the platform, the 12:40 train: put it back', () => {
    expect(verdict()).toMatchObject({ restore: true, why: 'in-time' })
  })

  it('12:39:58 from the same spot: the train is gone, re-plan', () => {
    expect(
      verdict({ nowMs: Date.parse('2026-12-09T18:39:58Z') })
    ).toMatchObject({ restore: false, why: 'misses-run' })
  })

  it('the live board time decides over the plan’s', () => {
    expect(
      verdict({
        stash: stashFor({
          liveBoardEpochMs: Date.parse('2026-12-09T18:37:30Z')
        })
      })
    ).toMatchObject({ restore: false, why: 'misses-run' })
  })

  it('a fresh record of the train past the platform: re-plan', () => {
    expect(
      verdict({
        vehicle: {
          ageSec: 10,
          distanceToBoardStopM: 400,
          passedBoardStop: true,
          recordMs: CLEAR_MS
        }
      })
    ).toMatchObject({ restore: false, why: 'misses-run' })
  })

  it('no street leg to the stop and the rider not at it: re-plan', () => {
    const bare = buildBoardedEarlierStash({
      liveBoardEpochMs: null,
      nowMs: SWAP_MS,
      preSwap: { ...PRE_SWAP, legs: PRE_SWAP.legs.slice(4) },
      preSwapBoardLegIndex: 0,
      riding: FALSE_FACT,
      swappedLegIndex: 0
    })
    expect(verdict({ stash: bare })).toMatchObject({
      restore: false,
      why: 'not-at-stop'
    })
    // ...standing on the platform, it goes back.
    expect(
      verdict({ rider: [44.85431, -93.23885], stash: bare })
    ).toMatchObject({ restore: true })
  })

  it('no fix: nothing measured, nothing put back', () => {
    expect(verdict({ rider: null })).toMatchObject({
      restore: false,
      why: 'no-position'
    })
  })
})

describe('a glimpsed fact is not a ride (classifyMissedBus, rodeThisRun)', () => {
  const swappedLeg = SWAPPED.legs[0]
  const input = (clearedRiding: any) => ({
    clearedRiding,
    currentLegIndex: 0,
    departureOverrideMs: null,
    legs: SWAPPED.legs,
    liveLegTimes: {},
    // Five minutes past the swapped leg's 12:35:43 board time, so the
    // departure-grace rules have nothing to say and the ridden facts decide.
    nowMs: SWAP_MS + 300000,
    progressOnCurrentLeg: { currentLegProgress: 2, stopsRemaining: 5 },
    riderPosition: RIDER_AT_CLEAR,
    riderSpeedMps: 0,
    riding: null
  })

  it('the 12-09 fact, carried 10 s on the route before it went off it, is not held', () => {
    expect(
      droppedRidingFactWasHeld({
        ...FALSE_FACT,
        offRouteSince: Date.parse('2026-12-09T18:35:50.999Z')
      })
    ).toBe(false)
    expect(
      classifyMissedBus(
        input({
          ...FALSE_FACT,
          offRouteSince: Date.parse('2026-12-09T18:35:50.999Z')
        }) as any
      )
    ).toMatchObject({ boardLegIndex: 0 })
    expect(swappedLeg.trip.gtfsId).toBe(FALSE_FACT.tripId)
  })

  it('the 10-19 Gold Line ride, 4 min 44 s on the route, still counts as ridden', () => {
    // gold-1631-1019 replayed: SET_RIDING 16:33:09, off route 16:37:53.999.
    expect(
      droppedRidingFactWasHeld({
        boardedAt: 1792445589000,
        offRouteSince: 1792445873999
      })
    ).toBe(true)
    expect(
      classifyMissedBus(
        input({
          ...FALSE_FACT,
          boardedAt: SWAP_MS - 300000,
          offRouteSince: SWAP_MS - 10000
        }) as any
      )
    ).toBeNull()
  })

  it('without both times it reads as held, as before', () => {
    expect(droppedRidingFactWasHeld({ ...FALSE_FACT })).toBe(true)
    expect(droppedRidingFactWasHeld(null)).toBe(true)
  })
})

describe('no "your stop" to a rider off the route and not aboard (checkAlightAlerts)', () => {
  const blue = SWAPPED.legs[0]
  const twoMinOut = { distanceMetres: 3000, etaSeconds: 100 }
  const progress = (status: string) =>
    ({ currentLegIndex: 0, currentLegProgress: 10, status } as any)

  it('deviated with no riding fact: silent', () => {
    expect(
      checkAlightAlerts(
        progress('deviated'),
        blue,
        { ...twoMinOut, riding: false },
        []
      )
    ).toBeNull()
  })

  it('aboard, or on the route, or riding not known: still told', () => {
    for (const [status, riding] of [
      ['deviated', true],
      ['on_track', false],
      ['deviated', undefined]
    ] as const) {
      expect(
        checkAlightAlerts(progress(status), blue, { ...twoMinOut, riding }, [])
      ).toMatchObject({ type: 'APPROACH_STOP' })
    }
  })
})

describe('the kept plan rides with the trip session', () => {
  it('saved while there is one, and restored on a reload', () => {
    clearGoModeSession()
    const now = Date.now()
    const itinerary = {
      endTime: now + 600000,
      legs: [
        {
          endTime: now + 600000,
          from: { lat: 44.85, lon: -93.23, name: 'A' },
          mode: 'TRAM',
          startTime: now,
          to: { lat: 44.87, lon: -93.22, name: 'B' },
          transitLeg: true
        }
      ],
      startTime: now
    }
    const stash = { ...stashFor(), atMs: now } as any
    const base = goModeReducer(undefined, { type: '@@INIT' })
    saveGoModeSession({
      ...base,
      activeItinerary: itinerary as any,
      boardedEarlierStash: stash,
      isActive: true
    })
    const restored = (getInitialState({} as any) as any).goMode
    expect(restored.boardedEarlierStash).toMatchObject({
      boardLegIndex: 1,
      tripId: '1:872671'
    })
    clearGoModeSession()
  })
})

/* ─── The recorded window, through the real tick ─────────────────────── */

describe('2026-12-09 12:34:30-12:41:49, replayed (real window)', () => {
  let r: Run
  beforeAll(async () => {
    r = await replay(s)
  })

  /**
   * What happened from the false boarding on, as plain facts. Cycle 40's C
   * and D keep the rider on the 539 and refuse the one-frame fact, so once
   * they are merged this window has no swap and nothing to undo — the
   * synthetic replays below carry this branch then.
   */
  const outcome = () => {
    const swap = r.reroutes.find((e) => e.p?.reason === 'boarded-earlier')
    const clear = swap ? r.clears.find((e) => e.t > swap.t) : undefined
    const undos = r.autoReplans.filter((e) => /^false-board/.test(e.p?.reason))
    const undo = undos[0]
    const put = undo ? r.starts.find((e) => e.t >= undo.t) : undefined
    return {
      offRouteAfterDrop: clear
        ? r.pushes.filter((p) => p.t >= clear.t && p.type === 'ROUTE_DEVIATION')
            .length
        : 0,
      putBack: put
        ? put.p.itinerary.legs.map((l: any) => `${l.mode} ${l.from.name}`)
        : null,
      swapped: !!swap,
      tripUpdated: undo
        ? r.pushes.find((p) => p.t >= undo.t && p.type === 'TRIP_UPDATED')
            ?.message ?? null
        : null,
      undo: undo ? undo.p.reason : null,
      undoWithin10s: !!(undo && clear && undo.t - clear.t <= 10000)
    }
  }

  it('if the false boarding swaps the plan, dropping it puts the 12:40 Blue Line back within 10 s', () => {
    const got = outcome()
    expect(got).toEqual(
      got.swapped
        ? {
            // "Off route · 463m" (18:37:22.998Z on main) was about the
            // plan being replaced.
            offRouteAfterDrop: 0,
            putBack: [
              'BICYCLE MOA Transit Station Gate H',
              'TRAM Mall of America Station',
              'BICYCLE Terminal 2 Station'
            ],
            swapped: true,
            tripUpdated: 'Blue · in 3 min · Mall of America Station',
            undo: 'false-board-restore',
            undoWithin10s: true
          }
        : {
            offRouteAfterDrop: 0,
            putBack: null,
            swapped: false,
            tripUpdated: null,
            undo: null,
            undoWithin10s: false
          }
    )
  })

  it('no "Your stop · Terminal 2" after the false fact is dropped (main: 18:40:06.764Z)', () => {
    expect(alightPushesAfter(r, CLEAR_MS)).toEqual([])
  })
})

describe('the false fact injected (synthetic: holds whatever C and D do upstream)', () => {
  const inject =
    (stash: any) =>
    (dispatch: any): void => {
      dispatch(setRiding(FALSE_FACT))
      if (stash) dispatch(setBoardedEarlierStash(stash))
    }

  describe('the kept plan is still catchable: it goes back', () => {
    let r: Run
    beforeAll(async () => {
      r = await replay(fromSwap(), inject(stashFor()))
    })

    it('the fact is dropped off the route, and the undo follows within 10 s', () => {
      expect(r.clears.length).toBeGreaterThan(0)
      const clear = r.clears[0]
      const undo = r.autoReplans.find((e) => /^false-board/.test(e.p?.reason))
      expect(undo?.p).toMatchObject({
        accepted: true,
        reason: 'false-board-restore'
      })
      expect((undo as Recorded).t - clear.t).toBeGreaterThanOrEqual(0)
      expect((undo as Recorded).t - clear.t).toBeLessThanOrEqual(10000)
      // eslint-disable-next-line no-console
      console.log(
        `[77.3 synthetic] CLEAR_RIDING ${iso(clear.t)} -> undo ${iso(
          (undo as Recorded).t
        )}`
      )
    })

    it('puts back the bike leg to the platform and the 12:40 train, once', () => {
      const restores = r.autoReplans.filter(
        (e) => e.p?.reason === 'false-board-restore'
      )
      expect(restores).toHaveLength(1)
      const put = r.starts.find((e) => e.t >= restores[0].t)
      expect((put?.p.itinerary.legs[1] as any).trip.gtfsId).toBe('1:871215')
      expect(
        r.pushes.filter(
          (p) => p.t >= restores[0].t && p.type === 'TRIP_UPDATED'
        )
      ).toHaveLength(1)
    })

    it('no "Your stop · Terminal 2" and no "Off route" about the replaced plan after the drop', () => {
      const clearT = r.clears[0].t
      expect(alightPushesAfter(r, clearT)).toEqual([])
      expect(
        r.pushes.filter(
          (p) =>
            p.t >= clearT &&
            p.t <= clearT + 10000 &&
            p.type === 'ROUTE_DEVIATION'
        )
      ).toEqual([])
    })
  })

  describe('the kept train has gone: re-plan from the rider’s fix instead', () => {
    let r: Run
    beforeAll(async () => {
      // The feed had it leaving 12:36:30 — before the fact is even dropped.
      r = await replay(
        fromSwap(),
        inject(
          stashFor({ liveBoardEpochMs: Date.parse('2026-12-09T18:36:30Z') })
        )
      )
    })

    it('a re-plan, applied without asking and held to the Blue Line, within 10 s of the drop', () => {
      const clear = r.clears[0]
      expect(clear).toBeDefined()
      const replan = r.reroutes.find((e) => e.p?.reason === 'false-board')
      expect(replan?.p).toMatchObject({
        autoApply: true,
        keepRouteId: '1:901'
      })
      expect((replan as Recorded).t - clear.t).toBeLessThanOrEqual(10000)
      expect(
        r.autoReplans.filter((e) => e.p?.reason === 'false-board-restore')
      ).toEqual([])
      // eslint-disable-next-line no-console
      console.log(
        `[77.3 synthetic re-plan] CLEAR_RIDING ${iso(clear.t)} -> ` +
          `START_REROUTE ${iso((replan as Recorded).t)}; verdicts: ` +
          JSON.stringify(
            r.autoReplans
              .filter((e) => e.t >= clear.t)
              .map((e) => [iso(e.t), e.p.reason, e.p.accepted])
          )
      )
    })

    it('no "Your stop · Terminal 2" after the drop', () => {
      expect(alightPushesAfter(r, r.clears[0].t)).toEqual([])
    })
  })

  describe('CONTROL: the same fact with nothing kept (a swap from before this branch)', () => {
    let r: Run
    beforeAll(async () => {
      r = await replay(fromSwap(), inject(null))
    })

    it('nothing is undone, and the alight guard alone still holds "Your stop" back', () => {
      expect(r.clears.length).toBeGreaterThan(0)
      expect(
        r.autoReplans.filter((e) => /^false-board/.test(e.p?.reason))
      ).toEqual([])
      expect(alightPushesAfter(r, r.clears[0].t)).toEqual([])
    })
  })
})
