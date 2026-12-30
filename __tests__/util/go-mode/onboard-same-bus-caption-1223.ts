import FakeTimers from '@sinonjs/fake-timers'

import {
  buildOnboardItinerary,
  decorateAlightOptions
} from '../../../lib/actions/go-mode'
import { normalizeGoModeItinerary } from '../../../lib/util/go-mode/leg-merge'

jest.mock('../../../lib/actions/apiV2', () => ({
  ...jest.requireActual('../../../lib/actions/apiV2'),
  fetchOnboardCandidatePlan: jest.fn(),
  findStopTimesForStop: jest.fn(() => () => Promise.resolve({})),
  findTrip: jest.fn(() => () => Promise.resolve({})),
  getVehiclePositionsForRoute: jest.fn(() => () => Promise.resolve({}))
}))

/**
 * Backlog 43.3 — the nightly `verify-onboard-options` failures of 2026-12-17
 * and 2026-12-23. The rider is on Orange trip 1:865605, next stop I-35W & Lake
 * St. The onward plan from Lake St is "stay on this bus to 66th St, then bike",
 * and its listed Lake St departure was already 2.9 s / 35.3 s in the past when
 * the row was built. The synthesized leg starts at now, so the two halves of
 * one ride looked out of order and stayed two legs: the row said "Off at Lake
 * St", while beginGoMode (after the time repair) joined them and guided to
 * 66th St.
 *
 * Epochs are the nightlies' own logged values; the schedule spacing and the
 * geometry-free stops are synthetic (the logs do not carry them).
 */
const TRIP_ID = '1:865605'
const GATEWAY = '1:56800'
const LAKE = '1:17781'
const S46 = '1:53543'
const S66 = '1:52719'

const NIGHTS = [
  {
    at46: 1797506237000,
    at66: 1797506477000,
    door: 1797507109000,
    name: '2026-12-17 (2.9 s past)',
    now: 1797506072905,
    onwardStart: 1797506070000
  },
  {
    at46: 1798024615000,
    at66: 1798024855000,
    door: 1798025487000,
    name: '2026-12-23 (35.3 s past)',
    now: 1798024479279,
    onwardStart: 1798024444000
  }
]
const NIGHT = NIGHTS[1]

const NAMES: Record<string, string> = {
  [GATEWAY]: 'Gateway Ramp Layover',
  [LAKE]: 'I-35W & Lake St Station',
  [S46]: 'I-35W & 46th St Station',
  [S66]: 'I-35W & 66th St Station'
}
const LATS: Record<string, number> = {
  [GATEWAY]: 44.976,
  [LAKE]: 44.948,
  [S46]: 44.919,
  [S66]: 44.883
}

/** `approachS`: scheduled seconds from the previous stop to Lake St. */
const makeTrip = (approachS = 120) => {
  const st = (id: string, dep: number) => ({
    scheduledArrival: dep,
    scheduledDeparture: dep,
    serviceDay: 0,
    stop: { code: id, id, lat: LATS[id], lon: -93.275, name: NAMES[id] }
  })
  return {
    id: TRIP_ID,
    route: { id: '1:904', longName: 'METRO Orange Line', mode: 'BUS' },
    stopTimes: [
      st(GATEWAY, 1000),
      st(LAKE, 1000 + approachS),
      st(S46, 1200 + approachS),
      st(S66, 1440 + approachS)
    ],
    tripHeadsign: 'ORANGE Burnsville'
  }
}
const vehicle = { nextStopId: LAKE, routeId: '1:904', vehicleId: '1:8225' }

const place = (id: string) => ({
  lat: LATS[id],
  lon: -93.275,
  name: NAMES[id],
  stop: { gtfsId: id, id },
  stopId: id
})
const door = { lat: 44.86805, lon: -93.298427, name: 'Destination' }

const bike = (startTime: number, endTime: number) => ({
  duration: (endTime - startTime) / 1000,
  endTime,
  from: place(S66),
  mode: 'BICYCLE',
  startTime,
  to: door,
  transitLeg: false
})

/** The Lake St row: stay on the bus to 66th St, then bike. */
const lakeOption = (
  night: typeof NIGHT,
  over: { end?: number; start?: number; tripId?: string } = {}
) => {
  const start = over.start ?? night.onwardStart
  const end = over.end ?? night.at66
  const tripId = over.tripId ?? TRIP_ID
  const bikeEnd = end + (night.door - night.at66)
  return {
    arrivalIsFloor: true,
    busArrivalEpoch: night.now,
    itinerary: {
      duration: (bikeEnd - start) / 1000,
      endTime: bikeEnd,
      legs: [
        {
          duration: (end - start) / 1000,
          endTime: end,
          from: place(LAKE),
          intermediatePlaces: [
            {
              arrivalTime: night.at46,
              departureTime: night.at46,
              ...place(S46)
            }
          ],
          mode: 'BUS',
          realTime: true,
          routeId: '1:904',
          startTime: start,
          to: place(S66),
          transitLeg: true,
          trip: { gtfsId: tripId },
          tripId
        },
        bike(end, bikeEnd)
      ],
      startTime: start,
      transfers: 0
    } as any,
    realtime: false,
    stopId: LAKE,
    stopName: NAMES[LAKE]
  }
}

/** The 66th St row: get off there and bike. */
const s66Option = (night: typeof NIGHT) => ({
  arrivalIsFloor: false,
  busArrivalEpoch: night.at66,
  itinerary: {
    duration: (night.door - night.at66) / 1000,
    endTime: night.door,
    legs: [bike(night.at66, night.door)],
    startTime: night.at66,
    transfers: 0
  } as any,
  realtime: true,
  stopId: S66,
  stopName: NAMES[S66]
})

