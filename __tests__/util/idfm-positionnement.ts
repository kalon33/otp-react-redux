import {
  getLineCarriageCount,
  getPositionnementReferential,
  idfmReferenceStopId,
  idfmStopPlaceZoneId,
  normalizeStationName,
  parseCsvLine,
  parseReferentialCsv,
  POSITIONNEMENT_DANS_LA_RAME_URL
} from '../../lib/util/idfm-positionnement'

const SAMPLE_CSV = [
  'from_type,from_id,from_name,line_id,line_name,to_type,to_id,to_name,position_average,position,position_max,equipment_type',
  'stop_point,21903,République,C01375,9,stop_point,21902,République,Milieu,3,5,',
  'stop_point,21925,Oberkampf,C01379,9,stop_point,21905,Oberkampf,Avant,1,5,',
  'stop_point,462969,Gare Saint-Lazare,C01382,12,stop_point,21911,Saint-Augustin,Arrière,5,5,',
  'stop_point,22080,Nation,C01376,6,stop_point,21919,Nation,Milieu,3,6,'
].join('\n')

const HEADERS_ONLY_CSV = [
  'from_type,from_id,from_name,line_id,line_name,to_type,to_id,to_name,position_average,position,position_max,equipment_type',
  'stop_point,1,Some stop,C001,1,stop_point,2,Other,Unknown,1,4,'
].join('\n')

/** The referential is cached per module instance; network tests get a fresh one. */
function freshUtil(): typeof import('../../lib/util/idfm-positionnement') {
  jest.resetModules()
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require('../../lib/util/idfm-positionnement')
}

