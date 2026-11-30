import { useEffect, useRef, useState } from 'react'

/** pointer position as CSS vars (--mx, --my in -1..1), eased, on the given element */
export function useParallax<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  useEffect(() => {
    let tx = 0, ty = 0, x = 0, y = 0, raf = 0
    const move = (e: PointerEvent) => { tx = e.clientX / innerWidth * 2 - 1; ty = e.clientY / innerHeight * 2 - 1 }
    const tick = () => {
      x += (tx - x) * .06; y += (ty - y) * .06
      ref.current?.style.setProperty('--mx', x.toFixed(4)); ref.current?.style.setProperty('--my', y.toFixed(4))
      raf = requestAnimationFrame(tick)
    }
    addEventListener('pointermove', move, { passive: true }); tick()
    return () => { removeEventListener('pointermove', move); cancelAnimationFrame(raf) }
  }, [])
  return ref
}

/** an image that pops in (spring) once it has loaded */
export function Pop({ src, className, delay = 0, alt = '' }: { src: string; className: string; delay?: number; alt?: string }) {
  const [ok, setOk] = useState(false)
  return (
    <span className={'pop ' + className + (ok ? ' in' : '')} style={{ animationDelay: `${delay}ms` }}>
      <img src={src} alt={alt} draggable={false} onLoad={() => setOk(true)} ref={(el) => { if (el?.complete) setOk(true) }} />
    </span>
  )
}

/** counts up to a value the first time it scrolls into view */
export function CountUp({ value, format }: { value: number; format: (v: number) => string }) {
  const ref = useRef<HTMLElement>(null)
  const [v, setV] = useState(0)
  const started = useRef(false)
  useEffect(() => {
    const el = ref.current; if (!el) return
    const io = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting || started.current) return
      started.current = true
      const t0 = performance.now(), d = 1400
      const step = (t: number) => { const k = Math.min(1, (t - t0) / d); setV(value * (1 - Math.pow(1 - k, 4))); if (k < 1) requestAnimationFrame(step) }
      requestAnimationFrame(step)
    })
    io.observe(el); return () => io.disconnect()
  }, [value])
  useEffect(() => { if (started.current) setV(value) }, [value])
  return <b ref={ref}>{format(v)}</b>
}
