import { createContext } from 'react'
import { Itinerary } from '@opentripplanner/types'

/**
 * The legs of the itinerary currently being rendered, for the deep children
 * (per-leg components) that receive only their own leg and need to know what
 * comes next: the boarding platform of the rider's next transit leg (the
 * connection to reach) and the itinerary's final destination (the remaining
 * walk that picks the exit). Provided by the itinerary body, null outside.
 */
const ItineraryLegsContext = createContext<Itinerary['legs'] | null>(null)

export default ItineraryLegsContext
