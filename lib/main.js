// FIRST, ahead of every other import: arm the boot crash path.
//
// ES module imports are evaluated in source order, and all of them before any
// statement in this file's body — so this is the only position from which a
// window `error` handler exists while the config, the store and the component
// tree are still being evaluated. `startDebugLog()` further down cannot cover
// that window, and its stream is buffered for 3 s besides, which is why the
// 2026-09-02 white screen (backlog 6.46) produced no telemetry at all.
import './util/debug-log-boot-install'
// import necessary React/Redux libraries
import { applyMiddleware, combineReducers, compose, createStore } from 'redux'
import { Provider } from 'react-redux'
// react/no-deprecated targets the React 18 client API which is absent here.
// eslint-disable-next-line react/no-deprecated
import { render } from 'react-dom'
import createLogger from 'redux-logger'
import React from 'react'
import ReactGA from 'react-ga'
import thunk from 'redux-thunk'
// import OTP-RR components
import { connectRouter, routerMiddleware } from 'connected-react-router'
import { createHashHistory } from 'history'

// CSS imports
import '../index.css'

// load the OTP configuration
import * as jsConfig from '../tmp/config.js'
// Loads a configuration JavaScript file from the /tmp folder that contains customizations.
import otpConfig from '../tmp/config.yml'

import {
  adoptSessionId,
  createDebugLogMiddleware,
  currentSessionId,
  recordSessionEvent,
  startDebugLog
} from './util/debug-log'
import {
  applyPendingBundleWhenSafe,
  beginGoModeQuietPeriod,
  confirmBundleHealthyWhenStable,
  getRunningBundle,
  noteGoModeActivity,
  recordNativeLaunch,
  restoreHashAfterBundleApply,
  watchForPendingBundle
} from './util/native-updates'
import { applyTnRootClasses } from './util/tn-root-classes'
import { applyTnThemePref } from './util/tn-theme'
import {
  beginGoMode,
  captureRerouteSnapshot,
  currentRiderPickedTripId,
  currentTransitionedLegIndex,
  replayTrip,
  reRouteFromCurrentPosition,
  resumeGoModeTrip,
  stopReplay
} from './actions/go-mode'
import {
  bootBroke,
  sealBootCrashCapture,
  sendBootSessionEvent
} from './util/debug-log-boot'
import {
  clearGoModeSession,
  loadGoModeSession,
  resumedDebugSessionId,
  saveGoModeSession,
  takeRejectedGoModeSession
} from './util/go-mode/session-persistence'
import { configureCarriageAdviceEndpoint } from './util/idfm-positionnement'
import { configurePushRelay } from './util/push-relay'
import { configureTravelynxRelay } from './util/checkin'
import { resumeAutoArm } from './actions/auto-arm'
import { setStorageFailureReporter } from './util/safe-storage'
import { startPlacesSync, watchPlacesWrites } from './actions/places-sync'
import Webapp from './app'

import {
  createCallTakerReducer,
  createOtpReducer,
  createUserReducer
} from './index'

// A localStorage write the device refused (full, blocked) no longer throws —
// util/safe-storage holds the value in memory for this session (75.12). Say so
// once in the record. Registered before the store is built, because the
// reducers write while it is; anything refused earlier is delivered now.
setStorageFailureReporter((fields) =>
  recordSessionEvent('STORAGE_WRITE_FAILED', fields)
)

// <html class="tn-mobile"> on the phone layout: the design-system hook for
// surfaces outside .otp.mobile (drawer portal, Go Mode, AppFrame pages) and the
// switch for the dark tokens. Before first render so nothing paints light first.
applyTnRootClasses()
// Then the rider's Appearance choice (Settings), which needs tn-mobile to be
// known: it pins data-theme on <html> before anything paints.
applyTnThemePref()

// If defined, plug custom plan query and query param injection into the redux config,
// so it is available from actions.
const processedConfig = jsConfig.configure(otpConfig)
otpConfig.api.planQuery = processedConfig.planQuery
otpConfig.api.getCustomQueryParams = processedConfig.getCustomQueryParams

// When a live_transit_world instance is configured, its carriage-position
// endpoint backs up the IDFM open-data advice resolution (util
// idfm-positionnement): one server request per leg, robust to an open-data
// portal that throttles the rider's browser.
configureCarriageAdviceEndpoint(otpConfig.carriageAdvice?.apiBaseUrl)

