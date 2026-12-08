import type { HtmlInCanvas, MousePosition } from './types.js'
import { mapViewportToNormalizedCanvasCoords, type CanvasCorners } from './cornerProbes.js'
import { getContentBoxSize } from './renderSize.js'

type ViewportMouseInput = {
  x: number
  y: number
  pressedPointerId: number | null
}

type CanvasWithOptionalGeometry = HTMLCanvasElement & Pick<HtmlInCanvas, 'updateElementGeometry'>

export type CanvasMouseProbes = {
  readonly ref: { readonly current: HTMLElement | null }
  cachedCorners: { element: HTMLElement; corners: CanvasCorners } | null
}

class MouseManager {
  private viewportMouseInput: ViewportMouseInput | null = null
  private readonly inputSubscribers = new Set<() => void>()

  subscribeToInput(onChange: () => void): () => void {
    const { inputSubscribers, onPointerInput, onPointerCancel, clearMousePress } = this
    if (inputSubscribers.size === 0) {
      const options = { passive: true, capture: true }
      window.addEventListener('pointermove', onPointerInput, options)
      window.addEventListener('pointerdown', onPointerInput, options)
      window.addEventListener('pointerup', onPointerInput, options)
      window.addEventListener('pointercancel', onPointerCancel, options)
      window.addEventListener('blur', clearMousePress)
    }
    inputSubscribers.add(onChange)
    const unsubscribe = () => {
      if (!inputSubscribers.delete(onChange) || inputSubscribers.size > 0) {
        return
      }
      this.viewportMouseInput = null
      window.removeEventListener('pointermove', onPointerInput, true)
      window.removeEventListener('pointerdown', onPointerInput, true)
      window.removeEventListener('pointerup', onPointerInput, true)
      window.removeEventListener('pointercancel', onPointerCancel, true)
      window.removeEventListener('blur', clearMousePress)
    }
    return unsubscribe
  }

  private readonly onPointerInput = (event: PointerEvent) => {
    const pressedPointerId = this.viewportMouseInput?.pressedPointerId ?? null
    if (pressedPointerId !== null && event.pointerId !== pressedPointerId) {
      return
    }
    this.setViewportMouseInput({
      x: event.clientX,
      y: event.clientY,
      pressedPointerId: (event.buttons & 1) !== 0 ? event.pointerId : null,
    })
  }

  private readonly onPointerCancel = (event: PointerEvent) => {
    if (event.pointerId === this.viewportMouseInput?.pressedPointerId) {
      this.clearMousePress()
    }
  }

  private readonly clearMousePress = () => {
    const input = this.viewportMouseInput
    if (input && input.pressedPointerId !== null) {
      this.setViewportMouseInput({ ...input, pressedPointerId: null })
    }
  }

  private setViewportMouseInput(input: ViewportMouseInput) {
    this.viewportMouseInput = input
    for (const onChange of this.inputSubscribers) {
      try {
        onChange()
      } catch (error) {
        console.warn('Failed to update shader mouse state', error)
      }
    }
  }

  updateCanvasMousePositionIfChanged(
    canvas: CanvasWithOptionalGeometry,
    position: MousePosition,
    probes?: CanvasMouseProbes,
  ): boolean {
    const next = this.getCanvasMousePosition(canvas, probes) ?? { x: 0, y: 0, down: false }
    if (position.x === next.x && position.y === next.y && position.down === next.down) {
      return false
    }
    Object.assign(position, next)
    return true
  }

  private getCanvasMousePosition(
    canvas: CanvasWithOptionalGeometry,
    probes?: CanvasMouseProbes,
  ): MousePosition | null {
    const corners = probes ? this.getCanvasCornerMarkers(canvas, probes) : null
    const input = this.viewportMouseInput
    if (!input || (probes && !corners)) {
      return null
    }

    const point = corners
      ? this.mapViewportToCanvasPixelsFromCorners(canvas, corners, input.x, input.y)
      : this.mapViewportToCanvasPixelsUsingPointerEvent(canvas, input.x, input.y)
    if (!point) {
      return null
    }

    const { x, y } = point
    const isInsideCanvas = x >= 0 && y >= 0 && x <= canvas.width && y <= canvas.height
    return { x, y, down: input.pressedPointerId !== null && isInsideCanvas }
  }

