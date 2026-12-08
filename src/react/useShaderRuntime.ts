import { useEffect, useRef, useState, type RefObject } from 'react'

import type { HtmlInCanvasElement, Shader } from '../types.js'
import { useWebGPUDevice } from './webgpu.js'
import { DEFAULT_MANIFEST, mountShaderRuntime, type ShaderRuntimeHandle } from '../shaderRuntime.js'
import { supportsCanvasCornerProbes } from '../cornerProbes.js'

export { DEFAULT_MANIFEST }

/**
 * Drives the WebGPU render loop for a stack of shader effects against a single canvas. Shared
 * by ShaderEffect (optionally with a rasterized DOM subtree) and ShaderFill (procedural only).
 * - canvas / contentRef: the render target and, when hasChildren, the subtree to rasterize
 * - shaders / hasChildren: the effect chain and whether an input texture is sourced from the DOM
 */
export function useShaderRuntime({
  canvas,
  shaders,
  hasChildren,
  contentRef,
}: {
  canvas: HtmlInCanvasElement | null
  shaders: Shader[]
  hasChildren: boolean
  contentRef?: RefObject<HTMLDivElement | null>
}): { error: Error | null; mouseProbesRef: RefObject<HTMLDivElement | null> | null } {
  const handleRef = useRef<ShaderRuntimeHandle | null>(null)
  const contentRefHolder = useRef(contentRef)
  const mouseProbesRef = useRef<HTMLDivElement>(null)
  const usesMouse = shaders.some((effect) => (effect.manifest ?? DEFAULT_MANIFEST).usesMouse)
  const supportsCornerProbes = canvas !== null && supportsCanvasCornerProbes(canvas)

  // The shared WebGPU device is initialized once and reused across every effect.
  const { device, error: deviceError } = useWebGPUDevice()
  // GPU validation/allocation failures latch the fallback; DOM copy exceptions can retry.
  const [error, setError] = useState<Error | null>(null)
  const [deviceReady, setDeviceReady] = useState(false)

  useEffect(() => {
    contentRefHolder.current = contentRef
  })

  useEffect(() => {
    if (!canvas || !device) {
      return
    }
    const handle = mountShaderRuntime({
      canvas,
      device,
      hasChildren,
      getContent: () => contentRefHolder.current?.current ?? null,
      mouseProbes: supportsCornerProbes ? { ref: mouseProbesRef, cachedCorners: null } : undefined,
      setError,
    })
    handleRef.current = handle
    setDeviceReady(handle.ready)
    return () => {
      handleRef.current = null
      handle.cancel()
      setDeviceReady(false)
    }
  }, [canvas, device, hasChildren, supportsCornerProbes])

  useEffect(() => {
    if (!deviceReady) {
      return
    }
    return handleRef.current?.setShaders(shaders)
  }, [shaders, deviceReady, canvas, hasChildren, supportsCornerProbes])

  useEffect(() => {
    if (!canvas || !deviceReady) {
      return
    }
    handleRef.current?.observe()
  }, [canvas, deviceReady, hasChildren, supportsCornerProbes])

  return {
    error: deviceError ?? error,
    mouseProbesRef: usesMouse && supportsCornerProbes ? mouseProbesRef : null,
  }
}
