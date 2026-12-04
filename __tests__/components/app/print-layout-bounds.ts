import polyline from '@mapbox/polyline'

// getItineraryBounds is exported from the print layout for exactly this test.
import {
  getItineraryBounds,
  getItineraryToPrint
} from '../../../lib/components/app/print-layout'

describe('print layout > getItineraryBounds', () => {
  // Two legs whose polylines extend in opposite directions from the midpoint:
  // the bounds must be the envelope of BOTH, not of either leg alone.
  const westLeg = polyline.encode([
    [48.85, 2.3],
    [48.86, 2.31]
  ])
  const eastLeg = polyline.encode([
    [48.84, 2.4],
    [48.83, 2.39]
  ])

  it('returns the envelope of every leg geometry as [minLon, minLat, maxLon, maxLat]', () => {
    const bounds = getItineraryBounds({
      legs: [
        { legGeometry: { points: westLeg }, mode: 'WALK' },
        { legGeometry: { points: eastLeg }, mode: 'BUS' }
      ]
    } as any)
    // polyline.decode yields [lat, lon]; the bounds must come back in
    // maplibre's [lon, lat] order or the fit lands in the wrong hemisphere.
    expect(bounds).toEqual([2.3, 48.83, 2.4, 48.86])
  })

  it('ignores legs without a geometry and still bounds the rest', () => {
    const bounds = getItineraryBounds({
      legs: [
        { mode: 'WALK' },
        { legGeometry: { points: eastLeg }, mode: 'BUS' }
      ]
    } as any)
    expect(bounds).toEqual([2.39, 48.83, 2.4, 48.84])
  })

  it('returns null when no leg has a decodable geometry', () => {
    expect(getItineraryBounds({ legs: [{ mode: 'WALK' }] } as any)).toBeNull()
  })

  it('returns null for an empty or missing itinerary', () => {
    expect(getItineraryBounds(null)).toBeNull()
    expect(getItineraryBounds(undefined)).toBeNull()
    expect(getItineraryBounds({ legs: [] } as any)).toBeNull()
  })
})

describe('print layout > getItineraryToPrint', () => {
  // A minimal-but-faithful store slice: getActiveItineraries runs the full
  // reselect chain (responses array, config, explore mode), so the mock
  // carries what it reads.
  const stateWith = (
    activeItinerary: number | null,
    visibleItinerary: number | null,
    ids: string[]
  ) =>
    ({
      otp: {
        activeSearchId: 's1',
        bikeExplore: {},
        config: {},
        searches: {
          s1: {
            activeItinerary,
            response: [
              { plan: { itineraries: ids.map((id) => ({ id, legs: [] })) } }
            ],
            visibleItinerary
          }
        }
      }
    } as any)

  it('uses the visible itinerary when one is set', () => {
    const state = stateWith(0, 1, ['a', 'b'])
    expect(getItineraryToPrint(state)?.id).toBe('b')
  })

  it('falls back to the active itinerary when visibleItinerary is null', () => {
    // The flow that opened this trip never called setVisibleItinerary:
    // without the fallback the print view dropped the whole trip detail
    // (rider report 2026-12-04: only the map and the header printed).
    const state = stateWith(1, null, ['a', 'b'])
    expect(getItineraryToPrint(state)?.id).toBe('b')
  })

  it('answers null without an active search', () => {
    expect(
      getItineraryToPrint({ otp: { config: {}, searches: {} } } as any)
    ).toBeNull()
  })
})
