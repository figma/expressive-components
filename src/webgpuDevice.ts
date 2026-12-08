// Module-level singleton. Acquiring a GPUDevice is expensive and a single device can
// back every surface on the page, so we acquire it once and hand the same promise
// to all callers.
let devicePromise: Promise<GPUDevice> | null = null

// Requests the adapter and device on first call and caches the promise. On failure the
// cache is cleared so a later mount can retry.
export function acquireDevice(): Promise<GPUDevice> {
  if (!devicePromise) {
    const pending = (async () => {
      const gpu = navigator.gpu
      if (!gpu) {
        throw new Error('WebGPU unsupported.')
      }
      const adapter = await gpu.requestAdapter()
      if (!adapter) {
        throw new Error('Failed to get WebGPU adapter.')
      }
      const device = await adapter.requestDevice()
      void device.lost.then(() => {
        if (devicePromise === pending) {
          devicePromise = null
        }
      })
      return device
    })()
    devicePromise = pending
    void pending.catch(() => {
      if (devicePromise === pending) {
        devicePromise = null
      }
    })
  }
  return devicePromise
}
