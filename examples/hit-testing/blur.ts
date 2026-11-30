import type { CustomEffectState, Shader } from '@figma/expressive-components'

export const blur: Shader = {
  params: {},
  setup(device, frame) {
    const module = device.createShaderModule({ code: `
@group(0) @binding(0) var image: texture_2d<f32>;
@group(0) @binding(1) var s: sampler;
@group(0) @binding(2) var<uniform> options: vec4f;
@vertex fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let uv = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(uv * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn fragment(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let size = vec2f(textureDimensions(image));
  var c = vec4f(0.0);
  for (var y = -2; y <= 2; y++) {
    for (var x = -2; x <= 2; x++) {
      c += textureSampleLevel(image, s, (p.xy + vec2f(f32(x), f32(y)) * options.x) / size, 0.0) / 25.0;
    }
  }
  return c;
}` })
    frame.state.pipeline = device.createRenderPipeline({
      layout: 'auto', vertex: { module, entryPoint: 'vertex' },
      fragment: { module, entryPoint: 'fragment', targets: [{ format: frame.gpu.format }] },
    })
    frame.state.sampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' })
    frame.state.options = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  },
  render(device, frame: CustomEffectState) {
    if (!frame.input || !frame.output) { return }
    const pipeline = frame.state.pipeline as GPURenderPipeline
    const options = frame.state.options as GPUBuffer
    device.queue.writeBuffer(options, 0, new Float32Array([frame.renderScale, 0, 0, 0]))
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: frame.input.createView() },
      { binding: 1, resource: frame.state.sampler as GPUSampler },
      { binding: 2, resource: { buffer: options } },
    ] })
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginRenderPass({ colorAttachments: [{
      view: frame.output.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0],
    }] })
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, group)
    pass.draw(3)
    pass.end()
    device.queue.submit([encoder.finish()])
  },
}