describe('util > idfm-positionnement', () => {
  describe('normalizeStationName', () => {
    it('uppercases, unaccents and collapses punctuation', () => {
      expect(normalizeStationName('Havre-Caumartin')).toBe('HAVRE CAUMARTIN')
      expect(normalizeStationName('havre - caumartin')).toBe('HAVRE CAUMARTIN')
      expect(normalizeStationName("Château d'Asgard (Terminus)")).toBe(
        'CHATEAU D ASGARD TERMINUS'
      )
    })

    it('handles null and empty', () => {
      expect(normalizeStationName('')).toBe('')
      // @ts-expect-error null can reach the function at runtime.
      expect(normalizeStationName(null)).toBe('')
    })
  })

  describe('parseCsvLine', () => {
    it('splits simple lines', () => {
      expect(parseCsvLine('a,b,c')).toEqual(['a', 'b', 'c'])
    })

    it('honors quoted fields with commas and escaped quotes', () => {
      expect(parseCsvLine('a,"b,c","d""e"')).toEqual(['a', 'b,c', 'd"e'])
      expect(parseCsvLine('"Saint-Augustin",5')).toEqual([
        'Saint-Augustin',
        '5'
      ])
    })
  })

  describe('parseReferentialCsv', () => {
    it('exposes advice and carriage counts', () => {
      const referential = parseReferentialCsv(SAMPLE_CSV)
      expect(referential.advice.get('9|OBERKAMPF|OBERKAMPF')).toMatchObject({
        carriageCount: 5,
        carriageNumber: 1,
        position: 'Avant'
      })
      expect(
        referential.advice.get('12|GARE SAINT LAZARE|SAINT AUGUSTIN')?.position
      ).toBe('Arrière')
      expect(referential.carriageCountByLine.get('6')).toBe(6)
    })

    it('ignores unknown position values but keeps carriage counts', () => {
      const referential = parseReferentialCsv(HEADERS_ONLY_CSV)
      expect(referential.advice.size).toBe(0)
      expect(referential.carriageCountByLine.get('1')).toBe(4)
    })

    it('degrades to an empty referential on empty or malformed input', () => {
      expect(parseReferentialCsv('').advice.size).toBe(0)
      expect(parseReferentialCsv('no,headers\n1,2').advice.size).toBe(0)
      expect(parseReferentialCsv('a,b\nc,d').advice.size).toBe(0)
    })
  })

  describe('getPositionnementReferential', () => {
    it('fetches, caches and resolves lookups through the network', async () => {
      const util = freshUtil()
      const fetchMock = jest
        .fn()
        .mockResolvedValue({ ok: true, status: 200, text: () => SAMPLE_CSV })
      // @ts-expect-error partial fetch Response
      global.fetch = fetchMock

      const advice = await util.getPositionnementAdvice({
        destination: 'Nation',
        line: '6',
        station: 'Nation'
      })
      expect(advice).toMatchObject({
        carriageCount: 6,
        carriageNumber: 3,
        position: 'Milieu'
      })
      expect(fetchMock).toHaveBeenCalledWith(POSITIONNEMENT_DANS_LA_RAME_URL)

      // The referential is cached: a second lookup must not refetch.
      await util.getPositionnementAdvice({
        destination: 'Oberkampf',
        line: '9',
        station: 'Oberkampf'
      })
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('resolves to an empty referential when the fetch fails', async () => {
      const util = freshUtil()
      const fetchMock = jest.fn().mockRejectedValue(new Error('network'))
      // @ts-expect-error partial fetch mock
      global.fetch = fetchMock

      const referential = await util.getPositionnementReferential(
        'https://example.com/positionnement.csv'
      )
      expect(referential.advice.size).toBe(0)
      expect(referential.carriageCountByLine.size).toBe(0)

      const advice = await util.getPositionnementAdvice({
        destination: 'Nation',
        line: '6',
        station: 'Nation'
      })
      expect(advice).toBeUndefined()
    })
  })

  describe('lookups without arguments', () => {
    it('resolve without touching the network', async () => {
      const util = freshUtil()
      const fetchMock = jest.fn()
      // @ts-expect-error partial fetch mock
      global.fetch = fetchMock

      expect(await util.getLineCarriageCount(undefined)).toBeUndefined()
      expect(await util.getPositionnementAdvice({})).toBeUndefined()
      expect(
        await util.getPositionnementAdvice({ line: '6', station: undefined })
      ).toBeUndefined()
      expect(fetchMock).not.toHaveBeenCalled()
    })
  })

  // Documented dataset model: to_id is the arrêt de référence of the exit
  // (access_point) or connection platform (stop_point) the row advises for.
  describe('the exact connection join (next leg boarding platform)', () => {
    const CONNECTION_CSV = [
      'from_type,from_id,from_name,line_id,line_name,to_type,to_id,to_name,position_average,position,position_max,equipment_type',
      'stop_point,463128,Bercy,C01378,14,stop_point,22178,Bercy,Avant,3,8,Escalator',
      'stop_point,463128,Bercy,C01378,14,access_point,463201,48 Boulevard de Bercy,Arrière,6,8,Ascenseur',
      'stop_point,463128,Bercy,C01378,14,access_point,463202,Boulevard de Bercy,Arrière,7,8,Escalator',
      'stop_point,463128,Bercy,C01378,14,access_point,463203,Rue de Bercy,Arrière,7,8,Ascenseur'
    ].join('\n')

    it('uses the connection row of the next leg boarding platform', async () => {
      const util = freshUtil()
      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: () => CONNECTION_CSV
      })
      // @ts-expect-error partial fetch Response
      global.fetch = fetchMock

      const advice = await util.getPositionnementAdvice({
        line: '14',
        station: 'Bercy',
        targetPlatformId: 'IDFM:22178'
      })
      expect(advice?.targetType).toBe('stop_point')
      expect(advice?.position).toBe('Avant')
      expect(advice?.carriageNumber).toBe(3)
    })

    it('summarizes the station exits when no target is known', async () => {
      const util = freshUtil()
      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: () => CONNECTION_CSV
      })
      // @ts-expect-error partial fetch Response
      global.fetch = fetchMock

      const advice = await util.getPositionnementAdvice({
        line: '14',
        station: 'Bercy'
      })
      // The exits are access_points: the most frequently documented position
      // (Arrière, carriage 7, two rows against one) summarizes them.
      expect(advice?.targetType).toBe('access_point')
      expect(advice?.position).toBe('Arrière')
      expect(advice?.carriageNumber).toBe(7)
    })

    it('falls back to the exits summary when the connection is not documented', async () => {
      const util = freshUtil()
      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: () => CONNECTION_CSV
      })
      // @ts-expect-error partial fetch Response
      global.fetch = fetchMock

      const advice = await util.getPositionnementAdvice({
        line: '14',
        station: 'Bercy',
        targetPlatformId: 'IDFM:999999'
      })
      expect(advice?.targetType).toBe('access_point')
      expect(advice?.position).toBe('Arrière')
    })
  })

  describe('the geometric exit choice (destination point)', () => {
    const fetchMockFor = (accesses: Record<string, unknown>) =>
      jest.fn((url: string) => {
        if (url.includes('/datasets/positionnement-')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            text: () =>
              [
                'from_type,from_id,from_name,line_id,line_name,to_type,to_id,to_name,position_average,position,position_max,equipment_type',
                'stop_point,463128,Bercy,C01378,14,stop_point,22178,Bercy,Avant,3,8,Escalator',
                'stop_point,463128,Bercy,C01378,14,access_point,463201,48 Boulevard de Bercy,Arrière,6,8,Ascenseur',
                'stop_point,463128,Bercy,C01378,14,access_point,463202,Boulevard de Bercy,Arrière,7,8,Escalator',
                'stop_point,463128,Bercy,C01378,14,access_point,463203,Rue de Bercy,Avant,1,8,Ascenseur'
              ].join('\n')
          })
        }
        const match = /accid%3D%22(\d+)%22/.exec(url)
        const accid = match?.[1]
        return Promise.resolve({
          json: () => ({ results: [{ fields: accesses[accid ?? ''] }] }),
          ok: true,
          status: 200
        })
      })

    it('picks the exit geometrically closest to the final destination', async () => {
      const util = freshUtil()
      const fetchMock = fetchMockFor({
        463201: { accgeopoint: { lat: 48.84, lon: 2.379 }, accisexit: 'false' },
        463202: {
          accgeopoint: { lat: 48.84, lon: 2.379 },
          accisexit: 'true',
          accname: 'Boulevard de Bercy',
          accshortname: 7
        },
        463203: { accgeopoint: { lat: 48.79, lon: 2.3 }, accisexit: 'true' }
      })
      // @ts-expect-error partial fetch Response
      global.fetch = fetchMock

      const advice = await util.getPositionnementAdvice({
        destinationPoint: { lat: 48.84, lon: 2.379 },
        line: '14',
        station: 'Bercy'
      })
      // Exit 463202 is the closest real exit; 463201 is closer to the point
      // but is not an exit (accisexit false), so it must be skipped.
      expect(advice?.targetId).toBe('463202')
      expect(advice?.position).toBe('Arrière')
      expect(advice?.carriageNumber).toBe(7)
      // The chosen exit's official number and street are carried along.
      expect(advice?.targetShortName).toBe('7')
      expect(advice?.targetName).toBe('Boulevard de Bercy')
    })

    it('aggregates the exits when no destination point is known', async () => {
      const util = freshUtil()
      const fetchMock = fetchMockFor({
        463202: { accgeopoint: { lat: 48.84, lon: 2.379 }, accisexit: 'true' }
      })
      // @ts-expect-error partial fetch Response
      global.fetch = fetchMock

      const advice = await util.getPositionnementAdvice({
        line: '14',
        station: 'Bercy'
      })
      // No destination point: the exits are summarized by the most frequent
      // position (all distinct pairs tie at one, and the lexicographic
      // tiebreak picks Arrière, carriage 6) — and the chosen row's access
      // point is resolved so the exit's identity (number + street) rides
      // along, like every other path.
      expect(advice?.targetType).toBe('access_point')
      const urls = fetchMock.mock.calls.map(([url]) => String(url))
      expect(urls.some((url) => url.includes('/datasets/acces/records'))).toBe(
        true
      )
    })
  })

  // The IDFM portal's live export (rider report 2026-12-04): the CSV is
  // SEMICOLON-delimited. A comma-only parser read each row as one field and
  // the referential degraded to nothing — no placement advice, no train
  // length, anywhere in the app (métro 6 / RER C / T12 trip).
  describe('the live semicolon export', () => {
    // Real rows from the live dataset (line 6 at Picpus and Bercy).
    const LIVE_CSV = [
      'from_type;from_id;from_name;line_id;line_name;to_type;to_id;to_name;position_average;position;position_max;equipment_type',
      'stop_point;462969;Picpus;C01376;6;stop_point;21919;46 avenue de Saint-Mand\u00e9;Arri\u00e8re;5;5;',
      'stop_point;463060;Picpus;C01376;6;stop_point;21959;46 avenue de Saint-Mand\u00e9;Avant;1;5;',
      'stop_point;22097;Bercy;C01378;6;stop_point;22010;Bercy;Arri\u00e8re;5;5;',
      'stop_point;22097;Bercy;C01378;6;stop_point;22011;Bercy;Avant;1;5;'
    ].join('\n')

    it('parses the semicolon export into advice and train lengths', () => {
      const index = parseReferentialCsv(LIVE_CSV)
      // Boarding at Picpus on line 6, headed for the Saint-Mandé exit.
      const advice = index.advice.get(
        [
          normalizeStationName('6'),
          normalizeStationName('Picpus'),
          normalizeStationName('46 avenue de Saint-Mandé')
        ].join('|')
      )
      expect(advice).toBeDefined()
      expect(['Avant', 'Milieu', 'Arrière']).toContain(advice?.position)
      expect(advice?.carriageCount).toBe(5)
      // The alight lookup at Bercy (its own exit) matches too.
      const alight = index.advice.get(
        [
          normalizeStationName('6'),
          normalizeStationName('Bercy'),
          normalizeStationName('Bercy')
        ].join('|')
      )
      expect(alight).toBeDefined()
      // The line's train length is read from position_max.
      expect(index.carriageCountByLine.get(normalizeStationName('6'))).toBe(5)
    })

    it('sniffs the delimiter per file from the header', () => {
      expect(parseCsvLine('a;b;c')).toEqual(['a', 'b', 'c'])
      expect(parseCsvLine('a,b,c')).toEqual(['a', 'b', 'c'])
      // Quoted semicolons must not flip the sniff.
      expect(parseCsvLine('"a;b",c')).toEqual(['a;b', 'c'])
    })
  })

  // The export carries one row PER DIRECTION with no direction column: only
  // from_id tells them apart, because each direction's platform is its own
  // arrêt de référence (live check on arrets-lignes: métro 6 at Bercy is
  // IDFM:22178 for one direction, IDFM:463128 for the other — the very ids
  // the referential's from_id uses). The join on the alight platform's id
  // gives the rider the row written for the direction they ride.
  describe('the direction join (arrêt de référence)', () => {
    const DIRECTION_CSV = [
      'from_type;from_id;from_name;line_id;line_name;to_type;to_id;to_name;position_average;position;position_max;equipment_type',
      'stop_point;22178;Bercy;C01378;6;stop_point;22010;Bercy;Arrière;5;5;',
      'stop_point;463128;Bercy;C01378;6;stop_point;22011;Bercy;Avant;1;5;'
    ].join('\n')

    it('extracts the arrêt de référence number of GTFS ids', () => {
      expect(idfmReferenceStopId('IDFM:22178')).toBe('22178')
      expect(idfmReferenceStopId('22178')).toBe('22178')
      // The plan response scopes gtfs ids with the feed id (rider report
      // 2026-12-05: without this every id join failed, silencing the
      // estimations of all RER legs).
      expect(idfmReferenceStopId('1:IDFM:22178')).toBe('22178')
      // RER/Transilien stop places carry no arrêt de référence.
      expect(idfmReferenceStopId('1:IDFM:monomodalStopPlace:58728')).toBeNull()
      expect(idfmReferenceStopId('IDFM:monomodalStopPlace:58728')).toBeNull()
      expect(idfmReferenceStopId(undefined)).toBeNull()
      expect(idfmReferenceStopId('')).toBeNull()
    })

    it('uses the platform row when the alight platform is named, the first row otherwise', async () => {
      const util = freshUtil()
      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: () => DIRECTION_CSV
      })
      // @ts-expect-error partial fetch Response
      global.fetch = fetchMock

      const AVANT = { carriageCount: 5, carriageNumber: 1, position: 'Avant' }
      const ARRIERE = {
        carriageCount: 5,
        carriageNumber: 5,
        position: 'Arrière'
      }

      // Each direction's platform gets its own row's advice.
      expect(
        await util.getPositionnementAdvice({
          destination: 'Bercy',
          line: '6',
          platformId: 'IDFM:463128',
          station: 'Bercy'
        })
      ).toMatchObject(AVANT)
      expect(
        await util.getPositionnementAdvice({
          destination: 'Bercy',
          line: '6',
          platformId: 'IDFM:22178',
          station: 'Bercy'
        })
      ).toMatchObject(ARRIERE)

      // Without a platform id the first row wins — the documented direction
      // ambiguity of the name-keyed export.
      expect(
        await util.getPositionnementAdvice({
          destination: 'Bercy',
          line: '6',
          station: 'Bercy'
        })
      ).toMatchObject(ARRIERE)

      // A stop place id (RER/Transilien) has no arrêt de référence: fallback.
      expect(
        await util.getPositionnementAdvice({
          destination: 'Bercy',
          line: '6',
          platformId: 'IDFM:monomodalStopPlace:58728',
          station: 'Bercy'
        })
      ).toMatchObject(ARRIERE)
      // The stop place resolves its platforms through the relations API: one
      // referential fetch + one relations fetch (this mock answers the CSV
      // body, so the zone resolves empty and the name-keyed fallback runs).
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })
  })

  // A RER/Transilien GTFS stop is a zone d'arrêt (IDFM:monomodalStopPlace),
  // not an arrêt de référence: the direction join goes through the stops
  // referential's relations (arrid ↔ zdaid) to reach the zone's platforms.
  describe('the zone d’arrêt join (RER/Transilien)', () => {
    const RER_CSV = [
      'from_type;from_id;from_name;line_id;line_name;to_type;to_id;to_name;position_average;position;position_max;equipment_type',
      'stop_point;462001;Juvisy;C01371;C;stop_point;462002;Juvisy;Arrière;5;8;',
      'stop_point;462003;Juvisy;C01371;C;stop_point;462004;Juvisy;Arrière;5;8;'
    ].join('\n')

    const relationsPayload = (zoneId: string) => ({
      results: ['462001', '462003'].map((arrid) => ({
        record: { fields: { arrid, zdaid: zoneId } }
      }))
    })

    const mockBothFetches = (relationsBody: (zdaid: string) => unknown) => {
      const fetchMock = jest.fn((url: string) => {
        if (String(url).includes('/relations/records')) {
          const zoneId = String(url).match(/zdaid%3D%22(\d+)%22/)?.[1]
          return Promise.resolve({
            json: () => Promise.resolve(relationsBody(zoneId || '')),
            ok: true,
            status: 200
          })
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          text: () => Promise.resolve(RER_CSV)
        })
      })
      // @ts-expect-error partial fetch mock
      global.fetch = fetchMock
      return fetchMock
    }

    it('extracts the zone d’arrêt number of GTFS stop places', () => {
      expect(idfmStopPlaceZoneId('IDFM:monomodalStopPlace:58728')).toBe('58728')
      // The plan response scopes gtfs ids with the feed id.
      expect(idfmStopPlaceZoneId('1:IDFM:monomodalStopPlace:58728')).toBe(
        '58728'
      )
      expect(idfmStopPlaceZoneId('IDFM:22178')).toBeNull()
      expect(idfmStopPlaceZoneId(undefined)).toBeNull()
    })

    it('resolves the zone’s platforms and uses their advice when they agree', async () => {
      const util = freshUtil()
      const fetchMock = mockBothFetches(relationsPayload)
      const advice = await util.getPositionnementAdvice({
        destination: 'Juvisy',
        line: 'C',
        platformId: 'IDFM:monomodalStopPlace:58728',
        station: 'Juvisy'
      })
      // Both of the zone's platforms say car 5 at the back.
      expect(advice).toMatchObject({
        carriageCount: 8,
        carriageNumber: 5,
        position: 'Arrière'
      })
      // One records-API call, with the per-zone filter — not the full CSV.
      const relationsCall = fetchMock.mock.calls
        .map(([url]) => String(url))
        .find((url) => url.includes('/relations/records'))
      expect(relationsCall).toContain('zdaid%3D%22')
    })

    it('falls back to the name-keyed lookup when the platforms disagree', async () => {
      const util = freshUtil()
      const DISAGREE_CSV = [
        'from_type;from_id;from_name;line_id;line_name;to_type;to_id;to_name;position_average;position;position_max;equipment_type',
        'stop_point;462001;Juvisy;C01371;C;stop_point;462002;Juvisy;Arrière;5;8;',
        'stop_point;462003;Juvisy;C01371;C;stop_point;462004;Juvisy;Avant;1;8;'
      ].join('\n')
      // Both platforms are documented but they disagree: the direction
      // cannot be told from a stop place alone — the name-keyed lookup's
      // first row wins.
      const fetchMock = jest.fn((url: string) => {
        if (String(url).includes('/relations/records')) {
          return Promise.resolve({
            json: () =>
              Promise.resolve({
                results: ['462001', '462003'].map((arrid) => ({
                  record: { fields: { arrid, zdaid: '58728' } }
                }))
              }),
            ok: true,
            status: 200
          })
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          text: () => Promise.resolve(DISAGREE_CSV)
        })
      })
      // @ts-expect-error partial fetch mock
      global.fetch = fetchMock
      const advice = await util.getPositionnementAdvice({
        destination: 'Juvisy',
        line: 'C',
        platformId: 'IDFM:monomodalStopPlace:58728',
        station: 'Juvisy'
      })
      expect(advice).toMatchObject({
        carriageCount: 8,
        carriageNumber: 5,
        position: 'Arrière'
      })
    })

    it('degrades to the name-keyed lookup when the relations API fails', async () => {
      const util = freshUtil()
      const fetchMock = jest.fn((url: string) => {
        if (String(url).includes('/relations/records')) {
          return Promise.reject(new Error('network'))
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          text: () => Promise.resolve(RER_CSV)
        })
      })
      // @ts-expect-error partial fetch mock
      global.fetch = fetchMock
      const advice = await util.getPositionnementAdvice({
        destination: 'Juvisy',
        line: 'C',
        platformId: 'IDFM:monomodalStopPlace:58728',
        station: 'Juvisy'
      })
      expect(advice).toMatchObject({
        carriageCount: 8,
        carriageNumber: 5,
        position: 'Arrière'
      })
    })
  })

  // Reference the imported functions so static imports are used, not just the
  // per-test fresh copies (both come from the same module file).
  it('exports the documented URL and helpers', () => {
    expect(POSITIONNEMENT_DANS_LA_RAME_URL).toContain(
      'positionnement-dans-la-rame'
    )
    expect(typeof getLineCarriageCount).toBe('function')
    expect(typeof getPositionnementReferential).toBe('function')
  })
})

