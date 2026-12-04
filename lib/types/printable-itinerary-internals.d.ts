/**
 * The @opentripplanner/printable-itinerary package ships no type declarations
 * (its default import already carried an @ts-expect-error). Its internal leg
 * components and styled containers are composed directly by
 * lib/components/narrative/printable-itinerary-with-advices.tsx (per-leg
 * carriage advice in the printed view), so they are declared here as loose
 * components: their prop shapes mirror the lib's own index.js composition.
 */
declare module '@opentripplanner/printable-itinerary/lib/access-leg' {
  const AccessLeg: (props: Record<string, unknown>) => JSX.Element | null
  export default AccessLeg
}

declare module '@opentripplanner/printable-itinerary/lib/tnc-leg' {
  const TncLeg: (props: Record<string, unknown>) => JSX.Element | null
  export default TncLeg
}

declare module '@opentripplanner/printable-itinerary/lib/transit-leg' {
  const TransitLeg: (props: Record<string, unknown>) => JSX.Element | null
  export default TransitLeg
}

declare module '@opentripplanner/printable-itinerary/lib/styled' {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  export const AccessLegDescription: any
  export const AccessLegStep: any
  export const CollapsedTop: any
  export const Leg: any
  export const LegAnnotation: any
  export const LegBody: any
  export const LegDetail: any
  export const LegDetails: any
  export const LegHeader: any
  export const ModeIcon: any
  export const PrintableItinerary: any
  export const RouteLongName: any
  export const TripAccessibilityScoreWrapper: any
  /* eslint-enable @typescript-eslint/no-explicit-any */
}
