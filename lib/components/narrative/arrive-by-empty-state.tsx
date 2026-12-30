import { Clock } from '@styled-icons/fa-regular/Clock'
import { connect } from 'react-redux'
import { FormattedMessage, FormattedTime } from 'react-intl'
import coreUtils from '@opentripplanner/core-utils'
import React, { useCallback, useEffect, useState } from 'react'
import styled from 'styled-components'

import * as apiActions from '../../actions/api'
import * as formActions from '../../actions/form'
import * as narrativeActions from '../../actions/narrative'
import { arriveByEpochMs } from '../../util/arrive-by-catchable'
import { fetchLeaveNowArrival } from '../../actions/arrive-by'
import { getActiveSearch } from '../../util/state'
import { Icon } from '../util/styledIcon'
import { setQueryParamMiddleware } from '../../util/depart-arrive'
import { TnButton, TnCard } from '../util/tn-styled'

/**
 * The no-results card's layout (metro-error-renderer's ErrorCard: icon beside
 * a headline and a secondary line, on the token card), with the one action
 * under it as the shared primary pill.
 */
const Card = styled(TnCard)`
  column-gap: var(--tn-space-3);
  display: grid;
  grid-template-columns: max-content 1fr;
  margin: var(--tn-space-3);
  row-gap: var(--tn-space-1);

  > span {
    color: var(--tn-accent);
    grid-row: 1 / span 2;
  }
  svg {
    height: 24px;
    margin: 0;
    width: 24px;
  }
  h2 {
    font: var(--tn-type-lg);
    margin: 1px 0 0;
  }
  p {
    color: var(--tn-text-2);
    font: var(--tn-type-sm);
    grid-column: 2;
    margin: 0;
  }
  button {
    grid-column: 1 / -1;
    margin-top: var(--tn-space-3);
  }
`

type Props = {
  arriveByMs: number | null
  fetchLeaveNowArrival: () => Promise<number | null>
  homeTimezone: string
  routingQuery: () => void
  searchId?: string
  setQueryParam: (params: any) => void
  sort: any
  syncCurrentLocationOrigin: () => void
  syncSortWithDepartArrive?: boolean
  updateItineraryFilter: (payload: any) => void
}

/**
 * Arrive-by for today, and every trip that gets there in time has already
 * left (backlog 79.1, cycle 40 Q3 = A): say so, say when the rider would get
 * there leaving now, and offer the one tap that switches the search to
 * leaving now. Nothing changes until that tap.
 */
export const ArriveByEmptyState = ({
  arriveByMs,
  fetchLeaveNowArrival,
  homeTimezone,
  routingQuery,
  searchId,
  setQueryParam,
  sort,
  syncCurrentLocationOrigin,
  syncSortWithDepartArrive,
  updateItineraryFilter
}: Props): JSX.Element => {
  // undefined: still asking; null: no answer.
  const [arrival, setArrival] = useState<number | null | undefined>(undefined)

  useEffect(() => {
    let live = true
    setArrival(undefined)
    Promise.resolve(fetchLeaveNowArrival())
      .catch(() => null)
      .then((ms) => {
        if (live) setArrival(ms ?? null)
      })
    return () => {
      live = false
    }
  }, [fetchLeaveNowArrival, searchId])

  // The same params "Leave now" sends from the date/time screen, then the
  // search the Plan trip button would run.
  const leaveNow = useCallback(() => {
    setQueryParamMiddleware(
      syncSortWithDepartArrive,
      updateItineraryFilter,
      {
        date: coreUtils.time.getCurrentDate(homeTimezone),
        departArrive: 'NOW',
        time: coreUtils.time.getCurrentTime(homeTimezone)
      },
      setQueryParam,
      sort
    )
    syncCurrentLocationOrigin()
    routingQuery()
  }, [
    homeTimezone,
    routingQuery,
    setQueryParam,
    sort,
    syncCurrentLocationOrigin,
    syncSortWithDepartArrive,
    updateItineraryFilter
  ])

  return (
    <Card className="arrive-by-empty" role="status">
      <Icon Icon={Clock} size="lg" />
      <h2>
        {arriveByMs !== null ? (
          <FormattedMessage
            id="components.ArriveByEmptyState.header"
            values={{ time: <FormattedTime value={arriveByMs} /> }}
          />
        ) : (
          <FormattedMessage id="components.ArriveByEmptyState.headerNoTime" />
        )}
      </h2>
      <p className="arrive-by-empty-arrival">
        {arrival === undefined ? (
          <FormattedMessage id="components.ArriveByEmptyState.checking" />
        ) : arrival !== null ? (
          <FormattedMessage
            id="components.ArriveByEmptyState.earliestArrival"
            values={{
              time: (
                <strong>
                  <FormattedTime value={arrival} />
                </strong>
              )
            }}
          />
        ) : (
          <FormattedMessage id="components.ArriveByEmptyState.noEstimate" />
        )}
      </p>
      <TnButton
        $block
        className="arrive-by-leave-now"
        onClick={leaveNow}
        type="button"
      >
        <FormattedMessage id="components.ArriveByEmptyState.leaveNow" />
      </TnButton>
    </Card>
  )
}

const mapStateToProps = (state: any) => {
  const { config, filter } = state.otp
  const search = getActiveSearch(state) as any
  return {
    arriveByMs: arriveByEpochMs(search?.query || null, config.homeTimezone),
    homeTimezone: config.homeTimezone,
    searchId: state.otp.activeSearchId,
    sort: filter.sort,
    syncSortWithDepartArrive: config?.itinerary?.syncSortWithDepartArrive
  }
}

const mapDispatchToProps = {
  fetchLeaveNowArrival,
  routingQuery: apiActions.routingQuery,
  setQueryParam: formActions.setQueryParam,
  syncCurrentLocationOrigin: formActions.syncCurrentLocationOrigin,
  updateItineraryFilter: narrativeActions.updateItineraryFilter
}

export default connect(mapStateToProps, mapDispatchToProps)(ArriveByEmptyState)
