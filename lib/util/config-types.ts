// This file is intended to contain configuration types,
// each suffixed with "Config", as in "MapConfig", "MenuItemConfig", etc.

import { CO2ConfigType } from '@opentripplanner/trip-details/lib/types'
import {
  Company,
  FareProductSelector,
  MassUnitOption,
  ModeButtonDefinition,
  ModeSetting,
  ModeSettingValues,
  TransitOperator,
  UnitSystem,
  VehicleRentalMapOverlaySymbol
} from '@opentripplanner/types'
import { ControlPosition } from 'react-map-gl/maplibre'
import { GeocoderConfig as GeocoderConfigOtpUI } from '@opentripplanner/geocoder'
import { SortedFonts } from '@opentripplanner/transitive-overlay/lib/util'
import { StreetImageryProvider } from '@opentripplanner/core-utils/lib/streetImagery'

import { NearbyFilterKey } from './state-types'

/** Accessibility threshold settings */
export interface AccessibilityScoreThresholdConfig {
  color: string
  icon: string
  text?: string
}

/** All accessibility score settings */
export interface AccessibilityScoreConfig {
  gradationMap: Record<string, AccessibilityScoreThresholdConfig>
}

/** OTP URL settings */
export interface ApiConfig {
  basePath?: string
  /**
   * Deadline, in ms, for Go Mode's background plans (reroute snapshots, the
   * onboard alight optimizer). Shorter than `timeoutMs` because no one is
   * watching them and they are issued five at a time. Omit to take
   * GO_MODE_FETCH_TIMEOUT_MS from actions/api.
   */
  goModeTimeoutMs?: number
  host: string
  // Soon to be deprecated
  path: string
  port: number
  /**
   * Deadline, in ms, after which a request is aborted and its error action
   * dispatched. `fetch` has none of its own; without this a silent connection
   * hangs its caller forever (2026-08-31, 9m11s of empty results). Omit to take
   * DEFAULT_FETCH_TIMEOUT_MS from actions/api; 0 disables the deadline.
   */
  timeoutMs?: number
  // Soon to be deprecated
  v2?: boolean
}

/**
 * The carriage placement advice (where to stand on the platform) resolver's
 * server fallback: a live_transit_world instance whose /api/carriage-position
 * answers with its startup-loaded referentials when the IDFM open-data
 * resolution documents nothing. Unset: standalone resolution against the
 * IDFM open data only.
 */
export interface CarriageAdviceConfig {
  /** Base URL (no trailing slash), e.g. https://map.spiralo.net */
  apiBaseUrl?: string
  /**
   * The instance's VAPID public key (base64url), for the /api/push-*
   * reminder relay: without it the reminders stay in-tab (no push when
   * the webapp is closed).
   */
  pushVapidPublicKey?: string
}

/** Application side menu */
export interface AppMenuItemConfig {
  children?: AppMenuItemConfig[]
  href?: string
  iconType?: string
  iconUrl?: string
  id: string
  label?: string
  subMenuDivider?: boolean
}

export type AutoPlanCondition =
  | 'ONE_LOCATION_CHANGED'
  | 'BOTH_LOCATIONS_CHANGED'

export interface AutoPlanConfig {
  default: AutoPlanCondition
  mobile: AutoPlanCondition
}

/** Generic API key config */
interface ApiKeyConfig {
  key: string
}

export type BugsnagConfig = ApiKeyConfig
export type MapillaryConfig = ApiKeyConfig & {
  provider: StreetImageryProvider
}
export type NearbyFilterConfig = {
  cardType: NearbyFilterKey
  default?: boolean
  iconName: string
}

export type NearbyViewConfig = {
  alwaysShowLongName?: boolean
  filters?: Array<NearbyFilterConfig>
  hideEmptyStops?: boolean
  omitCanceledTrips?: boolean
  radius?: number
  showShadowDotOnMapDrag?: boolean
  useArrivalTime?: boolean
  useRouteViewSort?: boolean
}

/** TODO: Language settings */
export type LanguageConfig = Record<string, any>

