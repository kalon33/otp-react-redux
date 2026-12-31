/* eslint-disable no-console */
/**
 * Item 4 verification: rest-of-trip times must come from the BOARDED trip
 * (its GTFS-RT stop times), not the route's next scheduled departure.
 *
 * Drives the real app on a live bus (same harness as verify-onboard-options),
 * starts guidance, lets refreshLiveLegTimes run a few cycles, then compares:
 *   - liveLegTimes[busLeg].alightEpoch  (feeds the TripSheet rest-of-trip rows)
 *   - activeItinerary busLeg.endTime    (build-time anchor)
 *   - progress.destinationArrivalTime   (header "Off at HH:MM")
 * against ground truth fetched at the same moment: the boarded trip's own
 * realtime arrival at the alight stop (trip(id: <boarded tripId>)), plus the
 * route's next-departure at that stop for contrast.
 */
const path = require('path')

const puppeteer = require('puppeteer')

const APP = process.env.APP_URL || 'http://localhost:9967/'
const API =
  process.env.OTP_API || 'https://api.transit-nav.com:9966/otp/gtfs/v1'
const OUT = process.env.OUT_DIR || __dirname
// Vite dev output is untranspiled; puppeteer's bundled Chromium is too old for
// it -- default to the system Chrome.
const CHROME =
  process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/google/chrome/chrome'
const SETTLE_MS = 75000 // > 3 refreshLiveLegTimes cycles (<=20s each)