  private getCanvasCornerMarkers(
    canvas: CanvasWithOptionalGeometry,
    probes: CanvasMouseProbes,
  ): CanvasCorners | null {
    const element = probes.ref.current
    if (!element?.isConnected) {
      probes.cachedCorners = null
      return null
    }
    if (probes.cachedCorners?.element === element) {
      return probes.cachedCorners.corners
    }

    const [topLeft, topRight, bottomRight, bottomLeft] = element.children
    if (!topLeft || !topRight || !bottomRight || !bottomLeft) {
      probes.cachedCorners = null
      return null
    }

    // Tell Chrome the probe container starts at (0, 0) on the canvas.
    // The container must be attached to the document before this call.
    canvas.updateElementGeometry?.(element, { canvasTransform: new DOMMatrix() })
    const corners: CanvasCorners = [topLeft, topRight, bottomRight, bottomLeft]
    probes.cachedCorners = { element, corners }
    return corners
  }

  private mapViewportToCanvasPixelsFromCorners(
    canvas: HTMLCanvasElement,
    corners: CanvasCorners,
    clientX: number,
    clientY: number,
  ) {
    const point = mapViewportToNormalizedCanvasCoords(corners, clientX, clientY)
    if (!point) {
      return null
    }

    const style = getComputedStyle(canvas)
    const { width, height } = getContentBoxSize(style)
    if (!(width > 0 && height > 0)) {
      return null
    }

    // The top-left marker is at the outer edge of the canvas border.
    // Subtract the border and padding so (0, 0) is at the content edge.
    const left = parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft)
    const top = parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop)
    const x = (point.x - left / width) * canvas.width
    const y = (point.y - top / height) * canvas.height
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
  }

  // Legacy mouse mapping for ShaderFill and childless ShaderEffect on browsers with
  // WebGPU but no HTML-in-Canvas. Remove when updateElementGeometry() is available
  // in every browser we support.
  private mapViewportToCanvasPixelsUsingPointerEvent(
    canvas: HTMLCanvasElement,
    clientX: number,
    clientY: number,
  ) {
    const rect = canvas.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) {
      return null
    }
    const canvasStyle = getComputedStyle(canvas)
    const { width, height } = getContentBoxSize(canvasStyle)
    if (width <= 0 || height <= 0) {
      return null
    }

    const currentCSSZoom = canvas.currentCSSZoom
    let cssZoom = currentCSSZoom ?? 1
    let needsProjectionCheck = false
    for (let node: HTMLElement | null = canvas; node; node = node.parentElement) {
      const style = node === canvas ? canvasStyle : getComputedStyle(node)
      if (currentCSSZoom === undefined) {
        cssZoom *= parseFloat(style.zoom) || 1
      }

      // Chromium can return finite offsets even when a transform has no inverse.
      if (style.scale.split(' ').some((scale) => parseFloat(scale) === 0)) {
        return null
      }
      if (style.transform !== 'none') {
        const matrix = new DOMMatrixReadOnly(style.transform)
        // If inversion fails, every component of the result is NaN.
        const isInvertible = Number.isFinite(matrix.inverse().m11)
        if (!isInvertible) {
          return null
        }
        needsProjectionCheck ||= !matrix.is2D
      }
      needsProjectionCheck ||= style.perspective !== 'none' || style.rotate.includes(' ')
    }

    const coordinateEvent = '__figma_shader_coordinates__'
    const readOffset = (x: number, y: number) => {
      const point = { x: NaN, y: NaN }
      // Before dispatch the offsets are page coordinates. In the listener, offsetX
      // and offsetY are relative to the canvas's padding edge.
      canvas.addEventListener(
        coordinateEvent,
        (event) => {
          const { offsetX, offsetY } = event as PointerEvent
          point.x = offsetX
          point.y = offsetY
        },
        { once: true },
      )
      canvas.dispatchEvent(
        new PointerEvent(coordinateEvent, {
          clientX: x,
          clientY: y,
          view: canvas.ownerDocument.defaultView,
        }),
      )
      return point
    }

    const point = readOffset(clientX, clientY)
    if (needsProjectionCheck) {
      // An invertible 3D transform can still project the canvas onto a line.
      const right = readOffset(clientX + 1, clientY)
      const below = readOffset(clientX, clientY + 1)
      const area = (right.x - point.x) * (below.y - point.y) - (right.y - point.y) * (below.x - point.x)
      if (!Number.isFinite(area) || area === 0) {
        return null
      }
    }

    // Undo CSS zoom before subtracting padding and scaling to texture pixels.
    const contentX = point.x / cssZoom - parseFloat(canvasStyle.paddingLeft)
    const contentY = point.y / cssZoom - parseFloat(canvasStyle.paddingTop)
    const x = (contentX * canvas.width) / width
    const y = (contentY * canvas.height) / height
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
  }
}

export const mouseManager = new MouseManager()
