/**
 * Check-in with the two German journey-logging services, Träwelling
 * (https://traewelling.de/api/documentation) and travelynx
 * (https://travelynx.de/api), from the legs of an OTP itinerary.
 *
 * The two services are addressed in parallel and independently: either, both
 * or neither can be configured in Settings, and each keeps its own token on
 * the device (util/checkin-settings).
 *
 * Träwelling has no "check in by name" endpoint — its current documented
 * flow (https://traewelling.de/docs?api-docs.json) is station autocomplete →
 * departures → trip → checkin, against its MOTIS backend. So a leg is resolved
 * first: the boarding stop's station id comes from the autocomplete, the
 * departures board is searched for the leg's line around the leg's
 * departure, the matching departure's trip is fetched, and the two stopovers
 * that match the leg's from/to stops become the checkin's origin and
 * destination, with the trip's own planned times.
 *
 * travelynx accepts two check-in modes via `POST /api/v1/travel`. MOTIS is
 * preferred: with the journey id resolved above and the boarding stop's
 * transitous stop id (same data as Träwelling's, from api.transitous.org),
 * travelynx resolves the run through MOTIS itself — which covers buses, trams
 * and S-Bahn that DB's IRIS backend does not know. Without that resolution
 * travelynx falls back to an IRIS checkin by train type/number and station
 * names. Its API sends no CORS headers, so from a browser the check-in is
 * sent as a simple `no-cors` request whose answer cannot be read (see
 * travelynxCheckin).
 *
 * Both requests carry the rider's token, so they never go through the OTP
 * backend; they are sent straight to the service from the browser.
 */

export type CheckinService = 'trawelling' | 'travelynx'

export interface ServiceSettings {
  /** API base; overrides the production default for self-hosted instances. */
  baseUrl?: string
  /** Whether the rider wants this service linked; enables its UI everywhere. */
  enabled: boolean
  /** The service's API token, set from its settings page. */
  token: string
}

export interface CheckinSettings {
  travelynx: ServiceSettings
  trawelling: ServiceSettings
}

/** The result of one checkin, per service. */
export interface CheckinResult {
  /** The service's own error text, shown to the rider as-is. */
  error?: string
  ok: boolean
  /** True when the check-in was sent but its answer could not be read. */
  sent?: boolean
  /** The id of the created status/journey, when the service returns one. */
  statusId?: string
}

export const DEFAULT_TRAEWELLING_BASE = 'https://traewelling.de/api'
export const DEFAULT_TRAVELYNX_BASE = 'https://travelynx.de'

/** Tolerance when matching a planned departure against the leg's departure. */
const DEPARTURE_MATCH_TOLERANCE_MS = 20 * 60 * 1000

const TRANSIT_MODES = [
  'BUS',
  'FERRY',
  'FUNICULAR',
  'GONDOLA',
  'RAIL',
  'SUBWAY',
  'TRAM'
]

export function isTransitLeg(leg: {
  mode?: string
  transitLeg?: boolean
}): boolean {
  return !!leg.transitLeg || TRANSIT_MODES.includes(leg.mode ?? '')
}

/** travelynx names train types its own way; map OTP's modes onto them. */
function travelynxTrainType(mode: string): string {
  switch (mode) {
    case 'RAIL':
      return 'RE'
    case 'SUBWAY':
      return 'U'
    case 'TRAM':
      return 'STR'
    default:
      return mode
  }
}

/**
 * travelynx's IRIS backend identifies a run by its TYPE and NUMBER — "ICE
 * 547" is type "ICE", no "547" (verified against the live API). Split a
 * "TYPE number" line name accordingly; otherwise the number is the line and
 * the type falls back to the OTP mode's travelynx name.
 */
function travelynxTrainRef(leg: LegForCheckin): { no?: string; type: string } {
  const line = lineName(leg)
  const match = line.match(/^([A-Za-z]+)\s*(\d+)$/)
  if (match) return { no: match[2], type: match[1].toUpperCase() }
  return {
    no: line || undefined,
    type: travelynxTrainType(leg.mode ?? 'BUS')
  }
}

/**
 * Normalized form of a station name for matching: lowercase, accent-free
 * (NFD), parenthetical qualifiers dropped ("Longjumeau (RER)"), punctuation
 * turned to spaces, whitespace collapsed. The services' MOTIS data names
 * Île-de-France stations its own way ("Épinay-sur-Orge (RER)" vs the GTFS
 * "Épinay-sur-Orge"), so a strict equality rejects valid stopovers.
 */
