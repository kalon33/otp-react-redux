/* eslint-disable @typescript-eslint/no-explicit-any */
import '../../test-utils/mock-window-matchMedia'
import '../../test-utils/mock-window-url'
import { readFileSync } from 'fs'
import path from 'path'

import { act } from 'react-dom/test-utils'
import { ClassicLegIcon, ClassicModeIcon } from '@opentripplanner/icons'
import { IntlProvider } from 'react-intl'
import { MemoryRouter } from 'react-router'
import React from 'react'
import yaml from 'js-yaml'

import {
  catchableCard,
  catchableFromMinute,
  everyTripHasLeft
} from '../../../lib/util/arrive-by-catchable'
import { ComponentContext } from '../../../lib/util/contexts'
import { DepartArriveDefaultSortDirectionMap } from '../../../lib/components/form/date-time-modal'
import { earliestArrivalLeavingNow } from '../../../lib/actions/arrive-by'
import {
  getMockInitialState,
  mockWithProvider
} from '../../test-utils/mock-data/store'
import { sortItineraries } from '../../../lib/util/state'
import createOtpReducer from '../../../lib/reducers/create-otp-reducer'
import MetroItinerary from '../../../lib/components/narrative/metro/metro-itinerary'
import NarrativeItineraries, {
  doMergeItineraries,
  getListedItineraries
} from '../../../lib/components/narrative/narrative-itineraries'

/**
 * Backlog 79.1 + 75.40, cycle 40 (rider's answers Q2 = A hide trips that left,
 * closest to your time on top; Q3 = A empty state with the leave-now arrival
 * and one tap; Q5 = B a card leads with the next one leaving).
 *
 * The shape is the Linode probe in 79.1 (production OTP, Tuesday 2026-12-22,
 * arrive by 12:30, searchWindow 7200): four itineraries — 546 + 539 at
 * 10:24 -> 11:10, 10:54 -> 11:40 and 11:24 -> 12:10 (row X), and
 * 546 + Orange + 686 at 11:01 -> 11:39 (row Y). The rider asked at 11:37 on
 * 2026-12-15 and every card shown had already left.
 */

const CHICAGO = 'America/Chicago'
const MIN = 60000
// America/Chicago is CST (UTC-6) in December.
const at = (h: number, m: number, day = 22) => Date.UTC(2026, 11, day, h + 6, m)

const ORIGIN = { lat: 44.81676, lon: -93.3102, name: 'Home' }
const DEST = { lat: 44.853766, lon: -93.238627, name: 'Work' }
const stop = (id: string, lat: number, lon: number) => ({
  lat,
  lon,
  name: id,
  stopId: id
})
const S546_ON = stop('1:546-on', 44.818, -93.309)
const S546_OFF = stop('1:546-off', 44.83, -93.29)
const S539_OFF = stop('1:539-off', 44.852, -93.24)
const SORANGE_OFF = stop('1:orange-off', 44.855, -93.27)
const S686_OFF = stop('1:686-off', 44.853, -93.241)

const walk = (from: any, to: any, start: number, end: number) => ({
  distance: 200,
  duration: (end - start) / 1000,
  endTime: end,
  from,
  legGeometry: { length: 0, points: '' },
  mode: 'WALK',
  startTime: start,
  steps: [],
  to,
  transitLeg: false
})
const ride = (
  route: string,
  shortName: string,
  mode: string,
  from: any,
  to: any,
  start: number,
  end: number
) => ({
  agencyId: '1',
  distance: 5000,
  duration: (end - start) / 1000,
  endTime: end,
  from,
  intermediateStops: [],
  legGeometry: { length: 0, points: '' },
  mode,
  route: shortName,
  routeId: route,
  routeShortName: shortName,
  startTime: start,
  to,
  transitLeg: true
})
const itin = (legs: any[]) => ({
  duration: (legs[legs.length - 1].endTime - legs[0].startTime) / 1000,
  endTime: legs[legs.length - 1].endTime,
  legs,
  startTime: legs[0].startTime,
  transfers: legs.filter((l) => l.transitLeg).length - 1,
  walkTime: 300
})

