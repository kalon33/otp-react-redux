import {
  checkinLeg,
  configureTravelynxRelay,
  deleteTrawellingStatus,
  normalizeStationName,
  resolveMotisStopId,
  stationNamesMatch,
  travelynxCheckin,
  travelynxUndo,
  trawellingCheckin,
  undoCheckins
} from '../../lib/util/checkin'

/**
 * The Träwelling flow against the CURRENT v1 contract
 * (https://traewelling.de/docs?api-docs.json, MOTIS backend): station
 * autocomplete → /v1/station/{id}/departures → /v1/trains/trip
 * (hafasTripId + lineName) → /v1/trains/checkin with the trip's INTERNAL
 * tripId, the two STATION ids and the trip's own planned stopover times.
 * These tests pin every URL and payload shape, because the previous
 * implementation silently called the pre-MOTIS endpoints and every
 * check-in failed.
 */

const TOKEN = 'test-token'

const json = (body: any, ok = true) => ({
  json: async () => body,
  ok,
  status: ok ? 200 : 400
})

const TRAWELLING = { enabled: true, token: TOKEN }
const TRAVELYNX = { enabled: true, token: '12-abc' }

const leg = {
  from: { name: 'Essen Hbf' },
  mode: 'RAIL',
  routeShortName: 'RE 1',
  startTime: 1734000000000,
  to: { name: 'Bochum Hbf' }
}

