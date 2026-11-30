import { useEffect, useState } from 'react'
import { api, type Config } from './api'

// Post-launch drops. The server says which are live (/api/config); `?preview=1` on any URL shows
// every drop in this browser so they can be checked before they go live (`?preview=0` clears it).
let cached: Promise<Config> | null = null
const load = () => (cached ??= api<Config>('/config').catch(() => { cached = null; return {} as Config }))

function previewing() {
  try {
    const q = new URLSearchParams(location.search).get('preview')
    if (q === '1') localStorage.setItem('stipend.preview', '1')
    if (q === '0') localStorage.removeItem('stipend.preview')
    return localStorage.getItem('stipend.preview') === '1'
  } catch { return false }
}

export const DROP_PATH: Record<string, string> = {
  token: '/token', yield: '/yield', tiers: '/token', floor: '/token', hype: '/app', agents: '/agents', community: '/chat',
}

export function useDrops() {
  const [cfg, setCfg] = useState<Config | null>(null)
  const [preview] = useState(previewing)
  useEffect(() => { let on = true; load().then((c) => on && setCfg(c)); return () => { on = false } }, [])
  const live = (n: number) => preview || !!cfg?.drops?.[String(n)]
  return { cfg, ready: !!cfg, preview, live, token: cfg?.token ?? null, ticker: cfg?.ticker || '$STIPEND', changelog: cfg?.changelog ?? [] }
}