/** Row X: 546 then 539, leaving at `h:m`, 46 min door to door. */
const x = (h: number, m: number, day = 22) => {
  const s = at(h, m, day)
  return itin([
    walk(ORIGIN, S546_ON, s, s + 4 * MIN),
    ride('1:546', '546', 'BUS', S546_ON, S546_OFF, s + 4 * MIN, s + 14 * MIN),
    ride('1:539', '539', 'BUS', S546_OFF, S539_OFF, s + 18 * MIN, s + 42 * MIN),
    walk(S539_OFF, DEST, s + 42 * MIN, s + 46 * MIN)
  ])
}
/** Row Y: 546, Orange, 686, leaving at `h:m`, 38 min door to door. */
const y = (h: number, m: number, day = 22) => {
  const s = at(h, m, day)
  return itin([
    walk(ORIGIN, S546_ON, s, s + 4 * MIN),
    ride('1:546', '546', 'BUS', S546_ON, S546_OFF, s + 4 * MIN, s + 12 * MIN),
    ride(
      '1:902',
      'Orange',
      'BUS',
      S546_OFF,
      SORANGE_OFF,
      s + 14 * MIN,
      s + 24 * MIN
    ),
    ride(
      '1:686',
      '686',
      'BUS',
      SORANGE_OFF,
      S686_OFF,
      s + 26 * MIN,
      s + 34 * MIN
    ),
    walk(S686_OFF, DEST, s + 34 * MIN, s + 38 * MIN)
  ])
}
/** A one-route row of `minutes` door to door (the P / Q sort-key case). */
const oneBus = (route: string, h: number, m: number, minutes: number) => {
  const s = at(h, m)
  return itin([
    walk(ORIGIN, S546_ON, s, s + 3 * MIN),
    ride(
      route,
      route.split(':')[1],
      'BUS',
      S546_ON,
      S539_OFF,
      s + 3 * MIN,
      s + (minutes - 3) * MIN
    ),
    walk(S539_OFF, DEST, s + (minutes - 3) * MIN, s + minutes * MIN)
  ])
}

/** Positions, as collectItinerariesWithoutDuplicates gives them. */
const indexed = (list: any[]) => list.map((it, index) => ({ ...it, index }))
/** The probe's answer in the order OTP returned it. */
const probe = () => indexed([x(10, 24), y(11, 1), x(10, 54), x(11, 24)])

const ARRIVE_SORT = { direction: 'DESC', type: 'ARRIVALTIME' }

function listed(
  itineraries: any[],
  {
    arriveBy = true,
    date = '2026-12-22',
    nowMs,
    sort = ARRIVE_SORT
  }: { arriveBy?: boolean; date?: string; nowMs: number; sort?: any }
) {
  // A fresh array: doMergeItineraries is keyed on it.
  const merged = doMergeItineraries(indexed(itineraries), undefined, true)
  const query = { date, departArrive: arriveBy ? 'ARRIVE' : 'DEPART' }
  const nowMinute = catchableFromMinute(query, CHICAGO, nowMs)
  const rows = getListedItineraries(
    merged,
    true,
    {},
    sort,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    arriveBy,
    nowMinute
  ) as any[]
  return { merged, nowMinute, rows }
}

const starts = (row: any) =>
  (row.allStartTimes || [{ itinerary: row }]).map(
    (time: any) => time.itinerary.startTime
  )
const arrivals = (row: any) =>
  (row.allStartTimes || [{ itinerary: row }]).map(
    (time: any) => time.itinerary.endTime
  )
const routesOf = (row: any) =>
  row.legs
    .filter((leg: any) => leg.transitLeg)
    .map((leg: any) => leg.routeShortName)
    .join('+')
/** What a row shows: its own trip, its times and its variants. */
const summary = (row: any) => ({
  endTime: row.endTime,
  index: row.index,
  legs: row.legs,
  starts: starts(row),
  startTime: row.startTime,
  variants: (row.sameShapeVariants || []).map((v: any) => v.index)
})
/** Every departure a row can show or switch to: times and variants. */
const everyStart = (row: any) => [
  row.startTime,
  ...starts(row),
  ...(row.sameShapeVariants || []).map((v: any) => v.startTime)
]