export function normalizeStationName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\([^)]*\)/g, ' ')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/**
 * Whether two station names designate the same stop: equal after
 * normalization, or one contains the other ("Paris Bibliothèque François
 * Mitterrand" contains "Bibliothèque François Mitterrand").
 */
export function stationNamesMatch(legName: string, stopoverName: string) {
  const a = normalizeStationName(legName)
  const b = normalizeStationName(stopoverName)
  if (!a || !b) return false
  if (a === b) return true
  // Containment covers city prefixes ("Paris Bibliothèque François
  // Mitterrand") but must not equate two different stations whose names
  // share a prefix ("Bibliothèque" vs "Bibliothèque Municipale"): the
  // shorter name must cover most of the longer one.
  const [short, long] = a.length < b.length ? [a, b] : [b, a]
  return long.includes(short) && short.length >= long.length * 0.75
}

/** The line name a checkin service expects, e.g. "S 6" or "ICE 471". */
function lineName(leg: LegForCheckin): string {
  const short = leg.routeShortName || (leg.route as any)?.shortName
  const long = leg.routeLongName || (leg.route as any)?.longName
  return String(short || long || '')
}

/** The shape of an OTP itinerary leg the checkin layer reads. */
export interface LegForCheckin {
  endTime?: number | string
  from: { name?: string }
  mode?: string
  route?: string | { longName?: string; shortName?: string }
  routeLongName?: string
  routeShortName?: string
  startTime?: number | string
  to: { name?: string }
}

function startTimeMs(leg: LegForCheckin): number {
  const t = leg.startTime
  return typeof t === 'string' ? Date.parse(t) : t ?? Date.now()
}

async function readJson(
  url: string,
  init?: RequestInit
): Promise<{ json: any; ok: boolean; status: number }> {
  const response = await fetch(url, init)
  let json: any = null
  try {
    json = await response.json()
  } catch {
    // A non-JSON body is reported through the status below.
  }
  return { json, ok: response.ok, status: response.status }
}

function bearer(token: string): {
  Authorization: string
  'Content-Type': string
} {
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json'
  }
}

function trawellingError(json: any, status: number): string {
  return (
    json?.message ||
    json?.error ||
    json?.errors?.[0]?.message ||
    `Träwelling API error (HTTP ${status})`
  )
}

/**
 * Resolve a stop name to Träwelling's station id with its autocomplete
 * endpoint. Slashes are forbidden in the path segment, so they become spaces
 * (the documented workaround).
 */
async function trawellingStationId(
  base: string,
  token: string,
  name: string
): Promise<number | null> {
  const ids = await trawellingStationIds(base, token, name)
  return ids.length > 0 ? ids[0].id : null
}

/**
 * ALL of a name's station candidates: generic names match several stations
 * (Paris alone carries a dozen "Bel-Air" stops), and only the right one's
 * departures board shows the leg's line.
 */
async function trawellingStationIds(
  base: string,
  token: string,
  name: string
): Promise<any[]> {
  const query = encodeURIComponent(name).replace(/%2F/gi, '%20')
  const response = await readJson(
    `${base}/v1/trains/station/autocomplete/${query}`,
    { headers: bearer(token) }
  )
  if (!response.ok) return []
  const data = response.json?.data ?? []
  return Array.isArray(data)
    ? data.filter((s: any) => typeof s?.id === 'number')
    : []
}

/** The Träwelling trip a leg resolved to, for the checkin POST. */
export interface TrawellingTrip {
  arrival: string
  departure: string
  destination: number
  /** The trip's internal id — transitous/MOTIS journey id, one and the same. */
  journeyId: string
  lineName: string
  start: number
}

export type TrawellingResolution =
  | { error: string; ok: false }
  | { ok: true; trip: TrawellingTrip }

/**
 * Resolve a leg against Träwelling: station autocomplete → departures →
 * trip, against its MOTIS backend. Everything the checkin POST needs comes
 * from the trip resource; the journeyId it returns doubles as the
 * transitous/MOTIS journey id of the same run.
 */