const build = (option: any, trip: any = makeTrip()): any =>
  buildOnboardItinerary(trip, vehicle, option, null)
const alights = (it: any) =>
  it.legs.filter((l: any) => l.transitLeg).map((l: any) => l.to.stop.gtfsId)
/** Every time on a leg, in the order the rider meets them. */
const timesOf = (leg: any): number[] => [
  leg.startTime,
  ...leg.intermediatePlaces.flatMap((p: any) => [
    p.arrivalTime,
    p.departureTime
  ]),
  leg.endTime
]
const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b)

describe('43.3 — the row names the stop the started trip goes to', () => {
  let clock: any
  beforeEach(() => {
    clock = FakeTimers.install({ now: NIGHT.now, toFake: ['Date'] })
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => {
    clock.uninstall()
    jest.restoreAllMocks()
  })

  it.each(NIGHTS.map((night) => [night.name, night] as const))(
    '%s: captions 66th St, one bus ride',
    (_name, night) => {
      clock.setSystemTime(night.now)
      const [row] = decorateAlightOptions(
        [lakeOption(night)],
        makeTrip(),
        vehicle,
        null
      )
      expect(row.alightStopId).toBe(S66)
      expect(row.alightStopName).toBe(NAMES[S66])
      // The planning anchor is what the Confirm rebuilds from: untouched.
      expect(row.stopId).toBe(LAKE)

      const shown = row.displayItinerary
      expect(alights(shown)).toEqual([S66])
      // What beginGoMode starts is what the row showed.
      expect(alights(normalizeGoModeItinerary(shown))).toEqual([S66])

      const [bus, ride] = shown.legs
      expect(bus.startTime).toBe(night.now)
      expect(bus.endTime).toBe(night.at66)
      expect(ride.startTime).toBe(night.at66)
      expect(shown.endTime).toBe(night.door)
      expect(bus.intermediatePlaces.map((p: any) => p.stop.gtfsId)).toEqual([
        LAKE,
        S46
      ])
      expect(timesOf(bus)).toEqual(sorted(timesOf(bus)))
      expect(bus.intermediatePlaces[1].arrivalTime).toBe(night.at46)
    }
  )

  it('a schedule-only Lake St time past the real 66th St arrival never moves it', () => {
    // 600 s of scheduled approach from now is 224 s after the bus is due at
    // 66th St: a floor, so the onward leg's own times win.
    const it_ = build(lakeOption(NIGHT), makeTrip(600))
    expect(alights(it_)).toEqual([S66])
    expect(it_.legs[0].endTime).toBe(NIGHT.at66)
    expect(it_.endTime).toBe(NIGHT.door)
    expect(it_.duration).toBe((NIGHT.door - NIGHT.now) / 1000)
    expect(timesOf(it_.legs[0])).toEqual(sorted(timesOf(it_.legs[0])))
  })

  it('an onward stop time already behind now is not shown before it', () => {
    const option = lakeOption(NIGHT)
    const stale = NIGHT.now - 5000
    Object.assign(option.itinerary.legs[0].intermediatePlaces[0], {
      arrivalTime: stale,
      departureTime: stale
    })
    const it_ = build(option)
    expect(timesOf(it_.legs[0])).toEqual(sorted(timesOf(it_.legs[0])))
    expect(it_.legs[0].endTime).toBe(NIGHT.at66)
    // The plan it was given is not written to.
    expect(option.itinerary.legs[0].startTime).toBe(NIGHT.onwardStart)
    expect(option.itinerary.legs[0].intermediatePlaces[0].arrivalTime).toBe(
      stale
    )
  })

  it('drops the 66th St row it now duplicates and keeps the first row real', () => {
    // Next stop one earlier, so both rows board at the same stop: one ride.
    const bus = { ...vehicle, nextStopId: GATEWAY }
    const ranked = [lakeOption(NIGHT), s66Option(NIGHT)]
    const rows = decorateAlightOptions(ranked, makeTrip(), bus, null)
    expect(rows).toHaveLength(1)
    expect(rows[0].stopId).toBe(LAKE)
    expect(rows[0].alightStopId).toBe(S66)
    expect(alights(rows[0].displayItinerary)).toEqual([S66])
  })

  // ---- guards: green before the fix too ----

  it('an onward start 9 s ahead (nightlies 12-29, 12-30) is built as before', () => {
    const start = NIGHT.now + 9000
    const it_ = build(lakeOption(NIGHT, { start }))
    expect(alights(it_)).toEqual([S66])
    const lake = it_.legs[0].intermediatePlaces[0]
    expect(lake.arrivalTime).toBe(NIGHT.now + 120000)
    expect(lake.departureTime).toBe(start)
    expect(it_.legs[0].endTime).toBe(NIGHT.at66)
  })

  it('a different trip from Lake St is still a transfer there', () => {
    const [row] = decorateAlightOptions(
      [lakeOption(NIGHT, { tripId: '1:865606' })],
      makeTrip(),
      vehicle,
      null
    )
    expect(row.alightStopId).toBeUndefined()
    expect(alights(row.displayItinerary)).toEqual([LAKE, S66])
  })

  it('a same-trip leg that has already ended is not joined', () => {
    const it_ = build(lakeOption(NIGHT, { end: NIGHT.now - 1000 }))
    expect(alights(it_)).toEqual([LAKE, S66])
  })

  it('a same-trip leg from another stop is not joined', () => {
    const option = lakeOption(NIGHT)
    option.itinerary.legs[0].from = place(S46)
    expect(alights(build(option))).toEqual([LAKE, S66])
  })
})
