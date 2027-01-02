import {
  cleanReminderMinutes,
  MAX_REMINDER_MINUTES,
  reminderTimeMs,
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
  reminderMinutes: 5,
  savedAt: NOW,
  ...over
})

describe('lib > util > trip-reminder', () => {
  describe('cleanReminderMinutes', () => {
    it('keeps 1..120 and turns everything unreadable or sub-1 into 0', () => {
      expect(cleanReminderMinutes(5)).toBe(5)
      expect(cleanReminderMinutes('10')).toBe(10)
      expect(cleanReminderMinutes(0)).toBe(0)
      expect(cleanReminderMinutes(-3)).toBe(0)
      expect(cleanReminderMinutes(9999)).toBe(MAX_REMINDER_MINUTES)
      expect(cleanReminderMinutes('abc')).toBe(0)
      expect(cleanReminderMinutes(undefined)).toBe(0)
      expect(cleanReminderMinutes(null)).toBe(0)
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

  describe('reminderTimeMs', () => {
    it('is the departure minus the lead when that is still ahead', () => {
      const departure = new Date('2027-01-02T13:30:00').getTime()
      expect(reminderTimeMs(trip(), NOW)).toBe(departure - 5 * 60 * 1000)
    })

    it('is null without a lead, without a departure, or once too late', () => {
      expect(reminderTimeMs(trip({ reminderMinutes: 0 }), NOW)).toBe(null)
      const noTime = { ...trip(), query: { ...trip().query, time: 'xx' } }
      expect(reminderTimeMs(noTime, NOW)).toBe(null)
      const late = trip({ query: { ...trip().query, time: '12:01' } })
      expect(reminderTimeMs(late, NOW)).toBe(null)
    })
  })

  describe('tripsWithReminder', () => {
    it('lists only the trips with a future reminder, earliest first', () => {
      const soon = trip({
        id: 'soon',
        query: { ...trip().query, time: '13:00' },
        reminderMinutes: 10
      })
      const later = trip({ id: 'later', reminderMinutes: 5 })
      const off = trip({ id: 'off', reminderMinutes: 0 })
      const out = tripsWithReminder([later, off, soon], NOW)
      expect(out.map((e) => e.trip.id)).toEqual(['soon', 'later'])
      expect(out[0].at).toBeLessThan(out[1].at)
    })
  })
})