export async function resolveTrawellingTrip(
  settings: ServiceSettings,
  leg: LegForCheckin
): Promise<TrawellingResolution> {
  const base = (settings.baseUrl || DEFAULT_TRAEWELLING_BASE).replace(
    /\/+$/,
    ''
  )
  const line = lineName(leg)
  const fromName = leg.from?.name
  const toName = leg.to?.name
  const start = startTimeMs(leg)
  if (!fromName || !toName) {
    return { error: 'The leg has no stop names to check in with.', ok: false }
  }

  // 1. The boarding stop's station id.
  let fromStations: any[] = []
  try {
    fromStations = await trawellingStationIds(base, settings.token, fromName)
  } catch {
    // The lookup below reports the failure.
  }
  if (fromStations.length === 0) {
    return {
      error: `Träwelling does not know a station "${fromName}".`,
      ok: false
    }
  }

  // The destination's station id: matched by id first when the autocomplete
  // resolves it, so a differently worded stopover name cannot break the
  // checkin (rider report 2026-12-08: "Longjumeau → Épinay-sur-Orge is not
  // part of the T12 journey found" for stopovers the services name their
  // own way).
  let toStationId: number | null = null
  try {
    toStationId = await trawellingStationId(base, settings.token, toName)
  } catch {
    // The name-based match below still has a chance.
  }

  // 2. The departures board of each candidate station, around the leg's
  // departure: the first candidate is not always the right one of a
  // generic name (rider report 2026-12-08: the leg boarded the métro 6
  // at "Bel-Air" but the first autocomplete candidate was another
  // Bel-Air, whose board shows no "6" departure).
  const matchDeparture = (d: any) => {
    if (!d?.tripId || d?.cancelled) return false
    if (line && String(d?.line?.name ?? d?.line?.id ?? '') !== line) {
      return false
    }
    const when = Date.parse(d.when ?? d.plannedWhen ?? '')
    if (Number.isNaN(when)) return false
    return Math.abs(when - start) <= DEPARTURE_MATCH_TOLERANCE_MS
  }
  let fromStationId: number | null = null
  let departure: any = null
  let boardError: string | null = null
  for (const station of fromStations.slice(0, 6)) {
    const departuresUrl =
      `${base}/v1/station/${station.id}/departures` +
      `?when=${encodeURIComponent(new Date(start).toISOString())}`
    const departures = await readJson(departuresUrl, {
      headers: bearer(settings.token)
    })
    if (!departures.ok) {
      boardError ??= trawellingError(departures.json, departures.status)
      continue
    }
    const found = (departures.json?.data ?? []).find(matchDeparture)
    if (found) {
      fromStationId = station.id
      departure = found
      break
    }
  }
  if (!departure) {
    return {
      error:
        boardError ??
        `No ${line || 'transit'} departure from ${fromName} matches this leg.`,
      ok: false
    }
  }
  const departureLineName = String(
    departure.line?.name ?? departure.line?.id ?? line
  )

  // 3. The trip behind that departure, for its internal id and stopovers.
  const tripUrl =
    `${base}/v1/trains/trip` +
    `?hafasTripId=${encodeURIComponent(departure.tripId)}` +
    `&lineName=${encodeURIComponent(departureLineName)}`
  const trip = await readJson(tripUrl, { headers: bearer(settings.token) })
  if (!trip.ok) {
    return { error: trawellingError(trip.json, trip.status), ok: false }
  }
  const tripData = trip.json?.data
  const stopovers: any[] = tripData?.stopovers ?? []
  const startIndex = stopovers.findIndex(
    (s: any) =>
      s?.station?.id === fromStationId ||
      (s?.station?.name != null && stationNamesMatch(fromName, s.station.name))
  )
  const destIndex = stopovers.findIndex(
    (s: any, i: number) =>
      i > startIndex &&
      ((toStationId != null && s?.station?.id === toStationId) ||
        (s?.station?.name != null && stationNamesMatch(toName, s.station.name)))
  )
  if (startIndex < 0 || destIndex < 0) {
    return {
      error: `${fromName} → ${toName} is not part of the ${
        line || 'trip'
      } journey found.`,
      ok: false
    }
  }
  const startStopover = stopovers[startIndex]
  const destStopover = stopovers[destIndex]
  if (!startStopover.departurePlanned || !destStopover.arrivalPlanned) {
    return {
      error: `The ${
        line || 'trip'
      } journey found has no times for ${fromName} → ${toName}.`,
      ok: false
    }
  }

  return {
    ok: true,
    trip: {
      arrival: destStopover.arrivalPlanned,
      departure: startStopover.departurePlanned,
      destination: destStopover.station.id,
      journeyId: String(tripData?.tripId ?? departure.tripId),
      lineName: String(tripData?.lineName ?? departureLineName),
      start: startStopover.station.id
    }
  }
}

