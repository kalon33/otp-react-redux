/**
 * Utility to load and query the IDFM open-data "positionnement-dans-la-rame"
 * referential (provided by the RATP).
 *
 * For each (line, boarding station, exit or connection to reach), this referential
 * documents where to stand on the platform: a coarse position ("Avant", "Milieu",
 * "Arrière"), the recommended carriage number and the number of carriages of the
 * line's trains.
 *
 * The dataset is exposed as a CORS-enabled CSV export on the IDFM open-data portal,
 * so it can be fetched directly from the browser and cached for the session.
 */

export const POSITIONNEMENT_DANS_LA_RAME_URL =
  'https://data.iledefrance-mobilites.fr/api/explore/v2.1/catalog/datasets/positionnement-dans-la-rame/exports/csv?use_labels=false'

export type CarriagePosition = 'Avant' | 'Milieu' | 'Arrière'

export type CarriageTargetType = 'access_point' | 'stop_point'

export interface CarriagePositionAdvice {
  /** Total number of carriages of the line's trains (train length). */
  carriageCount: number
  /** Recommended carriage, 1-based from the front of the train. */
  carriageNumber: number
  /** Coarse position of the recommended carriage on the platform. */
  position: CarriagePosition
  /** The exit or connection the row documents (to_* columns). */
  targetId?: string
  targetName?: string
  targetType?: CarriageTargetType
}

interface ReferentialIndex {
  advice: Map<string, CarriagePositionAdvice>
  /** Advice keyed on the ALIGHT PLATFORM's arrêt de référence id: "<fromId>|<name-key>". */
  adviceByPlatform: Map<string, CarriagePositionAdvice>
  /** Connection rows keyed on the CONNECTION platform's arrêt de référence id: "<toId>|<line>|<station>". */
  adviceByTargetPlatform: Map<string, CarriagePositionAdvice>
  carriageCountByLine: Map<string, number>
  /** Every documented target of a (line, alight station), target-typed. */
  stationRows: Map<string, CarriagePositionAdvice[]>
}

const EMPTY_REFERENTIAL: ReferentialIndex = {
  advice: new Map(),
  adviceByPlatform: new Map(),
  adviceByTargetPlatform: new Map(),
  carriageCountByLine: new Map(),
  stationRows: new Map()
}

let referentialPromise: Promise<ReferentialIndex> | null = null

/**
 * Normalizes a line or station name for lookups: uppercase, unaccented,
 * hyphens/apostrophes turned to spaces, whitespace collapsed.
 */
export function normalizeStationName(name: string): string {
  if (!name) return ''
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’()]/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()
}

function adviceKey(line: string, station: string, destination: string): string {
  return [
    normalizeStationName(line),
    normalizeStationName(station),
    normalizeStationName(destination)
  ].join('|')
}

/**
 * The IDFM portal's CSV export is SEMICOLON-delimited
 * ("from_type;from_id;from_name;…", the French decimal convention) — a parser
 * hardcoded to commas read every row as a single field, so every lookup came
 * back empty and the whole referential silently degraded to nothing (rider
 * report 2026-12-04: no placement advice anywhere on métro 6 / RER C / T12).
 * Sniffs the delimiter from a line, outside double quotes: more ';' than ','
 * means the semicolon export, else the comma variant.
 */
export function detectCsvDelimiter(line: string): ';' | ',' {
  // Outside quotes: the French CSV export carries ';' between every field
  // and no commas, while a comma export carries none.
  let semicolons = 0
  let commas = 0
  let inQuotes = false
  for (const char of line) {
    if (char === '"') inQuotes = !inQuotes
    else if (!inQuotes) {
      if (char === ';') semicolons++
      else if (char === ',') commas++
    }
  }
  return semicolons > commas ? ';' : ','
}

/**
 * Parses a single CSV line, honoring double-quoted fields and the dataset's
 * own delimiter (see detectCsvDelimiter).
 */
export function parseCsvLine(line: string, delimiter?: string): string[] {
  const sniffed = delimiter ?? detectCsvDelimiter(line)
  const fields: string[] = []
  let current = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const char = line[i]
    if (inQuotes) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        current += char
      }
    } else if (char === '"') {
      inQuotes = true
    } else if (char === sniffed) {
      fields.push(current)
      current = ''
    } else {
      current += char
    }
  }
  fields.push(current)
  return fields
}

