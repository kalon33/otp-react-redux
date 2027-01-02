import {
  cleanReminderLeads,
  MAX_REMINDER_LEAD,
  MAX_REMINDER_LEADS,
  reminderTimesMs,
  tripDepartureMs,
  tripsWithReminder
} from '../../lib/util/trip-reminder'
import { PlannedTrip } from '../../lib/util/planned-trips'

const NOW = new Date('2027-01-02T12:00:00').getTime()

const trip = (over: Partial<PlannedTrip> = {}): PlannedTrip => ({
  id: 't1',
  name: 'Dentist',
  query: {
    date: '2027-01-02',
    from: { lat: 1, lon: 2, name: 'Home' },
    time: '13:30',
    to: { lat: 3, lon: 4, name: 'Work' }
  },
  reminderLeads: [5],
  savedAt: NOW,
  ...over
})

describe('lib > util > trip-reminder', () => {
  describe('cleanReminderLeads', () => {
    it('keeps 1..120, dedupes, sorts descending and caps the count', () => {
      expect(cleanReminderLeads(5)).toEqual([5])
      expect(cleanReminderLeads('10')).toEqual([10])
      expect(cleanReminderLeads([10, 5, 10])).toEqual([10, 5])
      expect(cleanReminderLeads([120, 3, 60, 5])).toEqual([120, 60, 5])
      expect(cleanReminderLeads([1, 2, 3, 4]).length).toBe(MAX_REMINDER_LEADS)
      expect(cleanReminderLeads(9999)).toEqual([MAX_REMINDER_LEAD])
    })

    it('drops everything unreadable or sub-1, never throwing', () => {
      expect(cleanReminderLeads(0)).toEqual([])
      expect(cleanReminderLeads(-3)).toEqual([])
      expect(cleanReminderLeads('abc')).toEqual([])
      expect(cleanReminderLeads(undefined)).toEqual([])
      expect(cleanReminderLeads(null)).toEqual([])
      expect(cleanReminderLeads([3, 'x', 0, 5])).toEqual([5, 3])
    })
  })

  describe('tripDepartureMs', () => {
    it('parses the OTP date/time pair as local time', () => {
      expect(tripDepartureMs({ date: '2027-01-02', time: '13:30' }, NOW)).toBe(
        new Date('2027-01-02T13:30:00').getTime()
      )
    })

    it('accepts seconds in the time field', () => {
      expect(
        tripDepartureMs({ date: '2027-01-02', time: '13:30:00' }, NOW)
      ).toBe(new Date('2027-01-02T13:30:00').getTime())
    })

    it('returns null for anything unparsable', () => {
      expect(tripDepartureMs({}, NOW)).toBe(null)
      expect(tripDepartureMs({ date: '2027-01-02' }, NOW)).toBe(null)
      expect(tripDepartureMs({ time: '13:30' }, NOW)).toBe(null)
      expect(tripDepartureMs({ date: '02/01/2027', time: '13:30' }, NOW)).toBe(
        null
      )
      expect(tripDepartureMs(null, NOW)).toBe(null)
    })

    it('refuses dates absurdly far from now', () => {
      expect(tripDepartureMs({ date: '1990-01-01', time: '08:00' }, NOW)).toBe(
        null
      )
    })
  })

  describe('reminderTimesMs', () => {
    it('is each lead before the departure when still ahead', () => {
      const departure = new Date('2027-01-02T13:30:00').getTime()
      expect(reminderTimesMs(trip(), NOW)).toEqual([departure - 5 * 60 * 1000])
      expect(
        reminderTimesMs(trip({ reminderLeads: [60, 10, 5] }), NOW)
      ).toEqual([
        departure - 60 * 60 * 1000,
        departure - 10 * 60 * 1000,
        departure - 5 * 60 * 1000
      ])
    })

    it('is empty without leads, without a departure, or once too late', () => {
      expect(reminderTimesMs(trip({ reminderLeads: [] }), NOW)).toEqual([])
      const noTime = { ...trip(), query: { ...trip().query, time: 'xx' } }
      expect(reminderTimesMs(noTime, NOW)).toEqual([])
      const late = trip({ query: { ...trip().query, time: '12:01' } })
      expect(reminderTimesMs(late, NOW)).toEqual([])
    })
  })

  describe('tripsWithReminder', () => {
    it('lists one entry per lead still ahead, earliest first', () => {
      const soon = trip({
        id: 'soon',
        query: { ...trip().query, time: '13:00' },
        reminderLeads: [120, 10]
      })
      const later = trip({ id: 'later', reminderLeads: [5] })
      const off = trip({ id: 'off', reminderLeads: [] })
      const out = tripsWithReminder([later, off, soon], NOW)
      // soon's 10-min lead rings first (12:50), then later's (13:25), then
      // soon's 2 h lead is already past noon — filtered out.
      expect(out.map((e) => `${e.trip.id}:${e.lead}`)).toEqual([
        'soon:10',
        'later:5'
      ])
      expect(out[0].at).toBeLessThan(out[1].at)
    })
  })
})
