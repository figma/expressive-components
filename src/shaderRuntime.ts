import type {
  CustomEffectState,
  Shader,
  GpuState,
  HtmlInCanvasElement,
  HtmlInCanvasQueue,
  Manifest,
  MousePosition,
  PaintEvent,
  ShaderData,
} from './types.js'
import { beginGpuErrorScope } from './gpuErrors.js'
import { getContentBoxSize, getRenderSize } from './renderSize.js'
import { mouseManager, type CanvasMouseProbes } from './mouseManager.js'

class RuntimeState {
  generation = 0
  renderScale: number
  gpu: GpuState
  input: GPUTexture | null
  output: GPUTexture | null = null
  shaderData: ShaderData[] = []
  // An array of 2 textures that we alternate between for rendering multiple shaders
  // in sequence.
  intermediateTextures: GPUTexture[] = []

  _time = 0
  _deltaTime = 0
  _frame = 0
  readonly mousePosition: MousePosition = { x: 0, y: 0, down: false }

  // Driven by each shader's manifest (see DEFAULT_MANIFEST); set when effects are applied.
  isAnimated = false
  usesMouse = false

  constructor(gpu: GpuState, input: GPUTexture | null, renderScale: number) {
    this.gpu = gpu
    this.input = input
    this.renderScale = renderScale
  }

  getShaderState(index: number): CustomEffectState {
    return {
      gpu: this.gpu,
      input: index === 0 ? this.input : this.intermediateTextures[index % 2]!,
      output:
        index === this.shaderData.length - 1
          ? this.output
          : this.intermediateTextures[(index + 1) % 2]!,
      time: this._time,
      deltaTime: this._deltaTime,
      frame: this._frame,
      mousePosition: this.mousePosition,
      renderScale: this.renderScale,
      params: this.shaderData[index]!.shader.params,
      state: this.shaderData[index]!.state,
    }
  }

  createIntermediateTexture(input: GPUTexture): GPUTexture {
    return this.gpu.device.createTexture({
      size: [input.width, input.height, 1],
      format: this.gpu.format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
    })
  }

  // This is a no-op if input is null or if the input texture dimensions already matches the
  // existing intermediate texture dimensions.
  updateIntermediateTextures() {
    if (!this.input) {
      return
    }

    const { width, height } = this.input
    const currentIntermediateTextures = this.intermediateTextures

    // Do not recreate intermediate textures if canvas size hasn't changed.
    if (
      currentIntermediateTextures[0]?.width === width &&
      currentIntermediateTextures[0]?.height === height
    ) {
      return
    }

    this.intermediateTextures.forEach((texture) => {
      texture.destroy()
    })
    this.intermediateTextures = [
      this.createIntermediateTexture(this.input),
      this.createIntermediateTexture(this.input),
    ]
  }
}

export const DEFAULT_MANIFEST: Manifest = {
  version: 2,
  isAnimated: false,
  usesMouse: false,
  name: '',
}

// Wrapper for the current draw API and both versions of the earlier copy API.
// See https://github.com/WICG/html-in-canvas/issues/174.
function copyElementImageToInputTexture(content: Element, runtime: RuntimeState) {
  if (!runtime.input) {
    throw new Error('Cannot copy to null input texture')
  }
  const queue: HtmlInCanvasQueue = runtime.gpu.device.queue

  if (queue.drawElementImageToTexture) {
    try {
      queue.drawElementImageToTexture(
        { source: content },
        {
          texture: runtime.input,
          size: {
            width: runtime.input.width,
            height: runtime.input.height,
          },
        },
      )
      return
    } catch (error) {
      // Older HTML-in-Canvas implementations use copyElementImageToTexture.
      if (!queue.copyElementImageToTexture) {
        throw error
      }
    }
  }

  if (!queue.copyElementImageToTexture) {
    throw new Error('HTML-in-Canvas is not supported.')
  }
  try {
    queue.copyElementImageToTexture(
      { source: content },
      {
        destination: { texture: runtime.input },
        width: runtime.input.width,
        height: runtime.input.height,
      },
    )
  } catch {
    const legacyQueue = queue as unknown as {
      copyElementImageToTexture: (
        content: Element,
        width: number,
        height: number,
        destination: { texture: GPUTexture },
      ) => void
    }
    legacyQueue.copyElementImageToTexture(content, runtime.input.width, runtime.input.height, {
      texture: runtime.input,
    })
  }
}

