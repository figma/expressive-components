import { useEffect, useState } from 'react'

import { acquireDevice } from '../webgpuDevice.js'

/**
 * Shares one WebGPU device across every ShaderEffect. The device is initialized once and
 * reused until lost. Mounted effects fall back on loss; a later mount acquires a new device.
 * Returns the device once ready (null until then) and any acquisition error.
 */
export function useWebGPUDevice(): { device: GPUDevice | null; error: Error | null } {
  const [device, setDevice] = useState<GPUDevice | null>(null)
  const [error, setError] = useState<Error | null>(null)

  useEffect(() => {
    let cancelled = false
    void acquireDevice().then(
      (acquired) => {
        if (!cancelled) {
          setDevice(acquired)
          void acquired.lost.then((info) => {
            if (cancelled) {
              return
            }
            setDevice(null)
            setError(new Error(`WebGPU device lost: ${info.message || info.reason}`))
          })
        }
      },
      (e) => {
        if (!cancelled) {
          console.warn('Failed to acquire WebGPU device', e)
          setError(e instanceof Error ? e : new Error(String(e)))
        }
      },
    )
    return () => {
      cancelled = true
    }
  }, [])

  return { device, error }
}
