import { computeHug } from '../../../lib/components/mobile/batch-results-screen'

describe('BatchMobileResultsScreen > computeHug (content-hug split)', () => {
  it('hugs a content shorter than the 55% split area', () => {
    // viewport 800px: split area = 55% = 440px. Content 300px is shorter.
    expect(computeHug(300, 800)).toBe(300)
  })

  it('keeps the default split when the content fills its area', () => {
    expect(computeHug(440, 800)).toBeNull()
    expect(computeHug(600, 800)).toBeNull()
  })

  it('returns null when nothing was measured yet', () => {
    expect(computeHug(null, 800)).toBeNull()
    expect(computeHug(0, 800)).toBeNull()
    expect(computeHug(undefined, 800)).toBeNull()
  })

  it('returns null for a nonsensical viewport', () => {
    expect(computeHug(300, 0)).toBeNull()
    expect(computeHug(300, null)).toBeNull()
  })
})