describe('the flat records-API payloads (live ODS answers)', () => {
  // The live ODS records API answers with the fields FLAT on each result
  // ({"arrid":"473919"}, {"accisexit":"true","accgeopoint":{...}}) — not
  // nested under fields/record.fields. The nested-only read made every zone
  // resolve to an empty list and every access point to null, silently
  // degrading the RER direction join and the geometric exit choice
  // (rider report 2026-12-05: no placement advice past the first leg).

  const CSV = [
    'from_type,from_id,from_name,line_id,line_name,to_type,to_id,to_name,position_average,position,position_max,equipment_type',
    'stop_point,473969,Bourg-la-Reine,C01743,B,access_point,50148620,11 rue René Roeckel,Arrière,8,8,',
    'stop_point,473969,Bourg-la-Reine,C01743,B,access_point,50148621,Rue des Blagis,Milieu,4,8,',
    'stop_point,473972,Bourg-la-Reine,C01743,B,access_point,50148760,Place de la Gare,Milieu,4,8,'
  ].join('\n')

  it('resolves the zone platforms from a flat relations answer', async () => {
    const util = freshUtil()
    const fetchMock = jest.fn((url: string) => {
      if (String(url).includes('/relations/records')) {
        return Promise.resolve({
          json: () =>
            Promise.resolve({
              results: [{ arrid: '473969' }, { arrid: '473972' }]
            }),
          ok: true,
          status: 200
        })
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve(CSV)
      })
    })
    // @ts-expect-error partial fetch mock
    global.fetch = fetchMock

    const arrets = await util.getZoneArrets('43097')
    expect(arrets).toEqual(['473969', '473972'])
  })

  it('reads an access point from a flat acces answer', async () => {
    const util = freshUtil()
    const fetchMock = jest.fn((url: string) => {
      if (String(url).includes('/acces/records')) {
        return Promise.resolve({
          json: () =>
            Promise.resolve({
              results: [
                {
                  accgeopoint: { lat: 48.8032, lon: 2.3225 },
                  accisexit: 'true'
                }
              ]
            }),
          ok: true,
          status: 200
        })
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve(CSV)
      })
    })
    // @ts-expect-error partial fetch mock
    global.fetch = fetchMock

    const accessPoint = await util.getAccessPoint('50148760')
    expect(accessPoint).toEqual({
      isExit: true,
      lat: 48.8032,
      lon: 2.3225
    })
  })

  it('picks the geometric exit through flat acces answers', async () => {
    const util = freshUtil()
    const fetchMock = jest.fn((url: string) => {
      if (String(url).includes('/acces/records')) {
        const accid = String(url).match(/accid%3D%22(\d+)%22/)?.[1]
        const access: Record<string, unknown> = {
          50148620: {
            accgeopoint: { lat: 48.8026, lon: 2.3212 },
            accisexit: 'true'
          },
          50148621: {
            accgeopoint: { lat: 48.7995, lon: 2.3066 },
            accisexit: 'true'
          },
          50148760: {
            accgeopoint: { lat: 48.8032, lon: 2.3225 },
            accisexit: 'false'
          }
        }
        return Promise.resolve({
          json: () => Promise.resolve({ results: [access[accid ?? ''] ?? {}] }),
          ok: true,
          status: 200
        })
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve(CSV)
      })
    })
    // @ts-expect-error partial fetch mock
    global.fetch = fetchMock

    // The rider's destination is south-west: exit 50148621 (Rue des Blagis)
    // is the closest real exit; 50148760 is closer but is not an exit.
    const advice = await util.getPositionnementAdvice({
      destinationPoint: { lat: 48.699714, lon: 2.293105 },
      line: 'B',
      station: 'Bourg-la-Reine'
    })
    expect(advice).toMatchObject({
      carriageNumber: 4,
      position: 'Milieu',
      targetId: '50148621'
    })
  })
})

