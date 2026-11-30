import {
  getLineCarriageCount,
  getPositionnementReferential,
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
      expect(referential.advice.get('9|OBERKAMPF|OBERKAMPF')).toEqual({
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
      expect(advice).toEqual({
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

      expect(
        await util.getPositionnementAdvice({
          destination: undefined,
          line: '6',
          station: 'Nation'
        })
      ).toBeUndefined()
      expect(await util.getLineCarriageCount(undefined)).toBeUndefined()
      expect(await util.getPositionnementAdvice({})).toBeUndefined()
      expect(fetchMock).not.toHaveBeenCalled()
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
