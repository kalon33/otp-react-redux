import { useIntl } from 'react-intl'
import core from '@opentripplanner/core-utils'
import React, { useState } from 'react'

import { ChooseBusLink } from './styled'
import MapillaryFrame from '../map/mapillary-frame'
import type { MapillaryConfig } from '../../util/config-types'

const { streetImagery } = core

interface OwnProps {
  /**
   * The point the imagery should show — the boarding stop the access leg
   * walks to, so the rider recognizes the stop before arriving.
   */
  coords: { lat: number; lon: number } | null
  /** From config.mapillary — absent, the button renders nothing. */
  mapillaryConfig?: MapillaryConfig | null
}

type Props = OwnProps

/**
 * "See the stop" on a Go Mode access card: opens the street imagery of the
 * leg's destination through the configured provider (mapillary.key /
 * mapillary.provider), the same data the itinerary detail's Mapillary
 * button uses. MAPILLARY shows the nearest image inline over the card
 * (MapillaryFrame); GOOGLE opens a Street View window.
 */
function StreetImageryButton({ coords, mapillaryConfig }: Props) {
  const intl = useIntl()
  const [imageId, setImageId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (!mapillaryConfig || !coords) return null
  const open = async () => {
    if (busy) return
    const provider = mapillaryConfig.provider || 'MAPILLARY'
    if (provider === 'GOOGLE') {
      window.open(
        streetImagery.generateUrlForProvider.GOOGLE(
          `${coords.lat},${coords.lon}`
        ),
        '_blank'
      )
      return
    }
    if (!mapillaryConfig.key) return
    setBusy(true)
    try {
      const id = await streetImagery.getImageIdForProvider.MAPILLARY(
        coords,
        mapillaryConfig.key
      )
      if (id) setImageId(id)
    } catch {
      // The imagery portal throttles or fails: nothing opens, silently.
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <ChooseBusLink
        data-testid="street-imagery-link"
        onClick={open}
        type="button"
      >
        {intl.formatMessage({
          defaultMessage: 'See the stop in street imagery',
          id: 'components.GoMode.streetImageryLink'
        })}
      </ChooseBusLink>
      {imageId && (
        <MapillaryFrame
          id={imageId}
          mapillaryConfig={mapillaryConfig}
          onClose={() => setImageId(null)}
        />
      )}
    </>
  )
}

export default StreetImageryButton