export interface LocalizationConfig {
  defaultLocale: string
}

/** Auth0 settings */
export interface Auth0Config {
  audience: string
  clientId: string
  domain: string
}

/** Local persistence setting */
export interface LocalPersistenceConfig {
  strategy: 'localStorage'
}

/** OTP Middleware (Personas) settings */
export interface MiddlewarePersistenceConfig {
  auth0: Auth0Config
  // eslint-disable-next-line camelcase
  otp_middleware: {
    apiBaseUrl: string
    apiKey?: string
    supportsPushNotifications?: boolean
  }
  strategy: 'otp_middleware'
}

/**
 * Enum to describe the layout state of checkboxes.
 */
export enum CheckboxDefaultState {
  /** Checkbox is hidden and initially checked */
  HIDDEN_CHECKED = 'hidden-checked',
  /** Checkbox is hidden and initially unchecked */
  HIDDEN_UNCHECKED = 'hidden-unchecked',
  /** Checkbox is visible and initially checked */
  VISIBLE_CHECKED = 'visible-checked',
  /** Checkbox is visible and initially unchecked */
  VISIBLE_UNCHECKED = 'visible-unchecked'
}

/** General persistence settings */
export type PersistenceConfig = (
  | LocalPersistenceConfig
  | MiddlewarePersistenceConfig
) & {
  enabled?: boolean
  termsOfStorageDefault?: CheckboxDefaultState
}

/** Popup target settings */
export interface PopupTargetConfig {
  appendLocale?: boolean
  appendParams?: boolean
  modal?: boolean
  url?: string
}

/** Supported popup launchers */
export type PopupLauncher =
  /** This button is rendered at the bottom of a selected itinerary */
  | 'itineraryFooter'
  /** This button is rendered to the left of the itinerary filter in the batch and metro UIs */
  | 'optionFilter'
  /** This button is rendered in the sidebar */
  | 'sidebarLink'
  /** This button is rendered in the top right of the toolbar (desktop view only!) */
  | 'toolbar'

/** Popup settings */
export interface PopupConfig {
  launchers: Record<PopupLauncher, string>
  targets: Record<PopupLauncher, PopupTargetConfig>
}

/** Phone format options */
export interface PhoneFormatConfig {
  countryCode: string
}

/** Map base layers (e.g. streets, satellite) */
export interface BaseLayerConfig {
  name?: string
  type?: string
  url: string
}

/** Map views (e.g. default, stylized) */
export interface MapViewConfig {
  text: string
  type: string // TODO use a list of values.
}

export interface OverlayConfigBase {
  modes?: string[] // TODO use allowed OTP mode list.
  name?: string
  visible?: boolean
}

export interface ParkAndRideOverlayConfig extends OverlayConfigBase {
  maxTransitDistance?: number
  type: 'park-and-ride'
}

export interface Otp1StopsOverlayConfig extends OverlayConfigBase {
  type: 'stops'
}

export interface Otp2TileLayer {
  color?: string
  initiallyVisible?: boolean
  /**
   * Zoom level at which the layer starts drawing. Mirror the matching layer's
   * `minZoom` in the server's router-config.json `vectorTiles.layers`;
   * @opentripplanner/otp2-tile-overlay defaults it to 14 when unset.
   */
  minZoom?: number
  network?: string
  type: 'stops' | 'stations' | 'rentalVehicles' | 'rentalStations'
}

export interface Otp2TileLayerConfig {
  layers: Otp2TileLayer[]
  type: 'otp2'
}

export interface MapTileLayerConfig extends OverlayConfigBase {
  tileUrl: string
  type: 'tile'
}

export interface RentalOverlayConfig extends OverlayConfigBase {
  companies?: string[]
  mapSymbols: VehicleRentalMapOverlaySymbol[]
  type:
    | 'bike-rental'
    | 'micromobility-rental'
    | 'otp2-micromobility-rental'
    | 'otp2-bike-rental'
}

export type SupportedOverlays =
  | ParkAndRideOverlayConfig
  | RentalOverlayConfig
  | Otp2TileLayerConfig
  | Otp1StopsOverlayConfig
  | MapTileLayerConfig