/**
 * Check a leg into Träwelling: the documented autocomplete → departures →
 * trip → checkin flow. The checkin body carries the trip's INTERNAL id, the
 * two STATION ids and the trip's own planned stopover times, so the server's
 * stopover lookup (`train_station_id` + `departure_planned`/`arrival_planned`)
 * matches.
 */
export async function trawellingCheckin(
  settings: ServiceSettings,
  leg: LegForCheckin,
  resolved?: TrawellingResolution
): Promise<CheckinResult> {
  const base = (settings.baseUrl || DEFAULT_TRAEWELLING_BASE).replace(
    /\/+$/,
    ''
  )
  const resolution = resolved ?? (await resolveTrawellingTrip(settings, leg))
  if (!resolution.ok) {
    return { error: resolution.error, ok: false }
  }
  const checkin = await readJson(`${base}/v1/trains/checkin`, {
    body: JSON.stringify({
      arrival: resolution.trip.arrival,
      departure: resolution.trip.departure,
      destination: resolution.trip.destination,
      lineName: resolution.trip.lineName,
      start: resolution.trip.start,
      tripId: resolution.trip.journeyId
    }),
    headers: bearer(settings.token),
    method: 'POST'
  })
  if (!checkin.ok) {
    return { error: trawellingError(checkin.json, checkin.status), ok: false }
  }
  const statusId = checkin.json?.data?.status?.id ?? checkin.json?.data?.id
  return { ok: true, statusId: statusId != null ? String(statusId) : undefined }
}

/**
 * The transitous/MOTIS leg ref for a travelynx MOTIS checkin: the journey id
 * (Träwelling's trip id, transitous' tripId — one and the same) and the
 * EXACT MOTIS stop id of the boarding stopover, which transitous' trip
 * response lists per stop (verified live: travelynx matches
 * stopover.stop.id against this).
 */
export interface MotisRef {
  journeyId: string
  stopId: string
}

/** The public transitous MOTIS instance, travelynx's MOTIS backend too. */
export const DEFAULT_MOTIS_BASE = 'https://api.transitous.org'

/**
 * The boarding stop's MOTIS stop id, from transitous' own trip response for
 * the resolved journey. No token: transitous' public API asks for an
 * identifying User-Agent instead, which every browser sets by itself.
 */
export async function resolveMotisStopId(
  journeyId: string,
  stopName?: string,
  baseUrl?: string
): Promise<string | null> {
  if (!stopName) return null
  const base = (baseUrl || DEFAULT_MOTIS_BASE).replace(/\/+$/, '')
  const trip = await readJson(
    `${base}/api/v6/trip?tripId=${encodeURIComponent(journeyId)}`
  )
  const leg = trip.json?.legs?.[0]
  const stops: any[] = leg
    ? [leg.from, ...(leg.intermediateStops ?? []), leg.to]
    : []
  const stop = stops.find(
    (s: any) => s?.name != null && stationNamesMatch(stopName, s.name)
  )
  return stop?.stopId ?? null
}

/**
 * The live_transit_world base whose /api/travelynx relays check-in
 * payloads, when one is configured (configureTravelynxRelay): travelynx's
 * API sends no CORS headers, so the browser's only direct option is an
 * opaque no-cors request it cannot verify — the check-in can be refused
 * server-side and still read as "sent" (rider report 2027-01-01: the Go
 * Mode card said the check-in was done, travelynx held nothing). Through
 * the relay the answer — errors included — comes back readable.
 */
let travelynxRelayBase: string | null = null

/**
 * Sets the live_transit_world base (e.g. https://map.spiralo.net) whose
 * /api/travelynx serves as the readable transport for travelynx calls.
 * Unset (the default): the direct requests below, with their blind spots.
 */
export function configureTravelynxRelay(apiBaseUrl?: string | null) {
  travelynxRelayBase = apiBaseUrl ? apiBaseUrl.replace(/\/+$/, '') : null
}

