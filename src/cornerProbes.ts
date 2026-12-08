import type { HtmlInCanvasElement } from './types.js'

export type CanvasCorners = readonly [
  topLeft: Element,
  topRight: Element,
  bottomRight: Element,
  bottomLeft: Element,
]

export function supportsCanvasCornerProbes(canvas: HtmlInCanvasElement): boolean {
  return typeof canvas.updateElementGeometry === 'function' || 'layoutSubtree' in canvas
}

/**
 * Map a viewport point relative to the canvas corner markers before CSS transforms.
 * The measured corners include ancestor transforms and perspective that the
 * canvas's local transform misses.
 */
export function mapViewportToNormalizedCanvasCoords(
  corners: CanvasCorners,
  clientX: number,
  clientY: number,
): { x: number; y: number } | null {
  const [topLeftMarker, topRightMarker, bottomRightMarker, bottomLeftMarker] = corners
  const topLeft = topLeftMarker.getBoundingClientRect()
  const topRight = topRightMarker.getBoundingClientRect()
  const bottomLeft = bottomLeftMarker.getBoundingClientRect()
  const bottomRight = bottomRightMarker.getBoundingClientRect()

  // Use the top-left corner as the origin.
  const topRightX = topRight.x - topLeft.x
  const topRightY = topRight.y - topLeft.y
  const bottomLeftX = bottomLeft.x - topLeft.x
  const bottomLeftY = bottomLeft.y - topLeft.y
  const bottomRightX = bottomRight.x - topLeft.x
  const bottomRightY = bottomRight.y - topLeft.y

  // Both edge vectors start at the bottom-right corner.
  const rightEdgeX = topRightX - bottomRightX
  const rightEdgeY = topRightY - bottomRightY
  const bottomEdgeX = bottomLeftX - bottomRightX
  const bottomEdgeY = bottomLeftY - bottomRightY

  const bottomRightCornerArea = rightEdgeX * bottomEdgeY - rightEdgeY * bottomEdgeX
  const extent = Math.max(
    1,
    Math.abs(topRightX), Math.abs(topRightY),
    Math.abs(bottomLeftX), Math.abs(bottomLeftY),
    Math.abs(bottomRightX), Math.abs(bottomRightY),
  )
  const coordinateScale = Math.max(extent, Math.abs(topLeft.x), Math.abs(topLeft.y))
  // When the canvas is edge-on, all four corner markers should line up.
  // The browser can round their viewport positions slightly, making the
  // corners appear to enclose a tiny area. Treat that area as zero anyway.
  const areaTolerance = extent * coordinateScale * 2 ** -22
  if (!Number.isFinite(bottomRightCornerArea) || Math.abs(bottomRightCornerArea) <= areaTolerance) {
    return null
  }

  // The fourth corner supplies the perspective terms. Both are zero for an affine transform.
  const perspectiveX = bottomRightX - topRightX - bottomLeftX
  const perspectiveY = bottomRightY - topRightY - bottomLeftY
  const uPerspective =
    (perspectiveX * bottomEdgeY - perspectiveY * bottomEdgeX) / bottomRightCornerArea
  const vPerspective =
    (rightEdgeX * perspectiveY - rightEdgeY * perspectiveX) / bottomRightCornerArea

  const x = clientX - topLeft.x
  const y = clientY - topLeft.y
  const uX = topRightX + uPerspective * (topRightX - x)
  const uY = topRightY + uPerspective * (topRightY - y)
  const vX = bottomLeftX + vPerspective * (bottomLeftX - x)
  const vY = bottomLeftY + vPerspective * (bottomLeftY - y)
  const area = uX * vY - uY * vX
  if (!Number.isFinite(area) || Math.abs(area) <= areaTolerance) {
    return null
  }

  const u = (x * vY - y * vX) / area
  const v = (uX * y - uY * x) / area
  return Number.isFinite(u) && Number.isFinite(v) ? { x: u, y: v } : null
}