export interface TransitiveConfig {
  disableFlexArc?: boolean
  fontOverride?: SortedFonts
  labeledModes?: string[]
  styles?: {
    labels: Record<string, unknown>
    segmentLabels: Record<string, unknown>
  }
}

/**
 * Go Mode map decoration for the line the rider is riding (rider ask #21).
 * Both default ON; the rider asked for a switch because he named the clutter
 * risk himself, so both are opt-OUT, not opt-in.
 */
export interface GoModeMapConfig {
  /** Draw the ridden pattern's stops larger, in the route colour, while every
   * other stop stays on the map as it was. Default true. */
  emphasizeRouteStops?: boolean
  /** Draw the ridden pattern's WHOLE shape faintly beneath the trip line, so
   * the line reads before boarding and after alighting. Default true. */
  fullRouteShape?: boolean
}

export interface MapConfig {
  autoFlyOnTripFormUpdate?: boolean
  baseLayers?: BaseLayerConfig[]
  forceDisplayEndpointsPopup?: boolean
  goMode?: GoModeMapConfig
  initLat?: number
  initLon?: number
  initZoom?: number
  maxZoom?: number
  navigationControlPosition?: ControlPosition
  overlays?: SupportedOverlays[]
  transitive?: TransitiveConfig
  views?: MapViewConfig[]
}

/** Settings for reporting issues */
export interface ReportIssueConfig {
  mailto: string
  subject?: string
}

export interface ItineraryCostConfig {
  bikeshareTripCostCents?: number
  carParkingCostCents?: number
  drivingCentsPerMile?: number
}

export type ItinerarySortOption =
  | 'BEST'
  | 'DURATION'
  | 'ARRIVALTIME'
  | 'WALKTIME'
  | 'COST'
  | 'DEPARTURETIME'
  | 'FARE'
  | 'EMISSIONS'

export interface ItineraryCostWeights {
  driveReluctance: number
  durationFactor: number
  fareFactor: number
  transferReluctance: number
  waitReluctance: number
  walkReluctance: number
}

export interface ItineraryConfig {
  allowUserAlertCollapsing?: boolean
  alwaysShowBothTimes?: boolean
  costs?: ItineraryCostConfig
  customBatchUiBackground?: boolean
  defaultFareType?: FareProductSelector
  defaultSort?: ItinerarySortOption
  disableMetroSeperatorDot?: true
  /**
   * Set true only when the backend is the OTP *fork* that implements
   * `plan(maxStopCount:)` (backlog 14.1). `maxStopCount` is not part of the
   * standard OTP schema, so sending it to a standard OTP instance rejects the
   * whole query. Defaults to false, which omits the lever entirely (a rider's
   * stop-cap choice is then ignored, but the search still runs). When true,
   * `itinerary.maxStopCount` (or the default) is sent on rider-initiated plans.
   */
  enableMaxStopCount?: boolean
  exclusiveErrors?: string[]
  fillModeIcons?: boolean
  /**
   * OTP `searchWindow`, in seconds, for Go Mode's background plans (reroute
   * snapshots, the onboard alight optimizer). Clamped to SEARCH_WINDOW_RANGE;
   * omit to take the default in util/routing-profiles.
   */
  goModeSearchWindowSeconds?: number
  groupByMode?: boolean
  groupTransitModes?: boolean
  hideSkeletons?: boolean
  /**
   * OTP `maxStopCount` for a rider-initiated plan (backlog 14.1): how many
   * stops the access/egress street search may reach. Clamped to
   * STOP_CAP_RANGE; omit to take DEFAULT_MAX_STOP_COUNT in
   * util/routing-profiles. The rider can override it from the settings panel.
   * Only sent when `enableMaxStopCount` is true (the fork is in use).
   */
  maxStopCount?: number
  mergeByRouteSignature?: boolean
  mergeItineraries?: boolean
  mutedErrors?: string[]
  omitCanceledTrips?: boolean
  /**
   * How long the onboard alight optimizer waits for its candidate plans before
   * ranking whatever has answered (see
   * util/go-mode/alight-optimizer#settleCandidatePlans). Omit to take
   * ONBOARD_CANDIDATE_SETTLE_MS.
   */
  onboardSettleMs?: number
  onlyShowCountdownForRealtime?: boolean
  previewOverlay?: boolean
  renderRouteNamesInBlocks?: boolean
  /**
   * OTP `searchWindow`, in seconds, for a rider-initiated plan. Clamped to
   * SEARCH_WINDOW_RANGE; omit to take the default in util/routing-profiles.
   */
  searchWindowSeconds?: number
  /**
   * UPSTREAM (increment-plan-by): minutes. If set to a non-zero value, the
   * plan time shifts by this amount on the "Next/Previous" buttons
   * (useful for call takers) instead of the default 90-second increment.
   */
  shiftPlanTime?: number
  showAllWalkLegs?: boolean
  showApproximatePrefixAccessLegs?: boolean
  showFirstResultByDefault?: boolean
  showHeaderText?: boolean
  showInlineItinerarySummary?: boolean
  showLegDurations?: boolean
  showPlanFirstLastButtons?: boolean
  showRouteFares?: boolean
  /** Whether to show the x minutes late/early in the itinerary body */
  showScheduleDeviation?: boolean
  sortModes?: ItinerarySortOption[]
  syncSortWithDepartArrive?: boolean
  /**
   * Token-transit-hop demotion (see util/itinerary#demoteTokenTransitHops):
   * the length below which a closing transit leg counts as a token hop, and
   * how much later the same trip without that hop may arrive and still push it
   * down the list. Omit to take the defaults.
   */
  tokenTransitHopMeters?: number
  tokenTransitHopToleranceMinutes?: number
  weights?: ItineraryCostWeights
}