/** POST travelynx one checkin body, with the browser-CORS workaround. */
async function sendTravelynx(
  base: string,
  body: string
): Promise<CheckinResult> {
  // The relay first: a readable answer, whatever travelynx decided. Only
  // when no relay is configured (or it cannot be reached) do the direct
  // requests below run, with their opaque blind spots.
  if (travelynxRelayBase) {
    try {
      const response = await fetch(`${travelynxRelayBase}/api/travelynx`, {
        body,
        headers: { 'Content-Type': 'application/json' },
        method: 'POST'
      })
      const json = await response.json().catch(() => null)
      if (json && typeof json === 'object') {
        if (json.success) return { ok: true }
        return {
          error:
            (json.error && String(json.error)) ||
            `travelynx API error (HTTP ${response.status})`,
          ok: false
        }
      }
    } catch {
      // The relay is down: the direct paths below get their chance.
    }
  }
  try {
    const response = await readJson(`${base}/api/v1/travel`, {
      body,
      headers: { 'Content-Type': 'application/json' },
      method: 'POST'
    })
    const json = response.json
    if (!json?.success) {
      return {
        error: json?.error || `travelynx API error (HTTP ${response.status})`,
        ok: false
      }
    }
    return { ok: true }
  } catch {
    // A refused preflight never reached travelynx; a simple request does.
    try {
      await fetch(`${base}/api/v1/travel`, {
        body,
        headers: { 'Content-Type': 'text/plain' },
        method: 'POST',
        mode: 'no-cors'
      })
      return { ok: true, sent: true }
    } catch {
      return {
        error:
          'travelynx is unreachable from the browser (its API sends no CORS headers).',
        ok: false
      }
    }
  }
}

/**
 * Check a leg into travelynx.
 *
 * MOTIS is preferred over IRIS: given a resolved MOTIS ref (journey id + the
 * boarding stop's transitous stop id), travelynx resolves the run through
 * the same MOTIS data the trip planner sees — which works for buses, trams
 * and S-Bahn that DB's IRIS does not know, and does not depend on the train
 * being on the departures board right now (both verified against the live
 * API). Without a ref — Träwelling unlinked, or the resolution failed —
 * travelynx falls back to an IRIS checkin by train type/number and station
 * names.
 *
 * travelynx's API sends no CORS headers, so a browser cannot read the answer
 * — often the request itself is refused when the JSON content type triggers
 * a preflight. When that happens, the check-in is re-sent as a simple
 * `no-cors` request: travelynx executes it, but the result comes back
 * opaque, which the caller reports as "sent" rather than "checked in".
 */
export async function travelynxCheckin(
  settings: ServiceSettings,
  leg: LegForCheckin,
  motisRef?: MotisRef | null
): Promise<CheckinResult> {
  const base = (settings.baseUrl || DEFAULT_TRAVELYNX_BASE).replace(/\/+$/, '')
  const fromName = leg.from?.name
  const toName = leg.to?.name
  if (!fromName || !toName) {
    return { error: 'The leg has no stop names to check in with.', ok: false }
  }

  if (motisRef) {
    const motisBody = JSON.stringify({
      action: 'checkin',
      fromStation: motisRef.stopId,
      motis: 'transitous',
      token: settings.token,
      toStation: toName,
      train: { journeyID: motisRef.journeyId }
    })
    const motisResult = await sendTravelynx(base, motisBody)
    if (motisResult.ok) return motisResult
    // The IRIS fallback below gets its own chance; its error wins if it
    // fails too, as the rider can act on a type/number mismatch.
  }

  const body = JSON.stringify({
    action: 'checkin',
    fromStation: fromName,
    token: settings.token,
    toStation: toName,
    train: travelynxTrainRef(leg)
  })
  return sendTravelynx(base, body)
}

/**
 * travelynx check-in for the rider's whole settings: prefer MOTIS (resolved
 * through Träwelling, which shares transitous journey ids) when Träwelling
 * is linked, and fall back to IRIS otherwise.
 */
export async function travelynxCheckinPreferMotis(
  settings: CheckinSettings,
  leg: LegForCheckin
): Promise<CheckinResult> {
  let motisRef: MotisRef | null = null
  if (settings.trawelling.enabled && settings.trawelling.token) {
    try {
      const resolved = await resolveTrawellingTrip(settings.trawelling, leg)
      if (resolved.ok) {
        const stopId = await resolveMotisStopId(
          resolved.trip.journeyId,
          leg.from?.name
        )
        if (stopId) {
          motisRef = { journeyId: resolved.trip.journeyId, stopId }
        }
      }
    } catch {
      // IRIS fallback below.
    }
  }
  return travelynxCheckin(settings.travelynx, leg, motisRef)
}

