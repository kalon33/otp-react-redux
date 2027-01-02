import { liveRunStartMs } from '../../lib/util/go-mode/checkin-run'

/**
 * The run the check-in names (rider report 2027-01-02): the itinerary's
 * scheduled bus left BUCAILLE at 07:06, the rider boarded the live 11:40 of
 * the same route, and the check-in recorded the 07:06 trip in Träwelling.
 * liveRunStartMs anchors the leg to the run in force — the riding fact's,
 * else the rider's pick — through the boarding stop's own departures.
 */

const PLANNED_START = Date.parse('2027-01-02T07:06:00Z')
const LIVE_RUN_DEP = Date.parse('2027-01-02T11:40:00Z')
const PICKED_RUN_DEP = Date.parse('2027-01-02T12:38:00Z')

const leg: any = {
  from: { name: 'BUCAILLE', stop: { gtfsId: '5:02:stop:100' } },
  headsign: 'LA HAGUE ORANO',
  route: { gtfsId: '5:02:route:A' },
  startTime: PLANNED_START,
  to: { name: 'CENTRE AQUATIQUE' }
}

// The transitIndex stop-data shape (stoptimesForPatterns, as OTP's stop
// viewer and mergeAndSortStopTimes expect), not a bare stopTimes list.
const stopTimes = (
  times: { dep: number; live?: boolean; tripId: string }[]
) => ({
  routes: [{ gtfsId: '5:02:route:A', id: '5:02:route:A' }],
  stoptimesForPatterns: [
    {
      pattern: {
        headsign: 'LA HAGUE ORANO',
        id: '5:02:pattern:A:0',
        route: { gtfsId: '5:02:route:A' },
        stops: []
      },
      stoptimes: times.map((t) => ({
        headsign: 'LA HAGUE ORANO',
        realtimeDeparture: t.live ? t.dep / 1000 : null,
        realtimeState: t.live ? 'UPDATED' : 'SCHEDULED',
        scheduledDeparture: t.dep / 1000,
        serviceDay: 0,
        trip: {
          blockId: 'b1',
          gtfsId: t.tripId,
          pattern: { id: `p:${t.tripId}:0` }
        }
      }))
    }
  ]
})

const transitStops = {
  '5:02:stop:100': stopTimes([
    { dep: PLANNED_START, tripId: '5:02:trip:planned' },
    { dep: LIVE_RUN_DEP, live: true, tripId: '5:02:trip:live' },
    { dep: PICKED_RUN_DEP, tripId: '5:02:trip:picked' }
  ])
}

describe('util > go-mode > checkin-run', () => {
  it('names the run the riding fact holds, not the planned one', () => {
    expect(
      liveRunStartMs({
        leg,
        ridingTripId: '5:02:trip:live',
        transitStops
      })
    ).toBe(LIVE_RUN_DEP)
  })

  it('names the run the rider picked when not riding yet', () => {
    expect(
      liveRunStartMs({
        departureOverride: PICKED_RUN_DEP,
        departureOverrideTripId: '5:02:trip:picked',
        leg,
        transitStops
      })
    ).toBe(PICKED_RUN_DEP)
  })

  it('falls back to the bare override when its run left the board', () => {
    expect(
      liveRunStartMs({
        departureOverride: PICKED_RUN_DEP,
        departureOverrideTripId: '5:02:trip:gone',
        leg,
        transitStops
      })
    ).toBe(PICKED_RUN_DEP)
  })

  it('keeps the planned time when nothing identifies a run', () => {
    expect(liveRunStartMs({ leg, transitStops })).toBeNull()
    // The caller then keeps leg.startTime — the itinerary's own run.
  })

  it('keeps the planned time when the stop has no departures', () => {
    expect(
      liveRunStartMs({
        leg,
        ridingTripId: '5:02:trip:live',
        transitStops: {}
      })
    ).toBeNull()
  })

  it('keeps the planned time when the riding run left the board', () => {
    // Overnight runs, a board already rolled to the next service day: no
    // entry matches the riding fact's trip id, so the check-in keeps the
    // itinerary's own run rather than guessing one.
    const rolled = stopTimes([
      { dep: PICKED_RUN_DEP, tripId: '5:02:trip:next-day' }
    ])
    expect(
      liveRunStartMs({
        leg,
        ridingTripId: '5:02:trip:live',
        transitStops: { '5:02:stop:100': rolled }
      })
    ).toBeNull()
  })
})