export interface CO2Config extends CO2ConfigType {
  cutoffPercentage?: number
  // FIXME: merge with the CO2ConfigType's unit field.
  massUnit?: MassUnitOption
  showIfHigher?: boolean
}

export interface GeocoderConfig extends GeocoderConfigOtpUI {
  // TODO: This is a terrible key name. OTP-UI should just pull this from the geocoder config...
  geocoderResultsOrder?: Array<'STATIONS' | 'STOPS' | 'OTHER'>
  maxNearbyStops?: number
  resultsColors?: Record<string, string>
  resultsCount?: number
  type: string
}

export interface TransitModeConfig {
  color?: string
  label?: string
  mode: string | string[]
  showWheelchairSetting?: boolean
}

export interface ModesConfig {
  accessModes: TransitModeConfig[]
  initialState?: {
    enabledModeButtons?: string[]
    modeSettingValues?: ModeSettingValues
  }
  modeButtons?: ModeButtonDefinition[]
  modeSettingDefinitions?: ModeSetting[]
  numItineraries?: number
  transitModes: TransitModeConfig[]
}

export interface ModeColorConfig {
  color: string
  textColor: string
}

export interface TransitOperatorConfig extends TransitOperator {
  colorMode?: 'gtfs' | 'disabled'
  modeColors?: Record<string, ModeColorConfig>
  routeIcons?: boolean
}

export interface AdvancedSettingsPanelConfig {
  saveAndReturnButton?: boolean
}

/** Route Viewer config */
export interface RouteViewerConfig {
  /** Prevent user from navigating to nearby view through route or trip viewer */
  disableNearbyButton?: boolean
  /** Whether to hide the route linear shape inside a flex zone of that route. */
  hideRouteShapesWithinFlexZones?: boolean
  /** Remove vehicles from the map if they haven't sent an update in a number of seconds */
  maxRealtimeVehicleAge?: number
  /** Use OTP date limiting to only show current service week in list */
  onlyShowCurrentServiceWeek?: boolean
  /** Setting to sort routes by the number of vehicles on each pattern */
  sortRoutePatternsByVehicleCount?: boolean
  /** Whether to use the route color as the background color in the pattern viewer */
  useRouteColorAsBackground?: boolean
  /** Configure the caret on the realtime vehicle bubble (settings from OTP-UI props) */
  vehicleIconCaret?: {
    height?: number
    offset?: number
    position?: 'inner' | 'outer'
    width?: number
  }
  /** Disable vehicle highlight if necessary (e.g. custom or inverted icons) */
  vehicleIconHighlight?: boolean
  /** Customize vehicle icon padding (the default iconPadding is 2px in otp-ui) */
  vehicleIconPadding?: number
  /** Interval for refreshing vehicle positions */
  vehiclePositionRefreshSeconds?: number
}