/** Configure one canvas. The host sets its shaders and starts observation when ready. */
export function mountShaderRuntime({
  canvas,
  device,
  hasChildren,
  getContent,
  mouseProbes,
  setError,
}: {
  device: GPUDevice
  getContent?: () => Element | null
  mouseProbes?: CanvasMouseProbes
  setError?: (error: Error) => void
} & (
  | { canvas: HTMLCanvasElement; hasChildren: false }
  | { canvas: HtmlInCanvasElement; hasChildren: boolean }
)) {
  let cancelled = false
  let shaders: Shader[] = []
  let setupComplete = false
  let raf: number | null = null
  let lastTs: number | null = null
  let isDirtied = true
  const observerCleanups: (() => void)[] = []
  let mouseSubscriptionCleanup: (() => void) | undefined
  const runtime = configure()

  const startClock = () => {
    if (raf != null || cancelled) {
      return
    }
    lastTs = null
    const tick = (ts: number) => {
      if (cancelled || !runtime) {
        raf = null
        return
      }
      raf = requestAnimationFrame(tick)
      runtime._deltaTime = lastTs == null ? 0 : ts - lastTs
      lastTs = ts
      runtime._time += runtime._deltaTime
      runtime._frame += 1
      schedulePaint()
    }
    raf = requestAnimationFrame(tick)
  }

  const stopClock = () => {
    if (raf != null) {
      cancelAnimationFrame(raf)
      raf = null
    }
    lastTs = null
  }

  const schedulePaint = () => {
    if (hasChildren) {
      canvas?.requestPaint()
    } else {
      renderCore()
    }
  }

  const renderCore = () => {
    // Skip until the current effect's setup() has completed. Otherwise an early paint
    // (e.g. from a params-sync requestPaint() before setup has run, or immediately
    // after an effect swap) would call render() against an uninitialized
    // pipeline state.
    if (cancelled || !setupComplete) {
      return
    }
    if (!runtime || !runtime.input) {
      return
    }
    const content = getContent?.() ?? null
    if (hasChildren && !content) {
      return
    }
    const generation = runtime.generation
    const finish = beginGpuErrorScope(runtime.gpu.device, (error) => {
      if (cancelled || runtime.generation !== generation) {
        return
      }
      setupComplete = false
      stopClock()
      setError?.(error)
    })
    try {
      if (hasChildren && content && isDirtied) {
        copyElementImageToInputTexture(content, runtime)
        isDirtied = false
      }
      runtime.updateIntermediateTextures()
      runtime.output = runtime.gpu.context.getCurrentTexture()
      shaders.forEach((effect, idx) => {
        effect.render(runtime.gpu.device, runtime.getShaderState(idx))
      })
      if (hasChildren && content && typeof canvas?.updateElementGeometry === 'function') {
        canvas.updateElementGeometry(content, {
          canvasTransform: new DOMMatrix(),
        })
      }
    } catch (e) {
      // Render-path failures are treated as transient — e.g. "No cached paint record
      // for element" on the very first paint before the browser has produced a paint
      // record for the content subtree, or a briefly detached element. The next paint
      // typically succeeds, so we log and continue rather than latching the error.
      console.warn('Failed to render effect', e)
      return
    } finally {
      finish()
    }
    if (runtime.isAnimated) {
      startClock()
    } else {
      stopClock()
    }
  }

  function configure() {
    let input: GPUTexture | null = null
    const finish = beginGpuErrorScope(device, (error) => {
      if (!cancelled) {
        setError?.(error)
      }
    })
    try {
      const context = canvas.getContext('webgpu')
      if (!context) {
        throw new Error('Failed to get WebGPU context.')
      }

      // Check for either HTML-in-Canvas queue method.
      // Only required when there are children to copy into the input texture; pure-GPU
      // effects with no DOM content leave the input as an empty (zeroed) texture.
      if (
        hasChildren &&
        !('drawElementImageToTexture' in device.queue) &&
        !('copyElementImageToTexture' in device.queue)
      ) {
        throw new Error('HTML-in-Canvas is not supported.')
      }

      const format: GPUTextureFormat = 'rgba8unorm'
      context.configure({ device, format, alphaMode: 'premultiplied' })
      const { width, height } = canvas.getClientRects().length > 0
        ? getContentBoxSize(getComputedStyle(canvas))
        : { width: 0, height: 0 }
      const size = getRenderSize(
        width,
        height,
        window.devicePixelRatio,
        device.limits.maxTextureDimension2D,
      )
      canvas.width = size.width
      canvas.height = size.height
      // RENDER_ATTACHMENT is mandatory on the destination of
      // copyElementImageToTexture in Chrome's HiC implementation. Without it,
      // the call doesn't throw but silently writes nothing — the texture
      // stays zeroed. (Dawn emits "Destination texture needs to have CopyDst
      // and RenderAttachment usage." as a warning, but no exception.)

      input = device.createTexture({
        size: [canvas.width, canvas.height, 1],
        format,
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.RENDER_ATTACHMENT,
      })

      return new RuntimeState({ device, context, format }, input, size.dpi)
    } catch (e) {
      // Destroy the input texture if it was created before the throw. The shared device is
      // owned by the caller and is intentionally left alive.
      input?.destroy()
      console.warn('Failed to initialize shader runtime', e)
      setError?.(e instanceof Error ? e : new Error(String(e)))
      return null
    } finally {
      finish()
    }
  }

  const updateMousePosition = () =>
    runtime?.usesMouse === true &&
    mouseManager.updateCanvasMousePositionIfChanged(canvas, runtime.mousePosition, mouseProbes)

  // Listen for mouse input while the canvas is observed and any shader uses the mouse.
  const updateMouseInputSubscription = () => {
    if (runtime?.usesMouse && observerCleanups.length > 0) {
      mouseSubscriptionCleanup ??= mouseManager.subscribeToInput(() => {
        if (!cancelled && setupComplete && updateMousePosition() && raf === null) {
          schedulePaint()
        }
      })
    } else {
      mouseSubscriptionCleanup?.()
      mouseSubscriptionCleanup = undefined
    }
  }

  const setShaders = (nextShaders: Shader[]) => {
    if (cancelled || !runtime) {
      return
    }
    shaders = nextShaders
    setupComplete = false
    stopClock()
    runtime._time = 0
    runtime._deltaTime = 0
    runtime._frame = 0
    runtime.output = null
    // Animation and mouse wiring are declared by each shader's manifest, not probed at runtime.
    runtime.isAnimated = shaders.some((effect) => (effect.manifest ?? DEFAULT_MANIFEST).isAnimated)
    runtime.usesMouse = shaders.some((effect) => (effect.manifest ?? DEFAULT_MANIFEST).usesMouse)
    runtime.shaderData = shaders.map((effect) => {
      return {
        shader: effect,
        state: {},
      }
    })
    const generation = ++runtime.generation
    const finish = beginGpuErrorScope(runtime.gpu.device, (error) => {
      if (cancelled || runtime.generation !== generation) {
        return
      }
      setupComplete = false
      stopClock()
      setError?.(error)
    })
    try {
      runtime.updateIntermediateTextures()
      shaders.forEach((effect, idx) => {
        effect.setup(runtime.gpu.device, runtime.getShaderState(idx))
      })
      updateMousePosition()
      setupComplete = true
      schedulePaint()
    } catch (e) {
      console.warn('Failed to set up effect', e)
      setError?.(e instanceof Error ? e : new Error(String(e)))
    } finally {
      finish()
    }
    updateMouseInputSubscription()
    return () => {
      runtime.generation++
      setupComplete = false
    }
  }

  const observe = () => {
    if (cancelled || !runtime || observerCleanups.length > 0) {
      return
    }
    // Keep each cleanup as its registration succeeds. A later registration can throw.
    if (hasChildren) {
      canvas.onpaint = (event: PaintEvent) => {
        if (event.changedElements.length > 0) {
          isDirtied = true
        }
        renderCore()
      }
      observerCleanups.push(() => {
        canvas.onpaint = null
      })
    }

    // Cap the backing store before allocating textures. CSS layout stays full-sized;
    // copyElementImageToTexture scales DOM content into this smaller render target.
    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (cancelled || !entry) {
        return
      }
      const size = getRenderSize(
        entry.contentRect.width,
        entry.contentRect.height,
        window.devicePixelRatio,
        runtime.gpu.device.limits.maxTextureDimension2D,
      )
      const previous = runtime.input
      const scaleChanged = runtime.renderScale !== size.dpi
      runtime.renderScale = size.dpi
      if (previous?.width === size.width && previous?.height === size.height) {
        const mouseChanged = updateMousePosition()
        if (scaleChanged) {
          isDirtied = true
        }
        if (scaleChanged || mouseChanged) {
          schedulePaint()
        }
        return
      }

      const generation = runtime.generation
      const finish = beginGpuErrorScope(runtime.gpu.device, (error) => {
        if (cancelled || runtime.generation !== generation) {
          return
        }
        setupComplete = false
        stopClock()
        setError?.(error)
      })
      try {
        // Avoid resetting the context when only the logical size changes.
        if (canvas.width !== size.width) {
          canvas.width = size.width
        }
        if (canvas.height !== size.height) {
          canvas.height = size.height
        }
        previous?.destroy()
        runtime.input = runtime.gpu.device.createTexture({
          size: [size.width, size.height, 1],
          format: runtime.gpu.format,
          usage:
            GPUTextureUsage.TEXTURE_BINDING |
            GPUTextureUsage.COPY_DST |
            GPUTextureUsage.RENDER_ATTACHMENT,
        })
        isDirtied = true
        runtime.updateIntermediateTextures()
        updateMousePosition()
        schedulePaint()
      } catch (e) {
        console.warn('Failed to create texture after resizing', e)
        setError?.(e instanceof Error ? e : new Error(String(e)))
      } finally {
        finish()
      }
    })
    resizeObserver.observe(canvas, { box: 'device-pixel-content-box' })
    observerCleanups.push(() => resizeObserver.disconnect())

    updateMouseInputSubscription()
  }

  const cancel = () => {
    if (cancelled) {
      return
    }
    cancelled = true
    stopClock()
    mouseSubscriptionCleanup?.()
    if (runtime) {
      runtime.input?.destroy()
      for (const texture of runtime.intermediateTextures) {
        texture.destroy()
      }
    }
    for (const cleanup of observerCleanups.splice(0)) {
      cleanup()
    }
  }

  return { ready: runtime !== null, setShaders, observe, cancel }
}

export type ShaderRuntimeHandle = ReturnType<typeof mountShaderRuntime>
