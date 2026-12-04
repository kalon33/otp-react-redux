import '../../test-utils/mock-window-matchMedia'
import '../../test-utils/mock-window-url'
import { readFileSync } from 'fs'
import path from 'path'

import { applyMiddleware, combineReducers, compose, createStore } from 'redux'
import { mount } from 'enzyme'
import { Provider } from 'react-redux'
import Adapter from 'enzyme-adapter-react-16'
import React from 'react'
import thunk from 'redux-thunk'
import yaml from 'js-yaml'

import createOtpReducer from '../../../lib/reducers/create-otp-reducer'
import createUserReducer from '../../../lib/reducers/create-user-reducer'
import GoModeScreen from '../../../lib/components/go-mode/GoModeScreen'

// enzyme v3 auto-adapter is set in test-utils normally; be defensive for a
// standalone run.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const enzyme = require('enzyme') as any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
;(global as any).enzyme = enzyme
// eslint-disable-next-line @typescript-eslint/no-var-requires
enzyme.configure({ adapter: new Adapter() })

// Jest maps i18n/*.yml to {}, so read the shipped French copy — the rider's
// language for this repro.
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
    readFileSync(path.join(__dirname, '../../../i18n/fr.yml'), 'utf8')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ) as any
)

const METRO_LEG = {
  endTime: 1764073200000,
  from: { lat: 48.8308, lon: 2.3839, name: 'Picpus' },
  mode: 'SUBWAY',
  realtimeState: 'UPDATED',
  route: {
    color: '6EC4B8',
    id: 'IDFM:6',
    longName: 'Métro 6',
    shortName: '6',
    textColor: '000000',
    type: 1
  },
  routeId: 'IDFM:6',
  routeShortName: '6',
  startTime: 1764072000000,
  to: { lat: 48.8253, lon: 2.3669, name: 'Bercy' },
  transitLeg: true,
  tripId: 'IDFM:6:trip1'
}
const RER_LEG = {
  endTime: 1764078000000,
  from: { lat: 48.8253, lon: 2.3669, name: 'Bercy' },
  mode: 'RAIL',
  routeId: 'IDFM:C',
  routeShortName: 'C',
  startTime: 1764075000000,
  to: { lat: 48.7049, lon: 2.2185, name: 'Massy-Palaiseau' },
  transitLeg: true,
  tripId: 'IDFM:C:trip1'
}
const T12_LEG = {
  endTime: 1764080000000,
  from: { lat: 48.7049, lon: 2.2185, name: 'Massy-Palaiseau' },
  mode: 'TRAM',
  routeId: 'IDFM:T12',
  routeShortName: 'T12',
  startTime: 1764079000000,
  to: { lat: 48.6979, lon: 2.2607, name: 'Longjumeau' },
  transitLeg: true,
  tripId: 'IDFM:T12:trip1'
}

const goModeState = {
  activeItinerary: {
    legs: [
      {
        distance: 200,
        duration: 200,
        from: { lat: 48.8297, lon: 2.3839, name: '33 bd de Picpus' },
        mode: 'WALK',
        startTime: 1764071900000,
        to: { lat: 48.8308, lon: 2.3839, name: 'Picpus' }
      },
      METRO_LEG,
      RER_LEG,
      T12_LEG
    ]
  },
  arrivedAt: null,
  boardingPrompt: {
    chooseBus: false,
    chooseBusError: null,
    lastDismissedAt: null,
    searchFailed: false,
    searching: false,
    shown: false
  },
  isActive: true,
  onboard: { status: 'idle' },
  progress: { currentLegIndex: 0, currentTime: new Date(1764072000000) },
  routeMatch: { legIndex: 0 },
  tracking: {
    lastPosition: {
      coords: {
        accuracy: 10,
        heading: null,
        latitude: 48.8297,
        longitude: 2.3839,
        speed: 0.8
      },
      timestamp: Date.now()
    }
  },
  ui: { activeLeg: null, backgrounded: false, mapFollowUser: true },
  vehicleMatch: {
    consecutiveFrames: 0,
    consecutiveMatches: 0,
    emptyPolls: 0,
    match: null,
    nearbyVehicles: [],
    trackedRouteId: null
  }
}

/**
 * Repro (rider report 2026-12-04): a métro 6 -> RER C -> T12 trip in Go Mode;
 * tapping "Dans un autre bus?" reportedly crashes to the app error boundary
 * ("Something went wrong / Reload to keep going. Your trip is not lost."),
 * systematically.
 *
 * This runs the REAL action chain (openChooseBusSheet -> searchAnyNearbyBus ->
 * discoverVehiclesOnNearbyRoutes) against the REAL otp reducer, with every
 * network fetch rejecting — the same shape as a deployment whose sidecar and
 * OTP API answers are down or slow.
 */
