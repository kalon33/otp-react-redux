/* eslint-disable no-console */
/**
 * "Locating your bus…" must not spin forever.
 *
 * On the 2026-07-22 ride the rider was aboard MVTA route 465 — an agency whose
 * GTFS-RT vehicle feed was not wired into OTP at all — so every vehicle-position
 * poll came back empty and the header promised "Locating your bus..." for the
 * whole trip. (The feed is wired up now; this guards the general case of a
 * route with no live vehicles, e.g. an agency that publishes none or a feed
 * that is down.)
 *
 * Required behavior: while the rider is on a transit leg whose route reports no
 * vehicles, the route's EMPTY-RESPONSE count
 * (transitIndex.routes[id].emptyVehiclePolls, bumped once per vehicle response
 * by the reducer) climbs; once it reaches NO_LIVE_VEHICLE_POLLS the header
 * stops saying "Locating" and admits there is no live data. A response that
 * DOES carry vehicles resets the count.
 *
 * Since 27.2 (cycle 41) the header reads that count, not the matcher's
 * vehicleMatch.emptyPolls: the matcher bumps its counter on every position
 * tick (~1/s) as well as every poll, so one empty response used to flash "No
 * live bus data". The matcher counter is still checked below as telemetry
 * (the ride-watch daemon reads it), but no longer decides the header.
 *
 * Harness notes (two determinism fixes, both script-side — the app behaved
 * correctly each time):
 * 1. The "no live vehicles" condition is enforced at the NETWORK layer —
 *    request interception answers every vehiclePositions GraphQL query with
 *    an empty patterns list (same technique as verify-boarded-earlier,
 *    e1bc1631). The previous version mutated transitIndex vehicles empty
 *    before each poll, which RACED the app's real 15s poller: a live
 *    response landing between the mutation and the poll refilled the index
 *    (Orange Line broadcasts in the evening) and the counter was then
 *    CORRECTLY reset by the non-empty-poll path. Forced empty on the wire, a
 *    non-empty poll is impossible by construction.
 * 2. The sticky riding fact is established before beginGoMode (see the
 *    SET_RIDING dispatch below). Without it the synthetic setup itself — a
 *    transit leg five minutes underway, a rider mid-leg, zero vehicles —
 *    reads to the app as a definitively missed bus, and the resulting
 *    auto-update + boarded-earlier splice each restart vehicle tracking,
 *    whose CLEAR_VEHICLE_MATCH zeroes emptyPolls mid-loop.
 */
const path = require('path')

const puppeteer = require('puppeteer')

const APP = process.env.APP_URL || 'http://localhost:9967/'
const OUT = process.env.OUT_DIR || __dirname
const CHROME =
  process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome'

const FROM = { lat: 44.9205, lon: -93.276, name: 'Test origin' }
const TO = { lat: 44.9788, lon: -93.2699, name: 'Test destination' }

