import { useState } from 'react'
import { ShaderEffect } from '@figma/expressive-components'
import { blur } from './blur'

const shaders = [blur]

export default function HitTesting() {
  const [counts, setCounts] = useState([0, 0, 0, 0])
  const [typed, setTyped] = useState('')

  return (
    <div className="space-y-3">
      <p role="status" className="text-sm">Clicks (TL, TR, BL, BR): {counts.join(', ')}. Typed: {typed || '(empty)'}</p>
      <div className="overflow-auto rounded-lg border border-zinc-300">
        <ShaderEffect width={320} height={300} shaders={shaders}>
          <div className="relative size-full bg-green-200 p-4 text-black">
            {['Top left', 'Top right', 'Bottom left', 'Bottom right'].map((label, i) => (
              <button
                key={label}
                className={`absolute rounded border border-black bg-white p-3 hover:bg-yellow-300 ${i < 2 ? 'top-4' : 'bottom-4'} ${i % 2 ? 'right-4' : 'left-4'}`}
                onClick={() => setCounts((previous) => previous.map((count, j) => count + Number(i === j)))}
              >{label}: {counts[i]}</button>
            ))}
            <input
              aria-label="Hit test input"
              placeholder="Click here and type"
              className="absolute top-32 left-8 w-60 rounded border border-black bg-white p-3"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          </div>
        </ShaderEffect>
      </div>
    </div>
  )
}