// The same live_transit_world instance relays travelynx check-ins: its API
// sends no CORS headers, so without the relay the browser's opaque request
// cannot tell a refused check-in from a successful one (util checkin).
configureTravelynxRelay(otpConfig.carriageAdvice?.apiBaseUrl)

// The same instance relays the planned-trip reminders by Web Push when the
// webapp is closed — its VAPID public key rides the config, and the relay
// endpoints stay unused (a silent no-op) without it.
configurePushRelay(
  otpConfig.carriageAdvice?.apiBaseUrl,
  otpConfig.carriageAdvice?.pushVapidPublicKey
)

// If the previous load swapped bundles under us, it parked the route it was
// on. Restore it BEFORE the history is created, so the router comes up on it
// rather than navigating to it: the native reload rebuilds the URL from
// protocol+host+path and drops the hash, which is where this app keeps every
// bit of its route state.
restoreHashAfterBundleApply()

const history = createHashHistory()

const middleware = [
  thunk,
  routerMiddleware(history), // for dispatching history actions
  // Stream the resolved action log + state digest to the server for diagnosis.
  // Placed after thunk so it records concrete plain actions, not thunk fns.
  createDebugLogMiddleware()
]

// check if webpack is being ran in development mode. If so, enable redux-logger
if (process.env.NODE_ENV === 'development') {
  middleware.push(createLogger())
}

// Suppress React warnings from external components (@opentripplanner/trip-form)
// that we cannot modify directly. These warnings are harmless but noisy.
// This applies to both development and production to reduce console noise.
const originalError = console.error
console.error = (...args) => {
  // Filter out React warnings from external components
  if (args.length >= 1 && typeof args[0] === 'string') {
    const message = args[0]

    // Suppress missing key warnings from external components
    if (
      message.includes(
        'Warning: Each child in a list should have a unique "key" prop'
      ) &&
      (message.includes('ModeSelector3') ||
        message.includes('AdvancedModeSubsettingsContainer') ||
        message.includes('FaresV2Table2'))
    ) {
      return
    }

    // Suppress non-boolean attribute warnings from external components
    if (
      message.includes(
        'Warning: Received `false` for a non-boolean attribute'
      ) &&
      (message.includes('role') || message.includes('title'))
    ) {
      return
    }

    // Suppress DOM nesting warnings from external components
    if (
      message.includes('Warning: validateDOMNesting') &&
      message.includes('<tr> cannot appear as a child of <table>')
    ) {
      return
    }

    // Suppress unmounted component state update warnings
    if (
      message.includes(
        "Warning: Can't perform a React state update on an unmounted component"
      )
    ) {
      return
    }

    // Suppress componentWillReceiveProps deprecation warnings from external components
    if (
      message.includes('componentWillReceiveProps has been renamed') &&
      message.includes('Overlay3')
    ) {
      return
    }
  }

  originalError(...args)
}

// set up the Redux store
const callTakerReducer = createCallTakerReducer(otpConfig)
const reducers = {
  otp: createOtpReducer(otpConfig),
  router: connectRouter(history),
  user: createUserReducer(otpConfig) // add optional initial query here
}
// Only include callTaker reducer if it is defined (i.e., if CALL_TAKER module is enabled)
if (callTakerReducer) {
  reducers.callTaker = callTakerReducer
}
const store = createStore(
  combineReducers(reducers),
  compose(applyMiddleware(...middleware))
)

// A saved trip the restore discarded as untrackable (75.11: no legs) — the
// rider is on the planner rather than a "Starting Trip…" screen that never
// ends. Read once, here: the refusal happened inside createStore above.
const rejectedGoModeSession = takeRejectedGoModeSession()
if (rejectedGoModeSession) {
  recordSessionEvent('GO_MODE_SESSION_REJECTED', rejectedGoModeSession)
}

// Is this app instance in the middle of a ride? A SAVED session counts as well
// as a live one: at boot the resume has not necessarily run yet, and a rider
// who force-quit mid-ride and reopened the app is mid-ride, not idle.
const isTripActive = () =>
  store.getState().otp?.goMode?.isActive === true || loadGoModeSession() != null

// What the bundle gate and the install hold need to know. Kept next to the
// store because both answers are about THIS app instance: whether a trip is
// running, and where a decision should be recorded.
const pendingBundleDeps = {
  isTripActive,
  onHoldChange: (event, fields) => recordSessionEvent(event, fields),
  onOutcome: (outcome, bundle) => {
    const fields = { bundle: bundle?.version ?? null, outcome }
    if (outcome === 'applied') {
      // The swap destroys this JS context within milliseconds, taking the
      // buffered stream's 3 s flush with it. Beacon this one.
      sendBootSessionEvent('bundle_apply', fields)
    } else {
      recordSessionEvent('bundle_apply', fields)
    }
  }
}