describe('the placement estimation (stations the referential lacks)', () => {
  // A two-platform station: the quays sit side by side along an east-west
  // cross line, so the platform axis runs north-south. The rider travels
  // north (previous stop south of the station) and their destination sits
  // near the northern exit: the front of the train points at it.
  const ZONE = '473875'
  const QUAYS = [
    { arrgeopoint: { lat: 48.8, lon: 2.31 }, arrid: '473919' },
    { arrgeopoint: { lat: 48.8, lon: 2.32 }, arrid: '473920' }
  ]
  const ACCES: Record<
    string,
    {
      accgeopoint: any
      accisexit: string
      accname?: string
      accshortname?: number
    }
  > = {
    50148700: {
      accgeopoint: { lat: 48.803, lon: 2.315 },
      accisexit: 'true',
      accname: 'av. du Trône',
      accshortname: 1
    },
    50148701: {
      accgeopoint: { lat: 48.797, lon: 2.315 },
      accisexit: 'true',
      accname: 'bd Voltaire',
      accshortname: 4
    }
  }
  const mockFetch = () =>
    jest.fn((url: string) => {
      if (String(url).includes('/datasets/arrets/records')) {
        return Promise.resolve({
          json: () => Promise.resolve({ results: QUAYS }),
          ok: true,
          status: 200
        })
      }
      if (String(url).includes('/datasets/relations-acces/records')) {
        return Promise.resolve({
          json: () =>
            Promise.resolve({
              results: [{ accid: '50148700' }, { accid: '50148701' }]
            }),
          ok: true,
          status: 200
        })
      }
      if (String(url).includes('/datasets/acces/records')) {
        const accid = String(url).match(/accid%3D%22(\d+)%22/)?.[1]
        return Promise.resolve({
          json: () => Promise.resolve({ results: [ACCES[accid ?? ''] ?? {}] }),
          ok: true,
          status: 200
        })
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        text: () =>
          Promise.resolve(
            'from_type,from_id,from_name,line_id,line_name,to_type,to_id,to_name,position_average,position,position_max,equipment_type\n'
          )
      })
    })

  it('derives front/middle/back from the quays, exits and travel bearing', async () => {
    const util = freshUtil()
    // @ts-expect-error partial fetch mock
    global.fetch = mockFetch()

    // Destination near the NORTHERN exit, traveling north: the exit the
    // rider aims at sits toward the front of the train.
    const front = await util.estimateAdvice({
      alightStopId: 'IDFM:monomodalStopPlace:473875',
      carriageCount: 8,
      destinationPoint: { lat: 48.8025, lon: 2.315 },
      previousPoint: { lat: 48.79, lon: 2.315 }
    })
    expect(front).toMatchObject({
      carriageNumber: 2,
      estimated: true,
      position: 'Avant'
    })
    // The chosen exit's identity is carried along: WHICH exit to take.
    expect(front).toMatchObject({
      targetName: 'av. du Trône',
      targetShortName: '1'
    })

    // Destination near the SOUTHERN exit: the back of the train.
    const back = await util.estimateAdvice({
      alightStopId: 'IDFM:monomodalStopPlace:473875',
      carriageCount: 8,
      destinationPoint: { lat: 48.7975, lon: 2.315 },
      previousPoint: { lat: 48.79, lon: 2.315 }
    })
    expect(back).toMatchObject({ estimated: true, position: 'Arrière' })
    expect(back).toMatchObject({
      targetName: 'bd Voltaire',
      targetShortName: '4'
    })

    // Without an alight zone there is no geometry to derive from.
    expect(
      await util.estimateAdvice({
        alightStopId: null,
        destinationPoint: { lat: 48.8025, lon: 2.315 }
      })
    ).toBeUndefined()
  })

  it('serves the estimation through getPositionnementAdvice when the referential has no row', async () => {
    const util = freshUtil()
    // @ts-expect-error partial fetch mock
    global.fetch = mockFetch()

    const advice = await util.getPositionnementAdvice({
      destination: 'Somewhere',
      line: 'A',
      platformId: 'IDFM:monomodalStopPlace:473875',
      previousPoint: { lat: 48.79, lon: 2.315 },
      station: 'Nation'
    })
    expect(advice).toMatchObject({ estimated: true })
  })
})

