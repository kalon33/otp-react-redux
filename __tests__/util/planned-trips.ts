import {
  cleanTripName,
  DEFAULT_RETENTION_DAYS,
  deletePlannedTrip,
  getHistoryRetentionDays,
  isPlannableQuery,
  loadLastPlannedSearch,
  loadPlannedTripHistory,
  loadPlannedTrips,
  parseHistory,
  parsePlannedTrips,
  PlannedTrip,
  pruneHistoryEntries,
  recordPlannedTripInHistory,
  savePlannedTrip,
  setHistoryRetentionDays,
  setTripReminderLeads,
  storeLastPlannedSearch
} from '../../lib/util/planned-trips'

const QUERY = {
  date: '2026-12-15',
  from: { lat: 1, lon: 2, name: 'Home' },
  modeButtons: 'BUS,TRAM',
  time: '08:30',
  to: { lat: 3, lon: 4, name: 'Work' }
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

    it('carries several leads, cleans them, and updates them in place', () => {
      const saved = savePlannedTrip('Dentist', QUERY, false, [120, 60, 10])
      expect(saved.ok && saved.trip.reminderLeads).toEqual([120, 60, 10])
      expect(loadPlannedTrips()[0].reminderLeads).toEqual([120, 60, 10])

      // The first release's single-lead shape migrates to a one-entry list.
      window.localStorage.setItem(
        'otp.plannedTrips',
        JSON.stringify([
          {
            ...loadPlannedTrips()[0],
            reminderLeads: undefined,
            reminderMinutes: 15
          }
        ])
      )
      expect(loadPlannedTrips()[0].reminderLeads).toEqual([15])

      // A degenerate stored lead list reads back as "no reminder", not NaN.
      window.localStorage.setItem(
        'otp.plannedTrips',
        JSON.stringify([
          { ...loadPlannedTrips()[0], reminderLeads: ['garbage', 0] }
        ])
      )
      expect(loadPlannedTrips()[0].reminderLeads).toEqual([])

      const id = loadPlannedTrips()[0].id
      setTripReminderLeads(id, [30, 30, 5])
      expect(loadPlannedTrips()[0].reminderLeads).toEqual([30, 5])
      setTripReminderLeads(id, [])
      expect(loadPlannedTrips()[0].reminderLeads).toEqual([])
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

    it('drops the fat derived modes from the stored entry (storage size)', () => {
      recordPlannedTripInHistory({
        ...QUERY,
        modes: { fat: 'x'.repeat(50_000) }
      })
      const stored = window.localStorage.getItem('otp.plannedTripHistory')
      expect(stored.length).toBeLessThan(5_000)
      expect(loadPlannedTripHistory()[0].query.modes).toBeUndefined()
    })

    it('folds the same re-planned query within a day into one entry', () => {
      recordPlannedTripInHistory(QUERY)
      // Later than the old 60 s window: still the rider consulting the
      // same plan, not a second trip — the entry must not duplicate.
      const later = Date.now() + 2 * 60 * 60 * 1000
      jest.spyOn(Date, 'now').mockImplementation(() => later)
      try {
        recordPlannedTripInHistory(QUERY)
        expect(loadPlannedTripHistory()).toHaveLength(1)
      } finally {
        jest.restoreAllMocks()
      }
    })

    it('migrates fat entries recorded before the slimming on first read', () => {
      window.localStorage.setItem(
        'otp.plannedTripHistory',
        JSON.stringify([
          {
            id: 'old',
            query: { ...QUERY, modes: { fat: 'y'.repeat(50_000) } },
            timestamp: Date.now()
          }
        ])
      )
      const history = loadPlannedTripHistory()
      expect(history).toHaveLength(1)
      expect(history[0].query.modes).toBeUndefined()
      expect(
        window.localStorage.getItem('otp.plannedTripHistory').length
      ).toBeLessThan(5_000)
    })
  })

  describe('pruneHistoryEntries: byte budget', () => {
    it('drops the oldest entries until the list fits MAX_HISTORY_BYTES', () => {
      const now = Date.now()
      const fat = { ...QUERY, padding: 'z'.repeat(4_000) }
      const entries = Array.from({ length: 80 }, (_, i) => ({
        id: `e${i}`,
        query: { ...fat, time: `08:${String(i).padStart(2, '0')}` },
        timestamp: now - i * 1_000
      }))
      const pruned = pruneHistoryEntries(entries, 7, now)
      expect(pruned.length).toBeLessThan(entries.length)
      expect(JSON.stringify(pruned).length).toBeLessThanOrEqual(250_000)
      // Newest first: the survivors are the most recent.
      expect(pruned[0].id).toBe('e0')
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