describe('util > checkin > Träwelling flow', () => {
  let calls: { init?: RequestInit; url: string }[] = []
  let tripUrls: string[] = []

  beforeEach(() => {
    calls = []
    tripUrls = []
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      calls.push({ init, url })
      if (url.includes('/v1/trains/station/autocomplete/')) {
        const station = url.includes('Bochum')
          ? { id: 43, name: 'Bochum Hbf' }
          : { id: 42, name: 'Essen Hbf' }
        return Promise.resolve(json({ data: [station] }))
      }
      if (url.includes('/v1/station/42/departures')) {
        return Promise.resolve(
          json({
            data: [
              {
                cancelled: true,
                line: { name: 'RE 1' },
                plannedWhen: new Date(1734000000000).toISOString(),
                tripId: 'wrong|cancelled'
              },
              {
                cancelled: false,
                line: { name: 'RE 1' },
                plannedWhen: new Date(1734000000000).toISOString(),
                tripId: '1|200513|0|81|6012023'
              }
            ]
          })
        )
      }
      if (url.includes('/v1/trains/trip')) {
        tripUrls.push(url)
        return Promise.resolve(
          json({
            data: {
              lineName: 'RE 1',
              stopovers: [
                {
                  arrivalPlanned: '2024-12-12T09:00:00+00:00',
                  departurePlanned: '2024-12-12T09:05:00+00:00',
                  station: { id: 42, name: 'Essen Hbf' }
                },
                {
                  arrivalPlanned: '2024-12-12T09:20:00+00:00',
                  departurePlanned: '2024-12-12T09:22:00+00:00',
                  station: { id: 43, name: 'Bochum Hbf' }
                }
              ],
              tripId: 'internal-trip-uuid'
            }
          })
        )
      }
      if (url.includes('/v1/trains/checkin')) {
        return Promise.resolve(json({ data: { status: { id: 7 } } }, true))
      }
      throw new Error(`unexpected URL ${url}`)
    })
  })

  it('follows autocomplete → departures → trip → checkin', async () => {
    const result = await trawellingCheckin(
      { ...TRAWELLING, baseUrl: 'https://traewelling.de/api' } as any,
      leg as any
    )
    expect(result.ok).toBe(true)
    expect(result.statusId).toBe('7')
    expect(calls[0].url).toContain(
      '/v1/trains/station/autocomplete/Essen%20Hbf'
    )
    // The destination's station is resolved too, for an id-based match.
    expect(calls[1].url).toContain(
      '/v1/trains/station/autocomplete/Bochum%20Hbf'
    )
    expect(calls[2].url).toContain('/v1/station/42/departures?when=')
    expect(calls[3].url).toContain('/v1/trains/trip?')
    expect(calls[4].url).toContain('/v1/trains/checkin')
    expect(tripUrls[0]).toContain('hafasTripId=1%7C200513%7C0%7C81%7C6012023')
    expect(tripUrls[0]).toContain('lineName=RE%201')
  })

  it('sends the internal trip id, the station ids and the trip times', async () => {
    await trawellingCheckin(
      { ...TRAWELLING, baseUrl: 'https://traewelling.de/api' } as any,
      leg as any
    )
    const body = JSON.parse(String(calls[4].init?.body))
    expect(body).toEqual({
      arrival: '2024-12-12T09:20:00+00:00',
      departure: '2024-12-12T09:05:00+00:00',
      destination: 43,
      lineName: 'RE 1',
      start: 42,
      tripId: 'internal-trip-uuid'
    })
  })

  it('carries the token as a Bearer header on every call', async () => {
    await trawellingCheckin(
      { ...TRAWELLING, baseUrl: 'https://traewelling.de/api' } as any,
      leg as any
    )
    for (const call of calls) {
      const headers = call.init?.headers as Record<string, string>
      expect(headers.Authorization).toBe(`Bearer ${TOKEN}`)
    }
  })

  it('reports an unknown station instead of checking in', async () => {
    global.fetch = jest.fn(() => Promise.resolve(json({ data: [] })))
    const result = await trawellingCheckin(
      { ...TRAWELLING, baseUrl: 'https://traewelling.de/api' } as any,
      leg as any
    )
    expect(result.ok).toBe(false)
    expect(result.error).toContain('Essen Hbf')
  })

  it('refuses a leg without stop names', async () => {
    const result = await trawellingCheckin(
      TRAWELLING as any,
      { from: {}, to: {} } as any
    )
    expect(result.ok).toBe(false)
    expect(result.error).toContain('no stop names')
  })

  it('reports when no departure of that line matches the leg', async () => {
    global.fetch = jest.fn((url: string) => {
      if (url.includes('autocomplete')) {
        return Promise.resolve(json({ data: [{ id: 42 }] }))
      }
      return Promise.resolve(
        json({
          data: [
            {
              line: { name: 'RB 99' },
              plannedWhen: new Date(1734000000000).toISOString(),
              tripId: 'other'
            }
          ]
        })
      )
    })
    const result = await trawellingCheckin(TRAWELLING as any, leg as any)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('No RE 1 departure from Essen Hbf')
  })

  it('reports when the destination is not on the trip found', async () => {
    global.fetch = jest.fn((url: string) => {
      if (url.includes('autocomplete')) {
        return Promise.resolve(json({ data: [{ id: 42 }] }))
      }
      if (url.includes('/v1/station/')) {
        return Promise.resolve(
          json({
            data: [
              {
                line: { name: 'RE 1' },
                plannedWhen: new Date(1734000000000).toISOString(),
                tripId: 'motis-trip'
              }
            ]
          })
        )
      }
      if (url.includes('/v1/trains/trip')) {
        return Promise.resolve(
          json({
            data: {
              lineName: 'RE 1',
              stopovers: [
                {
                  arrivalPlanned: '2024-12-12T09:00:00+00:00',
                  departurePlanned: '2024-12-12T09:05:00+00:00',
                  station: { id: 42, name: 'Essen Hbf' }
                }
              ],
              tripId: 'internal-trip-uuid'
            }
          })
        )
      }
      throw new Error('checkin must not be reached')
    })
    const result = await trawellingCheckin(TRAWELLING as any, leg as any)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('not part of the RE 1 journey')
  })

  it('surfaces the service error text when the checkin is refused', async () => {
    global.fetch = jest.fn((url: string) => {
      if (url.includes('autocomplete')) {
        return Promise.resolve(json({ data: [{ id: 42 }] }))
      }
      if (url.includes('/v1/station/')) {
        return Promise.resolve(
          json({
            data: [
              {
                line: { name: 'RE 1' },
                plannedWhen: new Date(1734000000000).toISOString(),
                tripId: 'motis-trip'
              }
            ]
          })
        )
      }
      if (url.includes('/v1/trains/trip')) {
        return Promise.resolve(
          json({
            data: {
              lineName: 'RE 1',
              stopovers: [
                {
                  arrivalPlanned: '2024-12-12T09:00:00+00:00',
                  departurePlanned: '2024-12-12T09:05:00+00:00',
                  station: { id: 42, name: 'Essen Hbf' }
                },
                {
                  arrivalPlanned: '2024-12-12T09:20:00+00:00',
                  departurePlanned: '2024-12-12T09:22:00+00:00',
                  station: { id: 43, name: 'Bochum Hbf' }
                }
              ],
              tripId: 'internal-trip-uuid'
            }
          })
        )
      }
      // A collision with an existing status, as Träwelling answers it.
      return Promise.resolve(
        json({ message: 'You are already checked in on this trip.' }, false)
      )
    })
    const result = await trawellingCheckin(TRAWELLING as any, leg as any)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('already checked in')
  })
})