describe('the live_transit_world server fallback (carriageAdvice.apiBaseUrl)', () => {
  // The local resolution runs first (all the platform/connection joins live
  // there); the server is consulted only when it documents nothing, so a
  // throttled open-data portal cannot silence the legs beyond the first.
  const emptyLocal = () =>
    jest.fn((url: string) => {
      // Every IDFM open-data call answers nothing: no official row, no
      // estimation geometry.
      if (String(url).includes('data.iledefrance-mobilites.fr')) {
        return Promise.resolve({
          json: () => Promise.resolve({ results: [] }),
          ok: true,
          status: 200,
          text: () => Promise.resolve('')
        })
      }
      return Promise.reject(new Error('unexpected ' + String(url)))
    })

  it('answers the official advice when the local resolution finds nothing', async () => {
    const util = freshUtil()
    const fetchMock = emptyLocal()
    // @ts-expect-error partial fetch mock
    global.fetch = fetchMock
    util.configureCarriageAdviceEndpoint('https://ltw.example/')

    fetchMock.mockImplementation((url: string) => {
      if (String(url).startsWith('https://ltw.example/api/carriage-position')) {
        return Promise.resolve({
          json: () =>
            Promise.resolve({
              advice: {
                position: 2,
                position_average: 'Avant',
                position_max: 5
              },
              carriage_count: 5,
              line: 'A'
            }),
          ok: true,
          status: 200
        })
      }
      return emptyLocal()(url)
    })

    const advice = await util.getPositionnementAdvice({
      line: 'A',
      platformId: 'IDFM:monomodalStopPlace:45102',
      previousPoint: { lat: 48.8443, lon: 2.3742 },
      station: 'Châtelet-Les-Halles'
    })
    expect(advice).toMatchObject({
      carriageCount: 5,
      carriageNumber: 2,
      position: 'Avant'
    })
    const serverCall = fetchMock.mock.calls
      .map((call) => String(call[0]))
      .find((url) =>
        url.startsWith('https://ltw.example/api/carriage-position')
      )
    expect(serverCall).toContain('stop_id=IDFM%3AmonomodalStopPlace%3A45102')
    expect(serverCall).toContain('prev_lat=48.8443')
    expect(serverCall).toContain('station=Ch%C3%A2telet-Les-Halles')
  })

  it('answers the derived estimation, flagged estimated', async () => {
    const util = freshUtil()
    // @ts-expect-error partial fetch mock
    global.fetch = jest.fn((url: string) => {
      if (String(url).includes('data.iledefrance-mobilites.fr')) {
        return Promise.resolve({
          json: () => Promise.resolve({ results: [] }),
          ok: true,
          status: 200,
          text: () => Promise.resolve('')
        })
      }
      return Promise.resolve({
        json: () =>
          Promise.resolve({
            carriage_count: 8,
            derived: {
              carriage: 8,
              exit_name: 'pl. du Grand Ouest',
              exit_number: '2',
              position: 'Arrière'
            },
            line: 'D'
          }),
        ok: true,
        status: 200
      })
    })
    util.configureCarriageAdviceEndpoint('https://ltw.example')

    const advice = await util.getPositionnementAdvice({
      destination: 'Évry-Courcouronnes',
      line: 'D',
      station: 'Évry-Courcouronnes'
    })
    expect(advice).toMatchObject({
      carriageCount: 8,
      carriageNumber: 8,
      estimated: true,
      position: 'Arrière'
    })
    // The server-picked exit's identity rides along, like the local paths.
    expect(advice).toMatchObject({
      targetName: 'pl. du Grand Ouest',
      targetShortName: '2',
      targetType: 'access_point'
    })
  })

  it('is not consulted when the local resolution answers', async () => {
    const util = freshUtil()
    // The referential CSV documents line 6 at Nation: the local lookup
    // answers, so the server must not even be asked.
    const NATION_CSV = [
      'from_type,from_id,from_name,line_id,line_name,to_type,to_id,to_name,position_average,position,position_max,equipment_type',
      'stop_point,22080,Nation,C01376,6,stop_point,21919,Nation,Milieu,3,6,'
    ].join('\n')
    // @ts-expect-error partial fetch mock
    global.fetch = jest.fn((url: string) =>
      Promise.resolve({
        json: () => Promise.resolve({ results: [] }),
        ok: true,
        status: 200,
        text: () =>
          Promise.resolve(
            String(url).includes('positionnement-dans-la-rame')
              ? NATION_CSV
              : ''
          )
      })
    )
    util.configureCarriageAdviceEndpoint('https://ltw.example')

    const advice = await util.getPositionnementAdvice({
      line: '6',
      station: 'Nation'
    })
    expect(advice).toMatchObject({ carriageNumber: 3, position: 'Milieu' })
    for (const call of (global.fetch as jest.Mock).mock.calls) {
      expect(String(call[0])).not.toContain('ltw.example')
    }
  })

  it('resolves to undefined when the server documents neither', async () => {
    const util = freshUtil()
    // @ts-expect-error partial fetch mock
    global.fetch = jest.fn((url: string) => {
      if (String(url).includes('data.iledefrance-mobilites.fr')) {
        return Promise.resolve({
          json: () => Promise.resolve({ results: [] }),
          ok: true,
          status: 200,
          text: () => Promise.resolve('')
        })
      }
      return Promise.resolve({
        json: () => Promise.resolve({ advice: null, derived: null }),
        ok: true,
        status: 200
      })
    })
    util.configureCarriageAdviceEndpoint('https://ltw.example')

    expect(
      await util.getPositionnementAdvice({ line: 'A', station: 'Nowhere' })
    ).toBeUndefined()
  })

  it('is inert without a configured endpoint (standalone deployments)', async () => {
    const util = freshUtil()
    const fetchMock = emptyLocal()
    // @ts-expect-error partial fetch mock
    global.fetch = fetchMock

    expect(
      await util.getPositionnementAdvice({ line: 'A', station: 'Nowhere' })
    ).toBeUndefined()
    for (const call of fetchMock.mock.calls) {
      expect(String(call[0])).not.toContain('api/carriage-position')
    }
  })
})

