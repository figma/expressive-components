import MouseFill from '../mouse-fill'

export default function TiltedMouseFill() {
  return (
    <div style={{ transform: 'rotate(15deg) skewX(12deg)' }}>
      <MouseFill />
    </div>
  )
}