async function gql(query) {
  const res = await fetch(API, {
    body: JSON.stringify({ query }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST'
  })
  return res.json()
}

const fmt = (ms) =>
  ms == null
    ? 'n/a'
    : new Date(ms).toLocaleTimeString('en-US', {
        hourCycle: 'h23',
        timeZone: 'America/Chicago'
      })

// Exit code for "the thing under test could not be exercised, and that is not a
// defect". nightly-verify.sh maps it to SKIP; anything else is still a failure.
// Same convention as verify-onboard-options.js.
const EXIT_SKIP = 75

// America/Chicago service date (yyyy-mm-dd) `n` days ago, for OTP's
// stoptimesForDate(serviceDate:).
const svcDateAgo = (n) =>
  new Date(Date.now() - n * 86400000).toLocaleDateString('sv-SE', {
    timeZone: 'America/Chicago'
  })

function skip(reason) {
  console.log(`SKIP: ${reason}`)
  process.exit(EXIT_SKIP)
}

async function main() {
  // ---- live vehicle whose trip is actually IN PROGRESS ----
  // (a vehicle heading to layover reports its NEXT trip, which may be hours away)
  let picked = null
  const nowS = Date.now() / 1000
  outer: for (const routeId of [
    '1:904',
    '1:18',
    '1:5',
    '1:10',
    '1:2',
    '1:903'
  ]) {
    const d = await gql(`{ route(id: "${routeId}") {
      gtfsId shortName longName
      patterns { vehiclePositions {
        vehicleId lat lon trip { gtfsId tripHeadsign }
        stopRelationship { stop { gtfsId name } }
      } } } }`)
    const route = d?.data?.route
    const vehicles = (route?.patterns || []).flatMap(
      (p) => p.vehiclePositions || []
    )
    for (const v of vehicles) {
      if (!v.stopRelationship?.stop?.gtfsId) continue
      // 75.34 (V9): a bus still running yesterday's service day after midnight
      // is answered, by a DATELESS stoptimesForDate, with tomorrow's instance
      // (first departure hours ahead) — so try the previous service date too,
      // like the app (apiV2.js stopTimesToday/Yesterday) and the truth query
      // below do.
      for (const serviceDate of [undefined, svcDateAgo(1)]) {
        const arg = serviceDate ? `(serviceDate: "${serviceDate}")` : ''
        const tq = await gql(`{ trip(id: "${v.trip.gtfsId}") {
          stoptimesForDate${arg} { scheduledDeparture scheduledArrival serviceDay } } }`)
        const sts = tq?.data?.trip?.stoptimesForDate || []
        if (sts.length < 4) continue
        const first = sts[0].serviceDay + sts[0].scheduledDeparture
        const lastT =
          sts[sts.length - 1].serviceDay + sts[sts.length - 1].scheduledArrival
        // in progress with >=5 min of ride left
        if (first < nowS && lastT > nowS + 300) {
          picked = { route, serviceDate, vehicle: v }
          break outer
        }
      }
    }
  }
  if (!picked) throw new Error('no live in-progress vehicles found')
  const { route, vehicle } = picked
  const tripId = vehicle.trip.gtfsId
  console.log(
    `[setup] ${vehicle.vehicleId} on ${route.shortName || route.longName} ` +
      `trip ${tripId} "${vehicle.trip.tripHeadsign}" next: ${vehicle.stopRelationship.stop.name}`
  )

  const tripQ = await gql(`{ trip(id: "${tripId}") {
    stoptimesForDate${
      picked.serviceDate ? `(serviceDate: "${picked.serviceDate}")` : ''
    } { scheduledArrival realtimeArrival realtimeState serviceDay
      stop { gtfsId name lat lon } } } }`)
  const stopTimes = tripQ?.data?.trip?.stoptimesForDate || []
  if (stopTimes.length < 3) throw new Error('too few stop times')
  const last = stopTimes[stopTimes.length - 1].stop
  const dest = { lat: last.lat + 0.004, lon: last.lon + 0.004, name: 'Dest' }

  // ---- drive the app ----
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
    latitude: vehicle.lat,
    longitude: vehicle.lon
  })
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await page.goto(APP, { timeout: 60000, waitUntil: 'networkidle2' })
  // 60s, not 30s: this is the FIRST wait in every script and it is a Vite dev
  // server transforming the module graph, not the product. Two runs on
  // 2026-09-17 died here -- 30s after a `docker restart otp-frontend-dev`, with
  // a cold transform cache -- and reported it as the script's failure. A red
  // row that means "the dev server was still warming up" is the kind that
  // taught everyone to stop reading this suite (backlog 13.6). If this wait is
  // what times out, the app at :9967 never booted: `docker restart
  // otp-frontend-dev` (a full `yarn jest` or `ship_web.sh` clobbers its
  // tmp/config.yml).
  await page.waitForFunction(() => !!window.store, { timeout: 60000 })

  await page.evaluate(
    async (ride, destination) => {
      // Browser-context: Vite dev-server module URLs, not Node imports.
      // eslint-disable-next-line import/no-absolute-path
      const gm = await import('/lib/actions/go-mode.ts')
      // eslint-disable-next-line import/no-absolute-path
      const form = await import('/lib/actions/form.js')
      window.store.dispatch(form.setQueryParam({ to: destination }))
      window.store.dispatch(
        gm.setRiding({
          boardedAt: Date.now(),
          headsign: ride.headsign,
          legIndex: -1,
          offRouteSince: null,
          routeId: ride.routeId,
          routeShortName: ride.routeShortName,
          tripId: ride.tripId,
          vehicleId: ride.vehicleId
        })
      )
      window.store.dispatch(gm.beginOnboardFlow())
    },
    {
      headsign: vehicle.trip.tripHeadsign,
      routeId: route.gtfsId,
      routeShortName: route.shortName || route.longName,
      tripId,
      vehicleId: vehicle.vehicleId
    },
    dest
  )

  await page.waitForFunction(
    () => {
      const ob = window.store.getState().otp.goMode.onboard
      return ob.status === 'ready' || ob.status === 'error'
    },
    { polling: 500, timeout: 90000 }
  )
  // choose the FIRST (default) option — item 4 is about times, not choice.
  // Options render through the normal itinerary list (li.result rows, see
  // verify-onboard-options).
  //
  // The tap target is the row's inner <div>, not the <li>. 7dc13053 (2026-09-02,
  // "stack the onboard options, and open a stop's departures inside the trip")
  // moved `onClickCapture` onto that inner div (OnboardItineraryList.tsx:113-119)
  // so the variants drill-down could sit outside it; a synthetic click on the
  // `li` reaches no handler at all and the run just times out waiting for
  // guidance to start. That is exactly the 20 s timeout this script has reported
  // every night since 2026-09-03, and it is the same break 6.42 fixed in
  // verify-onboard-options (scripts/verify-onboard-options.js:259-263).
  //
  // AND, since `gomode/onboard-preview` (66fd9ce32, 2026-09-17, backlog 17.1):
  // a row tap no longer commits the trip. It dispatches OPEN_ONBOARD_PREVIEW
  // and opens OnboardAlightPreview — its own screen for that one option —
  // where `Confirm this stop` is what commits and `Back to options` returns to
  // the untouched list. So the tap has to be followed by the Confirm, and
  // waiting on `activeItinerary` straight after the tap can only time out.
  // That is the 20 s timeout at this line, and it is a UI change, not a defect.
  const started = await page.evaluate(() => {
    const row = document.querySelector('li.result')
    if (!row) return 'no rows'
    const tapTarget = row.firstElementChild
    if (!tapTarget) return 'row has no tap target'
    tapTarget.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    return null
  })
  if (started) {
    throw new Error(`no alight-option rows — onboard flow failed (${started})`)
  }
  await page.waitForFunction(
    () => window.store.getState().otp.goMode.onboard.preview?.option != null,
    { polling: 200, timeout: 20000 }
  )
  const confirmed = await page.evaluate(() => {
    const button = document.querySelector(
      '[data-testid="onboard-preview-confirm"]'
    )
    if (!button) return 'preview open in state but Confirm is not rendered'
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    return null
  })
  if (confirmed) throw new Error(confirmed)
  await page.waitForFunction(
    () => window.store.getState().otp.goMode.activeItinerary != null,
    { polling: 300, timeout: 20000 }
  )
  // The default alight has to still be AHEAD of the rider when the sampling
  // finishes, or every invariant below is asked about a stop the bus has
  // already passed. On 2026-09-17 the ranker's default alight was the vehicle's
  // own next stop, ~1 min out; the bus passed it during this settle and the run
  // failed on "projected alight 14:44:42 is in the past" — true, and about
  // nothing. SETTLE_MS plus a minute of slack is the horizon this check needs.
  //
  // Deliberately NOT relaxing the past-alight assertion instead: a non-live
  // alight sitting in the past is the 7/12 bug this script exists for.
  const alightLead = await page.evaluate(() => {
    const g = window.store.getState().otp.goMode
    const legs = g.activeItinerary?.legs || []
    const busIdx = legs.findIndex((l) => l.transitLeg)
    const t = g.liveLegTimes?.[busIdx]
    const at = Number(t?.alightEpoch ?? legs[busIdx]?.endTime)
    return {
      leadMs: Number.isFinite(at) ? at - Date.now() : null,
      stop: legs[busIdx]?.to?.name ?? null
    }
  })
  if (alightLead.leadMs == null || alightLead.leadMs < SETTLE_MS + 60000) {
    skip(
      `the default alight ("${alightLead.stop}") is ${
        alightLead.leadMs == null
          ? 'at an unknown time'
          : `only ${(alightLead.leadMs / 1000).toFixed(0)}s ahead`
      }, and this check samples for ${
        SETTLE_MS / 1000
      }s — the bus would pass ` +
        'it mid-run and every assertion below would be about a stop already ' +
        'behind the rider'
    )
  }
  console.log(
    `[guidance] started; default alight "${alightLead.stop}" is ${(
      alightLead.leadMs / 1000
    ).toFixed(0)}s ahead; settling ${
      SETTLE_MS / 1000
    }s for live-time refresh cycles...`
  )
  // While settling, sample the displayed alight time every 2s and enforce the
  // no-regression invariant (7/12 bug: a realtime dropout walked the time
  // backwards to a scheduled 14:01 already in the past and kept the live
  // icon): a non-live value must never sit in the past, and any value may
  // move earlier ONLY while flagged live.
  const samples = []
  const sampleEnd = Date.now() + SETTLE_MS
  while (Date.now() < sampleEnd) {
    const snap = await page.evaluate(() => {
      const g = window.store.getState().otp.goMode
      const legs = g.activeItinerary?.legs || []
      const busIdx = legs.findIndex((l) => l.transitLeg)
      const t = g.liveLegTimes?.[busIdx]
      return t
        ? {
            alightEpoch: t.alightEpoch,
            alightRealtime: t.alightRealtime ?? t.realtime,
            atMs: Date.now()
          }
        : null
    })
    if (snap) samples.push(snap)
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
  for (let i = 0; i < samples.length; i++) {
    const s0 = samples[i]
    if (!s0.alightRealtime && s0.alightEpoch < s0.atMs - 5000) {
      throw new Error(
        `non-live alight time ${fmt(s0.alightEpoch)} sat in the past at ` +
          fmt(s0.atMs)
      )
    }
    if (
      i > 0 &&
      !s0.alightRealtime &&
      s0.alightEpoch < samples[i - 1].alightEpoch - 1000
    ) {
      throw new Error(
        `alight time walked backwards while non-live: ${fmt(
          samples[i - 1].alightEpoch
        )} -> ${fmt(s0.alightEpoch)}`
      )
    }
  }
  console.log(
    `[monotonic] ${samples.length} samples, ` +
      `${samples.filter((x) => x.alightRealtime).length} live — ` +
      'no past-frozen or backwards non-live values'
  )

  // ---- capture app state + ground truth at the same moment ----
  const app = await page.evaluate(() => {
    const g = window.store.getState().otp.goMode
    const legs = g.activeItinerary?.legs || []
    const busIdx = legs.findIndex((l) => l.transitLeg)
    const bus = legs[busIdx] || {}
    return {
      alightStopId: bus.to?.stop?.gtfsId,
      alightStopName: bus.to?.name,
      busEndTime: Number(bus.endTime),
      busIdx,
      currentLegIndex: g.progress?.currentLegIndex,
      destinationArrivalTime: g.progress?.destinationArrivalTime,
      legTripId: bus.trip?.gtfsId || bus.tripId || null,
      liveLegTimes: g.liveLegTimes,
      liveTimesForBus: g.liveLegTimes?.[busIdx] || null,
      // Everything still to come AFTER the bus: timeRemaining counts to the
      // destination, not to the alight, so the two differ by exactly this.
      onwardDurationSec: legs
        .slice(busIdx + 1)
        .reduce((acc, l) => acc + (l.duration || 0), 0),
      ridingLegIndex: g.riding?.legIndex,
      ridingTripId: g.riding?.tripId,
      timeRemaining: g.progress?.timeRemaining,
      transitLegCount: legs.filter((l) => l.transitLeg).length
    }
  })
  const nowMs = Date.now()

  // An after-midnight run belongs to the PREVIOUS service day (the app's
  // findTrip fetches both; see pickTripServiceInstance) — mirror that here,
  // else the dateless query flips to the new day at 00:00 and comes back
  // empty for the boarded trip.
  const svcDate = (d) =>
    new Date(d).toLocaleDateString('sv-SE', { timeZone: 'America/Chicago' })
  const truthSts = async (serviceDate) => {
    const q = await gql(`{ trip(id: "${tripId}") {
      stoptimesForDate(serviceDate: "${serviceDate}") {
        scheduledArrival realtimeArrival realtimeState serviceDay
        stop { gtfsId name } } } }`)
    return q?.data?.trip?.stoptimesForDate || []
  }
  // Shared stations exist under several feeds (Metro Transit 1:*, MVTA 2:*)
  // and the onward plan may reference the twin feed's id — fall back to the
  // stop name within the boarded trip, same as liveStopArrival does.
  const findAlight = (sts) =>
    sts.find((st) => st.stop.gtfsId === app.alightStopId) ||
    sts.find((st) => st.stop.name === app.alightStopName)
  let alightSt = findAlight(await truthSts(svcDate(nowMs)))
  if (!alightSt)
    alightSt = findAlight(await truthSts(svcDate(nowMs - 86400000)))
  if (!alightSt)
    throw new Error(`alight stop ${app.alightStopId} not in boarded trip`)
  const live = ['UPDATED', 'ADDED', 'MODIFIED'].includes(alightSt.realtimeState)
  const truthEpoch =
    (alightSt.serviceDay +
      (live ? alightSt.realtimeArrival : alightSt.scheduledArrival)) *
    1000

  // contrast: route's next departure at the alight stop (any trip)
  const nd = await gql(`{ stop(id: "${app.alightStopId}") {
    stoptimesForPatterns(numberOfDepartures: 30) {
      pattern { route { gtfsId } }
      stoptimes { scheduledDeparture realtimeDeparture realtimeState serviceDay
        trip { gtfsId } } } } }`)
  const deps = (nd?.data?.stop?.stoptimesForPatterns || [])
    .filter((p) => p.pattern.route.gtfsId === route.gtfsId)
    .flatMap((p) => p.stoptimes)
    .map((st) => ({
      epoch:
        (st.serviceDay +
          (['UPDATED', 'ADDED', 'MODIFIED'].includes(st.realtimeState)
            ? st.realtimeDeparture
            : st.scheduledDeparture)) *
        1000,
      tripId: st.trip.gtfsId
    }))
    .filter((d) => d.epoch > nowMs)
    .sort((a, b) => a.epoch - b.epoch)
  const nextDep = deps[0]
  const nextOtherTrip = deps.find((d) => d.tripId !== tripId)

  const liveAlight = app.liveLegTimes?.[app.busIdx]?.alightEpoch ?? null
  const liveTimes = app.liveTimesForBus

  console.log('\n===== COMPARISON (all America/Chicago) =====')
  console.log(
    `boarded trip:                    ${app.ridingTripId} (${
      live ? 'LIVE RT' : 'schedule only'
    })`
  )
  console.log(
    `alight stop:                     ${app.alightStopName} (${app.alightStopId})`
  )
  console.log(`GROUND TRUTH boarded-trip arr:   ${fmt(truthEpoch)}`)
  console.log(
    `liveLegTimes alightEpoch:        ${fmt(
      liveAlight
    )}  (TripSheet rest-of-trip row)`
  )
  console.log(
    `busLeg.endTime:                  ${fmt(
      app.busEndTime
    )}  (build-time anchor)`
  )
  console.log(
    `header destinationArrivalTime:   ${fmt(
      app.destinationArrivalTime
    )}  (current leg idx ${app.currentLegIndex})`
  )
  console.log(
    `header timeRemaining:            ${Math.round(app.timeRemaining / 60)} min`
  )
  console.log(
    `route next departure @ stop:     ${fmt(nextDep?.epoch)} (trip ${
      nextDep?.tripId
    })`
  )
  console.log(
    `next OTHER-trip departure:       ${fmt(nextOtherTrip?.epoch)} (trip ${
      nextOtherTrip?.tripId
    })`
  )

  const dLive =
    liveAlight != null ? Math.abs(liveAlight - truthEpoch) / 1000 : null
  const dEnd = Math.abs(app.busEndTime - truthEpoch) / 1000
  const dHdr =
    app.destinationArrivalTime != null
      ? Math.abs(app.destinationArrivalTime - truthEpoch) / 1000
      : null
  console.log('\n===== DELTAS vs boarded-trip ground truth =====')
  console.log(
    `liveLegTimes:  ${dLive == null ? 'MISSING' : dLive.toFixed(0) + 's'}`
  )
  console.log(`busLeg.endTime: ${dEnd.toFixed(0)}s`)
  console.log(
    `header ETA:     ${
      dHdr == null ? 'n/a (not on transit leg yet)' : dHdr.toFixed(0) + 's'
    }`
  )
  if (nextOtherTrip) {
    const dOther =
      Math.abs((liveAlight ?? app.busEndTime) - nextOtherTrip.epoch) / 1000
    console.log(
      `(distance of shown time from the NEXT OTHER bus: ${dOther.toFixed(
        0
      )}s — should be large)`
    )
  }

  // ---- open the trip sheet and screenshot the rest-of-trip rows ----
  const opened = await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('button')).find((x) =>
      x.textContent.includes('View trip')
    )
    if (b) b.click()
    return !!b
  })
  await new Promise((resolve) => setTimeout(resolve, 1500))
  // 58.1: the sheet's transit legs carry a "how often it runs" line once the
  // stop answers. Logged, and its wording checked when present; its absence
  // is not this script's failure (a late-night leg may have no later run in
  // the window, and the request is lazy).
  const frequencyLines = await page
    .waitForFunction(
      () => document.querySelectorAll('.leg-frequency').length > 0,
      { polling: 500, timeout: 12000 }
    )
    .catch(() => null)
    .then(() =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll('.leg-frequency')).map(
          (n) => n.textContent
        )
      )
    )
  console.log(`[frequency] ${JSON.stringify(frequencyLines)}`)
  await page.screenshot({ path: path.join(OUT, 'rest-of-trip-times.png') })
  console.log(
    `\n[screenshot] trip sheet ${
      opened ? 'opened' : 'NOT FOUND'
    } -> rest-of-trip-times.png`
  )

  await browser.close()

  // ---- judge ------------------------------------------------------------
  //
  // The old assertion compared the app's alight time against the ABSOLUTE
  // timetable and demanded 30s. For a schedule-only trip that measures how late
  // the bus is, not whether the app is right: the app deliberately projects
  // from where the bus actually is, so on a bus running 65s down the two differ
  // by exactly 65s and the check failed a working app. Judge against the basis
  // the app actually used.
  const t = liveTimes || {}
  const basis = t.alightRealtime
    ? 'live'
    : t.alightProjected
    ? 'projected'
    : 'plan'
  console.log(`\napp's basis for the alight time: ${basis}`)
  console.log(
    `  riding.tripId=${app.ridingTripId} legIndex=${app.ridingLegIndex} ` +
      `leg.tripId=${app.legTripId} projected=${t.alightProjected} realtime=${t.alightRealtime}`
  )

  const failures = []

  // 61.1: on the bus being ridden the app says "Every N min" with no "next"
  // (the rider's choice: there is no next departure to catch). When the sheet's
  // only transit leg is that bus, a "next" there is a failure.
  const onlyLegRidden =
    app.transitLegCount === 1 && app.busIdx === app.ridingLegIndex
  console.log(`only transit leg is the ridden one: ${onlyLegRidden}`)
  frequencyLines.forEach((line) => {
    if (
      !/^(Every \d+ min(, next .+)?$|Next |No later run before )/.test(line) ||
      /miss|\+/i.test(line)
    ) {
      failures.push(`frequency line not in the rider's wording: "${line}"`)
    } else if (onlyLegRidden && /^Every \d+ min, next /.test(line)) {
      failures.push(`frequency line offers "next" on the ridden bus: "${line}"`)
    }
  })

  if (liveAlight == null) {
    failures.push('liveLegTimes carried no alight time at all')
  } else if (basis === 'live') {
    // Feed against feed, same basis. Widened from 30s because the app polls and
    // the script queries at different moments, and Metro Transit publishes then
    // withdraws predictions between the two (8/18: app live, script's later
    // query schedule-only, 65s apart with neither being wrong).
    if (dLive > 90)
      failures.push(`live alight drifted ${dLive.toFixed(0)}s from feed truth`)
  } else {
    // A projection is now + remaining scheduled running time. It can never sit
    // in the past, and it can never be EARLIER than the timetable — a bus that
    // is late does not arrive early. Those two invariants are the real contract;
    // the exact value is a function of lateness and is not knowable here.
    if (liveAlight < nowMs - 5000)
      failures.push(`projected alight ${fmt(liveAlight)} is in the past`)
    if (liveAlight < truthEpoch - 60_000)
      failures.push(
        `projected alight ${fmt(
          liveAlight
        )} is earlier than the timetable ${fmt(truthEpoch)}`
      )
  }

  // The header must agree with the trip sheet. It used to read the plan's
  // build-time endTime while liveLegTimes held the live figure, so the banner
  // and the rest-of-trip row disagreed by minutes.
  if (app.destinationArrivalTime != null && liveAlight != null) {
    const dAgree = Math.abs(app.destinationArrivalTime - liveAlight) / 1000
    console.log(`header vs trip sheet: ${dAgree.toFixed(0)}s apart`)
    if (dAgree > 60)
      failures.push(
        `header ETA and liveLegTimes disagree by ${dAgree.toFixed(0)}s`
      )
  }

  // timeRemaining used to be plan-span minus plan-moving-time: it carried every
  // wait in the itinerary and printed 2048 min for a 15-minute ride, unasserted.
  if (app.timeRemaining != null) {
    const mins = app.timeRemaining / 60
    if (!(mins >= 0 && mins < 360))
      failures.push(
        `timeRemaining is ${mins.toFixed(0)} min — not a plausible ride`
      )
    // timeRemaining counts to the DESTINATION; truthEpoch is the alight. The
    // gap between them is the onward legs, so bound it by those rather than
    // pretending the ride ends when the rider steps off.
    const toAlight = (truthEpoch - nowMs) / 1000
    const onward = app.onwardDurationSec || 0
    console.log(
      `timeRemaining ${mins.toFixed(0)} min vs ${(toAlight / 60).toFixed(
        0
      )} min to alight ` + `+ ${(onward / 60).toFixed(0)} min onward`
    )
    if (toAlight > 0 && app.timeRemaining < toAlight - 120)
      failures.push(
        `timeRemaining ${mins.toFixed(0)} min is less than the ${(
          toAlight / 60
        ).toFixed(0)} min to the alight`
      )
    if (toAlight > 0 && app.timeRemaining > toAlight + onward + 900)
      failures.push(
        `timeRemaining ${mins.toFixed(
          0
        )} min exceeds alight + onward legs by more than 15 min`
      )
  }

  if (failures.length) throw new Error(failures.join('; '))
  console.log('\nPASS: rest-of-trip times track the boarded trip')
}

main().catch((e) => {
  // e.stack, not e.message: a puppeteer waitForFunction timeout says only
  // "waiting for function failed: timeout 60000ms exceeded" and names neither
  // the wait that failed nor its line. Six of the eleven red rows on
  // 2026-09-17 were that one line and nothing else, which is much of why this
  // suite's output stopped being read (backlog 13.6). The stack names the wait.
  console.error('FAIL:', e.stack || e.message)
  process.exit(1)
})