describe('the last-transit-leg estimation (no destination)', () => {
  // Rider report 2026-12-05: the RER C leg (SNCF-run, no carriage in the
  // RATP dataset) showed nothing. Two causes, both fixed: exitsAdvice was
  // not awaited (its promise is always truthy, so the estimation below it
  // was silently skipped), and the line's train length fell back to the
  // fleet referential (4 cars, Z 2N) to name the carriage.
  it('estimates with the fleet carriage count when nothing is documented', async () => {
    const util = freshUtil()
    // @ts-expect-error partial fetch mock
    global.fetch = jest.fn((url: string) => {
      if (String(url).includes('positionnement-dans-la-rame')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          text: () =>
            Promise.resolve(
              'from_type;from_id;from_name;line_id;line_name;to_type;to_id;to_name;position_average;position;position_max\n'
            )
        })
      }
      if (String(url).includes('/datasets/arrets/records')) {
        return Promise.resolve({
          json: () =>
            Promise.resolve({
              results: [
                { arrgeopoint: { lat: 48.8, lon: 2.31 }, arrid: '473919' },
                { arrgeopoint: { lat: 48.8, lon: 2.32 }, arrid: '473920' }
              ]
            }),
          ok: true,
          status: 200
        })
      }
      if (String(url).includes('/datasets/relations-acces/records')) {
        return Promise.resolve({
          json: () => Promise.resolve({ results: [{ accid: '50148700' }] }),
          ok: true,
          status: 200
        })
      }
      if (String(url).includes('/datasets/acces/records')) {
        return Promise.resolve({
          json: () =>
            Promise.resolve({
              results: [
                {
                  accgeopoint: { lat: 48.803, lon: 2.315 },
                  accisexit: 'true',
                  accname: 'av. du Trône',
                  accshortname: 1
                }
              ]
            }),
          ok: true,
          status: 200
        })
      }
      return Promise.reject(new Error('unexpected ' + String(url)))
    })

    const advice = await util.getPositionnementAdvice({
      destinationPoint: { lat: 48.8025, lon: 2.315 },
      line: 'C',
      platformId: '1:IDFM:monomodalStopPlace:473875',
      previousPoint: { lat: 48.79, lon: 2.315 },
      station: 'Bibliothèque François Mitterrand'
    })
    expect(advice).toMatchObject({
      carriageCount: 4,
      carriageNumber: 1,
      estimated: true,
      position: 'Avant'
    })
  })
})