// Before the render, before the health gate, before the resume dispatch. The
// plugin runs `checkCancelDelay(.killed)` from its own `load()`
// (CapacitorUpdaterPlugin.java:934, .swift:460), so a process that was killed
// mid-ride comes back with NO hold — and a rider who reopens the app to check
// their bus and pockets it again would have the queued bundle installed on the
// spot. A boot that is picking a live trip back up closes that window first.
if (isTripActive()) noteGoModeActivity(pendingBundleDeps)

// Persist the in-progress Go Mode trip so a refresh or interruption resumes it
// instead of dropping the rider back to search. Only the durable trip data is
// saved (see session-persistence); GPS state recomputes on resume.
let lastGoMode
store.subscribe(() => {
  const goMode = store.getState().otp?.goMode
  if (goMode === lastGoMode) return
  const wasActive = lastGoMode?.isActive === true
  lastGoMode = goMode
  if (goMode?.isActive && goMode.activeItinerary) {
    saveGoModeSession(
      goMode,
      currentSessionId(),
      currentTransitionedLegIndex(),
      currentRiderPickedTripId()
    )
  } else if (!goMode?.isActive) {
    // Clear ONLY when the trip has genuinely ended. Active-without-itinerary
    // states (the "which bus am I on" discovery) must NOT wipe the
    // saved trip — that erased the resume data the moment the boarding sheet
    // opened, so any reload during it dropped the rider back to search.
    clearGoModeSession()
    // A trip ended — which is NOT yet the first safe moment. Applying here is
    // what 15.6 was: on 2026-09-13 this line installed 2026.0913.2 18 ms after
    // endGoMode released the hold, while the rider was standing on a train
    // between two onboard flows. So start the quiet period instead, and hand
    // it the apply to run at the far end of it: no Go Mode for
    // GO_MODE_QUIET_PERIOD_MS, and a bundle held all ride finally lands
    // without the rider ever having to relaunch.
    if (wasActive) {
      beginGoModeQuietPeriod({
        ...pendingBundleDeps,
        onQuiet: () => applyPendingBundleWhenSafe(pendingBundleDeps)
      })
    }
  }
})

// Backlog 28.1 (+ 58.2 saved route sets): every change to the rider's places
// is beaconed and copied to the server — see watchPlacesWrites.
watchPlacesWrites(store)

// Expose the store in dev so the GPS-simulation harness (scripts/sim) and the
// browser console can drive/inspect Go Mode without a phone.
if (process.env.NODE_ENV !== 'production') {
  window.store = store

  // Trip replay harness — drive a recorded Go Mode trip fully offline &\n  // deterministically for development/verification (see
  // lib/util/go-mode/replay/). Available before any trip starts, unlike the
  // in-trip __startGpsSimulation hooks.
  //   const fx = await window.__loadFixture('/path/to/fixture.json')
  //   window.__replayTrip(fx, { speedMultiplier: 8 })
  //   window.__replayState()   // inspect goMode state for assertions
  //   window.__stopReplay()
  window.__replayTrip = (fixture, opts) =>
    store.dispatch(replayTrip(fixture, opts))
  window.__stopReplay = () => store.dispatch(stopReplay())
  window.__replayState = () => store.getState().otp?.goMode
  window.__loadFixture = (url) =>
    fetch(url, { credentials: 'same-origin' }).then((r) => r.json())

  // Drive Go Mode directly for development: start a trip on an itinerary, and
  // fire the mid-trip "find another way" reroute at any moment (replay or live).
  window.__beginGoMode = (itinerary) => store.dispatch(beginGoMode(itinerary))
  window.__reRoute = (opts) => store.dispatch(reRouteFromCurrentPosition(opts))
  window.__captureRerouteSnapshot = () =>
    store.dispatch(captureRerouteSnapshot())
}

// Diagnostics streaming (errors + action log) is OPT-IN per device: this is a
// no-op unless localStorage.otpDebugLog === '1' (the app-menu "Share
// diagnostics" toggle, or ?debugLog=1). Best-effort once enabled.
startDebugLog()

// render the app
render(
  <Provider store={store}>
    <Webapp />
  </Provider>,
  document.getElementById('main')
)

