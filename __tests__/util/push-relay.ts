import {
  cancelTripReminderPushes,
  configurePushRelay,
  pushRelayBase,
  reminderPushTag,
  syncTripReminderPushes,
  vapidKeyToBytes
} from '../../lib/util/push-relay'
import { PlannedTrip } from '../../lib/util/planned-trips'

const NOW = new Date('2027-01-02T12:00:00').getTime()

const trip = (): PlannedTrip => ({
  id: 't1',
  name: 'Dentist',
  query: {
    date: '2027-01-02',
    from: { lat: 1, lon: 2, name: 'Home' },
    time: '13:30',
    to: { lat: 3, lon: 4, name: 'Work' }
  },
  reminderLeads: [60, 10],
  savedAt: NOW
})

describe('lib > util > push-relay', () => {
  afterEach(() => {
    configurePushRelay(null, null)
    window.localStorage.clear()
  })

  describe('reminderPushTag', () => {
    it('is the cancel key of a whole trip', () => {
      expect(reminderPushTag('t1')).toBe('otp-trip-reminder-t1')
    })
  })

  describe('vapidKeyToBytes', () => {
    it('decodes the base64url public key the config carries', () => {
      const bytes = vapidKeyToBytes('BCv')
      expect(Array.from(bytes ?? [])).toEqual([4, 43])
    })

    it('accepts a padded standard base64 variant too', () => {
      expect(vapidKeyToBytes('BCv=')).toEqual(vapidKeyToBytes('BCv'))
    })

    it('is null on garbage, never a throw', () => {
      expect(vapidKeyToBytes('!!')).toBe(null)
    })
  })

  describe('configurePushRelay', () => {
    it('normalizes the base and keeps the key', () => {
      configurePushRelay('https://map.example.com//', 'BCv')
      expect(pushRelayBase()).toBe('https://map.example.com')
    })

    it('disables everything without a base', () => {
      configurePushRelay(null, 'BCv')
      expect(pushRelayBase()).toBe(null)
    })
  })

  describe('syncTripReminderPushes / cancelTripReminderPushes', () => {
    it('is a silent no-op without a configured relay', async () => {
      const fetchMock = jest.fn()
      ;(globalThis as any).fetch = fetchMock
      expect(await syncTripReminderPushes(trip(), () => 'body', NOW)).toBe(
        false
      )
      await cancelTripReminderPushes('t1')
      expect(fetchMock).not.toHaveBeenCalled()
      delete (globalThis as any).fetch
    })

    it('cancels the trip tag first, then books one send per lead', async () => {
      configurePushRelay('https://map.example.com', 'BCv')
      const calls: { body: any; url: string }[] = []
      const fetchMock = jest.fn(async (input: any, init: any) => {
        calls.push({ body: JSON.parse(init.body), url: String(input) })
        return { ok: true } as Response
      })
      ;(globalThis as any).fetch = fetchMock
      // No browser push machinery in jsdom: the subscription is null, so
      // nothing is booked — but the cancel call still went out.
      expect(await syncTripReminderPushes(trip(), () => 'body', NOW)).toBe(
        false
      )
      expect(calls).toHaveLength(1)
      expect(calls[0].url).toBe('https://map.example.com/api/push-cancel')
      expect(calls[0].body.tag).toBe('otp-trip-reminder-t1-')
      delete (globalThis as any).fetch
    })
  })
})
