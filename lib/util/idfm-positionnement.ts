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
  /**
   * True when the advice is DERIVED from the stops referential's geometry
   * (quay centroids, exits, travel bearing) because the RATP referential
   * does not document the station — coarser than an official row, and the
   * UI must show it as an estimation.
   */
  estimated?: boolean
  /** Coarse position of the recommended carriage on the platform. */
  position: CarriagePosition
  /** The exit or connection the row documents (to_* columns). */
  targetId?: string
  targetName?: string
  /**
   * The exit's official number (acces referential's accshortname), when the
   * row targets an exit: "Sortie 3 — r. des Blagis".
   */
  targetShortName?: string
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
  // OTP2 scopes the plan response's gtfs ids with the feed id
  // ("1:IDFM:22158"), which this referential's ids never carry: the optional
  // scope prefix is stripped, or every id join silently failed (rider report
  // 2026-12-05: no estimation, no connection join, anywhere beyond the
  // name-keyed lookups).
  const match = /^(?:\w+:)?(?:IDFM:)?(\d+)$/.exec(String(gtfsId || '').trim())
  return match ? match[1] : null
}

/**
 * The zone d'arrêt number of an IDFM GTFS stop id, when the stop is one
 * ("IDFM:monomodalStopPlace:58728" — the RER/Transilien stop places; the
 * métro/bus/tram platforms are arrêts de référence instead and return null).
 */
export function idfmStopPlaceZoneId(gtfsId?: string | null): string | null {
  // The plan response's feed scope ("1:IDFM:monomodalStopPlace:58728") is
  // stripped: the zone id itself never carries it (see idfmReferenceStopId).
  const match = /^(?:\w+:)?IDFM:monomodalStopPlace:(\d+)$/.exec(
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
  /** The exit's street (accname): "av. du Trône". */
  name?: string
  /** The exit's official number (accshortname): 1, 2, … */
  shortName?: string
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
    )}%22&select=accisexit,accgeopoint,accname,accshortname&limit=1`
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
        lon: point.lon,
        name: fields?.accname ? String(fields.accname) : undefined,
        shortName:
          fields?.accshortname != null && fields.accshortname !== ''
            ? String(fields.accshortname)
            : undefined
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

export const ARRETS_RECORDS_URL =
  'https://data.iledefrance-mobilites.fr/api/explore/v2.1/catalog/datasets/arrets/records'

export const RELATIONS_ACCES_RECORDS_URL =
  'https://data.iledefrance-mobilites.fr/api/explore/v2.1/catalog/datasets/relations-acces/records'

/** One platform (arrêt de référence) centroid, from the stops referential. */
export interface QuayPoint {
  arrid: string
  lat: number
  lon: number
}

/** Quay centroids by zone d'arrêt, cached for the session. */
const zoneQuaysCache = new Map<string, Promise<QuayPoint[]>>()

/** Zone d'arrêt of an arrêt de référence, cached for the session. */
const arretZoneCache = new Map<string, Promise<string | null>>()

/** Real exits of a zone d'arrêt, cached for the session. */
const zoneExitsCache = new Map<string, Promise<AccessPoint[]>>()

/**
 * The member platforms (arrêts de référence centroids) of a zone d'arrêt,
 * from the IDFM stops referential — the geometry the placement estimation
 * derives its platform axis from (flat records-API payloads, see
 * getZoneArrets).
 */
export function getZoneQuays(
  zoneId: string,
  url: string = ARRETS_RECORDS_URL
): Promise<QuayPoint[]> {
  const cached = zoneQuaysCache.get(zoneId)
  if (cached) return cached
  const promise = fetch(
    `${url}?where=zdaid%3D%22${encodeURIComponent(
      zoneId
    )}%22&select=arrid,arrgeopoint&limit=100`
  )
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return response.json() as Promise<{ results?: any[] }>
    })
    .then((payload) => {
      const quays: QuayPoint[] = []
      for (const result of payload.results || []) {
        const point = result?.arrgeopoint ?? result?.fields?.arrgeopoint
        if (point?.lat == null || point?.lon == null) continue
        quays.push({
          arrid: String(result.arrid),
          lat: point.lat,
          lon: point.lon
        })
      }
      return quays
    })
    .catch((error) => {
      console.warn(
        `Could not resolve the platforms of zone d'arrêt ${zoneId}:`,
        error
      )
      return []
    })
  zoneQuaysCache.set(zoneId, promise)
  return promise
}