/**
 * Delete one Träwelling status — how a check-in is taken back, be it the
 * trip in progress or one still to come. The status id is the one the
 * checkin response returned and the UI kept.
 */
export async function deleteTrawellingStatus(
  settings: ServiceSettings,
  statusId: string
): Promise<CheckinResult> {
  const base = (settings.baseUrl || DEFAULT_TRAEWELLING_BASE).replace(
    /\/+$/,
    ''
  )
  const response = await fetch(
    `${base}/v1/status/${encodeURIComponent(statusId)}`,
    { headers: bearer(settings.token), method: 'DELETE' }
  )
  if (!response.ok) {
    return {
      error: `Träwelling API error (HTTP ${response.status})`,
      ok: false
    }
  }
  return { ok: true }
}

/** Undo travelynx' latest check-in (only while the journey is current). */
export async function travelynxUndo(
  settings: ServiceSettings
): Promise<CheckinResult> {
  const base = (settings.baseUrl || DEFAULT_TRAVELYNX_BASE).replace(/\/+$/, '')
  return sendTravelynx(
    base,
    JSON.stringify({ action: 'undo', token: settings.token })
  )
}

/**
 * Take back a whole check-in round, from the results checkinLeg returned:
 * every Träwelling status the round created is deleted (past or future
 * alike), and travelynx' journey is undone.
 */
export interface UndoRequest {
  /** Undo travelynx' current journey. */
  travelynx?: boolean
  /** The Träwelling status to delete (the checkin response's id). */
  trawellingStatusId?: string
}

export async function undoCheckins(
  settings: CheckinSettings,
  request: UndoRequest
): Promise<Partial<Record<CheckinService, CheckinResult>>> {
  const jobs: Promise<[CheckinService, CheckinResult]>[] = []
  if (
    request.trawellingStatusId &&
    settings.trawelling.enabled &&
    settings.trawelling.token
  ) {
    jobs.push(
      deleteTrawellingStatus(
        settings.trawelling,
        request.trawellingStatusId
      ).then((r) => ['trawelling', r] as [CheckinService, CheckinResult])
    )
  }
  if (
    request.travelynx &&
    settings.travelynx.enabled &&
    settings.travelynx.token
  ) {
    jobs.push(
      travelynxUndo(settings.travelynx).then(
        (r) => ['travelynx', r] as [CheckinService, CheckinResult]
      )
    )
  }
  const entries = await Promise.all(jobs)
  return Object.fromEntries(entries)
}

/** Check one leg into every enabled service, in parallel. */
export async function checkinLeg(
  settings: CheckinSettings,
  leg: LegForCheckin
): Promise<Partial<Record<CheckinService, CheckinResult>>> {
  // Träwelling's resolution is shared: its trip is BOTH the Träwelling
  // checkin's payload and travelynx's MOTIS journey.
  let resolution: Promise<TrawellingResolution> | null = null
  if (settings.trawelling.enabled && settings.trawelling.token) {
    resolution = resolveTrawellingTrip(settings.trawelling, leg)
  }

  const jobs: Promise<[CheckinService, CheckinResult]>[] = []
  if (resolution) {
    jobs.push(
      resolution
        .then((r) => trawellingCheckin(settings.trawelling, leg, r))
        .then((r) => ['trawelling', r] as [CheckinService, CheckinResult])
    )
  }
  if (settings.travelynx.enabled && settings.travelynx.token) {
    const motisRef = resolution
      ? resolution
          .then(async (r) => {
            if (!r.ok) return null
            const stopId = await resolveMotisStopId(
              r.trip.journeyId,
              leg.from?.name
            )
            return stopId
              ? ({ journeyId: r.trip.journeyId, stopId } as MotisRef)
              : null
          })
          .catch(() => null)
      : Promise.resolve(null)
    jobs.push(
      motisRef
        .then((ref) => travelynxCheckin(settings.travelynx, leg, ref))
        .then((r) => ['travelynx', r] as [CheckinService, CheckinResult])
    )
  }
  const entries = await Promise.all(jobs)
  return Object.fromEntries(entries)
}
