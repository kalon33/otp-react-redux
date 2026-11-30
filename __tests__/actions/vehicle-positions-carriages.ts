import '../test-utils/mock-window-url'

import { getMockInitialState } from '../test-utils/mock-data/store'
import {
  getVehiclePositionsForRoute,
  resetVehiclePositionsCarriageSupport
} from '../../lib/actions/apiV2'

/**
 * The vehiclePositions query asks for the experimental carriage fields
 * (GTFS-RT multi_carriage_details). A server without them refuses the whole
 * query — and before the fallback, that refusal left the go-mode "which bus?"
 * prompt silently empty. The fields must also survive the rewrite into the
 * store: they are the live train length shown in Go Mode.
 */

const jsonResponse = (obj) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const jsonPromise: Promise<any> = Promise.resolve(obj)
  return {
    json: () => jsonPromise,
    ok: true,
    status: 200
  }
}

describe('actions > apiV2 > getVehiclePositionsForRoute', () => {
  beforeEach(() => {
    resetVehiclePositionsCarriageSupport()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(global as any).fetch = jest.fn()
  })

  const runAction = async (routeId: string) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const actions: any[] = []
    const state = getMockInitialState()
    const dispatch = (action: any) => {
      if (typeof action === 'function') return action(dispatch, () => state)
      actions.push(action)
      return action
    }
    dispatch(getVehiclePositionsForRoute(routeId))
    // The action's fetch/response/rewrite chain runs on promises and timers
    // (the request deadline, the JSON read); let them all settle.
    await new Promise((resolve) => setTimeout(resolve, 50))
    return {
      actions,
      bodies: (global.fetch as jest.Mock).mock.calls.map(
        (call: any[]) => JSON.parse(call[1].body).query
      )
    }
  }

  it('maps the live carriages and train length into the stored vehicles', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValue(
      jsonResponse({
        data: {
          route: {
            patterns: [
              {
                vehiclePositions: [
                  {
                    carriageCount: 3,
                    carriages: [
                      { carriageSequence: 1, label: 'Voiture 1' },
                      { carriageSequence: 2, label: 'Voiture 2' },
                      { carriageSequence: 3, label: 'Voiture 3' }
                    ],
                    label: '7104',
                    lat: 48.8,
                    lon: 2.3,
                    tripId: '1:trip',
                    vehicleId: '1:vehicle'
                  }
                ]
              }
            ]
          }
        }
      })
    )
    const { actions, bodies } = await runAction('1:route')

    expect(bodies[0]).toContain('carriageCount')
    const response = actions.find(
      (a: any) => a.type === 'REALTIME_VEHICLE_POSITIONS_RESPONSE'
    )
    expect(response).toBeDefined()
    expect(response.payload.vehicles).toHaveLength(1)
    expect(response.payload.vehicles[0].carriageCount).toBe(3)
    expect(response.payload.vehicles[0].carriages).toHaveLength(3)
    expect(response.payload.vehicles[0].carriages[1].label).toBe('Voiture 2')
  })

  it('falls back to a carriage-less query when the server refuses the fields', async () => {
    // First call: the server (any OTP predating multi-carriage support)
    // refuses the query on exactly those fields. Second call: the retry
    // without them succeeds and the rider still gets their vehicles.
    ;(global.fetch as jest.Mock)
      .mockResolvedValueOnce(
        jsonResponse({
          errors: [
            {
              message:
                "Validation error (FieldUndefined@[route/patterns/vehiclePositions/carriageCount]) : Field 'carriageCount' in type 'VehiclePosition' is undefined"
            }
          ]
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          data: {
            route: {
              patterns: [
                {
                  vehiclePositions: [
                    {
                      label: '7104',
                      lat: 48.8,
                      lon: 2.3,
                      tripId: '1:trip',
                      vehicleId: '1:vehicle'
                    }
                  ]
                }
              ]
            }
          }
        })
      )

    const { actions, bodies } = await runAction('1:route')

    expect(global.fetch).toHaveBeenCalledTimes(2)
    expect(bodies).toHaveLength(2)
    expect(bodies[0]).toContain('carriageCount')
    expect(bodies[1]).not.toContain('carriageCount')
    expect(bodies[1]).not.toContain('carriages')

    const responses = actions.filter(
      (a: any) => a.type === 'REALTIME_VEHICLE_POSITIONS_RESPONSE'
    )
    // The interim empty dispatch is carried by the reducer's empty-poll
    // guard; the retry delivers the real vehicles.
    expect(responses[responses.length - 1].payload.vehicles).toHaveLength(1)
    expect(responses[responses.length - 1].payload.vehicles[0].vehicleId).toBe(
      '1:vehicle'
    )
  })
})
