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

export interface CarriagePositionAdvice {
  /** Total number of carriages of the line's trains (train length). */
  carriageCount: number
  /** Recommended carriage, 1-based from the front of the train. */
  carriageNumber: number
  /** Coarse position of the recommended carriage on the platform. */
  position: CarriagePosition
}

interface ReferentialIndex {
  advice: Map<string, CarriagePositionAdvice>
  /** Advice keyed on the ALIGHT PLATFORM's arrêt de référence id: "<fromId>|<name-key>". */
  adviceByPlatform: Map<string, CarriagePositionAdvice>
  carriageCountByLine: Map<string, number>
}

const EMPTY_REFERENTIAL: ReferentialIndex = {
  advice: new Map(),
  adviceByPlatform: new Map(),
  carriageCountByLine: new Map()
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
export function parseReferentialCsv(csv: string): ReferentialIndex {
  const lines = csv.split(/\r?\n/).filter((line) => line.length > 0)
  if (lines.length < 2) return EMPTY_REFERENTIAL

  // The delimiter is a property of the whole file: sniff it from the header
  // once and use it for every row, so one odd row cannot flip the parse.
  const sniffedDelimiter = detectCsvDelimiter(lines[0])
  const headers = parseCsvLine(lines[0], sniffedDelimiter).map((header) =>
    header.trim()
  )
  const column = (name: string): number => headers.indexOf(name)

  const fromIdIndex = column('from_id')
  const fromNameIndex = column('from_name')
  const lineNameIndex = column('line_name')
  const toNameIndex = column('to_name')
  const positionAverageIndex = column('position_average')
  const positionIndex = column('position')
  const positionMaxIndex = column('position_max')
  if (
    fromNameIndex < 0 ||
    lineNameIndex < 0 ||
    toNameIndex < 0 ||
    positionAverageIndex < 0
  ) {
    return EMPTY_REFERENTIAL
  }

  const advice = new Map<string, CarriagePositionAdvice>()
  const adviceByPlatform = new Map<string, CarriagePositionAdvice>()
  const carriageCountByLine = new Map<string, number>()

  for (const line of lines.slice(1)) {
    const fields = parseCsvLine(line, sniffedDelimiter)
    const lineName = fields[lineNameIndex]
    const fromName = fields[fromNameIndex]
    const toName = fields[toNameIndex]
    const positionAverage = fields[positionAverageIndex]
    if (!lineName || !fromName || !toName) continue

    const carriageCount = parseInt(fields[positionMaxIndex], 10)
    if (carriageCount >= 2) {
      const normalizedLine = normalizeStationName(lineName)
      carriageCountByLine.set(
        normalizedLine,
        Math.max(carriageCountByLine.get(normalizedLine) ?? 0, carriageCount)
      )
    }

    const isKnownPosition =
      positionAverage === 'Avant' ||
      positionAverage === 'Milieu' ||
      positionAverage === 'Arrière'
    if (!isKnownPosition) continue
    const position = positionAverage as CarriagePositionAdvice['position']
    const parsedAdvice: CarriagePositionAdvice = {
      carriageCount: carriageCount || 0,
      carriageNumber: parseInt(fields[positionIndex], 10) || 0,
      position
    }
    const key = adviceKey(lineName, fromName, toName)
    if (!advice.has(key)) {
      advice.set(key, parsedAdvice)
    }
    // The direction-correct index: GTFS IDFM names each direction's platform
    // with its own arrêt de référence (métro 6 at Bercy: IDFM:22178 for one
    // direction, IDFM:463128 for the other), and from_id IS that arrêt's id —
    // so a rider whose leg names the platform gets the row written for the
    // direction that platform serves, not whichever row the CSV happened to
    // list first (the name-keyed map above cannot tell the directions apart).
    const fromId = fromIdIndex >= 0 ? fields[fromIdIndex] : undefined
    if (fromId && !adviceByPlatform.has(`${fromId}|${key}`)) {
      adviceByPlatform.set(`${fromId}|${key}`, parsedAdvice)
    }
  }

  return { advice, adviceByPlatform, carriageCountByLine }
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
          fields?: { arrid?: string | number }
          record?: { fields?: { arrid?: string | number } }
        }>
      }>
    })
    .then((payload) => {
      const ids = new Set<string>()
      for (const result of payload.results || []) {
        const arrId = result.record?.fields?.arrid ?? result.fields?.arrid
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
 * Looks up where to stand in the train to come out by the given exit at the
 * given alight station. Resolves to undefined when the referential has no
 * matching entry.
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
 */
export async function getPositionnementAdvice({
  destination,
  line,
  platformId,
  station
}: {
  destination?: string
  line?: string
  /** The alight stop's GTFS id (leg.to.stop.id / legacy stopId). */
  platformId?: string | null
  station?: string
}): Promise<CarriagePositionAdvice | undefined> {
  if (!line || !station || !destination) return undefined
  const referential = await getPositionnementReferential()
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