// Tell the native shell this bundle came up — but only once it has actually
// STAYED up, and before the plugin's rollback timer expires (see
// util/native-updates). Confirming on the line after render() is what pinned
// 2026.0902.3 onto the phone: the first synchronous pass returned, so the
// bundle was pronounced healthy, and the render throw that unmounted the whole
// tree a moment later arrived too late to matter. No-op in a browser and in a
// store build that has taken no update.
confirmBundleHealthyWhenStable({
  // The boot listeners were armed at this file's first import, so they have
  // seen everything since module evaluation — including a throw out of
  // render(), which is where 2026.0902.3 died and which listeners installed on
  // this line could never see. Passing the reader also means there is exactly
  // ONE pair of window error listeners doing this job.
  brokeDuringBoot: bootBroke,
  onVerdict: (verdict) => {
    // Into the ordinary stream, so a healthy boot is recorded cheaply...
    recordSessionEvent('bundle_health', verdict)
    if (verdict.confirmed) {
      // ...and once the bundle is pronounced healthy the crash path stands
      // down: from here on an error is an ordinary in-app error and the
      // buffered stream (running by now) is the right, cheaper place for it.
      sealBootCrashCapture()
    } else {
      // A WITHHELD verdict is the incident case: the app is probably blank,
      // the rider is about to force-quit, and a buffered entry waiting on the
      // 3 s interval dies with the webview. Beacon it as well — the sink
      // dedupes on entry id, and these two carry different ids on purpose, so
      // the record shows both that the verdict was reached and that it
      // survived by the path that does not need the app to stay alive.
      sendBootSessionEvent('bundle_health', verdict)
    }
    // A confirmed bundle is the ONLY footing from which it is safe to hop to
    // another one: the plugin rolls back to the last bundle that called
    // notifyAppReady, so swapping before this point would leave the rollback
    // pointing at something we never proved. First safe moment of the boot.
    if (verdict.confirmed) applyPendingBundleWhenSafe(pendingBundleDeps)
  }
})

// ...and keep watching. The plugin applies a bundle inside the launch that
// downloads it only for the FIRST update check of a process; anything
// published while the app is already running is merely queued, and this app
// holds a process open for days on a background-location session. See
// util/native-updates for the read of the 8.51.15 source.
watchForPendingBundle(pendingBundleDeps)

// Recorded independently of that verdict: which bundle produced a given ride
// log is otherwise unknowable once updates stop being tied to store builds,
// and a bundle we are about to ROLL BACK is precisely the one whose log is
// worth having.
getRunningBundle().then((bundle) => {
  if (bundle?.version) {
    recordSessionEvent('bundle', bundle)
  }
})

// How the native shell launched this process: phone locked since boot or not,
// seconds since the phone booted, why iOS started us, and whether Capgo's
// Keychain id could be read (backlog 44.1). Sent as a beacon so it survives a
// launch that dies within seconds; falls back to the buffered stream if the
// beacon is refused. Nothing at all in a browser or on an older shell.
recordNativeLaunch((event, fields) => {
  if (!sendBootSessionEvent(event, fields)) recordSessionEvent(event, fields)
})

// What the phone holds at this launch (the boot PLACES_STATE beacon, after
// loadUserFromLocalStorage has run inside createStore), then the server copy
// merged back in wherever a key came up missing or empty. Never throws; a
// failed GET leaves local state alone. Backlog 28.1.
store.dispatch(startPlacesSync())

// If a Go Mode trip was restored from storage (create-otp-reducer set it
// active), resume it — the state is already in place; this marks the resume in
// the record and (re)starts GPS and vehicle polling so progress recomputes.
const restoredGoMode = store.getState().otp?.goMode
if (restoredGoMode?.isActive && restoredGoMode.activeItinerary) {
  // BEFORE the resume marker, so the marker itself is the first thing written
  // under the id the ride has been recording under all along. One ride that the
  // app re-mounted inside is one ride in the log, not two — which is what
  // ride-watch's per-trip state and page budget are counted against.
  adoptSessionId(resumedDebugSessionId())
  store.dispatch(resumeGoModeTrip())
} else if (restoredGoMode?.arm) {
  // ...or, with no trip to resume, a trip armed to start when the rider
  // leaves (65.2 B4) gets its watcher back until it lapses.
  store.dispatch(resumeAutoArm())
}

// analytics
if (
  process.env.NODE_ENV !== 'development' &&
  otpConfig.analytics &&
  otpConfig.analytics.google
) {
  ReactGA.initialize(otpConfig.analytics.google.globalSiteTag)
  ReactGA.pageview(window.location.pathname + window.location.search)
}