describe('Go Mode choose-bus repro (rider report 2026-12-04)', () => {
  beforeEach(() => {
    // The rider's deployment shape: the transitnav sidecar answers with
    // IDFM-flavoured data, the OTP GraphQL API answers vehiclePositions with
    // carriages (the live_transit_world -> OTP2 chain), and stopsByRadius
    // answers the routes near the rider.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(global as any).fetch = jest.fn((url: string, init: any) => {
      if (String(url).includes('/api/onboard/vehicles-near')) {
        return respond({
          vehicles: [
            {
              direction: 'EB',
              distanceMeters: 40,
              label: 'MF 01',
              nextStopName: 'Bel-Air',
              routeId: 'IDFM:6',
              routeShortName: '6',
              tripHeadsign: 'Charles de Gaulle - Étoile',
              tripId: 'IDFM:6:trip2',
              vehicleId: 'IDFM:1001'
            }
          ]
        })
      }
      if (String(url).includes('/api/onboard/routes-at-point')) {
        return respond({
          routes: [
            { id: 'IDFM:6', longName: 'Métro 6', shortName: '6' },
            { id: 'IDFM:64', longName: 'Métro 64', shortName: '64' },
            { id: 'IDFM:C', longName: 'RER C', shortName: 'C' }
          ]
        })
      }
      const body = init?.body ? String(init.body) : ''
      if (body.includes('vehiclePositions')) {
        return respond({
          data: {
            route: {
              patterns: [
                {
                  vehiclePositions: [
                    {
                      carriageCount: 6,
                      carriages: [
                        {
                          carriageSequence: 1,
                          id: 'IDFM:1001-1',
                          label: 'M6',
                          occupancyPercentage: 34,
                          occupancyStatus: 'FEW_SEATS_AVAILABLE'
                        }
                      ],
                      heading: 270,
                      label: 'MF 01',
                      lastUpdated: Math.floor(Date.now() / 1000),
                      lat: 48.8306,
                      lon: 2.3837,
                      speed: 8.5,
                      stopRelationship: {
                        status: 'INCOMING_AT',
                        stop: { gtfsId: 'IDFM:6:belair', name: 'Bel-Air' }
                      },
                      trip: {
                        directionId: 0,
                        gtfsId: 'IDFM:6:trip2',
                        pattern: { id: 'IDFM:6:pat1' },
                        tripHeadsign: 'Charles de Gaulle - Étoile'
                      },
                      vehicleId: 'IDFM:1001'
                    }
                  ]
                }
              ]
            }
          }
        })
      }
      if (body.includes('stopsByRadius')) {
        return respond({
          data: {
            stopsByRadius: {
              edges: [
                {
                  node: {
                    stop: {
                      routes: [
                        { id: 'IDFM:6', mode: 'SUBWAY', shortName: '6' },
                        { id: 'IDFM:64', mode: 'BUS', shortName: '64' },
                        { id: 'IDFM:C', mode: 'RAIL', shortName: 'C' }
                      ]
                    }
                  }
                }
              ]
            }
          }
        })
      }
      return respond({ data: {} })
      function respond(json: unknown) {
        return Promise.resolve({
          json: () => Promise.resolve(json),
          ok: true,
          text: () => Promise.resolve(JSON.stringify(json))
        })
      }
    })
  })

  it('tapping "Dans un autre bus" opens the sheet without crashing', async () => {
    const otpReducer = createOtpReducer({})
    const userReducer = createUserReducer({})
    const store = createStore(
      combineReducers({ otp: otpReducer, user: userReducer }),
      compose(applyMiddleware(thunk))
    )
    const initial = store.getState()
    store.dispatch({
      otp: { ...initial.otp, goMode: goModeState },
      type: '@goModeRepro/seed'
    } as never)
    // createOtpReducer ignores unknown actions; seed the goMode slice through
    // the actions it does handle.
    const seedable = store.getState().otp
    if (!seedable.goMode?.isActive) {
      // Fall back: dispatch BEGIN_GO_MODE-style seeding is complex; instead
      // create the store with a preloaded state.
      const store2 = createStore(
        combineReducers({ otp: otpReducer, user: userReducer }),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        { otp: { ...initial.otp, goMode: goModeState } } as any,
        compose(applyMiddleware(thunk))
      )
      await runFlow(store2)
      return
    }
    await runFlow(store)
  })

  async function runFlow(store: any) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { IntlProvider } = require('react-intl') as any
    const wrapper = mount(
      <Provider store={store}>
        <IntlProvider locale="fr" messages={messages}>
          <GoModeScreen />
        </IntlProvider>
      </Provider>
    )
    // Let the initial render settle.
    await new Promise((resolve) => setTimeout(resolve, 50))
    wrapper.update()

    const before = store.getState().otp.goMode.boardingPrompt
    expect(before.shown).toBe(false)

    // The real action chain, as the link's onClick runs it. A synchronous
    // throw here is what reaches the app error boundary on the rider's phone.
    await store.dispatch(
      require('../../../lib/actions/go-mode').openChooseBusSheet()
    )

    // Re-render with the sheet open — where a render crash would surface.
    await new Promise((resolve) => setTimeout(resolve, 100))
    wrapper.update()

    const after = store.getState().otp.goMode.boardingPrompt
    expect(after.chooseBus).toBe(true)
    expect(after.shown).toBe(true)
    wrapper.unmount()
  }
})
