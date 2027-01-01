import {
  applyRealtimePlatforms,
  boardingPlatformOf,
  collectBoardLookups,
  findDeparturePlatform,
  legPlatformKey,
  ltwBoardUrl,
  resolveBoardPlatforms,
  stripFeedPrefix,
  tripIdBase
} from '../../lib/util/leg-platform'

const transitLeg = (overrides = {}) => ({
  from: {
    stop: {
      gtfsId: '1:IDFM:monomodalStopPlace:58774',
      platformCode: null
    }
  },
  startTime: 1798798260000,
  transitLeg: true,
  tripId: '1:IDFM:TN:SNCF:572a0802-867e-4a0e-acfe-882a9e55566c@29979976',
  ...overrides
})

const walkLeg = { mode: 'WALK', transitLeg: false }

describe('leg-platform id normalisation', () => {
  it('strips the OTP feed prefix and the internal stop sequence', () => {
    expect(
      tripIdBase('1:IDFM:TN:SNCF:572a0802-867e-4a0e-acfe-882a9e55566c@29979976')
    ).toBe('IDFM:TN:SNCF:572a0802-867e-4a0e-acfe-882a9e55566c')
    expect(
      tripIdBase('IDFM:TN:SNCF:572a0802-867e-4a0e-acfe-882a9e55566c')
    ).toBe('IDFM:TN:SNCF:572a0802-867e-4a0e-acfe-882a9e55566c')
  })

  it('strips the feed prefix from stop ids', () => {
    expect(stripFeedPrefix('1:IDFM:monomodalStopPlace:58774')).toBe(
      'IDFM:monomodalStopPlace:58774'
    )
    expect(stripFeedPrefix('IDFM:474056')).toBe('IDFM:474056')
  })

  it('keys a transit leg by trip base and boarding stop', () => {
    expect(legPlatformKey(transitLeg())).toBe(
      'IDFM:TN:SNCF:572a0802-867e-4a0e-acfe-882a9e55566c|IDFM:monomodalStopPlace:58774'
    )
    expect(legPlatformKey(walkLeg)).toBeNull()
  })
})

describe('leg-platform lookup resolution', () => {
  it('finds the trip voie on a board', () => {
    const board = [
      { platform_code: null, trip_id: 'IDFM:TN:SNCF:other-trip' },
      {
        platform_code: '2',
        trip_id: 'IDFM:TN:SNCF:572a0802-867e-4a0e-acfe-882a9e55566c'
      }
    ]
    expect(
      findDeparturePlatform(
        board,
        'IDFM:TN:SNCF:572a0802-867e-4a0e-acfe-882a9e55566c'
      )
    ).toBe('2')
    expect(findDeparturePlatform(board, 'IDFM:TN:SNCF:absent')).toBeUndefined()
  })

  it('collects one lookup per boarding stop with a covering window', () => {
    const now = 1798798000000
    const soon = transitLeg()
    const later = transitLeg({
      startTime: 1798798260000 + 3600 * 1000,
      tripId: '1:IDFM:TN:SNCF:second-trip'
    })
    const lookups = collectBoardLookups([{ legs: [soon, later, walkLeg] }], now)
    expect(lookups).toHaveLength(1)
    expect(lookups[0].stopId).toBe('IDFM:monomodalStopPlace:58774')
    expect(lookups[0].tripBases).toHaveLength(2)
    expect(lookups[0].windowSecs).toBeGreaterThan(3600)
  })

  it('skips legs that already left', () => {
    const now = 1798798260000 + 300000
    const lookups = collectBoardLookups([{ legs: [transitLeg()] }], now)
    expect(lookups).toHaveLength(0)
  })

  it('resolves the voie of every boarding leg, ignoring failed boards', async () => {
    // The board window is computed from the real clock, so the leg must
    // still be ahead of it.
    const leg = transitLeg({ startTime: Date.now() + 20 * 60 * 1000 })
    const boards = {
      'IDFM:monomodalStopPlace:58774': [
        {
          platform_code: '2',
          trip_id: 'IDFM:TN:SNCF:572a0802-867e-4a0e-acfe-882a9e55566c'
        }
      ]
    }
    const fetchBoard = async (lookup) => boards[lookup.stopId] || null
    const byLeg = await resolveBoardPlatforms([{ legs: [leg] }], fetchBoard)
    expect(
      byLeg[
        'IDFM:TN:SNCF:572a0802-867e-4a0e-acfe-882a9e55566c|IDFM:monomodalStopPlace:58774'
      ]
    ).toBe('2')
  })
})

describe('leg-platform display precedence', () => {
  it('prefers the realtime voie over the static platformCode', () => {
    const leg = transitLeg({
      from: { stop: { gtfsId: 'IDFM:474056', platformCode: '4' } }
    })
    const key = legPlatformKey(leg)
    expect(boardingPlatformOf({ [key]: '2' }, leg)).toBe('2')
    expect(boardingPlatformOf({}, leg)).toBe('4')
    expect(boardingPlatformOf(null, leg)).toBe('4')
    expect(boardingPlatformOf(null, walkLeg)).toBeUndefined()
  })

  it('stamps the realtime voie onto a leg list the caller owns', () => {
    const leg = transitLeg()
    const walk = { ...walkLeg, from: { stop: null } }
    const key = legPlatformKey(leg)
    applyRealtimePlatforms([leg, walk], { [key]: '2' })
    expect(leg.from.stop.platformCode).toBe('2')
    // A null stop cannot carry a voie but must not crash either.
    expect(walk.from.stop).toBeNull()
  })
})

describe('ltw board url', () => {
  it('builds the departures-board url', () => {
    expect(ltwBoardUrl('http://localhost:8080/', 'IDFM:SP:1', 900)).toBe(
      'http://localhost:8080/api/stops/IDFM%3ASP%3A1/departures?window=900&limit=200'
    )
  })
})