/**
 * Parses the raw referential CSV content into the lookup index.
 */
/** CSV column indices the parser and the row indexer share. */
interface ReferentialColumns {
  fromIdIndex: number
  fromNameIndex: number
  lineNameIndex: number
  positionAverageIndex: number
  positionIndex: number
  positionMaxIndex: number
  toIdIndex: number
  toNameIndex: number
  toTypeIndex: number
}

function referentialColumns(headers: string[]): ReferentialColumns | undefined {
  const column = (name: string): number => headers.indexOf(name)
  const columns: ReferentialColumns = {
    fromIdIndex: column('from_id'),
    fromNameIndex: column('from_name'),
    lineNameIndex: column('line_name'),
    positionAverageIndex: column('position_average'),
    positionIndex: column('position'),
    positionMaxIndex: column('position_max'),
    toIdIndex: column('to_id'),
    toNameIndex: column('to_name'),
    toTypeIndex: column('to_type')
  }
  const required = [
    columns.fromNameIndex,
    columns.lineNameIndex,
    columns.toNameIndex,
    columns.positionAverageIndex
  ]
  return required.every((index) => index >= 0) ? columns : undefined
}

/** The row's advice and its keys, or undefined when the row must be skipped. */
interface ParsedReferentialRow {
  advice?: CarriagePositionAdvice
  carriageCount: number
  key: string
  lineName: string
  stationKey: string
}

function parseReferentialRow(
  columns: ReferentialColumns,
  fields: string[]
): ParsedReferentialRow | undefined {
  const lineName = fields[columns.lineNameIndex]
  const fromName = fields[columns.fromNameIndex]
  const toName = fields[columns.toNameIndex]
  const positionAverage = fields[columns.positionAverageIndex]
  if (!lineName || !fromName || !toName) return undefined
  const carriageCount = parseInt(fields[columns.positionMaxIndex], 10)
  const knownPositions = ['Avant', 'Milieu', 'Arrière']
  const stationKey = [
    normalizeStationName(lineName),
    normalizeStationName(fromName)
  ].join('|')
  if (!knownPositions.includes(positionAverage)) {
    return { carriageCount, key: '', lineName, stationKey }
  }
  const targetType: CarriageTargetType =
    columns.toTypeIndex >= 0 && fields[columns.toTypeIndex] === 'stop_point'
      ? 'stop_point'
      : 'access_point'
  const targetId =
    columns.toIdIndex >= 0
      ? String(parseInt(fields[columns.toIdIndex], 10) || '')
      : ''
  return {
    advice: {
      carriageCount: carriageCount || 0,
      carriageNumber: parseInt(fields[columns.positionIndex], 10) || 0,
      position: positionAverage as CarriagePosition,
      targetId: targetId || undefined,
      targetName: toName,
      targetType
    },
    carriageCount,
    key: adviceKey(lineName, fromName, toName),
    lineName,
    stationKey
  }
}

/**
 * Indexes one CSV row into the referential's lookup maps: the name-keyed
 * advice (first row per (line, station, target name)), the per-station target
 * rows, the direction-correct platform join (from_id) and the exact
 * connection join (to_id of stop_point targets).
 */
/** The per-station target rows: one entry per documented target. */
function indexStationRow(
  index: ReferentialIndex,
  parsed: ParsedReferentialRow,
  parsedAdvice: CarriagePositionAdvice
): void {
  const rows = index.stationRows.get(parsed.stationKey) ?? []
  const duplicateRow = rows.some(
    (row) =>
      row.targetId === parsedAdvice.targetId &&
      row.targetName === parsedAdvice.targetName
  )
  if (!duplicateRow) {
    index.stationRows.set(parsed.stationKey, [...rows, parsedAdvice])
  }
}

/** The exact connection join: the row whose to_id is the platform the rider
 * changes to — no name ambiguity. */
function indexConnectionRow(
  index: ReferentialIndex,
  parsed: ParsedReferentialRow,
  parsedAdvice: CarriagePositionAdvice
): void {
  if (
    parsedAdvice.targetType === 'stop_point' &&
    parsedAdvice.targetId &&
    !index.adviceByTargetPlatform.has(
      `${parsedAdvice.targetId}|${parsed.stationKey}`
    )
  ) {
    index.adviceByTargetPlatform.set(
      `${parsedAdvice.targetId}|${parsed.stationKey}`,
      parsedAdvice
    )
  }
}