/** Stop Schedule Viewer Config */
export interface StopScheduleViewerConfig {
  /** Whether to display block IDs with each departure in the schedule view. */
  showBlockIds?: boolean
}

export interface DateTimeConfig {
  dateFormat: string
  timeFormat: string
}

export type ExtraView = {
  content: JSX.Element
  icon?: JSX.Element
  name: string
  path: string
  showInHeaderBar?: boolean
}

export interface ModuleConfig {
  id: string
  options?: any
}

/** The main application configuration object */
export interface AppConfig {
  accessibilityScore?: AccessibilityScoreConfig
  advancedSettingsPanel?: AdvancedSettingsPanelConfig
  api: ApiConfig
  // Optional on declaration, populated with defaults in reducer if not configured.
  autoPlan?: boolean | AutoPlanConfig
  /**
   * Where the Calm / Wander bike engine answers (backlog 76.2). Unset: the
   * app's own `/api/bike/access` (util/api-base apiUrl), proxied by nginx.
   */
  bikeExploreApiUrl?: string
  /** Whether the header brand should be clickable, and if so, reset the UI. */
  brandClickable?: boolean
  branding?: string
  bugsnag?: BugsnagConfig
  /** The carriage placement advice's server fallback (see CarriageAdviceConfig). */
  carriageAdvice?: CarriageAdviceConfig
  co2?: CO2Config
  companies?: Company[]
  dateTime?: DateTimeConfig
  disableSingleItineraryDays?: boolean
  elevationProfile?: boolean
  extraMenuItems?: AppMenuItemConfig[]
  geocoder: GeocoderConfig
  homeTimezone: string
  /** Enable touch-friendly behavior on e.g. touch-screen kiosks that run a desktop OS. */
  isTouchScreenOnDesktop?: boolean
  itinerary?: ItineraryConfig
  language?: LanguageConfig
  localization?: LocalizationConfig
  map: MapConfig
  mapillary?: MapillaryConfig
  modes: ModesConfig
  modules?: ModuleConfig[]
  nearbyView?: NearbyViewConfig
  /** Interval in seconds past which a trip is no longer considered "on-time". */
  onTimeThresholdSeconds?: number
  persistence?: PersistenceConfig
  // Optional on declaration, populated with defaults in reducer if not configured.
  phoneFormatOptions: PhoneFormatConfig
  popups?: PopupConfig
  reportIssue?: ReportIssueConfig
  /** Device ids allowed to see the ride-console menu item. Unset shows it to
   * every diagnostics-on device; set, it shows only on the listed devices.
   * The server's tailnet gate still decides who can actually open the page —
   * this only keeps the dead link out of everyone else's menu. */
  rideConsoleDeviceIds?: string[]
  /** The rider's mid-ride console, linked from the app menu with this
   * device's id appended. Unset to hide the menu item. */
  rideConsoleUrl?: string
  routeModeOverrides?: Record<string, string>
  routeViewer?: RouteViewerConfig
  /** Approx delay in seconds to reset the UI to an initial URL if there is no user activity */
  sessionTimeoutSeconds?: number
  stopViewer?: StopScheduleViewerConfig
  /** Externally hosted terms of service URL */
  termsOfServiceLink?: string
  /** App title shown in the browser title bar. */
  title?: string
  transitOperators?: TransitOperatorConfig[]
  translateExternalLinks?: boolean
  units?: UnitSystem

  // Add other config items as needed.
}
