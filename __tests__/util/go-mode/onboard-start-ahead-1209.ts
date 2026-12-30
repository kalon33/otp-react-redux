/* globals beforeEach, describe, expect, it, jest */
import '../../test-utils/mock-window-url'

import {
  aboardLegEndsAtRider,
  ANCHOR_PAST_STOP_M,
  dropStopsUnderfoot,
  getDownstreamStops,
  onboardBoardIndex,
  riderAnchorIndex
} from '../../../lib/util/go-mode/alight-optimizer'
import {
  confirmAndReplay,
  hhmmss
} from '../../test-utils/onboard-confirm-replay'
import {
  convertPlanResponseItineraries,
  fetchOnboardCandidatePlan
} from '../../../lib/actions/apiV2'
import {
  decodeTripShape,
  haversineDistance
} from '../../../lib/util/go-mode/geometry'
import { sendPush } from '../../../lib/util/go-mode/native-notify'

/** Same stub as detour-riding-hold-1012.ts: these replays run the real tick. */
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

jest.mock('../../../lib/actions/apiV2', () => ({
  ...jest.requireActual('../../../lib/actions/apiV2'),
  fetchOnboardCandidatePlan: jest.fn()
}))
jest.mock('../../../lib/util/go-mode/native-notify', () => ({
  ...jest.requireActual('../../../lib/util/go-mode/native-notify'),
  cancelPush: jest.fn(() => Promise.resolve()),
  sendPush: jest.fn(() => Promise.resolve())
}))

const mockedFetch = fetchOnboardCandidatePlan as jest.Mock
const pushed = sendPush as jest.Mock

/**
 * 2026-12-09 12:13 (session `mxgfreod-33mc2s`) — backlog 77.1, "Starting on
 * the bus".
 *
 * The rider was on the eastbound 546, standing at 98th St W & Humboldt Ave S
 * (fix ≤ 5 m from the stop, the bus dwelling there until ~12:13:53), when they
 * tapped "I'm already on the bus". The feed's last frame for the bus was 52 s
 * old and still named 98th St W & James Circle — 228 m BEHIND them — as its
 * next stop, and the get-off list was measured from it. The rider took the
 * top row (James Circle) and confirmed 3 s later; the Confirm's re-check
 * (64.1) saw James Circle behind, re-asked from "the first stop ahead" — the
 * stop the rider was standing at, Humboldt, inside its 30 m allowance — and
 * picked Humboldt. buildOnboardItinerary then rolled the board stop back one
 * (James Circle) and built a 546 leg that ENDED where the rider stood: 100 %
 * on the first progress tick, "Board 539" at 12:14:16 at 14 m/s while still
 * on the 546, and the rider had to re-pick the bus twice.
 *
 * Slice: `slices/ride-1209-1213-onboard-slice.json`, cut from the ride's
 * fixture 18:13:30Z–18:14:50.999Z (gpsTrack, the onboard trip + list, the
 * candidate plans the ride recorded, the feeds' snapshots in the window).
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const fx: any = require('../../../lib/util/go-mode/replay/fixtures/slices/ride-1209-1213-onboard-slice.json')

/** GO_MODE_CONTROL_TAP onboard-preview-confirm 18:13:52.418Z. */
const CONFIRM_MS = 1796840032418
/** SET_ONBOARD_RESULT.resultAtMs — the list the rider confirmed from. */
const RESULT_MS = 1796840025122
/** The replay window the plan names: to 18:14:40Z. */
const WINDOW_MS = 1796840080000 - CONFIRM_MS
const TRIP_ID = '1:877971'
const VEHICLE_ID = '1:SL-60156'

const JAMES_CIRCLE = '1:1741'
const HUMBOLDT = '1:1743'
const FREMONT = '1:1745'
const GATE_D = '1:51824'

const trip = fx.onboard.trip.payload
const stopById = (id: string) =>
  trip.stopTimes.find((st: any) => st.stop.id === id).stop