function indexReferentialRow(
  index: ReferentialIndex,
  columns: ReferentialColumns,
  fields: string[]
): void {
  const parsed = parseReferentialRow(columns, fields)
  if (!parsed) return
  if (parsed.carriageCount >= 2) {
    const normalizedLine = normalizeStationName(parsed.lineName)
    index.carriageCountByLine.set(
      normalizedLine,
      Math.max(
        index.carriageCountByLine.get(normalizedLine) ?? 0,
        parsed.carriageCount
      )
    )
  }
  const parsedAdvice = parsed.advice
  if (!parsedAdvice) return
  if (!index.advice.has(parsed.key)) {
    index.advice.set(parsed.key, parsedAdvice)
  }
  indexStationRow(index, parsed, parsedAdvice)
  indexConnectionRow(index, parsed, parsedAdvice)
  // The direction-correct index: GTFS IDFM names each direction's platform
  // with its own arrêt de référence (métro 6 at Bercy: IDFM:22178 for one
  // direction, IDFM:463128 for the other), and from_id IS that arrêt's id —
  // so a rider whose leg names the platform gets the row written for the
  // direction that platform serves, not whichever row the CSV happened to
  // list first (the name-keyed map above cannot tell the directions apart).
  const fromId =
    columns.fromIdIndex >= 0 ? fields[columns.fromIdIndex] : undefined
  if (fromId && !index.adviceByPlatform.has(`${fromId}|${parsed.key}`)) {
    index.adviceByPlatform.set(`${fromId}|${parsed.key}`, parsedAdvice)
  }
}

/**
 * Parses the raw referential CSV content into the lookup index.
 */
export function parseReferentialCsv(csv: string): ReferentialIndex {
  const lines = csv.split(/\r?\n/).filter((line) => line.length > 0)
  if (lines.length < 2) return EMPTY_REFERENTIAL

  // The delimiter is a property of the whole file: sniff it from the header
  // once and use it for every row, so one odd row cannot flip the parse.
  const sniffedDelimiter = detectCsvDelimiter(lines[0])
  const headers = parseCsvLine(lines[0], sniffedDelimiter).map((header) =>
    header.trim()
  )
  const columns = referentialColumns(headers)
  if (!columns) return EMPTY_REFERENTIAL

  const index: ReferentialIndex = {
    advice: new Map(),
    adviceByPlatform: new Map(),
    adviceByTargetPlatform: new Map(),
    carriageCountByLine: new Map(),
    stationRows: new Map()
  }

  for (const line of lines.slice(1)) {
    indexReferentialRow(index, columns, parseCsvLine(line, sniffedDelimiter))
  }

  return index
}

/**
 * Fetches the referential (once) and returns its lookup index.
 * Failures resolve to an empty index so the UI degrades gracefully.
 */
export function getPositionnementReferential(
  url: string = POSITIONNEMENT_DANS_LA_RAME_URL
): Promise<ReferentialIndex> {
  if (!referentialPromise) {
    referentialPromise = fetch(url)
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return response.text()
      })
      .then((csv) => parseReferentialCsv(csv))
      .catch((error) => {
        console.warn(
          'Could not load the IDFM positionnement-dans-la-rame referential:',
          error
        )
        referentialPromise = null
        return EMPTY_REFERENTIAL
      })
  }
  return referentialPromise
}

/**
 * The arrêt de référence number of an IDFM GTFS stop id, when the stop IS one
 * ("IDFM:22178" — métro/bus/tram platforms; the RER/Transilien stop places are
 * "IDFM:monomodalStopPlace:…" and do not carry one). The referential's from_id
 * is that number, which is how the direction of a positionnement row is told:
 * each direction's platform has its own arrêt de référence.
 */
export function idfmReferenceStopId(gtfsId?: string | null): string | null {
  const match = /^(?:IDFM:)?(\d+)$/.exec(String(gtfsId || '').trim())
  return match ? match[1] : null
}

/**
 * The zone d'arrêt number of an IDFM GTFS stop id, when the stop is one
 * ("IDFM:monomodalStopPlace:58728" — the RER/Transilien stop places; the
 * métro/bus/tram platforms are arrêts de référence instead and return null).
 */
