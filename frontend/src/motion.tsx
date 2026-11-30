import { useEffect } from 'react'
// usedot-style reveals: fade-up with a 70 ms stagger, per-word ink-in for headings
export function useReveal(dep: unknown = null) {
  useEffect(() => {
    const els = Array.from(document.querySelectorAll<HTMLElement>('[data-r]:not(.in)'))
    const io = new IntersectionObserver((es) => {
      es.forEach((e) => {
        if (!e.isIntersecting) return
        const el = e.target as HTMLElement
        const sibs = Array.from(el.parentElement?.querySelectorAll(':scope > [data-r]') || [])
        el.style.transitionDelay = `${Math.max(0, sibs.indexOf(el)) * 70}ms`
        el.classList.add('in'); io.unobserve(el)
      })
    }, { rootMargin: '0px 0px -8% 0px' })
    els.forEach((el) => io.observe(el))
    return () => io.disconnect()
  }, [dep])
}
export function Words({ text, className, delay = 0 }: { text: string; className?: string; delay?: number }) {
  return <span className={'words ' + (className || '')}>{text.split(' ').map((w, i) => <span key={i} style={{ animationDelay: `${delay + i * 45}ms` }}>{w}</span>)}</span>
}
