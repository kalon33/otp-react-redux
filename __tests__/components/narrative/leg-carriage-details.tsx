import '../../test-utils/mock-window-matchMedia'
import '../../test-utils/mock-window-url'
import { readFileSync } from 'fs'
import path from 'path'

import yaml from 'js-yaml'

import {
  getMockInitialState,
  mockWithProvider
} from '../../test-utils/mock-data/store'
import LegCarriageDetails, {
  LegAlightCarriageDetails
} from '../../../lib/components/narrative/line-itin/leg-carriage-details'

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

// The IDFM portal's live export shape: SEMICOLON-delimited (rider report
// 2026-12-04). Real rows: line 6, the exits at Bercy — the referential keys
// its advice on the ALIGHT station (from_name = where the rider gets off,
// to_name = the exit or connection they take there).
const LIVE_CSV = [
  'from_type;from_id;from_name;line_id;line_name;to_type;to_id;to_name;position_average;position;position_max;equipment_type',
  'stop_point;22178;Bercy;C01378;6;stop_point;22010;Bercy;Arrière;5;5;',
  'stop_point;463128;Bercy;C01378;6;stop_point;22011;Bercy;Avant;1;5;',
  'stop_point;22167;Picpus;C01376;6;access_point;50148052;46 avenue de Saint-Mandé;Avant;1;5;'
].join('\n')

const LEG = {
  from: { name: 'Picpus' },
  routeShortName: '6',
  to: { name: 'Bercy' }
}

const flushPromises = () => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * Rider report 2026-12-04: no carriage placement, no train length, anywhere in
 * the itinerary details. Two bugs: (a) the referential's semicolon export was
 * parsed as comma CSV so every lookup came back empty, and (b) the itinerary
 * leg keyed the advice on the BOARDING station while the referential keys on
 * the ALIGHT station — so even parsed, the Picpus→Bercy leg matched nothing.
 */
describe('components > narrative > leg carriage details', () => {
  beforeEach(() => {
    jest.resetModules()
    const fetchMock = jest
      .fn()
      .mockResolvedValue({ ok: true, status: 200, text: () => LIVE_CSV })
    // @ts-expect-error partial fetch Response
    global.fetch = fetchMock
  })

  afterEach(() => {
    // @ts-expect-error restore the jsdom fetch after the test.
    global.fetch = undefined
  })

  it('shows the placement advice and train length for a métro leg', async () => {
    const { wrapper } = mockWithProvider(
      LegCarriageDetails,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      { leg: LEG } as any,
      getMockInitialState(),
      messages
    )
    await flushPromises()
    wrapper.update()
    const text = wrapper.text()
    // The BOARD advice (the subheader's half): where to stand when
    // boarding, plus the line's train length. The ALIGHT half is not
    // rendered here — it lives at the leg's arrival stop (rider request
    // 2026-12-05).
    expect(text).toContain('Board at Picpus:')
    expect(text).toContain('Board at the back of the train (car 5)')
    expect(text).toContain('Train of 5 carriages')
    expect(text).not.toContain('Get off at Bercy:')
    wrapper.unmount()
  })

  it('shows the alight advice and the exit at the arrival stop (footer half)', async () => {
    const { wrapper } = mockWithProvider(
      LegAlightCarriageDetails,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      {
        leg: {
          from: { name: 'Picpus' },
          routeShortName: '6',
          to: { name: 'Bercy', stop: { gtfsId: 'IDFM:22178' } }
        }
      } as any,
      getMockInitialState(),
      messages
    )
    await flushPromises()
    wrapper.update()
    const text = wrapper.text()
    // Keyed on the leg's ALIGHT station (Bercy): come out at the back,
    // car 5, with the station named.
    expect(text).toContain('Get off at Bercy:')
    expect(text).toContain(
      'through the carriages at the back of the train (car 5)'
    )
    expect(text).not.toContain('Board at Picpus:')
    wrapper.unmount()
  })

  it('picks the direction row matching the alight platform, not the first row', async () => {
    const { wrapper } = mockWithProvider(
      LegCarriageDetails,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      {
        leg: {
          from: { name: 'Picpus' },
          routeShortName: '6',
          // The alight platform's GTFS id names the direction: IDFM:463128
          // is Bercy's other-direction platform, whose row says car 1 at
          // the front — not the first row's car 5 at the back.
          to: { name: 'Bercy', stop: { gtfsId: 'IDFM:463128' } }
        }
      } as any,
      getMockInitialState(),
      messages
    )
    await flushPromises()
    wrapper.update()
    const { wrapper: alightWrapper } = mockWithProvider(
      LegAlightCarriageDetails,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      {
        leg: {
          from: { name: 'Picpus' },
          routeShortName: '6',
          to: { name: 'Bercy', stop: { gtfsId: 'IDFM:463128' } }
        }
      } as any,
      getMockInitialState(),
      messages
    )
    await flushPromises()
    alightWrapper.update()
    const alightText = alightWrapper.text()
    expect(alightText).toContain('Get off at Bercy:')
    expect(alightText).toContain(
      'through the carriages at the front of the train (car 1)'
    )
    alightWrapper.unmount()
    wrapper.unmount()
  })

  it('renders nothing for a leg the referential does not document', async () => {
    const { wrapper } = mockWithProvider(
      LegCarriageDetails,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      {
        leg: {
          from: { name: 'Somewhere' },
          routeShortName: 'T12',
          to: { name: 'Elsewhere' }
        }
      } as any,
      getMockInitialState(),
      messages
    )
    await flushPromises()
    wrapper.update()
    expect(wrapper.find('.leg-carriage-details').exists()).toBe(false)
    wrapper.unmount()
  })
})