export function idfmStopPlaceZoneId(gtfsId?: string | null): string | null {
  const match = /^IDFM:monomodalStopPlace:(\d+)$/.exec(
    String(gtfsId || '').trim()
  )
  return match ? match[1] : null
}

/**
 * The IDFM open-data "Référentiel des arrêts : Relations" dataset: it lists
 * the relations between the objects of the stops referential, in particular
 * arrêt de référence (arrid) ↔ zone d'arrêt (zdaid). Queried through the
 * records API with a per-zone filter — a few rows per stop, not the 7.5 Mo
 * full CSV export.
 */
export const ARRETS_RELATIONS_RECORDS_URL =
  'https://data.iledefrance-mobilites.fr/api/explore/v2.1/catalog/datasets/relations/records'

/**
 * The IDFM open-data "Référentiel des arrêts : Accès" dataset: the station
 * entrances/exits, each carrying its arrêt de rattachement (arrid), its
 * coordinates (accgeopoint) and whether it IS an exit (accisexit). The
 * positionnement referential's access_point to_id values are this dataset's
 * accid, so an exit's location is how the exit closest to the rider's final
 * destination is told — geometrically, not by name.
 */
export const ARRETS_ACCES_RECORDS_URL =
  'https://data.iledefrance-mobilites.fr/api/explore/v2.1/catalog/datasets/acces/records'

export interface AccessPoint {
  /** Whether the access is an exit (accisexit), not just an entrance. */
  isExit: boolean
  lat: number
  lon: number
}

/** Access points, cached per accid for the session (one records-API call). */
const accessPointCache = new Map<string, Promise<AccessPoint | null>>()

/**
 * One access point (exit/entrance) of the stops referential, by the accid the
 * positionnement referential names as its access_point targets. Resolves to
 * null when unknown or unreachable so callers fall back to aggregation.
 */
export function getAccessPoint(
  accid: string,
  url: string = ARRETS_ACCES_RECORDS_URL
): Promise<AccessPoint | null> {
  const cached = accessPointCache.get(accid)
  if (cached) return cached
  const promise = fetch(
    `${url}?where=accid%3D%22${encodeURIComponent(
      accid
    )}%22&select=accisexit,accgeopoint&limit=1`
  )
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return response.json() as Promise<{
        results?: Array<{
          fields?: {
            accgeopoint?: { lat?: number; lon?: number }
            accisexit?: string
          }
          record?: {
            fields?: {
              accgeopoint?: { lat?: number; lon?: number }
              accisexit?: string
            }
          }
        }>
      }>
    })
    .then((payload) => {
      // The records API answers with the fields FLAT on the result
      // ({"accisexit":"true","accgeopoint":{...}}); older snapshots nest
      // them under record.fields — read both shapes through one loose view.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const result: any = payload.results?.[0]
      const fields = result?.record?.fields ?? result?.fields ?? result
      const point = fields?.accgeopoint
      if (!point || point.lat == null || point.lon == null) return null
      return {
        isExit:
          String(fields?.accisexit ?? '')
            .trim()
            .toLowerCase() === 'true',
        lat: point.lat,
        lon: point.lon
      }
    })
    .catch((error) => {
      console.warn(
        `Could not resolve access point ${accid} of the stops referential:`,
        error
      )
      return null
    })
  accessPointCache.set(accid, promise)
  return promise
}

/** Squared planar distance, enough to compare two exits' proximity. */
function squaredDistance(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number }
): number {
  const dLat = a.lat - b.lat
  const dLon = a.lon - b.lon
  return dLat * dLat + dLon * dLon
}

/** Resolved zones, cached for the session (one records-API call per zone). */
const zoneArretsCache = new Map<string, Promise<string[]>>()

/**
 * The arrêts de référence (the physical platforms/tracks) attached to a zone
 * d'arrêt, from the IDFM open-data referential of stops. Resolves to an empty
 * list when the zone is unknown or the API cannot be reached, so callers fall
 * back to their name-keyed lookup.
 */
