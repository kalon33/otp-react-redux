/**
 * The IDFM/RATP disruption alerts attach the operator's perturbation text
 * ("RER B : Antony <-> Orsay-Ville trafic interrompu. Le trafic est interrompu
 * entre Antony et Orsay-Ville dans les 2 sens jusqu'à nouvel avis…") to the
 * affected route's legs, but the GTFS-RT feeds may not carry the matching
 * trip cancellations — the rider then gets offered a train that will never
 * come. These helpers read the interval out of the alert text and tell
 * whether a leg crosses it (boards before/at one end and alights at/after
 * the other), so the UI can flag the itinerary as blocked.
 */

import { normalizeStationName } from './idfm-positionnement'

export interface InterruptedInterval {
  /** The interval's lower/first endpoint, as written in the alert. */
  from: string
  /** The interval's upper/second endpoint, as written in the alert. */
  to: string
}

/**
 * The endpoints of the interrupted stretch of an IDFM/RATP perturbation
 * message, when it names one ("<A> <-> <B> trafic interrompu…", "trafic
 * interrompu entre <A> et <B>…"). Null when the text carries no interval —
 * a line-wide perturbation, say.
 */
export function parseInterruptedInterval(
  text?: string | null
): InterruptedInterval | null {
  const body = String(text || '')
  const arrow =
    /(\S[^<>]*?)\s*(?:<->|↔|–|—|->)\s*(\S.*?)\s+trafic\s+interrompu/i.exec(body)
  if (arrow)
    return { from: cleanEndpoint(arrow[1]), to: cleanEndpoint(arrow[2]) }
  const entre =
    /trafic\s+est\s+interrompu\s+entre\s+([^.]+?)\s+et\s+([^.]+?)(?:\s+dans|\s+jusqu|\s*[,.;]|$)/i.exec(
      body
    )
  if (entre)
    return { from: cleanEndpoint(entre[1]), to: cleanEndpoint(entre[2]) }
  return null
}

/** Strips a leading route label ("RER B : ") and stray separators. */
function cleanEndpoint(raw: string): string {
  return String(raw || '')
    .replace(/^.*?:\s*/, '')
    .replace(/\s*[.,;]\s*$/, '')
    .trim()
}

interface Alertish {
  alertDescriptionText?: string
  alertHeaderText?: string
}

interface Legish {
  alerts?: Alertish[]
  from?: { name?: string; stop?: { alerts?: Alertish[] } | null } | null
  intermediateStops?: Array<{ name?: string } | null>
  to?: { name?: string; stop?: { alerts?: Alertish[] } | null } | null
}

/**
 * The interrupted interval documented on a leg's own alerts, or on its
 * endpoints' stop alerts, when one names a stretch.
 */
export function legInterruptedInterval(leg?: unknown): {
  alertText: string
  interval: InterruptedInterval
} | null {
  const legish = (leg || null) as Legish | null
  const candidates = [
    ...(legish?.alerts || []),
    ...(legish?.from?.stop?.alerts || []),
    ...(legish?.to?.stop?.alerts || [])
  ]
  for (const alert of candidates) {
    const text = alert?.alertDescriptionText || alert?.alertHeaderText
    const interval = parseInterruptedInterval(text)
    if (interval && interval.from && interval.to) {
      return { alertText: String(text || ''), interval }
    }
  }
  return null
}

/**
 * Whether a leg crosses an interrupted interval: both interval endpoints
 * appear in the leg's stop sequence (from, intermediate stops, to). A leg
 * that only touches one endpoint — riding up TO Antony, or boarding at
 * Orsay-Ville beyond the disrupted stretch — does not cross it and is left
 * alone; the operator still serves the line before and beyond the interval.
 */
export function legCrossesInterruptedInterval(
  leg?: unknown,
  interval?: InterruptedInterval | null
): { alertText: string; from: string; to: string } | null {
  if (!leg || !interval) return null
  const legish = leg as Legish
  const fromKey = normalizeStationName(interval.from)
  const toKey = normalizeStationName(interval.to)
  if (!fromKey || !toKey) return null
  const names = [
    legish.from?.name,
    ...(legish.intermediateStops || []).map((stop) => stop?.name),
    legish.to?.name
  ]
  const keys = names.map((name) => normalizeStationName(String(name || '')))
  return keys.includes(fromKey) && keys.includes(toKey)
    ? { alertText: '', from: interval.from, to: interval.to }
    : null
}

/**
 * The blocking disruption of a leg, when its alerts document an interrupted
 * interval that this very leg crosses (endpoints both in its stop sequence).
 * The returned alert text is the alert's own when available.
 */
export function legBlockingDisruption(
  leg?: unknown
): { alertText: string; from: string; to: string } | null {
  const found = legInterruptedInterval(leg)
  if (!found) return null
  const crossed = legCrossesInterruptedInterval(leg, found.interval)
  return crossed ? { ...crossed, alertText: found.alertText } : null
}