describe('79.1 > arrive-by for today hides trips that already left', () => {
  it('Arrive sorts latest arrival first by default', () => {
    expect(DepartArriveDefaultSortDirectionMap.ARRIVE).toBe('DESC')
    // Leave-now and depart-at are unchanged.
    expect(DepartArriveDefaultSortDirectionMap.DEPART).toBe('DESC')
    expect(DepartArriveDefaultSortDirectionMap.NOW).toBe('DESC')
  })

  it('asked at 11:37 (the rider, 12-15): every trip has left — nothing listed, the empty state', () => {
    const { merged, nowMinute, rows } = listed(probe(), {
      nowMs: at(11, 37) + 12000
    })
    expect(nowMinute).toBe(at(11, 37))
    expect(rows).toEqual([])
    expect(
      everyTripHasLeft(merged.mergedItineraries, nowMinute as number)
    ).toBe(true)
  })

  it('asked at 10:50: X (leaves 10:54, arrives 11:40 / 12:10) then Y; 10:24 nowhere', () => {
    const { merged, nowMinute, rows } = listed(probe(), { nowMs: at(10, 50) })
    expect(rows.map(routesOf)).toEqual(['546+539', '546+Orange+686'])
    const [rowX, rowY] = rows
    // Q5 = B: the card leads with the next one leaving.
    expect(rowX.startTime).toBe(at(10, 54))
    expect(starts(rowX)).toEqual([at(10, 54), at(11, 24)])
    expect(arrivals(rowX)).toEqual([at(11, 40), at(12, 10)])
    expect(rowY.startTime).toBe(at(11, 1))
    expect(rowY.endTime).toBe(at(11, 39))
    rows.forEach((row) =>
      expect(everyStart(row).every((t) => t >= at(10, 50))).toBe(true)
    )
    // The expanded card of either X departure lists no 10:24 either.
    const cards = merged.allItineraries.filter(
      (it: any) => routesOf(it) === '546+539' && it.startTime >= at(10, 50)
    )
    expect(cards).toHaveLength(2)
    cards.forEach((card: any) => {
      const shown = catchableCard(card, nowMinute)
      expect(everyStart(shown)).not.toContain(at(10, 24))
      expect(starts(shown)).toEqual([at(10, 54), at(11, 24)])
    })
    // The index a row carries is still its itinerary's own (23.5).
    expect(merged.allItineraries[rowX.index].startTime).toBe(at(10, 54))
  })

  it('never edits the shared merge (66.4)', () => {
    const itineraries = probe()
    const merged = doMergeItineraries(itineraries, undefined, true)
    const before = JSON.stringify(
      merged.mergedItineraries.map((row: any) => ({
        index: row.index,
        legs: row.legs.length,
        starts: starts(row),
        variants: (row.sameShapeVariants || []).length
      }))
    )
    const order = [...merged.mergedItineraries]
    getListedItineraries(
      merged,
      true,
      {},
      ARRIVE_SORT,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
      at(10, 50)
    )
    expect(
      JSON.stringify(
        merged.mergedItineraries.map((row: any) => ({
          index: row.index,
          legs: row.legs.length,
          starts: starts(row),
          variants: (row.sameShapeVariants || []).length
        }))
      )
    ).toBe(before)
    merged.mergedItineraries.forEach((row: any, i: number) =>
      expect(row).toBe(order[i])
    )
  })

  it('asked at 10:20: nothing has left — today’s headlines, X then Y', () => {
    const { rows } = listed(probe(), { nowMs: at(10, 20) })
    expect(rows.map(routesOf)).toEqual(['546+539', '546+Orange+686'])
    expect(rows[0].startTime).toBe(at(10, 24))
    expect(starts(rows[0])).toEqual([at(10, 24), at(10, 54), at(11, 24)])
    expect(rows[1].startTime).toBe(at(11, 1))
  })

  it('sorts by the row’s LATEST catchable arrival, not its headline (P before Q)', () => {
    // P = 10:55 -> 11:45 and 11:55 -> 12:25; Q = 11:20 -> 12:15; asked 10:50.
    // By headline P (11:45) would sit under Q (12:15); P still gets there at
    // 12:25, closest to 12:30.
    const p1 = oneBus('1:5', 10, 55, 50)
    const p2 = oneBus('1:5', 11, 55, 30)
    const q = oneBus('1:7', 11, 20, 55)
    const { rows } = listed([q, p1, p2], { nowMs: at(10, 50) })
    expect(rows.map(routesOf)).toEqual(['5', '7'])
    expect(rows[0].startTime).toBe(at(10, 55))
    expect(arrivals(rows[0])).toEqual([at(11, 45), at(12, 25)])
    // Ties on the latest arrival go to the row leaving sooner.
    const r = oneBus('1:9', 11, 0, 75) // arrives 12:15, leaves before Q
    const tie = listed([q, r], { nowMs: at(10, 50) }).rows
    expect(tie.map(routesOf)).toEqual(['9', '7'])
  })

  it('another day’s arrive-by: nothing hidden, latest arrival first', () => {
    // Asked on Tuesday 11:37 for Wednesday's 12:30.
    const wed = [x(10, 24, 23), y(11, 1, 23), x(10, 54, 23), x(11, 24, 23)]
    const { nowMinute, rows } = listed(wed, {
      date: '2026-12-23',
      nowMs: at(11, 37)
    })
    expect(nowMinute).toBeNull()
    expect(rows.map(routesOf)).toEqual(['546+539', '546+Orange+686'])
    // Q5 = B on another day: the earliest departure is the next one leaving.
    expect(starts(rows[0])).toEqual([
      at(10, 24, 23),
      at(10, 54, 23),
      at(11, 24, 23)
    ])
  })

  it('leave-now and depart-at lists are exactly what they were', () => {
    const sorts = [
      { direction: 'DESC', type: 'DURATION' },
      { direction: 'DESC', type: 'DEPARTURETIME' },
      { direction: 'ASC', type: 'ARRIVALTIME' }
    ]
    sorts.forEach((sort) => {
      // The pre-79.1 path, by hand: the merge's own array sorted in place.
      const reference = doMergeItineraries(probe(), undefined, true)
      const expected = reference.mergedItineraries.sort((a: any, b: any) =>
        sortItineraries(sort.type, sort.direction, a, b, {})
      )
      const { merged, nowMinute, rows } = listed(probe(), {
        arriveBy: false,
        nowMs: at(11, 37),
        sort
      })
      expect(nowMinute).toBeNull()
      expect(rows.map(summary)).toEqual(expected.map(summary))
      // Still the merge's own rows, sorted in place as before.
      rows.forEach((row, i) => expect(row).toBe(merged.mergedItineraries[i]))
    })
  })

  it('the catchable minute is set only for an arrive-by search dated today', () => {
    const now = at(23, 59) + 30000
    expect(
      catchableFromMinute(
        { date: '2026-12-22', departArrive: 'ARRIVE' },
        CHICAGO,
        now
      )
    ).toBe(at(23, 59))
    // 23:59 in Chicago is already the 23rd in UTC: the home zone decides.
    expect(
      catchableFromMinute(
        { date: '2026-12-23', departArrive: 'ARRIVE' },
        CHICAGO,
        now
      )
    ).toBeNull()
    expect(
      catchableFromMinute(
        { date: '2026-12-22', departArrive: 'DEPART' },
        CHICAGO,
        now
      )
    ).toBeNull()
    expect(
      catchableFromMinute(
        { date: '2026-12-22', departArrive: 'NOW' },
        CHICAGO,
        now
      )
    ).toBeNull()
  })

  it('the leave-now estimate is the earliest arrival among trips not yet gone', () => {
    const now = at(11, 37) + 20000
    expect(
      earliestArrivalLeavingNow(
        [
          { endTime: at(12, 50), startTime: at(11, 40) },
          { endTime: at(12, 41), startTime: at(11, 37) },
          // Left a minute ago: not an option.
          { endTime: at(12, 30), startTime: at(11, 36) }
        ],
        now
      )
    ).toBe(at(12, 41))
    expect(earliestArrivalLeavingNow([], now)).toBeNull()
  })

  it('a row whose own stop has only gone times is led by a catchable run from its other stop', () => {
    // The same 546 + 539 boarded one stop up the line ("Other stops", 21.5,
    // 28.4): a variant of row X, never one of its time links.
    const upTheLine = stop('1:546-up', 44.816, -93.312)
    const s = at(10, 58)
    const other = itin([
      walk(ORIGIN, upTheLine, s, s + 6 * MIN),
      ride(
        '1:546',
        '546',
        'BUS',
        upTheLine,
        S546_OFF,
        s + 6 * MIN,
        s + 16 * MIN
      ),
      ride(
        '1:539',
        '539',
        'BUS',
        S546_OFF,
        S539_OFF,
        s + 20 * MIN,
        s + 44 * MIN
      ),
      walk(S539_OFF, DEST, s + 44 * MIN, s + 48 * MIN)
    ])
    const { rows } = listed([x(10, 24), other], { nowMs: at(10, 50) })
    expect(rows).toHaveLength(1)
    expect(rows[0].startTime).toBe(at(10, 58))
    expect(rows[0].legs[1].from.stopId).toBe('1:546-up')
    expect(starts(rows[0])).toEqual([at(10, 58)])
    expect(rows[0].sameShapeVariants.map((v: any) => v.startTime)).toEqual([
      at(10, 58)
    ])
  })
})

