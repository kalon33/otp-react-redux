import coreUtils from '@opentripplanner/core-utils'

const { generateOtp2Query } = coreUtils.queryGen

// Rider report 2026-12-10 (RER B Antony <-> Orsay-Ville, traffic
// interrupted): the app's plan queries asked OTP to IGNORE the real-time
// cancellations, so courses annulled on the disrupted interval were still
// proposed. core-utils mapped the app's omitCanceled (true = omit the
// canceled trips) to OTP2's includeRealTimeCancellations BACKWARDS
// ("omitCanceled !== true"): with the app default omitCanceledTrips=true,
// every search sent includeRealTimeCancellations=false — which the OTP2
// API documents as "return itineraries using canceled trips".
describe('util > plan query real-time cancellations', () => {
  const modes = {
    access: 'WALK',
    direct: [],
    egress: 'WALK',
    preset: 'transitOnly',
    transit: 'WALK'
  }

  const queryWith = (omitCanceled?: boolean) =>
    generateOtp2Query(
      {
        arriveBy: false,
        date: '2026-12-10',
        from: { lat: 48.85, lon: 2.35, name: 'A' },
        modes,
        modeSettings: [],
        omitCanceled,
        time: '08:00:00',
        to: { lat: 48.7, lon: 2.2, name: 'B' }
      },
      'Europe/Paris'
    )

  it('omitting canceled trips asks OTP to APPLY the cancellations', () => {
    // The rider-facing default (config.itinerary.omitCanceledTrips=true):
    // a course annulled through GTFS-RT must not be offered.
    expect(queryWith(true).variables.includeRealTimeCancellations).toBe(true)
  })

  it('keeping canceled trips asks OTP to ignore the cancellations', () => {
    expect(queryWith(false).variables.includeRealTimeCancellations).toBe(false)
    expect(queryWith(undefined).variables.includeRealTimeCancellations).toBe(
      false
    )
  })
})