/** Raw recorded plans → what fetchOnboardCandidatePlan resolves to. */
function servePlansFrom(records: any[]) {
  mockedFetch.mockImplementation((combo: any) => () => {
    const now = Date.now()
    const near = (r: any) =>
      Math.abs((r.request?.from?.lat ?? 0) - combo.from.lat) < 1e-5 &&
      Math.abs((r.request?.from?.lon ?? 0) - combo.from.lon) < 1e-5
    const mine = records.filter(near).sort((a, b) => a.tMs - b.tMs)
    const rec =
      [...mine].reverse().find((r: any) => r.tMs <= now) || mine[0] || null
    if (!rec) return Promise.resolve({ error: true, itineraries: [] })
    const itineraries = convertPlanResponseItineraries(
      JSON.parse(JSON.stringify(rec.response)),
      {
        combo,
        config: { transitOperators: [] },
        query: {},
        strictModes: false,
        validModeCombinations: undefined
      } as any
    )
    return Promise.resolve({
      error: false,
      itineraries,
      response: rec.response
    })
  })
}

const setup = () => {
  const result = fx.onboard.result.payload
  return {
    confirmAtMs: CONFIRM_MS,
    // SET_RIDING 18:13:39.374, from the rider's own bus pick.
    kept: {
      boardedAt: 1796840019374,
      headsign: 'Norm Village / Valley West / 98St Sta',
      legIndex: -1,
      offRouteSince: null,
      routeId: '1:546',
      routeShortName: null,
      tripId: TRIP_ID,
      vehicleId: VEHICLE_ID
    },
    // Row 0, James Circle — the rider's tap at 18:13:49.610.
    option: result.options[0],
    options: result.options,
    resultAtMs: RESULT_MS,
    trip,
    // SET_ONBOARD_VEHICLE 18:13:39.375: the 52 s-old frame's next stop.
    vehicle: {
      label: 'SL-60156',
      nextStopId: JAMES_CIRCLE,
      routeId: '1:546',
      tripId: TRIP_ID,
      vehicleId: VEHICLE_ID
    }
  }
}

const fixAt = (ms: number) =>
  [...fx.gpsTrack].filter((g: any) => g.tMs <= ms).pop()

beforeEach(() => {
  mockedFetch.mockReset()
  pushed.mockClear()
})

jest.setTimeout(300000)