describe('util > checkin > travelynx', () => {
  it('posts the token, train and station names to /api/v1/travel', async () => {
    const calls: { init?: RequestInit; url: string }[] = []
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      calls.push({ init, url })
      return Promise.resolve(json({ success: true }))
    })
    const result = await travelynxCheckin(TRAVELYNX as any, leg as any)
    expect(result.ok).toBe(true)
    expect(calls[0].url).toBe('https://travelynx.de/api/v1/travel')
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      action: 'checkin',
      fromStation: 'Essen Hbf',
      token: '12-abc',
      toStation: 'Bochum Hbf',
      train: { no: '1', type: 'RE' }
    })
  })

  it('splits a "TYPE number" line into travelynx type and number', async () => {
    const calls: { init?: RequestInit; url: string }[] = []
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      calls.push({ init, url })
      return Promise.resolve(json({ success: true }))
    })
    // Verified against the live IRIS backend: "ICE 547" checks in as
    // type "ICE", no "547".
    await travelynxCheckin(
      TRAVELYNX as any,
      {
        ...leg,
        routeShortName: 'ICE 547'
      } as any
    )
    expect(JSON.parse(String(calls[0].init?.body)).train).toEqual({
      no: '547',
      type: 'ICE'
    })
  })

  it('reports the service error text on failure', async () => {
    global.fetch = jest.fn(() =>
      Promise.resolve(json({ error: 'Invalid token', success: false }, false))
    )
    const result = await travelynxCheckin(TRAVELYNX as any, leg as any)
    expect(result.ok).toBe(false)
    expect(result.error).toBe('Invalid token')
  })

  it('falls back to a no-cors send when the browser blocks the answer', async () => {
    const calls: { init?: RequestInit; url: string }[] = []
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      calls.push({ init, url })
      if (calls.length === 1) {
        // The first attempt is blocked by the browser (no CORS headers on
        // travelynx's side): fetch rejects without reaching a response.
        return Promise.reject(new TypeError('Failed to fetch'))
      }
      return Promise.resolve({ ok: true, status: 0, type: 'opaque' } as any)
    })
    const result = await travelynxCheckin(TRAVELYNX as any, leg as any)
    expect(result.ok).toBe(true)
    expect(result.sent).toBe(true)
    expect(calls[1].init?.mode as string).toBe('no-cors')
  })

  // travelynx's API sends no CORS headers, so without a relay the browser's
  // opaque request cannot tell a REFUSED check-in from a successful one
  // (rider report 2027-01-01: the card said the check-in was sent,
  // travelynx held nothing). A configured relay makes the answer readable.
  describe('relay', () => {
    afterEach(() => configureTravelynxRelay(null))

    it('routes the check-in through the relay, surfacing travelynx refusal', async () => {
      configureTravelynxRelay('https://ltw.example')
      const calls: { init?: RequestInit; url: string }[] = []
      global.fetch = jest.fn((url: string, init?: RequestInit) => {
        calls.push({ init, url })
        return Promise.resolve(
          json({ error: 'Unknown train', success: false }, false)
        )
      })
      const result = await travelynxCheckin(TRAVELYNX as any, leg as any)
      expect(result.ok).toBe(false)
      expect(result.error).toBe('Unknown train')
      // Only the relay was called: the direct travelynx requests never ran.
      expect(calls).toHaveLength(1)
      expect(calls[0].url).toBe('https://ltw.example/api/travelynx')
    })

    it('returns ok through the relay on success', async () => {
      configureTravelynxRelay('https://ltw.example')
      global.fetch = jest.fn(() => Promise.resolve(json({ success: true })))
      const result = await travelynxCheckin(TRAVELYNX as any, leg as any)
      expect(result.ok).toBe(true)
      expect(result.sent).toBeUndefined()
    })

    it('falls back to the direct requests when the relay is unreachable', async () => {
      configureTravelynxRelay('https://ltw.example')
      const calls: { init?: RequestInit; url: string }[] = []
      global.fetch = jest.fn((url: string, init?: RequestInit) => {
        calls.push({ init, url })
        // The relay is down, and the direct JSON request is CORS-blocked
        // like in a browser without the relay: only the no-cors send
        // below goes through.
        if (calls.length <= 2) {
          return Promise.reject(new TypeError('Failed to fetch'))
        }
        return Promise.resolve({ ok: true, status: 0, type: 'opaque' } as any)
      })
      const result = await travelynxCheckin(TRAVELYNX as any, leg as any)
      expect(result.ok).toBe(true)
      expect(result.sent).toBe(true)
      expect(calls[1].url).toBe('https://travelynx.de/api/v1/travel')
      expect(calls[2].init?.mode as string).toBe('no-cors')
    })
  })
})