export function getZoneArrets(
  zoneId: string,
  url: string = ARRETS_RELATIONS_RECORDS_URL
): Promise<string[]> {
  const cached = zoneArretsCache.get(zoneId)
  if (cached) return cached
  const promise = fetch(
    `${url}?where=zdaid%3D%22${encodeURIComponent(
      zoneId
    )}%22&select=arrid&limit=500`
  )
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return response.json() as Promise<{
        results?: Array<{
          arrid?: string | number
          fields?: { arrid?: string | number }
          record?: { fields?: { arrid?: string | number } }
        }>
      }>
    })
    .then((payload) => {
      const ids = new Set<string>()
      for (const result of payload.results || []) {
        // The records API answers with arrid FLAT on the result
        // ({"arrid":"473919"}); older snapshots nest it under fields —
        // read both. The nested-only read made every zone resolve to an
        // empty list, silently breaking the RER/Transilien direction and
        // connection joins.
        const arrId =
          result.arrid ?? result.record?.fields?.arrid ?? result.fields?.arrid
        if (arrId != null && arrId !== '') ids.add(String(arrId))
      }
      return Array.from(ids)
    })
    .catch((error) => {
      console.warn(
        `Could not resolve the arrêts de référence of zone d'arrêt ${zoneId}:`,
        error
      )
      return []
    })
  zoneArretsCache.set(zoneId, promise)
  return promise
}

/**
 * The advice of the row whose connection platform (to_id, an arrêt de
 * référence) is the one the rider continues on — the exact join for a
 * transfer: no name ambiguity, and a zone d'arrêt connection (RER/Transilien
 * next leg) resolves through the stops referential like the alight one.
 */
async function connectionAdvice(
  referential: ReferentialIndex,
  line: string,
  station: string,
  targetPlatformId?: string | null
): Promise<CarriagePositionAdvice | undefined> {
  const stationKey = [
    normalizeStationName(line),
    normalizeStationName(station)
  ].join('|')
  const targetId = idfmReferenceStopId(targetPlatformId)
  if (targetId) {
    return referential.adviceByTargetPlatform.get(`${targetId}|${stationKey}`)
  }
  const zoneId = idfmStopPlaceZoneId(targetPlatformId)
  if (zoneId) {
    const arretIds = await getZoneArrets(zoneId)
    const advices = new Map<string, CarriagePositionAdvice>()
    for (const arretId of arretIds) {
      const byTarget = referential.adviceByTargetPlatform.get(
        `${arretId}|${stationKey}`
      )
      if (byTarget) advices.set(JSON.stringify(byTarget), byTarget)
    }
    if (advices.size === 1) return advices.values().next().value
  }
  return undefined
}

/**
 * The most frequently documented (position, carriage) pair among the given
 * rows: how the station's exits are summarized when the rider's own exit is
 * unknown (the leg ends at their destination).
 */
