import '../../test-utils/mock-window-matchMedia'
import '../../test-utils/mock-window-url'
import { readFileSync } from 'fs'
import path from 'path'

import yaml from 'js-yaml'

import {
  getMockInitialState,
  mockWithProvider
} from '../../test-utils/mock-data/store'
import TransitProgress from '../../../lib/components/go-mode/TransitProgress'

/** Jest maps i18n/*.yml to {}, so read the shipped English copy. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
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

/**
 * Rider report 2026-12-21: state the departure and arrival tracks/voies
 * (GTFS platformCode) when the feed carries one — the plan query now
 * requests platformCode on the legs' from/to stops.
 */
describe('components > go-mode > TransitProgress platform codes', () => {
  const baseLeg = {
    from: { name: 'Antony', stop: { gtfsId: 'IDFM:monomodalStopPlace:1', platformCode: 'B' } },
    mode: 'RAIL',
    routeShortName: 'B',
    startTime: 1000,
    to: { name: 'Orsay-Ville', stop: { gtfsId: 'IDFM:monomodalStopPlace:2', platformCode: '2' } },
    transitLeg: true
  }

  it('says which track the rider arrives at', () => {
    const { wrapper } = mockWithProvider(
      TransitProgress,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      { leg: baseLeg, progress: { stopsRemaining: 4 } } as any,
      getMockInitialState(),
      messages
    )
    expect(wrapper.text()).toContain('Arrives at track 2')
    expect(wrapper.text()).not.toContain('Board from track')
    wrapper.unmount()
  })

  it('says which track to board from while waiting', () => {
    const { wrapper } = mockWithProvider(
      TransitProgress,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      {
        leg: { ...baseLeg, startTime: Date.now() + 3_600_000 },
        progress: {}
      } as any,
      getMockInitialState(),
      messages
    )
    expect(wrapper.text()).toContain('Board from track B')
    wrapper.unmount()
  })

  it('renders nothing platform-shaped without a platform code', () => {
    const { wrapper } = mockWithProvider(
      TransitProgress,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      {
        leg: {
          from: { name: 'Somewhere' },
          mode: 'BUS',
          routeShortName: '465',
          startTime: 1000,
          to: { name: 'Elsewhere' },
          transitLeg: true
        },
        progress: { stopsRemaining: 4 }
      } as any,
      getMockInitialState(),
      messages
    )
    expect(wrapper.text()).not.toContain('track')
    wrapper.unmount()
  })
})
