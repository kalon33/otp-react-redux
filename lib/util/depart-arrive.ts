/**
 * Leave now / depart at / arrive by, and the results sort each one implies
 * when `itinerary.syncSortWithDepartArrive` is on. Moved here from
 * components/form/date-time-modal.tsx (which re-exports it) so code outside
 * the form can use it without importing the form's styled components (79.1).
 */
import { FilterType, SortType } from './state-types'

export type DepartArriveValue = 'NOW' | 'DEPART' | 'ARRIVE'

export const DepartArriveTypeMap: Record<
  DepartArriveValue,
  FilterType['sort']['type']
> = {
  ARRIVE: 'ARRIVALTIME',
  DEPART: 'DEPARTURETIME',
  NOW: 'DURATION'
}

/**
 * Arrive is DESC: the results list sorts an arrive-by search's rows by their
 * latest arrival, so the row that gets the rider there closest to their time
 * comes first (backlog 79.1, cycle 40 Q2 = A). It was ASC, which put the
 * earliest arrivals — the trips that left longest ago — on top.
 */
export const DepartArriveDefaultSortDirectionMap: Record<
  DepartArriveValue,
  FilterType['sort']['direction']
> = {
  ARRIVE: 'DESC',
  DEPART: 'DESC',
  NOW: 'DESC'
}

export const setQueryParamMiddleware = (
  syncSortWithDepartArrive: boolean | undefined,
  updateItineraryFilter: (payload: FilterType) => void,
  params: any,
  setQueryParam: (params: any) => void,
  sort: SortType
): void => {
  if (syncSortWithDepartArrive) {
    updateItineraryFilter({
      sort: {
        ...sort,
        direction:
          DepartArriveDefaultSortDirectionMap[
            params.departArrive as DepartArriveValue
          ] || sort.direction,
        type: DepartArriveTypeMap[params.departArrive as DepartArriveValue]
      }
    })
  }
  return setQueryParam(params)
}