async function main() {
  const browser = await puppeteer.launch({
    args: ['--no-sandbox'],
    executablePath: CHROME,
    headless: 'new'
  })
  const page = await browser.newPage()
  await page.setViewport({ height: 850, width: 393 })
  await browser
    .defaultBrowserContext()
    .overridePermissions(APP, ['geolocation'])
  await page.setGeolocation({
    accuracy: 10,
    latitude: FROM.lat,
    longitude: FROM.lon
  })
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await page.goto(APP, { timeout: 60000, waitUntil: 'networkidle2' })
  await page.waitForFunction(() => !!window.store, { timeout: 30000 })

  await page.evaluate(
    async (from, to) => {
      // eslint-disable-next-line import/no-absolute-path
      const form = await import('/lib/actions/form.js')
      // eslint-disable-next-line import/no-absolute-path
      const api = await import('/lib/actions/api.js')
      window.store.dispatch(
        form.setQueryParam({
          departArrive: 'NOW',
          from,
          modes: [{ mode: 'TRANSIT' }, { mode: 'WALK' }],
          to
        })
      )
      window.store.dispatch(api.routingQuery())
    },
    FROM,
    TO
  )
  await page.waitForFunction(
    () => {
      const searches = window.store.getState().otp.searches || {}
      return Object.values(searches).some(
        (s) =>
          s.pending === 0 &&
          (s.response || []).some((r) => r?.plan?.itineraries?.length > 0)
      )
    },
    { polling: 500, timeout: 60000 }
  )

  // Put the rider midway along the first transit leg, so TransitProgress is
  // the card on screen.
  const aboard = await page.evaluate(async () => {
    // eslint-disable-next-line import/no-absolute-path
    const pm = await import('/lib/util/go-mode/position-matching.js')
    const searches = window.store.getState().otp.searches || {}
    const itins = Object.values(searches)
      .flatMap((s) => s.response || [])
      .flatMap((r) => r?.plan?.itineraries || [])
    const withTransit = itins.filter((it) =>
      (it.legs || []).some((l) => l.transitLeg)
    )
    if (!withTransit.length) return null
    const itin = withTransit[0]
    const legIndex = itin.legs.findIndex((l) => l.transitLeg)
    const leg = itin.legs[legIndex]
    // Shift the whole itinerary back so the transit leg is already underway.
    // Before its scheduled start the header has a different (correct) message
    // — "Bus not broadcasting yet" — which would mask what we're testing.
    const shift = leg.startTime - (Date.now() - 5 * 60 * 1000)
    itin.startTime -= shift
    itin.endTime -= shift
    itin.legs.forEach((l) => {
      l.startTime -= shift
      l.endTime -= shift
    })
    const poly = pm.decodeLegGeometry(leg)
    const [lat, lon] = poly[Math.floor(poly.length / 2)]
    window.__itin = itin
    const route = leg.route
    return {
      headsign: leg.headsign || null,
      lat,
      legIndex,
      lon,
      routeId: typeof route === 'object' ? route?.id : leg.routeId,
      routeName: leg.routeShortName || route?.shortName,
      routeShortName: leg.routeShortName || route?.shortName || null,
      tripId: leg.trip?.gtfsId || leg.tripId || null
    }
  })
  if (!aboard) throw new Error('no transit itinerary found')
  console.log('riding route', aboard.routeName, aboard.routeId)

  await page.setGeolocation({
    accuracy: 10,
    latitude: aboard.lat,
    longitude: aboard.lon
  })

  // From here on, the route has no live vehicles — answer every
  // vehiclePositions query with an empty feed (see header). Installed BEFORE
  // beginGoMode so the app's own 15s poller never sees a real vehicle.
  // Everything else (plans, stop times) passes through untouched.
  await page.setRequestInterception(true)
  let fakedEmptyFeeds = 0
  const corsBlocks = []
  page.on('console', (m) => {
    if (/CORS|Failed to fetch/i.test(m.text())) corsBlocks.push(m.text())
  })
  page.on('request', (req) => {
    if ((req.postData() || '').includes('vehiclePositions')) {
      fakedEmptyFeeds++
      req.respond({
        body: JSON.stringify({ data: { route: { patterns: [] } } }),
        contentType: 'application/json',
        // 75.34 (V4): the OTP host is cross-origin from the app in every
        // environment, and a respond() without this header is blocked as CORS —
        // the app then sees a FAILED poll, not an empty feed, and the script
        // passed by exercising the wrong path.
        headers: { 'Access-Control-Allow-Origin': '*' },
        status: 200
      })
    } else {
      req.continue()
    }
  })

  // Establish the sticky riding fact BEFORE the trip starts — the scenario IS
  // "rider verifiably aboard this trip", and START_GO_MODE preserves riding
  // (reanchorRiding). Without it, the very first GPS tick after beginGoMode
  // reads the shifted itinerary (transit leg departed 5 minutes ago, no
  // vehicle to match on a feed forced empty) as a definitively missed bus:
  // the app auto-updates to the next same-route departure, riding then forms
  // on that FUTURE leg while the rider is already moving, the boarded-earlier
  // gate fires an aboard splice — and each swap restarts vehicle tracking,
  // whose CLEAR_VEHICLE_MATCH resets emptyPolls mid-loop (the "race" this
  // script kept losing; the 15s poller was only ever the messenger).
  await page.evaluate((at) => {
    window.store.dispatch({
      payload: {
        boardedAt: Date.now(),
        headsign: at.headsign,
        legIndex: at.legIndex,
        offRouteSince: null,
        routeId: at.routeId,
        routeShortName: at.routeShortName,
        tripId: at.tripId,
        vehicleId: null
      },
      type: 'SET_RIDING'
    })
  }, aboard)

  await page.evaluate(() => window.__beginGoMode(window.__itin))
  await page.waitForFunction(
    () => window.store.getState().otp.goMode.isActive,
    {
      polling: 300,
      timeout: 20000
    }
  )

  // Feed the rider's position in so the transit leg becomes the active card.
  await page.evaluate(async (at) => {
    // eslint-disable-next-line import/no-absolute-path
    const goMode = await import('/lib/actions/go-mode.js')
    const dispatch = (a) => window.store.dispatch(a)
    const getState = () => window.store.getState()
    for (let i = 0; i < 3; i++) {
      goMode.handlePositionUpdate({
        coords: {
          accuracy: 10,
          altitude: null,
          altitudeAccuracy: null,
          heading: 0,
          latitude: at.lat,
          longitude: at.lon,
          speed: 8
        },
        timestamp: Date.now() + i * 1000
      })(dispatch, getState)
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
  }, aboard)

  // Fetch the route's vehicles through the app's own query, eight times, with
  // the wire forced empty (interception above). Each answer lands as a real
  // REALTIME_VEHICLE_POSITIONS_RESPONSE in the real reducer. Read the route's
  // count, the matcher's telemetry counter and the header after each one.
  const trace = await page.evaluate(async (routeId) => {
    // eslint-disable-next-line import/no-absolute-path
    const goMode = await import('/lib/actions/go-mode.js')
    // eslint-disable-next-line import/no-absolute-path
    const api = await import('/lib/actions/api.js')
    const dispatch = (a) => window.store.dispatch(a)
    const getState = () => window.store.getState()
    // One initial clear covers anything a poll loaded before interception
    // went live, so the matcher sees an empty route from here on.
    const idx = getState().otp.transitIndex?.routes || {}
    if (idx[routeId]) idx[routeId].vehicles = []
    // Zero the matcher counter first — the real 15s poller has been running
    // since Go Mode started, so it is whatever it is by now.
    window.store.dispatch({
      payload: { emptyPolls: 0 },
      type: 'UPDATE_VEHICLE_MATCH'
    })
    const out = []
    for (let i = 0; i < 8; i++) {
      await dispatch(api.getVehiclePositionsForRoute(routeId))
      goMode.performVehicleMatching(routeId)(dispatch, getState)
      await new Promise((resolve) => setTimeout(resolve, 150))
      const otp = getState().otp
      out.push({
        emptyPolls: otp.goMode.vehicleMatch.emptyPolls,
        header: document.body.innerText.match(
          /Locating your bus\.\.\.|No live bus data — tracking by GPS|Bus not broadcasting yet[^\n]*/
        )?.[0],
        routeEmpty: otp.transitIndex.routes?.[routeId]?.emptyVehiclePolls ?? 0
      })
    }
    return out
  }, aboard.routeId)

  trace.forEach((t, i) =>
    console.log(
      `poll ${i + 1}: routeEmptyVehiclePolls=${
        t.routeEmpty
      } matcherEmptyPolls=${t.emptyPolls} header=${t.header}`
    )
  )

  const shot = path.join(OUT, 'no-live-vehicle-data.png')
  await page.screenshot({ path: shot })
  console.log('screenshot ->', shot)

  const NO_LIVE_VEHICLE_POLLS = 6
  const last = trace[trace.length - 1]
  const problems = []
  // What this script owns is the count reaching the UI through the real
  // store: the app's own query, the real reducer, the connected card. Which
  // string renders at which count is asserted in
  // __tests__/components/go-mode/transit-progress.js and
  // bus-last-seen-1222.tsx, where the leg times are not being re-anchored to
  // the next real departure underneath us.
  // ">= 8" not "=== 8": the app's own 15s poller can land an extra empty
  // response inside the loop window, which only accumulates further — so the
  // header is checked against the count read at the same moment.
  if (last.routeEmpty < 8) {
    problems.push(
      `the route's empty-response count should reach 8, got ${last.routeEmpty}`
    )
  }
  trace.forEach((t, i) => {
    const noLive = t.header === 'No live bus data — tracking by GPS'
    if (t.routeEmpty >= NO_LIVE_VEHICLE_POLLS && !noLive) {
      problems.push(
        `poll ${i + 1}: ${t.routeEmpty} empty responses but header "${
          t.header
        }"`
      )
    }
    if (t.routeEmpty < NO_LIVE_VEHICLE_POLLS && noLive) {
      problems.push(
        `poll ${i + 1}: "No live bus data" after only ${
          t.routeEmpty
        } empty responses`
      )
    }
  })
  // Telemetry: the matcher's per-tick counter still climbs (the daemon reads
  // it off UPDATE_VEHICLE_MATCH).
  if (last.emptyPolls < 8) {
    problems.push(`matcher emptyPolls should reach 8, got ${last.emptyPolls}`)
  }

  // A response that carries a vehicle must reset the route's count, and a
  // matcher pass that finds one resets the matcher's.
  const afterReset = await page.evaluate(async (routeId) => {
    // eslint-disable-next-line import/no-absolute-path
    const goMode = await import('/lib/actions/go-mode.js')
    const getState = () => window.store.getState()
    const pos = getState().otp.goMode.tracking.lastPosition.coords
    window.store.dispatch({
      payload: {
        routeId,
        vehicles: [
          {
            heading: 0,
            label: '9999',
            lat: pos.latitude,
            lon: pos.longitude,
            patternId: routeId,
            routeId,
            seconds: Math.floor(Date.now() / 1000),
            speed: 8,
            stopStatus: 'IN_TRANSIT_TO',
            vehicleId: '9999'
          }
        ]
      },
      type: 'REALTIME_VEHICLE_POSITIONS_RESPONSE'
    })
    goMode.performVehicleMatching(routeId)(
      (a) => window.store.dispatch(a),
      getState
    )
    await new Promise((resolve) => setTimeout(resolve, 60))
    const otp = getState().otp
    return {
      matcher: otp.goMode.vehicleMatch.emptyPolls,
      route: otp.transitIndex.routes[routeId].emptyVehiclePolls
    }
  }, aboard.routeId)
  console.log(
    `after a response with a vehicle: route=${afterReset.route} matcher=${afterReset.matcher}`
  )
  if (afterReset.route !== 0) {
    problems.push(
      `a response with a vehicle must reset the route's count, got ${afterReset.route}`
    )
  }
  if (afterReset.matcher !== 0) {
    problems.push(
      `a successful match must reset the matcher's emptyPolls, got ${afterReset.matcher}`
    )
  }

  // 75.34 (V4): prove the script exercised "the feed is empty", not "the poll
  // failed": at least one empty feed was delivered and the browser refused none.
  console.log(
    `faked empty feeds delivered: ${fakedEmptyFeeds}; CORS/fetch failures: ${corsBlocks.length}`
  )
  if (fakedEmptyFeeds === 0) {
    problems.push('no vehiclePositions request was intercepted — vacuous run')
  }
  if (corsBlocks.length) {
    problems.push(
      `the faked feed was blocked, the app saw a failed poll: ${corsBlocks[0]}`
    )
  }

  await browser.close()
  if (problems.length) {
    problems.forEach((p) => console.log('FAIL:', p))
    process.exit(1)
  }
  console.log('PASS')
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