describe('77.1 — the 2026-12-09 12:13 onboard start, measured', () => {
  it('the rider stood at Humboldt, 228 m past the feed’s next stop', () => {
    const fix = fixAt(CONFIRM_MS)
    const at = (id: string) => {
      const s = stopById(id)
      return haversineDistance([fix.lat, fix.lon], [s.lat, s.lon])
    }
    expect(at(HUMBOLDT)).toBeLessThan(10)
    expect(at(JAMES_CIRCLE)).toBeGreaterThan(220)
    expect(at(JAMES_CIRCLE)).toBeLessThan(235)
  })

  it('the get-off list starts AHEAD of the rider: no James Circle, no Humboldt', () => {
    // The list was asked at 18:13:39.487 from the 18:13:38.999 fix. On main
    // (`ad583a173`) the stops it was built from were James Circle, Humboldt,
    // Fremont/Dupont, Gate D — the first two behind / under the rider.
    const fix = fixAt(1796840019487)
    const userPos = { accuracy: fix.accuracy, lat: fix.lat, lon: fix.lon }
    const dest = { lat: 44.877779, lon: -93.224653 }
    const downstream = getDownstreamStops(
      trip,
      { nextStopId: JAMES_CIRCLE },
      userPos,
      dest,
      1796840019487
    )
    // The fix overrules the 52 s-old frame: the anchor is the stop the rider
    // is at (still "at" it, ≤ 30 m) — never the one 228 m behind.
    expect(downstream[0].stop.id).toBe(HUMBOLDT)
    // …and the optimizer offers nothing under the rider's feet.
    const offered = dropStopsUnderfoot(downstream, userPos).map(
      (d) => d.stop.id
    )
    expect(offered).not.toContain(JAMES_CIRCLE)
    expect(offered).not.toContain(HUMBOLDT)
    expect(offered[0]).toBe(FREMONT)
    // A coarse fix (> 50 m) cannot overrule the feed, nor rule a stop out.
    const coarse = { ...userPos, accuracy: 80 }
    const trusted = getDownstreamStops(
      trip,
      { nextStopId: JAMES_CIRCLE },
      coarse,
      dest,
      1796840019487
    )
    expect(trusted[0].stop.id).toBe(JAMES_CIRCLE)
    expect(dropStopsUnderfoot(trusted, coarse)).toBe(trusted)
  })

  it('after: the Confirm starts a 546 leg that ends ahead and is ridden to its end', async () => {
    servePlansFrom(fx.onboardCandidatePlans)
    const r = await confirmAndReplay(fx, setup(), {
      commit: 'confirm',
      record: ['UPDATE_PROGRESS'],
      windowMs: WINDOW_MS
    })
    const starts = r.starts
    const leg0 = starts[0]?.p?.itinerary?.legs?.[0] ?? r.itinerary?.legs?.[0]
    const progress = r.events.filter((e) => e.type === 'UPDATE_PROGRESS')
    const firstProgress = progress[0]?.p?.currentLegProgress
    const transitions = r.events.filter((e) => e.type === 'TRANSITION_LEG')
    const updated = r.events.filter(
      (e) => e.type === 'ADD_NOTIFICATION' && e.p?.type === 'TRIP_UPDATED'
    )
    const end = leg0?.to
    const reachedEndAt = end
      ? fx.gpsTrack.find(
          (g: any) =>
            g.tMs > CONFIRM_MS &&
            // Eastbound along 98th St: at or past the stop's longitude.
            g.lon >= end.lon - 0.0003
        )?.tMs ?? null
      : null
    // eslint-disable-next-line no-console
    console.log(
      [
        `starts=${starts.length} at ${starts.map((s) => hhmmss(s.t))}`,
        `leg0 ${leg0?.from?.name} -> ${end?.name}`,
        `first progress=${firstProgress} at ${hhmmss(progress[0]?.t)}`,
        `transitions=${transitions
          .map((t) => `${t.p?.legIndex}@${hhmmss(t.t)}`)
          .join(',')}`,
        `leg0 end reached ~${hhmmss(reachedEndAt)}`,
        `asked=${mockedFetch.mock.calls
          .map((c: any[]) => c[0]?.from?.name ?? `${c[0]?.from?.lon}`)
          .join(',')}`,
        `trip-updated=${updated.length} ${updated
          .map((u) => u.p?.message)
          .join(' | ')}`
      ].join('\n')
    )
    expect(starts).toHaveLength(1)
    expect(leg0.trip?.gtfsId ?? leg0.tripId).toBe(TRIP_ID)
    // Leg 0 ends at a stop ahead of the rider: Fremont/Dupont or Gate D.
    expect([FREMONT, GATE_D]).toContain(end.stopId ?? end.stop?.gtfsId)
    expect(firstProgress).toBeLessThan(100)
    // No leg change before the bus reaches leg 0's end.
    for (const t of transitions) {
      expect(reachedEndAt).not.toBeNull()
      expect(t.t).toBeGreaterThanOrEqual(reachedEndAt as number)
    }
    expect(updated.length).toBeLessThanOrEqual(1)
    // The re-ask asked only about stops ahead of the rider.
    const asked = mockedFetch.mock.calls.map((c: any[]) => {
      const st = trip.stopTimes.find(
        (x: any) =>
          Math.abs(x.stop.lat - c[0].from.lat) < 1e-5 &&
          Math.abs(x.stop.lon - c[0].from.lon) < 1e-5
      )
      return st?.stop?.id ?? null
    })
    expect(asked.length).toBeGreaterThan(0)
    expect(asked).not.toContain(JAMES_CIRCLE)
    expect(asked).not.toContain(HUMBOLDT)
    expect(pushed).not.toHaveBeenCalled()
    expect(r.clears).toEqual([])
    expect(ANCHOR_PAST_STOP_M).toBe(30)
  })
})

