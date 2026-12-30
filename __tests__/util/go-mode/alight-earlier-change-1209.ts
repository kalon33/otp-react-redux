import {
  changeSlackMs,
  EARLIER_CHANGE_MIN_SLACK_MS,
  rankAlightOptions
} from '../../../lib/util/go-mode/alight-optimizer'
import fixture from '../../test-utils/go-mode/earlier-change-1209-candidates.json'

/**
 * 2026-12-09, session mxgfreod-33mc2s — "Better to get off early on 539 and
 * board blue line at 30th ave" (backlog 77.4, rider answer B: only when the
 * earlier change buys 2+ more minutes).
 *
 * Two onboard candidate fetches (12:24 and 12:30 local), each with the 82nd St
 * E & Winstead Way and Mall of America Gate H alights. Both reach the SAME
 * train (Blue `1:871215`) and arrive at the same minute; MOA ranked first on
 * fewer street metres alone. The fixture is the recorded plans with geometry
 * and steps trimmed away.
 *
 * Spare time is computed from the bus arrival plus the street legs'
 * DURATIONS, never from OTP's just-in-time street-leg start times.
 */

const BLUE = '1:871215'
const WINSTEAD = '1:52007'
const MOA = '1:56880'
const f = fixture as any

const result = (key: string, mutate?: (itin: any) => void) => {
  const r = JSON.parse(JSON.stringify(f[key]))
  if (mutate) r.itineraries.forEach(mutate)
  return { ...r, error: false, realtime: true }
}

const rank = (pair: 'a' | 'b', mutate?: (itin: any) => void, extra: any = {}) =>
  rankAlightOptions(
    [result(`${pair}-moa`, mutate), result(`${pair}-winstead`, mutate)] as any,
    { boarded: { routeId: '1:539', tripId: '1:883023' }, ...extra }
  )

const sec = (ms: number) => Math.round(ms / 1000)

describe('77.4 getting off for a change (12-09 Winstead vs MOA)', () => {
  it('measures spare time from the bus arrival, not from OTP street start times', () => {
    const w = result('b-winstead')
    const m = result('b-moa')
    expect(changeSlackMs({ ...w, itinerary: w.itineraries[0] })).toBe(
      4 * 60000 + 51000
    )
    expect(changeSlackMs({ ...m, itinerary: m.itineraries[0] })).toBe(46000)
    const a = result('a-winstead')
    const b = result('a-moa')
    expect(
      sec(changeSlackMs({ ...a, itinerary: a.itineraries[0] }) as number)
    ).toBe(5 * 60 + 11)
    expect(
      sec(changeSlackMs({ ...b, itinerary: b.itineraries[0] }) as number)
    ).toBe(2 * 60 + 14)
  })

  it('12:30 pair: 4m51s vs 0m46s puts Winstead first', () => {
    const ranked = rank('b')
    expect(ranked[0].stopId).toBe(WINSTEAD)
    expect(ranked.map((o) => o.stopId)).toContain(MOA)
  })

  it('12:24 pair: 5m11s vs 2m14s (2m57s more) puts Winstead first', () => {
    expect(rank('a')[0].stopId).toBe(WINSTEAD)
  })

  it('+1m30s more slack is not enough: MOA stays first', () => {
    const slackGap = (extraMs: number) =>
      rankAlightOptions(
        [
          withSlack('b-moa', 46000 + 0),
          withSlack('b-winstead', 46000 + extraMs)
        ] as any,
        { boarded: { tripId: '1:883023' } }
      )[0].stopId
    expect(slackGap(90000)).toBe(MOA)
    expect(slackGap(EARLIER_CHANGE_MIN_SLACK_MS - 1)).toBe(MOA)
    expect(slackGap(EARLIER_CHANGE_MIN_SLACK_MS)).toBe(WINSTEAD)
  })

  it('different onward trips are not compared', () => {
    const ranked = rankAlightOptions(
      [
        withSlack('b-moa', 46000),
        withSlack('b-winstead', 46000 + 240000, (leg) => {
          leg.trip = { gtfsId: '1:999999' }
        })
      ] as any,
      { boarded: { tripId: '1:883023' } }
    )
    expect(ranked[0].stopId).toBe(MOA)
  })

  it('a floored bus arrival has unknown slack and changes nothing', () => {
    const w = result('b-winstead')
    expect(
      changeSlackMs({
        ...w,
        arrivalIsFloor: true,
        itinerary: w.itineraries[0]
      })
    ).toBeNull()
    const downstream = [
      { arrivalIsFloor: true, stop: { id: WINSTEAD } },
      { arrivalIsFloor: true, stop: { id: MOA } }
    ]
    const ranked = rank('b', undefined, { downstream })
    expect(ranked[0].stopId).toBe(MOA)
  })

  it('no trip ids on the onward leg: unchanged', () => {
    const ranked = rank('b', (itin) =>
      itin.legs.forEach((l: any) => {
        delete l.trip
        delete l.tripId
      })
    )
    expect(ranked[0].stopId).toBe(MOA)
    const w = result('b-winstead')
    w.itineraries[0].legs.forEach((l: any) => delete l.trip)
    expect(changeSlackMs({ ...w, itinerary: w.itineraries[0] })).toBeNull()
  })

  it('no onward transit leg: null', () => {
    const w = result('b-winstead')
    w.itineraries[0].legs = [w.itineraries[0].legs[0]]
    expect(changeSlackMs({ ...w, itinerary: w.itineraries[0] })).toBeNull()
  })

  it('the Blue trip is the one shared by both stops', () => {
    expect(f['b-moa'].itineraries[0].legs[1].trip.gtfsId).toBe(BLUE)
    expect(f['b-winstead'].itineraries[0].legs[1].trip.gtfsId).toBe(BLUE)
    expect(f['b-moa'].stopId).toBe(MOA)
  })
})

/**
 * The recorded `key` result with its onward leg starting so that spare time at
 * the change is exactly `slackMs`. Arrival is untouched, so both stay in the
 * tie bucket.
 */
function withSlack(key: string, slackMs: number, edit?: (leg: any) => void) {
  const r = result(key)
  const itin = r.itineraries[0]
  const street = itin.legs[0].duration * 1000
  itin.legs.forEach((l: any) => {
    if (l.transitLeg) {
      l.startTime = r.busArrivalEpoch + street + slackMs
      edit?.(l)
    }
  })
  r.itineraries = [itin]
  return r
}
