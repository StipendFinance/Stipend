import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { api, type Me, type Stats, type Config } from './api'
import { useWallet } from './wallet-ctx'

type S = { me: Me | null; stats: Stats | null; cfg: Config | null; refresh: () => Promise<void>; signIn: () => Promise<void>; signOut: () => Promise<void>; signing: boolean; err: string }
const Ctx = createContext<S>({ me: null, stats: null, cfg: null, refresh: async () => {}, signIn: async () => {}, signOut: async () => {}, signing: false, err: '' })
export const useSession = () => useContext(Ctx)

export function SessionProvider({ children }: { children: ReactNode }) {
  const w = useWallet()
  const [me, setMe] = useState<Me | null>(null)
  const [stats, setStats] = useState<Stats | null>(null)
  const [cfg, setCfg] = useState<Config | null>(null)
  const [signing, setSigning] = useState(false)
  const [err, setErr] = useState('')
  const refresh = useCallback(async () => {
    const [m, s] = await Promise.all([api<Me>('/me').catch(() => null), api<Stats>('/stats').catch(() => null)])
    if (m) setMe(m); if (s) setStats(s)
  }, [])
  useEffect(() => { refresh(); api<Config>('/config').then(setCfg).catch(() => {}); const t = setInterval(refresh, 15000); return () => clearInterval(t) }, [refresh])
  const signIn = useCallback(async () => {
    if (!w.address) { w.connect(); return }
    setSigning(true); setErr('')
    try {
      const { message } = await api<{ message: string }>('/auth/nonce?addr=' + w.address)
      const signature = await w.sign(message)
      await api('/auth/verify', { method: 'POST', body: JSON.stringify({ message, signature }) })
      await refresh()
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)) } finally { setSigning(false) }
  }, [w, refresh])
  const signOut = useCallback(async () => { await api('/auth/logout', { method: 'POST' }); w.disconnect(); await refresh() }, [w, refresh])
  // a connected wallet that differs from the session needs a fresh sign-in
  const wrongSession = !!(w.address && me?.addr && me.addr !== w.address)
  useEffect(() => { if (wrongSession) api('/auth/logout', { method: 'POST' }).then(refresh) }, [wrongSession, refresh])
  return <Ctx.Provider value={{ me, stats, cfg, refresh, signIn, signOut, signing, err }}>{children}</Ctx.Provider>
}
