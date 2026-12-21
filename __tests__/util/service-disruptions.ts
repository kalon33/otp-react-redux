import {
  legBlockingDisruption,
  legCrossesInterruptedInterval,
  parseInterruptedInterval
} from '../../lib/util/service-disruptions'

// The rider report's own alert (2026-12-10): the IDFM perturbation names the
// interrupted stretch, but the courses are not annulled on the interval in
// the feeds — the app must read the interval and flag the leg crossing it.
const RIDER_ALERT =
  'RER B : Antony <-> Orsay-Ville trafic interrompu. Le trafic est interrompu ' +
  "entre Antony et Orsay-Ville dans les 2 sens jusqu'à nouvel avis et fortement " +
  'perturbé sur le reste de la ligne.Dans la mesure du possible, nous vous ' +
  "invitons à reporter votre voyage.Pour plus d'informations sur cette " +
  'perturbation, consultez le fil X du RER B.Motif : panne de signalisation ' +
  '(due à un incendie) à Massy Palaiseau.'

const CROSSING_LEG = {
  alerts: [{ alertDescriptionText: RIDER_ALERT }],
  from: { name: 'Bourg-la-Reine' },
  intermediateStops: [
    { name: 'Antony' },
    { name: 'Massy Palaiseau' },
    { name: 'Orsay-Ville' }
  ],
  to: { name: 'Le Guichet' }
}

const UP_TO_EDGE_LEG = {
  alerts: [{ alertDescriptionText: RIDER_ALERT }],
  from: { name: 'Cité Universitaire' },
  intermediateStops: [{ name: 'Bourg-la-Reine' }],
  to: { name: 'Antony' }
}

const BEYOND_EDGE_LEG = {
  alerts: [{ alertDescriptionText: RIDER_ALERT }],
  from: { name: 'Orsay-Ville' },
  intermediateStops: [{ name: 'Le Guichet' }],
  to: { name: 'Saint-Rémy-lès-Chevreuse' }
}

describe('util > service disruptions', () => {
  describe('parseInterruptedInterval', () => {
    it('reads the interval of the rider report’s arrow form', () => {
      expect(parseInterruptedInterval(RIDER_ALERT)).toEqual({
        from: 'Antony',
        to: 'Orsay-Ville'
      })
    })

    it('reads the "entre X et Y" form', () => {
      expect(
        parseInterruptedInterval(
          'Le trafic est interrompu entre Châtelet et Gare du Nord dans les 2 sens.'
        )
      ).toEqual({ from: 'Châtelet', to: 'Gare du Nord' })
    })

    it('returns null without an interval', () => {
      expect(
        parseInterruptedInterval('RER B : trafic fortement perturbé.')
      ).toBeNull()
      expect(parseInterruptedInterval(undefined)).toBeNull()
      expect(parseInterruptedInterval('')).toBeNull()
    })
  })

  describe('legCrossesInterruptedInterval', () => {
    const interval = parseInterruptedInterval(RIDER_ALERT)

    it('crosses when both endpoints are in the leg’s stop sequence', () => {
      expect(legCrossesInterruptedInterval(CROSSING_LEG, interval)).toEqual({
        alertText: '',
        from: 'Antony',
        to: 'Orsay-Ville'
      })
    })

    it('does not cross a leg ending at the interval’s edge', () => {
      expect(legCrossesInterruptedInterval(UP_TO_EDGE_LEG, interval)).toBeNull()
    })

    it('does not cross a leg riding beyond the interval’s edge', () => {
      expect(
        legCrossesInterruptedInterval(BEYOND_EDGE_LEG, interval)
      ).toBeNull()
    })
  })

  describe('legBlockingDisruption', () => {
    it('flags the crossing leg with its alert text', () => {
      const blocking = legBlockingDisruption(CROSSING_LEG)
      expect(blocking?.from).toBe('Antony')
      expect(blocking?.to).toBe('Orsay-Ville')
      expect(blocking?.alertText).toContain('trafic interrompu')
    })

    it('leaves a leg riding up to the edge alone', () => {
      expect(legBlockingDisruption(UP_TO_EDGE_LEG)).toBeNull()
    })

    it('reads the alert from the stop alerts too', () => {
      const leg = {
        from: { stop: { alerts: [{ alertDescriptionText: RIDER_ALERT }] } },
        intermediateStops: [
          { name: 'Antony' },
          { name: 'Massy-Palaiseau' },
          { name: 'Orsay Ville' }
        ],
        to: { name: 'Le Guichet' }
      }
      expect(legBlockingDisruption(leg)?.from).toBe('Antony')
    })

    it('returns null for a leg without alerts', () => {
      expect(
        legBlockingDisruption({ from: { name: 'A' }, to: { name: 'B' } })
      ).toBeNull()
      expect(legBlockingDisruption(undefined)).toBeNull()
    })
  })
})
