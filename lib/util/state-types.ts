import { Leg, Location, ModeSetting } from '@opentripplanner/types'
import { RouterState } from 'connected-react-router'

import {
  ItineraryExistence,
  MonitoredTrip,
  User
} from '../components/user/types'

import type { BikeExploreState } from '../reducers/bike-explore'
import type { GoModeState } from '../reducers/go-mode'
import type { RoundTripState } from '../actions/round-trip'

import { AppConfig, PopupTargetConfig } from './config-types'

export type NearbyFilterKey =
  | 'Stop'
  | 'RentalVehicle'
  | 'VehicleParking'
  | 'BikeRentalStation'
export type NearbyFilters = Record<NearbyFilterKey, boolean>

export type LatLonObj = { lat: number; lon: number }

export interface RouteViewerFilter {
  agency?: string
  mode?: string
  search?: string
}

export interface OtpState {
  // TODO: Add other OTP states
  activeSearchId?: string
  /** Direct / Calm / Wander and the variants per search (backlog 76.2). */
  bikeExplore?: BikeExploreState
  config: AppConfig
  currentQuery: any
  filter: FilterType
  goMode?: GoModeState
  location: any
  modeSettingDefinitions: ModeSetting[]
  overlay: any
  roundTrip?: RoundTripState
  /** Every search this session, keyed by search id (create-otp-reducer). */
  searches?: Record<string, any>
  serviceTimeRange?: {
    end: number
    start: number
  }
  transitIndex: any
  // TODO: Finish ui typing
  ui: {
    diagramLeg: Leg
    errors: any
    highlightedLocation: Location | null
    highlightedStop: any
    injectedUrlParams: Set<string>
    loadedModules: Set<string>
    loadingMessages: boolean
    locale: string
    localizedMessages: any
    mainPanelContent: number
    mobileScreen: number
    nearbyView: {
      filters: NearbyFilters
    }
    nearbyViewCoords: LatLonObj
    popup: PopupTargetConfig
    printView: boolean
    routeViewer: {
      filter: RouteViewerFilter
    }
    stopClosures: {
      closedStops?: Set<string>
      error?: string
    }
    timetable: any
    viewedRoute: {
      patternId: string
      routeId: string
    }
    viewedStop?: any
    viewedTrip?: any
  }
}

export interface SortType {
  direction: string
  type: string
}

export interface FilterType {
  sort: SortType
}

export interface UserState {
  itineraryExistence?: ItineraryExistence
  localUser?: any
  loggedInUser: User
  loggedInUserMonitoredTrips?: MonitoredTrip[]
  // TODO: Add other user states.
}

export interface AppReduxState {
  callTaker?: any // TODO
  otp: OtpState
  router: RouterState
  user: UserState
}
