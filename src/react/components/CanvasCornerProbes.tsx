import type { CSSProperties, RefObject } from 'react'

import { drawableAttributes } from '../../utils.js'

const positions = [[0, 0], [100, 0], [100, 100], [0, 100]] as const
// Keep page styles from changing the geometry of the corner markers.
const probeStyle: CSSProperties = {
  all: 'initial',
  display: 'block',
  visibility: 'hidden',
  pointerEvents: 'none',
}
const planeStyle: CSSProperties = {
  ...probeStyle,
  position: 'relative',
  width: '100%',
  height: '100%',
}
const cornerStyle: CSSProperties = {
  ...probeStyle,
  position: 'absolute',
  width: 0,
  height: 0,
}

/**
 * Renders four invisible corner markers in a separate HTML-in-Canvas drawable.
 * The shader runtime uses their viewport positions to map the cursor to texture pixels under CSS transforms.
 */
export function CanvasCornerProbes({
  probeRef,
}: {
  probeRef: RefObject<HTMLDivElement | null>
}) {
  return (
    <div ref={probeRef} aria-hidden="true" style={planeStyle} {...drawableAttributes}>
      {positions.map(([left, top]) => (
        <span
          key={`${left},${top}`}
          style={{ ...cornerStyle, left: `${left}%`, top: `${top}%` }}
        />
      ))}
    </div>
  )
}
