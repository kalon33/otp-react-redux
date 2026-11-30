import '../../test-utils/mock-window-url'
import React from 'react'

import {
  getMockInitialState,
  mockWithProvider
} from '../../test-utils/mock-data/store'
import { viewTripFromItinerary } from '../../../lib/actions/ui'
import GoModeTripViewer from '../../../lib/components/go-mode/GoModeTripViewer'

// The trip viewer itself is the app's own component and is exercised by its own
// tests; what is under test here is that a trip tapped mid-ride reaches it
// INSIDE the Go Mode layer instead of behind it. Mounting the real one would
// fire its trip lookup on mount.
jest.mock('../../../lib/components/viewers/trip-viewer', () => {
  const StubTripViewer = () => <div className="stub-trip-viewer">trip</div>
  return { __esModule: true, default: StubTripViewer }
})

function stateWith({ backgrounded = false, goModeActive = false } = {}) {
  const state = getMockInitialState()
  // getMockInitialState leaves `router` as the reducer function;
  // setMainPanelContent and setViewedTrip read location.pathname off it.
  ;(state as any).router = { location: { pathname: '/', search: '' } }
  state.otp.goMode = {
    ...(state.otp.goMode || {}),
    isActive: goModeActive,
    ui: { ...((state.otp.goMode as any)?.ui || {}), backgrounded }
  } as any
  return state
}

const PAYLOAD = { tripId: '1:trip' }

function run(state: any) {
  const actions: any[] = []
  const dispatch = (action: any) => {
    // setViewedTrip and setMainPanelContent are thunks of their own.
    if (typeof action === 'function') {
      action(dispatch, () => state)
      return
    }
    actions.push(action)
  }
  viewTripFromItinerary(PAYLOAD)(dispatch, () => state)
  return actions
}

/**
 * The leg's "View trip" ("info trajet") tap was landing where the rider could
 * not see it — Go Mode is a fixed full-screen layer and the desktop layout does
 * not render the main panel at all while a trip runs — and it latched the main
 * panel on the trip viewer, so every later tap hit the setMainPanelContent
 * guard ("Attempt to route from 9 to 9. Doing nothing").
 */
describe('lib > actions > viewTripFromItinerary', () => {
  it('opens the trip in the Go Mode layer while a trip is running', () => {
    const actions = run(stateWith({ goModeActive: true }))
    const viewed = actions.find((a: any) => a.type === 'SET_VIEWED_TRIP')
    expect(viewed).toBeDefined()
    expect(viewed.payload.tripId).toBe('1:trip')
    expect(viewed.payload.inGoMode).toBe(true)
  })

  // The latched panel was the bug: leaving the main panel out of it keeps the
  // app's own trip viewer working when the ride is over.
  it('neither sets the main panel nor re-routes the URL mid-ride', () => {
    const types = run(stateWith({ goModeActive: true })).map((a: any) => a.type)
    expect(types).not.toContain('SET_MAIN_PANEL_CONTENT')
    expect(types).not.toContain('@@router/CALL_HISTORY_METHOD')
  })

  it('is unchanged outside a trip — still the full-screen trip viewer', () => {
    const types = run(stateWith({ goModeActive: false })).map(
      (a: any) => a.type
    )
    expect(types).toContain('SET_VIEWED_TRIP')
    expect(types).toContain('SET_MAIN_PANEL_CONTENT')
    expect(types).toContain('@@router/CALL_HISTORY_METHOD')
  })

  // Backgrounded means the rider stepped out to the planner on purpose; the
  // full-screen viewer is reachable again, so nothing is special-cased.
  it('is unchanged while the trip is backgrounded', () => {
    const types = run(
      stateWith({ backgrounded: true, goModeActive: true })
    ).map((a: any) => a.type)
    expect(types).toContain('SET_MAIN_PANEL_CONTENT')
  })
})

describe('components > go-mode > GoModeTripViewer', () => {
  const render = (viewedTrip: any) => {
    const state = stateWith({ goModeActive: true })
    state.otp.ui.viewedTrip = viewedTrip
    return mockWithProvider(GoModeTripViewer, {}, state)
  }

  it('shows the trip over the ride', () => {
    const { wrapper } = render({ inGoMode: true, tripId: '1:trip' })
    expect(wrapper.find('.stub-trip-viewer')).toHaveLength(1)
    expect(wrapper.text()).toContain('Trip details')
  })

  it('stays out of the way of a trip opened from the app menu', () => {
    const { wrapper } = render({ tripId: '1:trip' })
    expect(wrapper.find('.stub-trip-viewer')).toHaveLength(0)
  })

  it('renders nothing when no trip is being viewed', () => {
    const { wrapper } = render(null)
    expect(wrapper.find('.stub-trip-viewer')).toHaveLength(0)
  })

  it('closing it clears the viewed trip rather than ending the ride', () => {
    const state = stateWith({ goModeActive: true })
    state.otp.ui.viewedTrip = { inGoMode: true, tripId: '1:trip' }
    const { store, wrapper } = mockWithProvider(GoModeTripViewer, {}, state)
    wrapper.find('.go-mode-trip-overlay').first().simulate('click')
    const cleared = store
      .getActions()
      .find((a: any) => a.type === 'SET_VIEWED_TRIP')
    expect(cleared).toBeDefined()
    expect(cleared.payload).toBeNull()
  })
})
