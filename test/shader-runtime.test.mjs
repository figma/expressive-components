import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { beginGpuErrorScope } from '../dist/gpuErrors.js'
import * as renderSize from '../dist/renderSize.js'
import * as cornerProbes from '../dist/cornerProbes.js'

// Exercise the hook's effects and event handlers without a browser or GPU driver.
const runtimeSource = ts.transpileModule(
  readFileSync(new URL('../src/shaderRuntime.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS } },
).outputText
const source = ts.transpileModule(
  readFileSync(new URL('../src/react/useShaderRuntime.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS } },
).outputText
const mouseManagerSource = ts.transpileModule(
  readFileSync(new URL('../src/mouseManager.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS } },
).outputText

function mountRuntime({
  dpi = 2, width = 256, height = 128, hasChildren = true, queue = {},
  shaders: initialShaders, afterCommit, failObserver = false, autoFlush = true, probeMode,
  hasLayoutBox = true,
} = {}) {
  const slots = []
  const listeners = new Map()
  const frames = []
  const setups = []
  const textures = []
  const warnings = []
  const geometry = []
  const observationCalls = { add: 0, remove: 0, disconnect: 0 }
  let cursor = 0
  let dirty = false
  let paintRequested = false
  let pending = []
  let resize
  let contentWidth = width
  let contentHeight = height
  let probePositions
  let syntheticMouseEvents = 0
  let bounds = { left: 20, top: 30, width: width * 2, height: height * 2 }
  const texture = (width, height) => ({ width, height, destroy() { this.destroyed = true } })
  const device = {
    queue,
    limits: { maxTextureDimension2D: 8192 },
    pushErrorScope() {},
    popErrorScope() { return Promise.resolve(null) },
    createTexture({ size, usage }) {
      const result = { ...texture(size[0], size[1]), usage }
      textures.push(result)
      return result
    },
  }
  const canvas = Object.assign(new EventTarget(), {
    clientWidth: width,
    clientHeight: height,
    width: 300,
    height: 150,
    ownerDocument: { defaultView: null },
    getBoundingClientRect: () => bounds,
    getClientRects: () => hasLayoutBox ? [bounds] : [],
    updateElementGeometry: probeMode === 'modern' || (hasChildren && probeMode !== 'legacy')
      ? (root, options) => geometry.push({ root, ...options })
      : undefined,
    ...(probeMode === 'legacy' ? { layoutSubtree: false } : {}),
    requestPaint() { paintRequested = true },
    getContext: () => ({
      configure() {},
      getCurrentTexture: () => texture(canvas.width, canvas.height),
    }),
  })
  const snapshot = (frame) => ({ ...frame, mousePosition: { ...frame.mousePosition } })
  let shaders = initialShaders ?? Array.from({ length: 2 }, () => ({
    setup(_device, frame) { setups.push(snapshot(frame)) },
    render(_device, frame) { frames.push(snapshot(frame)) },
    params: {},
    manifest: { version: 2, name: '', isAnimated: false, usesMouse: true },
  }))
  const react = {
    useRef(initial) {
      const index = cursor++
      return slots[index] ??= { current: initial }
    },
    useState(initial) {
      const index = cursor++
      slots[index] ??= { value: initial }
      return [slots[index].value, (value) => {
        if (slots[index].value !== value) {
          slots[index].value = value
          dirty = true
        }
      }]
    },
    useEffect(fn, deps) {
      const index = cursor++
      const previous = slots[index]
      if (!deps || !previous || deps.some((value, i) => value !== previous.deps[i])) {
        pending.push({
          cleanup: previous?.cleanup,
          setup() { slots[index] = { deps, cleanup: fn() } },
        })
      }
    },
  }
  const contextGlobals = {
    console: { warn(...args) { warnings.push(args) } },
    DOMMatrix: class { a = 1; b = 0; c = 0; d = 1; e = 0; f = 0 },
    PointerEvent: class extends Event {
      constructor(name, { clientX, clientY }) {
        super(name)
        syntheticMouseEvents++
        this.offsetX = (clientX - bounds.left) * contentWidth / bounds.width
        this.offsetY = (clientY - bounds.top) * contentHeight / bounds.height
      }
    },
    getComputedStyle: () => ({
      width: `${contentWidth}px`,
      height: `${contentHeight}px`,
      boxSizing: 'content-box',
      paddingLeft: '0px',
      paddingTop: '0px',
      borderLeftWidth: '0px',
      borderTopWidth: '0px',
      zoom: '1',
      scale: 'none',
      transform: 'none',
      perspective: 'none',
      rotate: 'none',
    }),
    GPUTextureUsage: { TEXTURE_BINDING: 1, COPY_DST: 2, RENDER_ATTACHMENT: 4 },
    window: {
      devicePixelRatio: dpi,
      addEventListener(name, fn) { observationCalls.add++; listeners.set(name, fn) },
      removeEventListener(name) { observationCalls.remove++; listeners.delete(name) },
    },
    ResizeObserver: class {
      constructor(fn) { resize = fn }
      observe() { if (failObserver) { throw new Error('Observer registration failed') } }
      disconnect() { observationCalls.disconnect++ }
    },
  }
  const mouseManagerExports = {}
  vm.runInNewContext(mouseManagerSource, {
    ...contextGlobals,
    exports: mouseManagerExports,
    require(name) {
      if (name === './renderSize.js') { return renderSize }
      if (name === './cornerProbes.js') { return cornerProbes }
      throw new Error(`Unexpected import: ${name}`)
    },
  })
  const runtimeExports = {}
  vm.runInNewContext(runtimeSource, {
    ...contextGlobals,
    exports: runtimeExports,
    require(name) {
      if (name === './gpuErrors.js') { return { beginGpuErrorScope } }
      if (name === './renderSize.js') { return renderSize }
      if (name === './mouseManager.js') { return mouseManagerExports }
      throw new Error(`Unexpected import: ${name}`)
    },
  })
  const exports = {}
  vm.runInNewContext(source, {
    ...contextGlobals,
    exports,
    require(name) {
      if (name === 'react') { return react }
      if (name === './webgpu.js') { return { useWebGPUDevice: () => ({ device, error: null }) } }
      if (name === '../shaderRuntime.js') { return runtimeExports }
      if (name === '../cornerProbes.js') { return cornerProbes }
      throw new Error(`Unexpected import: ${name}`)
    },
  })
  const content = {}
  const probe = {
    isConnected: true,
    children: [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v], index) => ({
      getBoundingClientRect() {
        return probePositions?.[index] ?? {
          x: bounds.left + u * bounds.width,
          y: bounds.top + v * bounds.height,
        }
      },
    })),
  }
  let result
  const render = (contentRef = { current: content }, nextShaders = shaders) => {
    shaders = nextShaders
    cursor = 0
    pending = []
    result = exports.useShaderRuntime({ canvas, shaders, hasChildren, contentRef })
  }
  const commit = (beforeSetup = () => {}) => {
    const effects = pending
    pending = []
    effects.forEach(({ cleanup }) => cleanup?.())
    beforeSetup()
    if (result.mouseProbesRef) {
      result.mouseProbesRef.current = probe
    }
    effects.forEach(({ setup }) => setup())
    afterCommit?.((nextShaders) => { shaders = nextShaders; dirty = true })
  }
  const flush = () => {
    do {
      dirty = false
      render()
      commit()
    } while (dirty)
    if (paintRequested) {
      paintRequested = false
      canvas.onpaint?.({ changedElements: [] })
    }
  }
  if (autoFlush) { flush() }
  return {
    canvas, content, frames, setups, textures, warnings, geometry, observationCalls, probe,
    render, commit, flush,
    get error() { return result.error },
    get syntheticMouseEvents() { return syntheticMouseEvents },
    setBounds(value) { bounds = value },
    setProbePositions(value) { probePositions = value },
    dispatch(name, event = {}) {
      listeners.get(name)?.({ clientX: 276, clientY: 158, buttons: 0, pointerId: 1, ...event })
      flush()
    },
    resize(width, height) {
      contentWidth = width
      contentHeight = height
      bounds = { ...bounds, width: width * 2, height: height * 2 }
      resize([{ contentRect: { width, height } }])
      flush()
    },
    unmount() { slots.forEach((slot) => slot?.cleanup?.()) },
    listeners,
  }
}

test('initial setup waits for readiness and uses the parent replacement', () => {
  const calls = []
  const replacement = [{
    params: {},
    setup() { calls.push('setup replacement') },
    render() { calls.push('render replacement') },
  }]
  let replaced = false
  const r = mountRuntime({
    hasChildren: false,
    shaders: [{
      params: {},
      setup() { throw new Error('Temporary shader must not run') },
      render() { calls.push('render temporary') },
    }],
    afterCommit(updateShaders) {
      if (!replaced) {
        replaced = true
        updateShaders(replacement)
      }
    },
  })
  assert.equal(r.error, null)
  assert.deepEqual(calls, ['setup replacement', 'render replacement'])
  assert.deepEqual(r.warnings, [])
  r.unmount()
})

test('shader cleanup blocks outgoing renders before replacement setup', () => {
  const r = mountRuntime({ hasChildren: false })
  const frames = r.frames.length
  const calls = []
  r.render(undefined, [{
    params: {},
    setup() { calls.push('setup replacement') },
    render() { calls.push('render replacement') },
  }])
  r.commit(() => {
    r.listeners.get('pointerdown')({ clientX: 276, clientY: 158, buttons: 1, pointerId: 1 })
    assert.equal(r.frames.length, frames)
  })
  assert.deepEqual(calls, ['setup replacement', 'render replacement'])
  r.unmount()
})

test('unmount releases textures after observer registration throws', () => {
  const r = mountRuntime({
    autoFlush: false,
    failObserver: true,
    queue: { drawElementImageToTexture() {} },
  })
  assert.throws(() => r.flush(), /Observer registration failed/)
  assert.ok(r.textures.length > 0)
  r.unmount()
  assert.ok(r.textures.every((texture) => texture.destroyed))
  assert.equal(r.canvas.onpaint, null)
  assert.equal(r.listeners.size, 0)
  assert.deepEqual(r.observationCalls, { add: 0, remove: 0, disconnect: 0 })
})

test('unmount before readiness preserves a host paint handler', () => {
  const r = mountRuntime({ autoFlush: false, queue: { drawElementImageToTexture() {} } })
  const hostPaint = () => {}
  r.canvas.onpaint = hostPaint
  r.render()
  r.commit()
  r.unmount()
  assert.equal(r.canvas.onpaint, hostPaint)
  assert.deepEqual(r.observationCalls, { add: 0, remove: 0, disconnect: 0 })
  assert.ok(r.textures.every((texture) => texture.destroyed))
})

test('normal unmount disconnects each observer and pointer handler once', () => {
  const r = mountRuntime({ hasChildren: false })
  assert.deepEqual(r.observationCalls, { add: 5, remove: 0, disconnect: 0 })
  r.unmount()
  assert.deepEqual(r.observationCalls, { add: 5, remove: 5, disconnect: 1 })
})

test('DOM capture reads only committed content refs', () => {
  const captures = []
  const r = mountRuntime({ queue: { drawElementImageToTexture({ source }) { captures.push(source) } } })
  const setupCount = r.setups.length
  const textureCount = r.textures.length
  const nextRef = { current: {} }
  assert.equal(captures.at(-1), r.content)

  r.render(nextRef)
  r.canvas.onpaint({ changedElements: [r.content] })
  assert.equal(captures.at(-1), r.content, 'a render without a commit must keep the previous content ref')

  r.commit()
  r.canvas.onpaint({ changedElements: [nextRef.current] })
  assert.equal(captures.at(-1), nextRef.current, 'the committed replacement ref must be used on the next paint')
  assert.equal(r.setups.length, setupCount, 'replacing the content ref must keep the runtime mounted')
  assert.equal(r.textures.length, textureCount)

  nextRef.current = {}
  r.canvas.onpaint({ changedElements: [nextRef.current] })
  assert.equal(captures.at(-1), nextRef.current, 'element changes inside the same ref must remain visible')
  r.unmount()
})

test('render and resize use the device in the shader state after setup replaces it', () => {
  let scopes = 0
  const allocations = []
  const r = mountRuntime({ hasChildren: false, shaders: [{
    params: {},
    setup(device, frame) {
      frame.gpu.device = {
        ...device,
        pushErrorScope(filter) {
          scopes++
          device.pushErrorScope(filter)
        },
        createTexture(descriptor) {
          const texture = device.createTexture(descriptor)
          allocations.push(texture)
          return texture
        },
      }
    },
    render(device, frame) { assert.equal(device, frame.gpu.device) },
  }] })
  assert.equal(scopes, 3, 'initial render scopes')
  r.resize(400, 200)
  assert.equal(scopes, 9, 'resize and subsequent render scopes')
  assert.equal(allocations.length, 3, 'input and both intermediate textures')
  assert.deepEqual(r.warnings, [])
  r.unmount()
  assert.ok(allocations.every((texture) => texture.destroyed))
})

test('standalone effects use CSS geometry while retaining native texture resolution', () => {
  const r = mountRuntime({ dpi: 2, queue: { drawElementImageToTexture() {} } })
  assert.equal(r.frames[0].input.width, 512)
  assert.equal(r.geometry.at(-1).canvasTransform.a, 1)
  assert.equal(r.geometry.at(-1).canvasTransform.d, 1)
  assert.equal(r.geometry.at(-1).root, r.content)
  assert.equal(r.geometry.at(-1).canvasTransform.b, 0)
  assert.equal(r.geometry.at(-1).canvasTransform.c, 0)
  assert.equal(r.geometry.at(-1).canvasTransform.e, 0)
  assert.equal(r.geometry.at(-1).canvasTransform.f, 0)
  assert.equal('canvasClip' in r.geometry.at(-1), false)
  r.resize(5120, 5120)
  assert.equal(r.frames.at(-1).input.width, 4096)
  assert.equal(r.geometry.at(-1).canvasTransform.a, 1)
  assert.equal(r.geometry.at(-1).canvasTransform.d, 1)
  assert.equal('canvasClip' in r.geometry.at(-1), false)
  r.unmount()
})

test('starts with small textures when a hidden canvas declares a large CSS size', () => {
  const runtime = mountRuntime({ dpi: 1, width: 4096, height: 4096, hasChildren: false, hasLayoutBox: false })
  assert.equal(runtime.error, null)
  assert.deepEqual(runtime.textures.map(({ width, height }) => [width, height]), [[1, 1], [1, 1], [1, 1]])
  runtime.unmount()
})

for (const dpi of [1, 1.5, 2]) {
  test(`native textures, scaled mouse input, and button state at DPR ${dpi}`, () => {
    const runtime = mountRuntime({ dpi, hasChildren: false })
    assert.equal(runtime.error, null)
    assert.equal(runtime.geometry.length, 0)
    assert.equal(runtime.setups[0].input.width, 256 * dpi)
    assert.equal(runtime.setups[0].input.height, 128 * dpi)
    assert.equal(runtime.setups[0].renderScale, dpi)
    const [first, second] = runtime.frames
    assert.equal(first.output, second.input)
    assert.equal(second.output.width, 256 * dpi)
    assert.equal('physicalWidth' in second.output, false)

    runtime.dispatch('pointermove')
    assert.ok(runtime.syntheticMouseEvents > 0)
    assert.equal(runtime.frames.at(-1).mousePosition.x, 128 * dpi)
    assert.equal(runtime.frames.at(-1).mousePosition.y, 64 * dpi)
    runtime.dispatch('pointerdown', { buttons: 2 })
    assert.equal(runtime.frames.at(-1).mousePosition.down, false)
    runtime.dispatch('pointerdown', { buttons: 1 })
    assert.equal(runtime.frames.at(-1).mousePosition.down, true)
    runtime.dispatch('pointermove', { clientX: 540, buttons: 1 })
    assert.equal(runtime.frames.at(-1).mousePosition.down, false)
    runtime.dispatch('pointermove', { buttons: 1 })
    assert.equal(runtime.frames.at(-1).mousePosition.down, true)
    runtime.dispatch('pointerup', { buttons: 1 })
    assert.equal(runtime.frames.at(-1).mousePosition.down, true)
    runtime.dispatch('pointerup')
    assert.equal(runtime.frames.at(-1).mousePosition.down, false)
    runtime.dispatch('pointerdown', { buttons: 1 })
    runtime.dispatch('pointercancel')
    assert.equal(runtime.frames.at(-1).mousePosition.down, false)

    runtime.resize(600, 400)
    assert.equal(runtime.frames.at(-1).output.width, 600 * dpi)
    assert.equal(runtime.frames.at(-1).output.height, 400 * dpi)
    runtime.dispatch('pointermove', { clientX: 620, clientY: 430 })
    assert.equal(runtime.frames.at(-1).mousePosition.x, 300 * dpi)
    assert.equal(runtime.frames.at(-1).mousePosition.y, 200 * dpi)
    runtime.unmount()
    assert.equal(runtime.listeners.size, 0)
    assert.ok(runtime.textures.every((texture) => texture.destroyed))
    assert.deepEqual(runtime.warnings, [])
  })
}

test('keeps a held mouse press when another pointer moves or cancels', () => {
  const runtime = mountRuntime({ hasChildren: false })
  runtime.dispatch('pointerdown', { pointerType: 'mouse', buttons: 1 })
  const held = runtime.frames.at(-1).mousePosition
  assert.equal(held.down, true)

  runtime.dispatch('pointermove', { pointerId: 2, pointerType: 'pen', clientX: 328 })
  assert.deepEqual(runtime.frames.at(-1).mousePosition, held)
  runtime.dispatch('pointercancel', { pointerId: 2, pointerType: 'pen' })
  assert.equal(runtime.frames.at(-1).mousePosition.down, true)

  runtime.dispatch('pointercancel', { pointerType: 'mouse' })
  assert.equal(runtime.frames.at(-1).mousePosition.down, false)
  runtime.dispatch('pointerdown', { pointerId: 2, pointerType: 'pen', buttons: 1 })
  assert.equal(runtime.frames.at(-1).mousePosition.down, true)
  runtime.dispatch('blur')
  assert.equal(runtime.frames.at(-1).mousePosition.down, false)
  runtime.unmount()
})

test('inverts perspective using the four canvas corner markers', () => {
  const project = (x, y) => ({
    x: (100 * x + 20 * y + 10) / (1 + x / 4),
    y: (30 * x + 90 * y + 15) / (1 + x / 4),
  })
  const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => ({
    getBoundingClientRect: () => project(x, y),
  }))
  const point = project(0.3, 0.65)
  const mapped = cornerProbes.mapViewportToNormalizedCanvasCoords(corners, point.x, point.y)
  assert.ok(mapped && Math.hypot(mapped.x - 0.3, mapped.y - 0.65) < 1e-10)
})

test('rejects a collapsed line despite rounding of the corner coordinates', () => {
  const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => ({
    getBoundingClientRect() {
      const t = 256 * x + 172.8 * y
      return { x: Math.fround(300.23 + t), y: Math.fround(170.37 + 0.6 * t) }
    },
  }))
  assert.equal(cornerProbes.mapViewportToNormalizedCanvasCoords(corners, 410, 235), null)
})

for (const probeMode of ['legacy', 'modern']) {
  test(`pure fills use ${probeMode} canvas corner markers without capturing DOM input`, () => {
    let captures = 0
    const runtime = mountRuntime({
      hasChildren: false,
      probeMode,
      queue: { drawElementImageToTexture() { captures++ } },
    })
    runtime.setProbePositions([
      { x: 532, y: 30 }, { x: 20, y: 30 }, { x: 20, y: 286 }, { x: 532, y: 286 },
    ])
    runtime.dispatch('pointerdown', { clientX: 404, clientY: 158, buttons: 1 })
    assert.deepEqual(runtime.frames.at(-1).mousePosition, { x: 128, y: 128, down: true })
    assert.equal(runtime.geometry.length, probeMode === 'modern' ? 1 : 0)
    if (probeMode === 'modern') {
      assert.equal(runtime.geometry[0].root, runtime.probe)
    }

    runtime.setProbePositions([
      { x: 532, y: 30 }, { x: 532, y: 30 }, { x: 532, y: 286 }, { x: 532, y: 286 },
    ])
    runtime.dispatch('pointermove', { clientX: 405, clientY: 158, buttons: 1 })
    assert.deepEqual(runtime.frames.at(-1).mousePosition, { x: 0, y: 0, down: false })
    assert.equal(runtime.syntheticMouseEvents, 0)
    assert.equal(captures, 0)
    runtime.unmount()
  })
}

for (const mode of ['draw', 'copy', 'legacy', 'draw-fallback']) {
  test(`DOM capture supports the ${mode} API with native texture sizes`, () => {
    const calls = []
    const queue = {}
    if (mode.startsWith('draw')) {
      queue.drawElementImageToTexture = (...args) => {
        if (mode === 'draw-fallback') { throw new Error('Use copy API') }
        calls.push(args)
      }
    }
    if (mode !== 'draw') {
      queue.copyElementImageToTexture = (...args) => {
        if (mode === 'legacy' && args.length !== 4) { throw new Error('Legacy signature required') }
        calls.push(args)
      }
    }
    const runtime = mountRuntime({ queue })
    assert.equal(runtime.error, null)
    assert.equal(runtime.frames.length, 2)
    assert.equal(calls.length, 1)
    const input = runtime.frames[0].input
    if (mode === 'draw') {
      assert.equal(calls[0][0].source, runtime.content)
      assert.equal(calls[0][1].texture, input)
      assert.equal(calls[0][1].size.width, 512)
      assert.equal(calls[0][1].size.height, 256)
    } else if (mode === 'legacy') {
      assert.equal(calls[0][0], runtime.content)
      assert.equal(calls[0][1], 512)
      assert.equal(calls[0][2], 256)
      assert.equal(calls[0][3].texture, input)
    } else {
      assert.equal(calls[0][0].source, runtime.content)
      assert.equal(calls[0][1].destination.texture, input)
      assert.equal(calls[0][1].width, 512)
      assert.equal(calls[0][1].height, 256)
    }
    assert.ok(input.usage & 4, 'DOM capture requires RENDER_ATTACHMENT usage')
    assert.deepEqual(runtime.warnings, [])
    runtime.unmount()
  })
}

test('capped textures keep shader scale and mouse coordinates consistent after resizing', () => {
  let captures = 0
  const runtime = mountRuntime({
    width: 5120,
    height: 5120,
    queue: { drawElementImageToTexture() { captures++ } },
  })
  assert.equal(runtime.canvas.width, 4096)
  assert.equal(runtime.frames.at(-1).renderScale, 0.8)
  runtime.dispatch('pointermove', { clientX: 5140, clientY: 5150 })
  assert.equal(runtime.frames.at(-1).mousePosition.x, 2048)
  assert.equal(runtime.frames.at(-1).mousePosition.y, 2048)
  const allocations = runtime.textures.length
  assert.equal(captures, 1)
  runtime.resize(6144, 6144)
  assert.equal(runtime.textures.length, allocations)
  assert.equal(captures, 2)
  assert.equal(runtime.frames.at(-1).renderScale, 4096 / 6144)
  assert.equal(runtime.frames.at(-1).mousePosition.x, 2560 * 4096 / 6144)
  assert.equal(runtime.frames.at(-1).mousePosition.y, 2560 * 4096 / 6144)
  runtime.resize(256, 128)
  assert.equal(runtime.frames.at(-1).output.width, 512)
  assert.equal(runtime.frames.at(-1).output.height, 256)
  assert.equal(runtime.frames.at(-1).renderScale, 2)
  runtime.unmount()
})