describe('util > checkin > checkinLeg', () => {
  it('checks into only the enabled service', async () => {
    const urls: string[] = []
    global.fetch = jest.fn((url: string) => {
      urls.push(String(url))
      return Promise.resolve(json({ success: true }))
    })
    const results = await checkinLeg(
      {
        travelynx: TRAVELYNX,
        trawelling: { enabled: false, token: '' }
      } as any,
      leg as any
    )
    expect(Object.keys(results)).toEqual(['travelynx'])
    expect(urls.every((u) => u.includes('travelynx.de'))).toBe(true)
  })

  it('prefers MOTIS for travelynx when Träwelling resolved the trip', async () => {
    const urls: string[] = []
    const bodies: any[] = []
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      urls.push(String(url))
      if (String(url).includes('traewelling')) {
        if (String(url).includes('autocomplete')) {
          return Promise.resolve(json({ data: [{ id: 1 }] }))
        }
        if (String(url).includes('/v1/station/')) {
          return Promise.resolve(
            json({
              data: [
                {
                  line: { name: 'RE 1' },
                  plannedWhen: new Date(1734000000000).toISOString(),
                  tripId: 'motis-trip'
                }
              ]
            })
          )
        }
        if (String(url).includes('/v1/trains/trip')) {
          return Promise.resolve(
            json({
              data: {
                lineName: 'RE 1',
                stopovers: [
                  {
                    arrivalPlanned: '2024-12-12T09:00:00+00:00',
                    departurePlanned: '2024-12-12T09:05:00+00:00',
                    station: { id: 1, name: 'Essen Hbf' }
                  },
                  {
                    arrivalPlanned: '2024-12-12T09:20:00+00:00',
                    departurePlanned: '2024-12-12T09:22:00+00:00',
                    station: { id: 2, name: 'Bochum Hbf' }
                  }
                ],
                tripId: 'motis-journey-id'
              }
            })
          )
        }
        return Promise.resolve(json({ data: { status: { id: 7 } } }))
      }
      if (String(url).includes('api.transitous.org')) {
        // transitous' own trip: the boarding stop's exact MOTIS stop id.
        return Promise.resolve(
          json({
            legs: [
              {
                from: {
                  name: 'Essen Hbf',
                  stopId: 'de-DELFI_de:05113:9289:97:11'
                },
                intermediateStops: [],
                to: { name: 'Bochum Hbf', stopId: 'de-DELFI_de:05111:2' }
              }
            ]
          })
        )
      }
      bodies.push(JSON.parse(String(init?.body)))
      return Promise.resolve(json({ success: true }))
    })
    const results = await checkinLeg(
      {
        travelynx: TRAVELYNX,
        trawelling: TRAWELLING
      } as any,
      leg as any
    )
    expect(Object.keys(results).sort()).toEqual(['travelynx', 'trawelling'])
    expect(results.trawelling?.ok).toBe(true)
    expect(results.travelynx?.ok).toBe(true)
    // transitous resolved the boarding stop's MOTIS id for the same journey.
    expect(urls.some((u) => u.includes('api.transitous.org/api/v6/trip'))).toBe(
      true
    )
    // The travelynx body carries the MOTIS ref, not the IRIS type/no.
    expect(bodies[0]).toEqual({
      action: 'checkin',
      fromStation: 'de-DELFI_de:05113:9289:97:11',
      motis: 'transitous',
      token: '12-abc',
      toStation: 'Bochum Hbf',
      train: { journeyID: 'motis-journey-id' }
    })
  })

  it('falls back to IRIS when the MOTIS ref cannot be resolved', async () => {
    const bodies: any[] = []
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      if (String(url).includes('traewelling')) {
        if (String(url).includes('autocomplete')) {
          return Promise.resolve(json({ data: [{ id: 1 }] }))
        }
        if (String(url).includes('/v1/station/')) {
          return Promise.resolve(
            json({
              data: [
                {
                  line: { name: 'RE 1' },
                  plannedWhen: new Date(1734000000000).toISOString(),
                  tripId: 'motis-trip'
                }
              ]
            })
          )
        }
        if (String(url).includes('/v1/trains/trip')) {
          return Promise.resolve(
            json({
              data: {
                lineName: 'RE 1',
                stopovers: [
                  {
                    arrivalPlanned: '2024-12-12T09:00:00+00:00',
                    departurePlanned: '2024-12-12T09:05:00+00:00',
                    station: { id: 1, name: 'Essen Hbf' }
                  },
                  {
                    arrivalPlanned: '2024-12-12T09:20:00+00:00',
                    departurePlanned: '2024-12-12T09:22:00+00:00',
                    station: { id: 2, name: 'Bochum Hbf' }
                  }
                ],
                tripId: 'motis-journey-id'
              }
            })
          )
        }
        return Promise.resolve(json({ data: { status: { id: 7 } } }))
      }
      if (String(url).includes('api.transitous.org')) {
        // No matching stop: the MOTIS ref stays null.
        return Promise.resolve(
          json({
            legs: [
              {
                from: { name: 'Somewhere Else', stopId: 'x' },
                intermediateStops: [],
                to: { name: 'Nowhere', stopId: 'y' }
              }
            ]
          })
        )
      }
      bodies.push(JSON.parse(String(init?.body)))
      return Promise.resolve(json({ success: true }))
    })
    const results = await checkinLeg(
      {
        travelynx: TRAVELYNX,
        trawelling: TRAWELLING
      } as any,
      leg as any
    )
    expect(results.travelynx?.ok).toBe(true)
    // IRIS body: type/number and station names, no MOTIS fields.
    expect(bodies[0]).toEqual({
      action: 'checkin',
      fromStation: 'Essen Hbf',
      token: '12-abc',
      toStation: 'Bochum Hbf',
      train: { no: '1', type: 'RE' }
    })
  })
})