/**
 * The zone d'arrêt an arrêt de référence belongs to (the stops referential
 * carries each platform's zdaid), or null when unknown.
 */
export function getArretZone(
  arrid: string,
  url: string = ARRETS_RECORDS_URL
): Promise<string | null> {
  const cached = arretZoneCache.get(arrid)
  if (cached) return cached
  const promise = fetch(
    `${url}?where=arrid%3D%22${encodeURIComponent(
      arrid
    )}%22&select=zdaid&limit=1`
  )
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return response.json() as Promise<{ results?: any[] }>
    })
    .then((payload) => {
      const zdaid = payload.results?.[0]?.zdaid
      return zdaid ? String(zdaid) : null
    })
    .catch((error) => {
      console.warn(
        `Could not resolve the zone d'arrêt of platform ${arrid}:`,
        error
      )
      return null
    })
  arretZoneCache.set(arrid, promise)
  return promise
}

/**
 * The station's real exits: the zone d'arrêt's access points (the
 * relations-acces referential names them, the acces one locates them).
 */
export function getZoneExits(
  zoneId: string,
  relationsUrl: string = RELATIONS_ACCES_RECORDS_URL
): Promise<AccessPoint[]> {
  const cached = zoneExitsCache.get(zoneId)
  if (cached) return cached
  const promise = fetch(
    `${relationsUrl}?where=zdaid%3D%22${encodeURIComponent(
      zoneId
    )}%22&select=accid&limit=100`
  )
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return response.json() as Promise<{ results?: any[] }>
    })
    .then(async (payload) => {
      const exits: AccessPoint[] = []
      for (const result of payload.results || []) {
        const accid = String(result?.accid ?? '')
        if (!accid) continue
        const accessPoint = await getAccessPoint(accid)
        if (accessPoint && accessPoint.isExit) exits.push(accessPoint)
      }
      return exits
    })
    .catch((error) => {
      console.warn(
        `Could not resolve the exits of zone d'arrêt ${zoneId}:`,
        error
      )
      return []
    })
  zoneExitsCache.set(zoneId, promise)
  return promise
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
    )}%22&select=arrid&limit=100`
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
        // The chosen exit's own identity (number + street, from the acces
        // referential): the rider is told WHICH exit, not just where to
        // stand in the train.
        if (accessPoint.shortName || accessPoint.name) {
          best = {
            ...best,
            targetName: accessPoint.name ?? best.targetName,
            targetShortName: accessPoint.shortName
          }
        }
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
async function resolveAdviceLocally({
  destination,
  destinationPoint,
  line,
  platformId,
  previousPoint,
  station,
  targetPlatformId
}: {
  destination?: string
  /** The itinerary's final destination (lat/lon): picks the exit nearest the remaining walk. */
  destinationPoint?: { lat: number; lon: number } | null
  line?: string
  /** The alight stop's GTFS id (leg.to.stop.id / legacy stopId). */
  platformId?: string | null
  /**
   * The previous stop of the same leg (lat/lon): the travel bearing the
   * placement estimation needs — the front of the train points along it.
   */
  previousPoint?: { lat: number; lon: number } | null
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
    // exitsAdvice is async (it resolves each exit's access point): without
    // the await the returned promise is always truthy and the estimation
    // below was silently skipped for every undocumented station (rider
    // report 2026-12-05: RER C last leg, no advice at all).
    const byExits = await exitsAdvice(
      referential,
      line,
      station,
      destinationPoint
    )
    if (byExits) return byExits
    // No official row for this station: derive an estimation from the
    // stops referential's geometry (the last-transit-leg case is the most
    // common — the rider exits the station toward their destination).
    return estimateAdvice({
      alightStopId: platformId,
      carriageCount: lineCarriageCount(referential, line),
      destinationPoint: destinationPoint ?? null,
      previousPoint: previousPoint ?? null
    })
  }
  const key = adviceKey(line, station, destination)
  const fromId = idfmReferenceStopId(platformId)
  if (fromId) {
    const byPlatform = referential.adviceByPlatform.get(`${fromId}|${key}`)
    if (byPlatform) return byPlatform
    const byName = referential.advice.get(key)
    if (byName) return byName
    // The referential documents this station's exits under street names, not
    // the station name the lookup keys on (rider report 2026-12-05: m4 at
    // Porte d'Orléans). The ALIGHT platform's rows still name the direction
    // (each direction's platform has its own arrêt de référence): summarize
    // them, keeping the most frequent (position, carriage).
    const directionPrefix = `${fromId}|${[
      normalizeStationName(line),
      normalizeStationName(station)
    ].join('|')}|`
    const rows: CarriagePositionAdvice[] = []
    referential.adviceByPlatform.forEach((candidate, platformKey) => {
      if (platformKey.startsWith(directionPrefix)) rows.push(candidate)
    })
    const direction = mostFrequentAdvice(rows)
    if (direction) return direction
    // Undocumented station: the exits summary, else the geometric estimation.
    const byExits = await exitsAdvice(
      referential,
      line,
      station,
      destinationPoint
    )
    if (byExits) return byExits
    return estimateAdvice({
      alightStopId: platformId,
      carriageCount: lineCarriageCount(referential, line),
      destinationPoint: destinationPoint ?? null,
      previousPoint: previousPoint ?? null
    })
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
  const official = referential.advice.get(key)
  if (official) return official
  // Documented station, undocumented target: summarize its documented exits
  // (better than geometry — real rows), else derive the estimation.
  const byExits = await exitsAdvice(
    referential,
    line,
    station,
    destinationPoint
  )
  if (byExits) return byExits
  return estimateAdvice({
    alightStopId: platformId,
    carriageCount: lineCarriageCount(referential, line),
    destinationPoint: destinationPoint ?? null,
    previousPoint: previousPoint ?? null
  })
}

/**
 * The live_transit_world carriage-position API base, when one is configured
 * (configureCarriageAdviceEndpoint): the fallback advice server. Its
 * referentials (positionnement-dans-la-rame + the stops referential it
 * derives estimations from) are loaded once at ITS startup, so one request
 * per leg replaces the dozens of IDFM open-data calls a locally-derived
 * estimation needs — the answer survives an open-data portal that throttles
 * or fails the rider's browser (rider report 2026-12-05: advice on the first
 * transit leg only, the parallel legs' open-data calls collapsing).
 */
let carriageAdviceApiBase: string | null = null

/**
 * Sets the live_transit_world base URL (e.g. https://map.spiralo.net) whose
 * /api/carriage-position serves as the advice fallback. Unset (the default,
 * standalone deployments): every lookup runs against the IDFM open data.
 */
export function configureCarriageAdviceEndpoint(apiBaseUrl?: string | null) {
  carriageAdviceApiBase = apiBaseUrl ? apiBaseUrl.replace(/\/+$/, '') : null
}

/**
 * Maps a live_transit_world /api/carriage-position answer to this module's
 * advice shape: the official row (`advice`), else the derived estimation
 * (`derived`, always flagged `estimated`). Null when the server documents
 * neither — its referentials were not loaded, or the station is unknown.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
/**
 * The carriage a position names, as the third of the train it points at:
 * how the server fallback names a carriage when it carries the train length
 * but not the live carriage the caller did not pass.
 */
function estimatedCarriage(position: string, count: number): number {
  const quarter = Math.max(1, Math.round(count / 4))
  if (position === 'Avant') return Math.max(1, quarter)
  if (position === 'Arrière') return Math.max(1, count - quarter + 1)
  return Math.round((count + 1) / 2)
}

function mapServerAdvice(body: any): CarriagePositionAdvice | null {
  const positions: CarriagePosition[] = ['Avant', 'Milieu', 'Arrière']
  const advice = body?.advice
  if (advice && positions.includes(advice.position_average)) {
    return {
      carriageCount: Number(body?.carriage_count) || 0,
      carriageNumber: Number(advice.position) || 0,
      position: advice.position_average,
      targetName: undefined
    }
  }
  const derived = body?.derived
  if (derived && positions.includes(derived.position)) {
    // The exit the estimation aims at, when the server picked one: its
    // official number (exit_number) and street (exit_name).
    const exitName = derived.exit_name ? String(derived.exit_name) : undefined
    const carriageCount = Number(body?.carriage_count) || 0
    return {
      carriageCount,
      carriageNumber:
        Number(derived.carriage) ||
        (carriageCount >= 2
          ? estimatedCarriage(derived.position, carriageCount)
          : 0),
      estimated: true,
      position: derived.position,
      targetName: exitName,
      targetShortName: derived.exit_number
        ? String(derived.exit_number)
        : undefined,
      targetType: exitName ? 'access_point' : undefined
    }
  }
  return null
}

/**
 * The advice of the live_transit_world carriage-position endpoint, when one
 * is configured: the official row or the derived estimation, in one request.
 * Undefined when no endpoint is configured, when the request fails (the local
 * resolution already ran and found nothing — silence is honest), or when the
 * server documents neither.
 */
async function serverAdvice(args: {
  destination?: string
  destinationPoint?: { lat: number; lon: number } | null
  line: string
  platformId?: string | null
  previousPoint?: { lat: number; lon: number } | null
  station: string
}): Promise<CarriagePositionAdvice | undefined> {
  if (!carriageAdviceApiBase) return undefined
  const query = new URLSearchParams({ line: args.line, station: args.station })
  if (args.destination) query.set('destination', args.destination)
  if (args.platformId) query.set('stop_id', args.platformId)
  if (args.destinationPoint) {
    query.set('dest_lat', String(args.destinationPoint.lat))
    query.set('dest_lon', String(args.destinationPoint.lon))
  }
  if (args.previousPoint) {
    query.set('prev_lat', String(args.previousPoint.lat))
    query.set('prev_lon', String(args.previousPoint.lon))
  }
  try {
    const response = await fetch(
      `${carriageAdviceApiBase}/api/carriage-position?${query.toString()}`,
      // AbortSignal.timeout is absent from older runtimes (jsdom); a request
      // without a deadline is better than no fallback at all.
      { signal: AbortSignal.timeout?.(5000) }
    )
    if (!response.ok) return undefined
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const body = (await response.json()) as any
    return mapServerAdvice(body) ?? undefined
  } catch (error) {
    console.warn(
      `Could not resolve the carriage advice from ${carriageAdviceApiBase}:`,
      error
    )
    return undefined
  }
}

/**
 * Looks up where to stand in the train, resolving locally against the IDFM
 * open data first (all the platform/connection joins live there) and falling
 * back to the configured live_transit_world endpoint when the local
 * resolution documents nothing — its server-side referentials answer in one
 * request, robust to a throttling open-data portal.
 */
/**
 * Attaches the exit's identity (official number accshortname + street
 * accname, from the acces referential) to an advice whose target is an
 * access point the positionnement row names only by its accid: every
 * lookup path (direction summary, exits aggregation) tells WHICH exit.
 */
async function enrichExitIdentity(
  advice?: CarriagePositionAdvice
): Promise<CarriagePositionAdvice | undefined> {
  if (
    !advice ||
    advice.targetShortName ||
    advice.targetType !== 'access_point' ||
    !advice.targetId
  ) {
    return advice
  }
  const accessPoint = await getAccessPoint(advice.targetId)
  if (!accessPoint || !accessPoint.isExit) return advice
  return {
    ...advice,
    targetName: accessPoint.name ?? advice.targetName,
    targetShortName: accessPoint.shortName
  }
}

export async function getPositionnementAdvice(args: {
  destination?: string
  /** The itinerary's final destination (lat/lon): picks the exit nearest the remaining walk. */
  destinationPoint?: { lat: number; lon: number } | null
  line?: string
  /** The alight stop's GTFS id (leg.to.stop.id / legacy stopId). */
  platformId?: string | null
  /**
   * The previous stop of the same leg (lat/lon): the travel bearing the
   * estimation needs — the front of the train points along it.
   */
  previousPoint?: { lat: number; lon: number } | null
  station?: string
  /** The next leg's boarding stop GTFS id: the connection to reach. */
  targetPlatformId?: string | null
}): Promise<CarriagePositionAdvice | undefined> {
  if (!args.line || !args.station) return undefined
  const local = await enrichExitIdentity(await resolveAdviceLocally(args))
  if (local) return local
  return serverAdvice({
    destination: args.destination,
    destinationPoint: args.destinationPoint,
    line: args.line,
    platformId: args.platformId,
    previousPoint: args.previousPoint,
    station: args.station
  })
}

/**
 * The typical trainset length (carriages) per line, from the networks'
 * public rolling-stock referentials — the same table live_transit_world's
 * vehicle_size uses. The positionnement-dans-la-rame dataset documents
 * only the RATP lines, so the SNCF-run branches' (RER C/D/E north,
 * Transilien) and the tram-trains' estimations would carry no carriage
 * at all without this (rider report 2026-12-05: "(voiture )" empty).
 * One trainset: the numbering stays valid even on a shorter train.
 */
const FLEET_CARRIAGES: Record<string, number> = {
  A: 5,
  B: 4,
  C: 4,
  D: 4,
  E: 5,
  H: 4,
  J: 4,
  K: 4,
  L: 4,
  N: 4,
  P: 4,
  R: 4,
  T11: 4,
  T12: 4,
  T13: 4,
  T14: 4,
  T4: 4,
  U: 4
}

/**
 * The line's train length: the referential's documented count, else the
 * fleet table's typical trainset (see FLEET_CARRIAGES).
 */
function lineCarriageCount(
  referential: ReferentialIndex,
  line?: string
): number | undefined {
  const normalized = normalizeStationName(line || '')
  const documented = referential.carriageCountByLine.get(normalized)
  if (typeof documented === 'number' && documented >= 2) return documented
  const fleet = FLEET_CARRIAGES[normalized]
  return typeof fleet === 'number' && fleet >= 2 ? fleet : undefined
}

/** How far along the platform (meters) an exit may sit and still be "middle". */
const ESTIMATION_MIDDLE_MAX_M = 30

/**
 * DERIVES a placement advice from the stops referential's geometry, for
 * stations the RATP positionnement referential does not document:
 *
 * - the zone d'arrêt's member platforms (arrêts de référence centroids, from
 *   the `arrets` referential) give the platform axis: the two direction
 *   platforms sit side by side, so the axis is perpendicular to the line
 *   joining the two most distant centroids;
 * - the station's exits (relations-acces + acces referentials) give the
 *   exit to aim at: the one nearest the itinerary's final destination;
 * - the leg's previous stop gives the travel bearing — the front of the
 *   train points along it — so the exit's projection on the axis tells
 *   whether it sits toward the front, the middle or the back.
 *
 * The result is an ESTIMATION (the referential's centroids carry no platform
 * length): coarser than an official row, and always flagged `estimated`.
 * Degrades to undefined whenever the geometry is missing or degenerate.
 */
export async function estimateAdvice({
  alightStopId,
  carriageCount,
  destinationPoint,
  previousPoint
}: {
  alightStopId?: string | null
  carriageCount?: number
  destinationPoint?: { lat: number; lon: number } | null
  previousPoint?: { lat: number; lon: number } | null
}): Promise<CarriagePositionAdvice | undefined> {
  if (!alightStopId) return undefined
  // The zone d'arrêt: the GTFS id is one, or the arrêt de référence's zone.
  let zoneId = idfmStopPlaceZoneId(alightStopId)
  if (!zoneId) {
    const arrid = idfmReferenceStopId(alightStopId)
    if (!arrid) return undefined
    zoneId = await getArretZone(arrid)
    if (!zoneId) return undefined
  }
  const quays = await getZoneQuays(zoneId)
  if (quays.length < 2) return undefined
  // The two most distant member platforms define the cross-track line;
  // the platform axis is perpendicular to it.
  let best: [QuayPoint, QuayPoint, number] = [quays[0], quays[1], -1]
  for (let i = 0; i < quays.length; i++) {
    for (let j = i + 1; j < quays.length; j++) {
      const d = squaredDistance(quays[i], quays[j])
      if (d > best[2]) best = [quays[i], quays[j], d]
    }
  }
  const [qa, qb] = best
  const origin = {
    lat: quays.reduce((sum, q) => sum + q.lat, 0) / quays.length,
    lon: quays.reduce((sum, q) => sum + q.lon, 0) / quays.length
  }
  // Local meters (equirectangular): the projection threshold and the
  // bearing check are metric, so the axis math runs in meters, not degrees.
  const metersPerLon = 111320 * Math.cos((origin.lat * Math.PI) / 180)
  const toMeters = (dLat: number, dLon: number) => ({
    east: dLon * metersPerLon,
    north: dLat * 111320
  })
  // The cross-track line (the two direction platforms side by side), in
  // meters; the platform axis is its perpendicular, normalized.
  const cross = toMeters(qa.lat - qb.lat, qa.lon - qb.lon)
  const crossNorm = Math.hypot(cross.north, cross.east)
  if (crossNorm < 1) return undefined
  const axis = { east: -cross.north / crossNorm, north: cross.east / crossNorm }
  // Travel bearing: previous stop → the station, in meters along the axis.
  const travel = previousPoint
    ? toMeters(origin.lat - previousPoint.lat, origin.lon - previousPoint.lon)
    : null
  const forward =
    travel && Math.hypot(travel.north, travel.east) > 10
      ? Math.sign(travel.north * axis.north + travel.east * axis.east)
      : 0
  // The exit to aim at: the one nearest the remaining walk; without a
  // destination point (a mid-trip leg whose exit is unknown) the exits'
  // centroid serves — where the station's exits concentrate.
  const exits = await getZoneExits(zoneId)
  if (exits.length === 0) return undefined
  let chosen: AccessPoint | { lat: number; lon: number } | undefined
  if (destinationPoint) {
    let bestDistance = Infinity
    for (const exit of exits) {
      const distance = squaredDistance(exit, destinationPoint)
      if (distance < bestDistance) {
        bestDistance = distance
        chosen = exit
      }
    }
  } else {
    chosen = {
      lat: exits.reduce((sum, e) => sum + e.lat, 0) / exits.length,
      lon: exits.reduce((sum, e) => sum + e.lon, 0) / exits.length
    }
  }
  if (!chosen) return undefined
  // Where along the platform axis the exit sits, in meters, oriented
  // toward the front.
  const exitDelta = toMeters(chosen.lat - origin.lat, chosen.lon - origin.lon)
  const projection = exitDelta.north * axis.north + exitDelta.east * axis.east
  const along = forward !== 0 ? projection * forward : projection
  const position: CarriagePosition =
    Math.abs(along) <= ESTIMATION_MIDDLE_MAX_M
      ? 'Milieu'
      : along > 0
      ? 'Avant'
      : 'Arrière'
  // The estimated carriage: the third of the train the position names.
  const count =
    typeof carriageCount === 'number' && carriageCount >= 2
      ? carriageCount
      : undefined
  const carriageNumber = count
    ? position === 'Avant'
      ? Math.max(1, Math.round(count / 4))
      : position === 'Arrière'
      ? Math.max(1, count - Math.round(count / 4) + 1)
      : Math.round((count + 1) / 2)
    : undefined
  // The chosen exit's identity (number + street) when a real exit was
  // picked: the estimation tells WHICH exit to aim at, like the official rows.
  const exitIdentity =
    chosen && (chosen as AccessPoint).name != null
      ? (chosen as AccessPoint)
      : undefined
  return {
    carriageCount: count || 0,
    carriageNumber: carriageNumber || 0,
    estimated: true,
    position,
    targetName: exitIdentity?.name,
    targetShortName: exitIdentity?.shortName
  }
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
