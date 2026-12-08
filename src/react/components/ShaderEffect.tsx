import { useCallback, useRef, useState, type JSX, type ReactNode } from 'react'

import type { Shader, HtmlInCanvasElement } from '../../types.js'
import { drawableAttributes, getFigmaShadersAttribute, htmlInCanvasAttributes } from '../../utils.js'
import { useProcessMaskUrl } from '../mask.js'
import { useShaderRuntime } from '../useShaderRuntime.js'
import { CanvasCornerProbes } from './CanvasCornerProbes.js'

export type ShaderEffectProps = {
  children?: ReactNode
  width?: number
  height?: number
  shaders: Shader[]
  className?: string
  // A CSS `mask` value (e.g. `url("…")`) clipping the canvas to the node's vector shape. The fill is
  // emitted as a sibling of the node's shape, so the mask resolves to the same vector asset.
  mask?: string
}

export function ShaderEffect({
  children,
  shaders,
  width,
  height,
  className,
  mask,
}: ShaderEffectProps): JSX.Element {
  const [canvas, setCanvas] = useState<HtmlInCanvasElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const hasChildren = children != null
  const { error, mouseProbesRef } = useShaderRuntime({ canvas, shaders, hasChildren, contentRef })
  const processedMask = useProcessMaskUrl(mask)
  const figmaShaders = getFigmaShadersAttribute('effect', shaders)

  // Stable ref callback — an inline arrow would re-bind every render, which can cause
  // React to call the callback with null then with the canvas on each commit, tearing
  // down and re-acquiring the WebGPU device.
  const canvasRef = useCallback((ref: HTMLCanvasElement | null) => {
    setCanvas(ref as unknown as HtmlInCanvasElement | null)
  }, [])

  return error !== null ? (
    <>{children}</>
  ) : (
    <canvas
      data-figma-shaders={figmaShaders}
      className={className}
      style={{
        display: 'block',
        // Keep intrinsic CSS sizing independent of the Retina backing store.
        contain: 'size',
        containIntrinsicSize: '300px 150px',
        width,
        height,
        ...(processedMask && { mask: processedMask }),
        pointerEvents: hasChildren ? undefined : 'none',
      }}
      ref={canvasRef}
      {...(hasChildren || mouseProbesRef ? htmlInCanvasAttributes : {})}
    >
      {hasChildren ? (
        <div
          ref={contentRef}
          style={{ position: 'relative', width: '100%', height: '100%' }}
          {...drawableAttributes}
        >
          {children}
        </div>
      ) : null}
      {mouseProbesRef && <CanvasCornerProbes probeRef={mouseProbesRef} />}
    </canvas>
  )
}
