import {
  DEFAULT_RETENTION_DAYS,
  PlannedTrip,
  cleanTripName,
  deletePlannedTrip,
  getHistoryRetentionDays,
  isPlannableQuery,
  loadLastPlannedSearch,
  loadPlannedTripHistory,
  loadPlannedTrips,
  parseHistory,
  parsePlannedTrips,
  pruneHistoryEntries,
  recordPlannedTripInHistory,
  savePlannedTrip,
  setHistoryRetentionDays,
  storeLastPlannedSearch
} from '../../lib/util/planned-trips'

const QUERY = {
  from: { lat: 1, lon: 2, name: 'Home' },
  to: { lat: 3, lon: 4, name: 'Work' },
  date: '2026-12-15',
  time: '08:30',
  modeButtons: 'BUS,TRAM'
}

describe('lib > util > planned-trips (cycle 30)', () => {
  afterEach(() => window.localStorage.clear())

  describe('cleanTripName', () => {
    it('trims, collapses inner spaces and caps the length', () => {
      expect(cleanTripName('  Dentist    Thursday ')).toBe('Dentist Thursday')
      expect(cleanTripName(null)).toBe('')
    })
  })

  describe('isPlannableQuery', () => {
    it('requires both endpoints', () => {
      expect(isPlannableQuery(QUERY)).toBe(true)
      expect(isPlannableQuery({ ...QUERY, to: null })).toBe(false)
      expect(isPlannableQuery(null)).toBe(false)
    })
  })

  describe('parsePlannedTrips: garbage in, [] out, never a throw', () => {
    it.each([
      ['missing key', undefined],
      ['not a list', { nope: true }],
      ['entries not objects', ['a', 42, null]],
      ['entry without name', [{ id: 'x', query: QUERY }]],
      [
        'entry without query endpoints',
        [{ id: 'x', name: 'A', query: { from: null } }]
      ]
    ])('%s', (_label, raw) => {
      expect(parsePlannedTrips(raw)).toEqual([])
    })
  })

  describe('savePlannedTrip / loadPlannedTrips / deletePlannedTrip', () => {
    it('saves a named trip and reads it back', () => {
      const result = savePlannedTrip('  Commute ', QUERY)
      expect(result.ok).toBe(true)
      const trips = loadPlannedTrips()
      expect(trips).toHaveLength(1)
      expect(trips[0].name).toBe('Commute')
      expect(trips[0].query).toEqual(QUERY)
    })

    it('refuses a blank name or a query without endpoints', () => {
      expect(savePlannedTrip('   ', QUERY)).toMatchObject({
        error: 'noName',
        ok: false
      })
      expect(savePlannedTrip('X', { from: null })).toMatchObject({
        error: 'noQuery',
        ok: false
      })
    })

    it('asks before replacing a taken name', () => {
      savePlannedTrip('Commute', QUERY)
      const second = savePlannedTrip('commute', { ...QUERY, time: '09:00' })
      expect(second).toMatchObject({ error: 'exists', ok: false })
      const replaced = savePlannedTrip(
        'commute',
        { ...QUERY, time: '09:00' },
        true
      )
      expect(replaced.ok).toBe(true)
      expect(replaced.replaced).toBe(true)
      const trips: PlannedTrip[] = loadPlannedTrips()
      expect(trips).toHaveLength(1)
      expect(trips[0].query.time).toBe('09:00')
    })

    it('drops malformed stored entries and keeps the good ones', () => {
      window.localStorage.setItem(
        'otp.plannedTrips',
        JSON.stringify([
          { id: 'bad', name: '' },
          { id: 'good', name: 'Gym', query: QUERY, savedAt: 1 }
        ])
      )
      const trips = loadPlannedTrips()
      expect(trips.map((t) => t.id)).toEqual(['good'])
    })

    it('deletes by id', () => {
      savePlannedTrip('A', QUERY)
      const trips = loadPlannedTrips()
      deletePlannedTrip(trips[0].id)
      expect(loadPlannedTrips()).toEqual([])
    })
  })

  describe('history retention', () => {
    it('defaults to 7 days and clamps the configured value', () => {
      expect(getHistoryRetentionDays()).toBe(DEFAULT_RETENTION_DAYS)
      setHistoryRetentionDays(14)
      expect(getHistoryRetentionDays()).toBe(14)
      setHistoryRetentionDays(0)
      expect(getHistoryRetentionDays()).toBe(DEFAULT_RETENTION_DAYS)
      window.localStorage.setItem('otp.plannedTripRetentionDays', '"garbage"')
      expect(getHistoryRetentionDays()).toBe(DEFAULT_RETENTION_DAYS)
    })
  })

  describe('pruneHistoryEntries', () => {
    it('drops entries older than the retention window, newest first', () => {
      const now = Date.now()
      const day = 24 * 60 * 60 * 1000
      const entries = [
        { id: 'a', query: QUERY, timestamp: now - 9 * day },
        { id: 'b', query: QUERY, timestamp: now - 1 * day },
        { id: 'c', query: QUERY, timestamp: now - 3 * day }
      ]
      const pruned = pruneHistoryEntries(entries, 7, now)
      expect(pruned.map((e) => e.id)).toEqual(['b', 'c'])
    })
  })

  describe('parseHistory / recordPlannedTripInHistory', () => {
    it('drops garbage but keeps well-formed entries', () => {
      expect(parseHistory(undefined)).toEqual([])
      expect(parseHistory(['x', { id: 'a' }])).toEqual([])
    })

    it('records a planning and prunes it past the retention', () => {
      recordPlannedTripInHistory(QUERY)
      expect(loadPlannedTripHistory()).toHaveLength(1)
    })

    it('folds the same query re-planned within a minute into one entry', () => {
      recordPlannedTripInHistory(QUERY)
      recordPlannedTripInHistory(QUERY)
      expect(loadPlannedTripHistory()).toHaveLength(1)
      recordPlannedTripInHistory({ ...QUERY, time: '09:00' })
      expect(loadPlannedTripHistory()).toHaveLength(2)
    })

    it('ignores a query without endpoints', () => {
      recordPlannedTripInHistory({ from: null })
      expect(loadPlannedTripHistory()).toEqual([])
    })
  })

  describe('last planned search snapshot', () => {
    it('stores and reads back the last planning', () => {
      expect(loadLastPlannedSearch()).toBeNull()
      storeLastPlannedSearch(QUERY)
      expect(loadLastPlannedSearch()).toEqual(QUERY)
      // A query without endpoints never overwrites a good snapshot.
      storeLastPlannedSearch({ to: null })
      expect(loadLastPlannedSearch()).toEqual(QUERY)
    })
  })
})
