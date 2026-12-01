import polyline from '@mapbox/polyline'

// getItineraryBounds is exported from the print layout for exactly this test.
import { getItineraryBounds } from '../../../lib/components/app/print-layout'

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
      legs: [{ mode: 'WALK' }, { legGeometry: { points: eastLeg }, mode: 'BUS' }]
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
