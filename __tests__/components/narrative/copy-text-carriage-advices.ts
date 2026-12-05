import { readFileSync } from 'fs'
import path from 'path'

import { createIntl, createIntlCache } from 'react-intl'
import yaml from 'js-yaml'

import { attachLegAdvicesToText } from '../../../lib/components/narrative/copy-text-itin-button'
import { LegAdvices } from '../../../lib/components/narrative/carriage-advices'

/** Flattened messages: the app's i18n plus the itinerary-body lib's own. */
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
  const load = (file: string) =>
    flatten(yaml.load(readFileSync(path.resolve(file), 'utf8')))
  return {
    ...load('node_modules/@opentripplanner/itinerary-body/i18n/en-US.yml'),
    ...load('i18n/en-US.yml')
  }
})()

const intl = createIntl({ locale: 'en-US', messages }, createIntlCache())

const config = { units: 'metric' }

// The base text as textOnlyItineraryString produces it: one block per leg
// (blocks map to legs one-to-one), joined by a blank line.
const BASE_TEXT = [
  'Depart from 33 Boulevard de Picpus at 9:42 PM',
  '9:42 PM: Board the 6 toward KDIT at Picpus (stop SP:001)\nRide 4 minutes (4 stops)',
  'Walk 87m to Gare d\u2019Antony\nArrive at Gare d\u2019Antony at 10:06 PM'
].join('\n\n')

const advices: LegAdvices[] = [
  {
    alight: {
      carriageCount: 8,
      carriageNumber: 5,
      position: 'Arrière'
    },
    board: {
      carriageCount: 8,
      carriageNumber: 5,
      position: 'Arrière'
    },
    fromName: 'Picpus',
    legIndex: 1,
    line: '6',
    toName: 'Bercy'
  }
]

describe('narrative > copy text > per-leg carriage advices', () => {
  it('attaches each leg advice to its own leg block, not at the end', () => {
    const text = attachLegAdvicesToText(BASE_TEXT, advices, intl)
    const blocks = text.split('\n\n')
    // The blocks map to legs one-to-one: the métro block carries its advice.
    const metroBlock = blocks[1]
    expect(metroBlock).toContain('Picpus')
    expect(metroBlock).toContain('Board at Picpus:')
    expect(metroBlock).toContain('Board at the back of the train (car 5)')
    expect(metroBlock).toContain('Get off at Bercy:')
    // The walk blocks and the end of the text carry no advice, and no
    // summary block follows the itinerary.
    expect(blocks[0]).not.toContain('Board at')
    expect(blocks[2]).not.toContain('Get off at')
    expect(text.trimEnd().endsWith('middle of the train')).toBe(false)
    expect(text).not.toContain('Where to stand in the train')
  })

  it('leaves the text untouched when no leg is documented', () => {
    const bare = attachLegAdvicesToText(BASE_TEXT, [], intl)
    expect(bare).not.toContain('Board at')
    expect(bare.split('\n\n').length).toBe(3)
  })

  it('omits the carriage when the referential documents none (estimations)', () => {
    // Rider report 2026-12-05: the SNCF-run RER branches carry no train
    // length in the positionnement referential, so the derived estimation
    // has a position but no carriage — the wording must not show an empty
    // "(voiture …)".
    const text = attachLegAdvicesToText(
      BASE_TEXT,
      [
        {
          alight: {
            carriageCount: 0,
            carriageNumber: 0,
            estimated: true,
            position: 'Avant'
          },
          board: {
            carriageCount: 0,
            carriageNumber: 0,
            estimated: true,
            position: 'Avant'
          },
          fromName: 'Massy - Palaiseau',
          legIndex: 1,
          line: 'C',
          toName: 'Bibliothèque François Mitterrand'
        }
      ],
      intl
    )
    const metroBlock = text.split('\n\n')[1]
    expect(metroBlock).toContain('Board at the front of the train')
    expect(metroBlock).toContain('Get off through the carriages at the front')
    expect(metroBlock).not.toContain('(car ')
    expect(metroBlock).toContain('(estimated)')
  })

  it('names the exit to take when the advice carries one', () => {
    const withExit = attachLegAdvicesToText(
      BASE_TEXT,
      [
        {
          alight: {
            carriageCount: 8,
            carriageNumber: 5,
            position: 'Arrière',
            targetName: 'Boulevard de Bercy',
            targetShortName: '7',
            targetType: 'access_point'
          },
          fromName: 'Picpus',
          legIndex: 1,
          line: '6',
          toName: 'Bercy'
        }
      ],
      intl
    )
    const metroBlock = withExit.split('\n\n')[1]
    expect(metroBlock).toContain('Exit 7 (Boulevard de Bercy)')
  })
})

describe('narrative > copy text > advice placement', () => {
  it('puts the board advice under the departure line, the alight advice at the end', () => {
    // Rider request 2026-12-05: each advice reads where it happens — the
    // board advice right under the leg's departure line, the alight advice
    // (and the exit) after the block, i.e. after the arrival line.
    const text = attachLegAdvicesToText(
      BASE_TEXT,
      [
        {
          alight: {
            carriageCount: 8,
            carriageNumber: 5,
            position: 'Arrière'
          },
          board: {
            carriageCount: 8,
            carriageNumber: 5,
            position: 'Arrière'
          },
          fromName: 'Picpus',
          legIndex: 1,
          line: '6',
          toName: 'Bercy'
        }
      ],
      intl
    )
    const lines = text.split('\n\n')[1].split('\n')
    expect(lines[0]).toContain('Board the 6 toward KDIT at Picpus')
    expect(lines[1]).toContain('Board at Picpus:')
    expect(lines[2]).toContain('Ride 4 minutes')
    const lastLine = lines[lines.length - 1]
    expect(lastLine).toContain('Get off at Bercy:')
    // The exit (none here) would follow the alight line.
  })
})