/* ------------------------------------------------------------------ */
/* Mounted the way the app mounts the list                              */
/* ------------------------------------------------------------------ */

jest.mock('../../../lib/actions/arrive-by', () => {
  const actual = jest.requireActual('../../../lib/actions/arrive-by')
  return {
    ...actual,
    // 13:05 when leaving now; no plan goes out from a test.
    fetchLeaveNowArrival: () => () =>
      Promise.resolve(Date.UTC(2026, 11, 22, 19, 5))
  }
})
jest.mock('../../../lib/actions/api', () => {
  const actual = jest.requireActual('../../../lib/actions/api')
  return {
    ...actual,
    routingQuery: () => ({ type: 'TEST_ROUTING_QUERY' })
  }
})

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

const SEARCH_ID = 'arrive-by-79-1'
const reducer = createOtpReducer({})

function settledArriveBy() {
  const base = getMockInitialState().otp
  base.config.homeTimezone = CHICAGO
  base.config.itinerary = {
    ...base.config.itinerary,
    mergeByRouteSignature: true,
    mergeItineraries: true,
    syncSortWithDepartArrive: true
  }
  base.currentQuery.from = ORIGIN
  base.currentQuery.to = DEST
  base.currentQuery.date = '2026-12-22'
  base.currentQuery.time = '12:30'
  base.currentQuery.departArrive = 'ARRIVE'
  base.filter.sort = { ...ARRIVE_SORT }
  const requested = reducer(base, {
    payload: { activeItinerary: null, pending: 1, searchId: SEARCH_ID },
    type: 'ROUTING_REQUEST'
  })
  return reducer(requested, {
    payload: {
      index: 0,
      response: { plan: { itineraries: probe() }, requestId: SEARCH_ID },
      searchId: SEARCH_ID
    },
    type: 'ROUTING_RESPONSE'
  })
}