function mostFrequentAdvice(
  rows: CarriagePositionAdvice[] | undefined
): CarriagePositionAdvice | undefined {
  if (!rows || rows.length === 0) return undefined
  const counts = new Map<string, number>()
  for (const row of rows) {
    const key = `${row.position}|${row.carriageNumber}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  let bestKey = ''
  let bestCount = -1
  counts.forEach((count, key) => {
    if (count > bestCount || (count === bestCount && key < bestKey)) {
      bestKey = key
      bestCount = count
    }
  })
  return rows.find((row) => `${row.position}|${row.carriageNumber}` === bestKey)
}

/**
 * How to be positioned in the train to come out by the station's exits when
 * the rider's own exit is unknown: the exit geometrically closest to the
 * rider's final destination is chosen (through the stops referential's
 * access-point coordinates); without a destination point, the most
 * frequently documented position among the station's access points.
 */
async function exitsAdvice(
  referential: ReferentialIndex,
  line: string,
  station: string,
  destinationPoint?: { lat: number; lon: number } | null
): Promise<CarriagePositionAdvice | undefined> {
  const stationKey = [
    normalizeStationName(line),
    normalizeStationName(station)
  ].join('|')
  const rows = referential.stationRows.get(stationKey) ?? []
  const exits = rows.filter((row) => row.targetType === 'access_point')
  if (destinationPoint) {
    let best: CarriagePositionAdvice | undefined
    let bestDistance = Infinity
    for (const exit of exits) {
      if (!exit.targetId) continue
      const accessPoint = await getAccessPoint(exit.targetId)
      if (!accessPoint || !accessPoint.isExit) continue
      const distance = squaredDistance(accessPoint, destinationPoint)
      if (distance < bestDistance) {
        bestDistance = distance
        best = exit
      }
    }
    if (best) return best
  }
  return mostFrequentAdvice(exits.length > 0 ? exits : rows)
}

/**
 * Looks up where to stand in the train to come out by the given exit or
 * connection at the given alight station. Resolves to undefined when the
 * referential has no matching entry.
 *
 * `platformId` is the alight stop's GTFS id, and the direction of a
 * positionnement row is told by its arrêt de référence (each direction's
 * platform has its own, which the referential's from_id names):
 * - an arrêt de référence (métro/bus/tram): the row of that platform is used;
 * - a zone d'arrêt (RER/Transilien): the zone's member platforms are resolved
 *   through the IDFM referential of stops; when they all agree on the advice,
 *   it is used, otherwise the lookup is ambiguous and falls back to the
 *   name-keyed lookup (first row wins — the export's documented ambiguity);
 * - no id: the name-keyed lookup runs.
 *
 * `targetPlatformId` is the GTFS id of the platform the rider continues on
 * (the next leg's boarding stop): its connection row (to_id) is used first,
 * which names the advice without any name ambiguity. Without a destination,
 * the station's exits are summarized instead (the rider's exit is unknown).
 */
export async function getPositionnementAdvice({
  destination,
  destinationPoint,
  line,
  platformId,
  station,
  targetPlatformId
}: {
  destination?: string
  /** The itinerary's final destination (lat/lon): picks the exit nearest the remaining walk. */
  destinationPoint?: { lat: number; lon: number } | null
  line?: string
  /** The alight stop's GTFS id (leg.to.stop.id / legacy stopId). */
  platformId?: string | null
  station?: string
  /** The next leg's boarding stop GTFS id: the connection to reach. */
  targetPlatformId?: string | null
}): Promise<CarriagePositionAdvice | undefined> {
  if (!line || !station) return undefined
  const referential = await getPositionnementReferential()
  if (targetPlatformId) {
    const byConnection = await connectionAdvice(
      referential,
      line,
      station,
      targetPlatformId
    )
    if (byConnection) return byConnection
  }
  if (!destination) {
    // Without a destination the exits are summarized — but the direction
    // join still applies first: the alight platform's arrêt de référence
    // names the direction (each direction's platform has its own), and when
    // the referential documents exactly one advice for it at this station,
    // that row is the rider's direction, not the aggregate of both.
    const directionFromId = idfmReferenceStopId(platformId)
    if (directionFromId) {
      const directionPrefix = `${directionFromId}|${[
        normalizeStationName(line),
        normalizeStationName(station)
      ].join('|')}|`
      const directionCandidates = new Map<string, CarriagePositionAdvice>()
      referential.adviceByPlatform.forEach((candidate, key) => {
        if (key.startsWith(directionPrefix))
          directionCandidates.set(JSON.stringify(candidate), candidate)
      })
      if (directionCandidates.size === 1)
        return directionCandidates.values().next().value
    }
    return exitsAdvice(referential, line, station, destinationPoint)
  }
  const key = adviceKey(line, station, destination)
  const fromId = idfmReferenceStopId(platformId)
  if (fromId) {
    const byPlatform = referential.adviceByPlatform.get(`${fromId}|${key}`)
    if (byPlatform) return byPlatform
    return referential.advice.get(key)
  }
  // A RER/Transilien stop place: resolve its platforms through the stops
  // referential and keep their advice when they agree — a zone carries all
  // the platforms of the station (both directions), so disagreeing advice
  // means the direction cannot be told without boarding data.
  const zoneId = idfmStopPlaceZoneId(platformId)
  if (zoneId) {
    const arretIds = await getZoneArrets(zoneId)
    const advices = new Map<string, CarriagePositionAdvice>()
    for (const arretId of arretIds) {
      const byPlatform = referential.adviceByPlatform.get(`${arretId}|${key}`)
      if (byPlatform) advices.set(JSON.stringify(byPlatform), byPlatform)
    }
    if (advices.size === 1) return advices.values().next().value
  }
  return referential.advice.get(key)
}

/**
 * Looks up the number of carriages of the trains of the given line
 * (the train length), when the referential documents it.
 */
export function getLineCarriageCount(
  line?: string
): Promise<number | undefined> {
  if (!line) return Promise.resolve(undefined)
  return getPositionnementReferential().then((referential) =>
    referential.carriageCountByLine.get(normalizeStationName(line))
  )
}