describe('util > checkin > undo', () => {
  it('deletes the Träwelling status by id with the Bearer token', async () => {
    const calls: { init?: RequestInit; url: string }[] = []
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      calls.push({ init, url })
      return Promise.resolve({ ok: true, status: 204 } as any)
    })
    const result = await deleteTrawellingStatus(TRAWELLING as any, '9779028')
    expect(result.ok).toBe(true)
    expect(calls[0].url).toBe('https://traewelling.de/api/v1/status/9779028')
    expect(calls[0].init?.method).toBe('DELETE')
    expect((calls[0].init?.headers as any).Authorization).toBe(
      `Bearer ${TOKEN}`
    )
  })

  it('sends travelynx an undo action', async () => {
    const calls: { init?: RequestInit; url: string }[] = []
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      calls.push({ init, url })
      return Promise.resolve(json({ success: true }))
    })
    const result = await travelynxUndo(TRAVELYNX as any)
    expect(result.ok).toBe(true)
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      action: 'undo',
      token: '12-abc'
    })
  })

  it('takes a whole round back, both services', async () => {
    const urls: string[] = []
    global.fetch = jest.fn((url: string) => {
      urls.push(String(url))
      if (String(url).includes('status')) {
        return Promise.resolve({ ok: true, status: 204 } as any)
      }
      return Promise.resolve(json({ success: true }))
    })
    const results = await undoCheckins(
      { travelynx: TRAVELYNX, trawelling: TRAWELLING } as any,
      { travelynx: true, trawellingStatusId: '42' }
    )
    expect(results.trawelling?.ok).toBe(true)
    expect(results.travelynx?.ok).toBe(true)
    expect(urls.some((u) => u.endsWith('/v1/status/42'))).toBe(true)
    expect(urls.some((u) => u.includes('travelynx.de/api/v1/travel'))).toBe(
      true
    )
  })
})

