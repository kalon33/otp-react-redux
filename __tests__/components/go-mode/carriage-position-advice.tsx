import '../../test-utils/mock-window-matchMedia'
import '../../test-utils/mock-window-url'
import { readFileSync } from 'fs'
import path from 'path'

import yaml from 'js-yaml'

import {
  getMockInitialState,
  mockWithProvider
} from '../../test-utils/mock-data/store'
import GoModeCarriagePositionAdvice from '../../../lib/components/go-mode/CarriagePositionAdvice'

/** Jest maps i18n/*.yml to {}, so read the shipped English copy. */
// eslint-disable-next-line @typescript-eslint/no-var-requires, @typescript-eslint/no-explicit-any
const messages = (() => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const flatten = (node: any, prefix = '', out: any = {}) => {
    Object.entries(node || {}).forEach(([key, value]) => {
      const id = prefix ? `${prefix}.${key}` : key
      if (typeof value === 'string') out[id] = value
      else flatten(value, id, out)
    })
    return out
  }
  return flatten(
    yaml.load(
      readFileSync(path.join(__dirname, '../../../i18n/en-US.yml'), 'utf8')
    )
  )
})()

const SAMPLE_CSV = [
  'from_type,from_id,from_name,line_id,line_name,to_type,to_id,to_name,position_average,position,position_max,equipment_type',
  'stop_point,21925,Oberkampf,C01379,9,stop_point,21905,Oberkampf,Avant,1,5,',
  'stop_point,21903,République,C01375,9,stop_point,21902,République,Milieu,3,5,',
  'stop_point,462969,Gare Saint-Lazare,C01382,12,stop_point,21911,Saint-Augustin,Arrière,5,5,'
].join('\n')

const flushPromises = () => new Promise((resolve) => setTimeout(resolve, 0))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const render = (props: any) =>
  mockWithProvider(
    GoModeCarriagePositionAdvice,
    props,
    getMockInitialState(),
    messages
  )

describe('components > go-mode > carriage position advice', () => {
  beforeEach(() => {
    jest.resetModules()
    const fetchMock = jest
      .fn()
      .mockResolvedValue({ ok: true, status: 200, text: () => SAMPLE_CSV })
    // @ts-expect-error partial fetch Response
    global.fetch = fetchMock
  })

  afterEach(() => {
    // @ts-expect-error restore the jsdom fetch after the test.
    global.fetch = undefined
  })

  it('tells the waiting rider which part of the train to board', async () => {
    const { wrapper } = render({
      kind: 'board',
      line: '9',
      station: 'Oberkampf',
      targets: ['Oberkampf']
    })
    await flushPromises()
    wrapper.update()
    const advice = wrapper.find('div[data-testid="carriage-position-board"]')
    expect(advice.exists()).toBe(true)
    expect(advice.text()).toBe('Board at the front of the train (car 1)')
  })

  it('tells the rider aboard which carriages lead to the exit', async () => {
    const { wrapper } = render({
      kind: 'alight',
      line: '9',
      station: 'République',
      targets: ['République']
    })
    await flushPromises()
    wrapper.update()
    const advice = wrapper.find('div[data-testid="carriage-position-alight"]')
    expect(advice.exists()).toBe(true)
    expect(advice.text()).toBe(
      'Get off through the carriages in the middle of the train (car 3)'
    )
  })

  it('tries the next target when the first has no entry', async () => {
    const { wrapper } = render({
      kind: 'board',
      line: '9',
      station: 'Oberkampf',
      targets: ['Nation', 'Oberkampf']
    })
    await flushPromises()
    wrapper.update()
    expect(
      wrapper.find('div[data-testid="carriage-position-board"]').exists()
    ).toBe(true)
  })

  it('clamps the advised carriage to the live train length', async () => {
    const { wrapper } = render({
      kind: 'board',
      line: '9',
      liveCarriageCount: 2,
      station: 'République',
      targets: ['République']
    })
    await flushPromises()
    wrapper.update()
    const advice = wrapper.find('div[data-testid="carriage-position-board"]')
    expect(advice.exists()).toBe(true)
    // République→République is "Milieu, car 3/5" in the fixture: a 2-carriage
    // live train cannot have a carriage 3.
    expect(advice.text()).toContain('car 2')
    expect(
      wrapper.find('div[data-testid="carriage-live-count"]').exists()
    ).toBe(true)
  })

  it('renders nothing when the referential has no advice', async () => {
    const { wrapper } = render({
      kind: 'board',
      line: '9',
      station: 'Somewhere else',
      targets: ['Nowhere']
    })
    await flushPromises()
    wrapper.update()
    expect(
      wrapper.find('div[data-testid="carriage-position-board"]').exists()
    ).toBe(false)
    expect(
      wrapper.find('div[data-testid="carriage-position-alight"]').exists()
    ).toBe(false)
  })
})