function mountList(otp: any, withRouter = false, timeZone?: string) {
  const state = getMockInitialState()
  const Items = () => (
    <ComponentContext.Provider
      value={
        {
          ItineraryBody: MetroItinerary,
          LegIcon: ClassicLegIcon,
          ModeIcon: ClassicModeIcon
        } as any
      }
    >
      <NarrativeItineraries />
    </ComponentContext.Provider>
  )
  // The expanded card's trip tools link through the router.
  const Routed = () => (
    <MemoryRouter>
      <Items />
    </MemoryRouter>
  )
  const List = withRouter ? Routed : Items
  if (timeZone) {
    // The review pages show times as the rider reads them (Minneapolis); the
    // jest runtime zone is Los Angeles.
    const Zoned = () => (
      <IntlProvider
        defaultLocale="en-US"
        locale="en-US"
        messages={messages}
        timeZone={timeZone}
      >
        <List />
      </IntlProvider>
    )
    return mockWithProvider(Zoned, {}, { ...state, otp }, messages)
  }
  return mockWithProvider(List, {}, { ...state, otp }, messages)
}

/** A time as the rider's screen formats it (react-intl, the runtime zone). */
const shown = (ms: number) =>
  new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit'
  }).format(ms)

describe('79.1 > the mounted results list', () => {
  let realNow: () => number
  beforeEach(() => {
    realNow = Date.now
  })
  afterEach(() => {
    Date.now = realNow
  })

  it('at 10:50 lists X then Y and shows no 10:24 anywhere', () => {
    Date.now = () => at(10, 50)
    const { wrapper } = mountList(settledArriveBy())
    const rows = wrapper.find('li.result')
    expect(rows).toHaveLength(2)
    const text = wrapper.text()
    expect(text).not.toContain(shown(at(10, 24)))
    expect(text).not.toContain(shown(at(11, 10)))
    expect(rows.at(0).text()).toContain(`leaves ${shown(at(10, 54))}`)
    expect(rows.at(1).text()).toContain(`leaves ${shown(at(11, 1))}`)
    expect(wrapper.find('.arrive-by-empty').hostNodes()).toHaveLength(0)
  })

  it('at 11:37 shows the empty state: message, leave-now arrival, one tap', async () => {
    Date.now = () => at(11, 37)
    const { store, wrapper } = mountList(settledArriveBy())
    expect(wrapper.find('li.result')).toHaveLength(0)
    const card = () => wrapper.find('.arrive-by-empty').hostNodes()
    expect(card()).toHaveLength(1)
    // No "0 itineraries found" over it.
    expect(wrapper.find('NarrativeItinerariesHeader')).toHaveLength(0)
    expect(card().text()).toContain(
      `Every trip that gets you there by ${shown(at(12, 30))} has already left`
    )
    await act(async () => {
      await Promise.resolve()
    })
    wrapper.update()
    expect(card().text()).toContain(
      `Leave now and the earliest you can get there is ${shown(at(13, 5))}.`
    )
    const button = wrapper.find('button.arrive-by-leave-now').hostNodes()
    expect(button.text()).toBe('Leave now')
    button.simulate('click')
    const types = store.getActions().map((a: any) => a.type)
    expect(types).toContain('TEST_ROUTING_QUERY')
    const setQuery = store
      .getActions()
      .find((a: any) => a.type === 'SET_QUERY_PARAM')
    expect(setQuery.payload.departArrive).toBe('NOW')
    const filter = store
      .getActions()
      .find((a: any) => a.type === 'UPDATE_ITINERARY_FILTER')
    expect(filter.payload.sort.type).toBe('DURATION')
  })
})