describe('util > checkin > station name matching', () => {
  it('normalizes accents, case, punctuation and parentheticals', () => {
    expect(normalizeStationName('Épinay-sur-Orge')).toBe('epinay sur orge')
    expect(normalizeStationName('Longjumeau (RER)')).toBe('longjumeau')
    expect(normalizeStationName('Paris Bibliothèque François Mitterrand')).toBe(
      'paris bibliotheque francois mitterrand'
    )
  })

  it('matches the services own wordings of the same station', () => {
    // Rider report 2026-12-08: "Longjumeau → Épinay-sur-Orge is not part of
    // the T12 journey found" although the trip serves both.
    expect(stationNamesMatch('Longjumeau', 'Longjumeau (RER)')).toBe(true)
    expect(stationNamesMatch('Épinay-sur-Orge', 'Épinay sur Orge (RER)')).toBe(
      true
    )
    expect(
      stationNamesMatch(
        'Bibliothèque François Mitterrand',
        'Paris Bibliothèque François Mitterrand'
      )
    ).toBe(true)
    expect(stationNamesMatch('Longjumeau', 'Épinay-sur-Orge')).toBe(false)
    // Containment must not equate two different stations sharing a prefix.
    expect(stationNamesMatch('Bibliothèque', 'Bibliothèque Municipale')).toBe(
      false
    )
  })

  it('checks in when the services name the stopovers differently', async () => {
    const bodies: any[] = []
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      if (String(url).includes('autocomplete')) {
        const station = String(url).includes('Pinay')
          ? { id: 9, name: 'Épinay sur Orge (RER)' }
          : { id: 8, name: 'Longjumeau (RER)' }
        return Promise.resolve(json({ data: [station] }))
      }
      if (String(url).includes('/v1/station/')) {
        return Promise.resolve(
          json({
            data: [
              {
                line: { name: 'T12' },
                plannedWhen: new Date(1734000000000).toISOString(),
                tripId: 't12-motis'
              }
            ]
          })
        )
      }
      if (String(url).includes('/v1/trains/trip')) {
        return Promise.resolve(
          json({
            data: {
              lineName: 'T12',
              stopovers: [
                {
                  arrivalPlanned: '2024-12-12T09:00:00+00:00',
                  departurePlanned: '2024-12-12T09:05:00+00:00',
                  station: { id: 7, name: 'Massy - Palaiseau' }
                },
                {
                  arrivalPlanned: '2024-12-12T09:10:00+00:00',
                  departurePlanned: '2024-12-12T09:12:00+00:00',
                  station: { id: 8, name: 'Longjumeau (RER)' }
                },
                {
                  arrivalPlanned: '2024-12-12T09:20:00+00:00',
                  departurePlanned: '2024-12-12T09:22:00+00:00',
                  station: { id: 9, name: 'Épinay sur Orge (RER)' }
                }
              ],
              tripId: 't12-internal'
            }
          })
        )
      }
      bodies.push(JSON.parse(String(init?.body)))
      return Promise.resolve(json({ data: { status: { id: 7 } } }))
    })
    const result = await trawellingCheckin(
      TRAWELLING as any,
      {
        from: { name: 'Longjumeau' },
        mode: 'TRAM',
        routeShortName: 'T12',
        startTime: 1734000000000,
        to: { name: 'Épinay-sur-Orge' }
      } as any
    )
    expect(result.ok).toBe(true)
    expect(bodies[0]).toMatchObject({
      destination: 9,
      start: 8,
      tripId: 't12-internal'
    })
  })

  it('resolves the MOTIS stop id for a differently worded stop', async () => {
    global.fetch = jest.fn((url: string) => {
      if (String(url).includes('api/v6/trip')) {
        return Promise.resolve(
          json({
            legs: [
              {
                from: { name: 'Longjumeau (RER)', stopId: 'fr-t12-longjumeau' },
                intermediateStops: [],
                to: { name: 'Épinay sur Orge (RER)', stopId: 'fr-t12-epinay' }
              }
            ]
          })
        )
      }
      throw new Error('unexpected call')
    })
    const stopId = await resolveMotisStopId('t12-journey', 'Longjumeau')
    expect(stopId).toBe('fr-t12-longjumeau')
  })
})

