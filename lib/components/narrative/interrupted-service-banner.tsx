import { FormattedMessage } from 'react-intl'
import React from 'react'
import styled from 'styled-components'

/**
 * A blocking-disruption banner: the IDFM/RATP perturbation alert names an
 * interrupted stretch (e.g. RER B "Antony <-> Orsay-Ville trafic interrompu")
 * that a proposed leg crosses, but the feeds may not carry the matching
 * course cancellations — the rider would be sent to a train that will never
 * come. Rendered at the top of the itinerary (and in Go Mode) so the
 * impossible connection is stated, not silently proposed.
 */
const Banner = styled.div`
  align-items: flex-start;
  background: #fff3f3;
  border: 1px solid #e0a0a0;
  border-radius: 4px;
  color: #8a1f1f;
  display: flex;
  flex-direction: column;
  margin: 8px 0;
  padding: 8px 10px;
`

const Title = styled.strong`
  font-size: 100%;
`

export interface InterruptedServiceBannerProps {
  /** The interval's lower endpoint, as written in the alert. */
  from: string
  /** The interval's upper endpoint, as written in the alert. */
  to: string
}

export default function InterruptedServiceBanner({
  from,
  to
}: InterruptedServiceBannerProps): JSX.Element {
  return (
    <Banner data-testid="interrupted-service-banner">
      <Title>
        <FormattedMessage id="components.InterruptedServiceBanner.title" />
      </Title>
      <span>
        <FormattedMessage
          id="components.InterruptedServiceBanner.text"
          values={{ from, to }}
        />
      </span>
    </Banner>
  )
}
