import '../../test-utils/mock-window-matchMedia'
import '../../test-utils/mock-window-url'
import { readFileSync } from 'fs'
import path from 'path'

import yaml from 'js-yaml'

import {
  getMockInitialState,
  mockWithProvider
} from '../../test-utils/mock-data/store'
import TransitProgress from '../../../lib/components/go-mode/TransitProgress'

// Jest maps i18n/*.yml to {}, so read the shipped English copy.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function flatten(node: any, prefix = '', out: Record<string, string> = {}) {
  Object.entries(node || {}).forEach(([key, value]) => {
    const id = prefix ? `${prefix}.${key}` : key
    if (typeof value === 'string') out[id] = value
    else flatten(value, id, out)
  })
  return out
}
const messages = flatten(
  yaml.load(
    readFileSync(path.join(__dirname, '../../../i18n/en-US.yml'), 'utf8')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ) as any
)

const LEG = {
  endTime: 1764073200000,
  from: { lat: 48.8308, lon: 2.3839, name: 'Picpus' },
  mode: 'SUBWAY',
  realtimeState: 'UPDATED',
  route: { id: 'IDFM:6', shortName: '6', type: 1 },
  routeId: 'IDFM:6',
  routeShortName: '6',
  startTime: 1764072000000,
  to: { lat: 48.8253, lon: 2.3669, name: 'Bercy' },
  transitLeg: true,
  tripId: 'IDFM:6:trip1'
}

const VEHICLE = {
  carriageCount: 6,
  carriages: [
    {
      carriageSequence: 1,
      id: 'IDFM:1001-1',
      label: '1',
      occupancyPercentage: 88,
      occupancyStatus: 'STANDING_ROOM_ONLY'
    },
    {
      carriageSequence: 3,
      id: 'IDFM:1001-3',
      label: '3',
      occupancyPercentage: 21,
      occupancyStatus: 'MANY_SEATS_AVAILABLE'
    },
    {
      // No occupancy published for this carriage: ignored, not a crash.
      carriageSequence: 5,
      id: 'IDFM:1001-5',
      label: '5'
    }
  ],
  tripId: 'IDFM:6:trip1',
  vehicleId: 'IDFM:1001'
}

/**
 * Rider report 2026-12-04: no crowding ("affluence") indication anywhere on
 * an IDFM trip. The per-carriage occupancy (GTFS-RT multi_carriage_details)
 * is fetched and typed but was never rendered; the transit card now names the
 * least busy carriage with its fill percentage.
 */
describe('Go Mode transit card > live carriage occupancy', () => {
  it('names the least busy carriage of the leg vehicle', () => {
    const state = getMockInitialState()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const otp = state.otp as any
    otp.goMode = {
      ...(otp.goMode || {}),
      progress: { currentLegIndex: 0 }
    }
    otp.transitIndex = {
      ...(otp.transitIndex || {}),
      routes: {
        ...(otp.transitIndex?.routes || {}),
        'IDFM:6': { vehicles: [VEHICLE] }
      }
    }
    const { wrapper } = mockWithProvider(
      TransitProgress,
      {
        leg: LEG,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        progress: {
          currentLegIndex: 0,
          currentTime: new Date(LEG.startTime),
          plannedDepartureTime: LEG.startTime,
          status: 'onTime',
          timeRemaining: 600,
          timeUntilNextDeparture: 300
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } as any
      },
      state,
      messages
    )
    const text = wrapper.text()
    expect(text).toContain('Least busy: car 3 (21% full)')
    // The train length line rides along.
    expect(text).toContain('Train of 6 carriages')
    wrapper.unmount()
  })

  it('renders no occupancy line when the feed publishes none', () => {
    const state = getMockInitialState()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const otp = state.otp as any
    otp.goMode = {
      ...(otp.goMode || {}),
      progress: { currentLegIndex: 0 }
    }
    otp.transitIndex = {
      ...(otp.transitIndex || {}),
      routes: {
        ...(otp.transitIndex?.routes || {}),
        'IDFM:6': {
          vehicles: [
            {
              carriageCount: 6,
              carriages: [],
              tripId: 'IDFM:6:trip1',
              vehicleId: 'IDFM:1001'
            }
          ]
        }
      }
    }
    const { wrapper } = mockWithProvider(
      TransitProgress,
      {
        leg: LEG,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        progress: {
          currentLegIndex: 0,
          currentTime: new Date(LEG.startTime),
          plannedDepartureTime: LEG.startTime,
          status: 'onTime',
          timeRemaining: 600,
          timeUntilNextDeparture: 300
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } as any
      },
      state,
      messages
    )
    expect(wrapper.text()).not.toContain('Least busy')
    wrapper.unmount()
  })
})
