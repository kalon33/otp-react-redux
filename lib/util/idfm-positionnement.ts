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
  carriageCountByLine: Map<string, number>
}

const EMPTY_REFERENTIAL: ReferentialIndex = {
  advice: new Map(),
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
    const key = adviceKey(lineName, fromName, toName)
    if (!advice.has(key)) {
      advice.set(key, {
        carriageCount: carriageCount || 0,
        carriageNumber: parseInt(fields[positionIndex], 10) || 0,
        position: positionAverage
      })
    }
  }

  return { advice, carriageCountByLine }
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
 * Looks up where to stand on the platform to board the given line at the given
 * station and reach the given destination (typically the departure headsign).
 * Resolves to undefined when the referential has no matching entry.
 */
export function getPositionnementAdvice({
  destination,
  line,
  station
}: {
  destination?: string
  line?: string
  station?: string
}): Promise<CarriagePositionAdvice | undefined> {
  if (!line || !station || !destination) return Promise.resolve(undefined)
  return getPositionnementReferential().then((referential) =>
    referential.advice.get(adviceKey(line, station, destination))
  )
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