describe('util > checkin > ambiguous station names', () => {
  it('tries every autocomplete candidate when the first board misses the line', async () => {
    // Rider report 2026-12-08: the leg boards the métro 6 at "Bel-Air",
    // but the first autocomplete candidate is another Bel-Air whose
    // departures board shows no "6".
    const boards: string[] = []
    const bodies: any[] = []
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      if (String(url).includes('/v1/trains/station/autocomplete/')) {
        return Promise.resolve(
          json({
            data: [
              { id: 501, name: 'Bel-Air (Rennes)' },
              { id: 502, name: 'Bel-Air (Paris)' }
            ]
          })
        )
      }
      if (String(url).includes('/v1/station/')) {
        boards.push(String(url))
        // The wrong Bel-Air only shows a bus line; the Paris one the métro.
        const data = String(url).includes('/v1/station/501/departures')
          ? [
              {
                line: { name: '57' },
                plannedWhen: new Date(1734000000000).toISOString(),
                tripId: 'bus-57'
              }
            ]
          : [
              {
                line: { name: '6' },
                plannedWhen: new Date(1734000000000).toISOString(),
                tripId: 'metro-6'
              }
            ]
        return Promise.resolve(json({ data }))
      }
      if (String(url).includes('/v1/trains/trip')) {
        return Promise.resolve(
          json({
            data: {
              lineName: '6',
              stopovers: [
                {
                  arrivalPlanned: '2024-12-12T09:00:00+00:00',
                  departurePlanned: '2024-12-12T09:05:00+00:00',
                  station: { id: 502, name: 'Bel-Air (Paris)' }
                },
                {
                  arrivalPlanned: '2024-12-12T09:20:00+00:00',
                  departurePlanned: '2024-12-12T09:22:00+00:00',
                  station: { id: 503, name: 'Charles de Gaulle - Étoile' }
                }
              ],
              tripId: 'metro-6-internal'
            }
          })
        )
      }
      bodies.push(JSON.parse(String(init?.body)))
      return Promise.resolve(json({ data: { status: { id: 7 } } }))
    })
    const result = await trawellingCheckin(
      TRAWELLING as any,
      {
        from: { name: 'Bel-Air' },
        mode: 'SUBWAY',
        routeShortName: '6',
        startTime: 1734000000000,
        to: { name: 'Charles de Gaulle - Étoile' }
      } as any
    )
    expect(boards).toHaveLength(2)
    expect(result.ok).toBe(true)
    expect(bodies[0]).toMatchObject({
      destination: 503,
      start: 502,
      tripId: 'metro-6-internal'
    })
  })
})