describe('77.1 — the rider-picked-bus re-plans: a stale next stop, a leg ending at the rider', () => {
  const idx = (id: string) =>
    trip.stopTimes.findIndex((st: any) => st.stop.id === id)
  const pos = (ms: number) => {
    const f = fixAt(ms)
    return { accuracy: f.accuracy, lat: f.lat, lon: f.lon }
  }
  /** choose-bus-pick 18:14:22.449 → AUTO_REPLAN 18:14:24.539. */
  const PICK_1 = 1796840064539

  it('18:14:24: the frame’s Humboldt is 330 m behind; the rider is at Fremont', () => {
    // The re-plan built "Humboldt → Fremont/Dupont" from the 18:14:23.999 fix,
    // 26 m past Fremont (34 m a second later): the 47 s-old frame still said
    // Humboldt. The fix overrules it — the rider is AT Fremont (≤ 30 m)…
    expect(onboardBoardIndex(trip, HUMBOLDT, pos(PICK_1))).toBe(idx(FREMONT))
    // …so a leg ending at Fremont ends where the rider is: refused.
    expect(
      aboardLegEndsAtRider(trip, HUMBOLDT, { stopId: FREMONT }, pos(PICK_1))
    ).toBe(true)
    expect(
      aboardLegEndsAtRider(trip, HUMBOLDT, { stopId: GATE_D }, pos(PICK_1))
    ).toBe(false)
  })

  it('at the Confirm: Humboldt is underfoot, Fremont is ahead', () => {
    const here = pos(CONFIRM_MS)
    expect(
      aboardLegEndsAtRider(trip, JAMES_CIRCLE, { stopId: HUMBOLDT }, here)
    ).toBe(true)
    expect(
      aboardLegEndsAtRider(trip, JAMES_CIRCLE, { stopId: JAMES_CIRCLE }, here)
    ).toBe(true)
    expect(
      aboardLegEndsAtRider(trip, JAMES_CIRCLE, { stopId: FREMONT }, here)
    ).toBe(false)
  })

  it('no evidence, no change: no fix, a coarse fix, a stop off the trip', () => {
    expect(
      aboardLegEndsAtRider(trip, JAMES_CIRCLE, { stopId: HUMBOLDT }, null)
    ).toBe(false)
    expect(
      aboardLegEndsAtRider(
        trip,
        JAMES_CIRCLE,
        { stopId: HUMBOLDT },
        { ...pos(CONFIRM_MS), accuracy: 120 }
      )
    ).toBe(false)
    expect(
      aboardLegEndsAtRider(
        trip,
        JAMES_CIRCLE,
        { stopId: '1:nope' },
        pos(CONFIRM_MS)
      )
    ).toBe(false)
    expect(onboardBoardIndex(trip, JAMES_CIRCLE, null)).toBe(idx(JAMES_CIRCLE))
  })

  it('a rider SHORT of the feed’s next stop is never moved (the bus is approaching it)', () => {
    const shape = decodeTripShape(trip)
    // At Humboldt, the feed naming Fremont (ahead): stays Fremont.
    expect(
      riderAnchorIndex(trip.stopTimes, idx(FREMONT), pos(CONFIRM_MS), shape)
    ).toBe(idx(FREMONT))
    // At Humboldt, the feed naming Humboldt (the bus at its stop): stays.
    expect(
      riderAnchorIndex(trip.stopTimes, idx(HUMBOLDT), pos(CONFIRM_MS), shape)
    ).toBe(idx(HUMBOLDT))
    // 25 m past Humboldt along 98th St (inside ANCHOR_PAST_STOP_M): stays.
    const h = stopById(HUMBOLDT)
    const near = { accuracy: 5, lat: h.lat, lon: h.lon + 25 / 78_900 }
    expect(riderAnchorIndex(trip.stopTimes, idx(HUMBOLDT), near, shape)).toBe(
      idx(HUMBOLDT)
    )
    // 60 m past it: Fremont.
    const past = { accuracy: 5, lat: h.lat, lon: h.lon + 60 / 78_900 }
    expect(riderAnchorIndex(trip.stopTimes, idx(HUMBOLDT), past, shape)).toBe(
      idx(FREMONT)
    )
    // …unless the fix's own error is wider than that (accuracy 45 m < 60 m
    // still moves it; a 70 m-past fix at 45 m accuracy moves it too).
    expect(
      riderAnchorIndex(
        trip.stopTimes,
        idx(HUMBOLDT),
        { ...past, accuracy: 45 },
        shape
      )
    ).toBe(idx(FREMONT))
    expect(
      riderAnchorIndex(
        trip.stopTimes,
        idx(HUMBOLDT),
        { accuracy: 45, lat: h.lat, lon: h.lon + 40 / 78_900 },
        shape
      )
    ).toBe(idx(HUMBOLDT))
    // No shape: the feed stands.
    expect(
      riderAnchorIndex(trip.stopTimes, idx(JAMES_CIRCLE), pos(CONFIRM_MS), null)
    ).toBe(idx(JAMES_CIRCLE))
  })
})