/*
 * UI review pages (rider rule: look before handing UI). With ARRIVE_BY_SHOTS
 * set to a directory, each state is written there as a standalone page — the
 * styled-components css plus the app's token, base and list stylesheets — for
 * a headless Chrome screenshot at phone widths, light and dark.
 */
if (process.env.ARRIVE_BY_SHOTS) {
  const IPHONE_UA =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
  const sheets = [
    'lib/styles/tokens.css',
    'lib/components/narrative/narrative.css',
    'lib/components/mobile/mobile.css',
    'lib/styles/base.css'
  ]
    .map((file) =>
      readFileSync(path.join(__dirname, '../../..', file), 'utf8').replace(
        /@import[^;]*;/g,
        ''
      )
    )
    .join('\n')
  const page = (name: string, wrapper: any) => {
    const css = Array.from(document.querySelectorAll('style'))
      .map((s) => s.textContent)
      .join('\n')
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    require('fs').writeFileSync(
      path.join(process.env.ARRIVE_BY_SHOTS as string, `${name}.html`),
      `<!doctype html><html class="tn-mobile" data-theme="__THEME__"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>${sheets}</style><style>${css}</style>
<style>html, body { margin: 0; background: var(--tn-bg); font-family: -apple-system, system-ui, sans-serif; }
/* In the app the list sits under the map, fixed to the bottom; here it is the page. */
.otp.mobile .mobile-narrative-container { position: static; }</style>
</head><body><div class="otp mobile"><div class="mobile-narrative-container">
${wrapper.html()}</div></div></body></html>`
    )
  }

  describe('79.1 > UI review pages', () => {
    let realNow: () => number
    beforeEach(() => {
      realNow = Date.now
      Object.defineProperty(window.navigator, 'userAgent', {
        configurable: true,
        value: IPHONE_UA
      })
    })
    afterEach(() => {
      Date.now = realNow
      window.history.replaceState(null, '', '/')
    })

    it('writes the 10:50 list', () => {
      Date.now = () => at(10, 50)
      page('list-1050', mountList(settledArriveBy(), false, CHICAGO).wrapper)
    })

    it('writes the 10:50 expanded X card', () => {
      Date.now = () => at(10, 50)
      // X's 10:54 departure is itinerary 2 of the probe.
      const otp = settledArriveBy()
      otp.searches[SEARCH_ID].activeItinerary = 2
      window.history.replaceState(null, '', '/?ui_activeItinerary=2')
      page('expanded-1050', mountList(otp, true, CHICAGO).wrapper)
    })

    it('writes the 11:37 empty state, asking and answered', async () => {
      Date.now = () => at(11, 37)
      const { wrapper } = mountList(settledArriveBy(), false, CHICAGO)
      page('empty-1137-checking', wrapper)
      await act(async () => {
        await Promise.resolve()
      })
      wrapper.update()
      page('empty-1137', wrapper)
    })
  })
}
