import { Component, lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, NavLink, Route, Routes, useLocation } from 'react-router-dom'
import { startSky } from './sky'
import { SessionProvider, useSession } from './session'
import { useWallet } from './wallet-ctx'
import { fmt } from './api'
import { GITHUB_URL, GitHubIcon, XIcon, X_HANDLE, X_URL } from './social'
import Home from './pages/Home'

const PrivyRoot = lazy(() => import('./privy'))
const AppPage = lazy(() => import('./pages/AppPage'))
const Chat = lazy(() => import('./pages/Chat'))
const Keys = lazy(() => import('./pages/Keys'))
const Ledger = lazy(() => import('./pages/Ledger'))
const Docs = lazy(() => import('./pages/Docs'))

function useTheme() {
  const [dark, setDark] = useState(() => localStorage.getItem('stipend.theme') === 'dark')
  useEffect(() => { document.documentElement.dataset.theme = dark ? 'dark' : 'light'; localStorage.setItem('stipend.theme', dark ? 'dark' : 'light') }, [dark])
  return [dark, setDark] as const
}

function Sky({ dark }: { dark: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const d = useRef(dark); d.current = dark
  useEffect(() => startSky(ref.current!, () => d.current), [])
  return <canvas ref={ref} className="sky" aria-hidden />
}

function Logo() {
  return (
    <Link to="/" className="logo" aria-label="Stipend home">
      <svg viewBox="0 0 32 32" width="26" height="26" aria-hidden>
        <circle cx="16" cy="16" r="7" fill="currentColor" />
        {Array.from({ length: 12 }).map((_, i) => {
          const a = (i / 12) * Math.PI * 2
          return <line key={i} x1={16 + Math.cos(a) * 10} y1={16 + Math.sin(a) * 10} x2={16 + Math.cos(a) * (i % 2 ? 13 : 15)} y2={16 + Math.sin(a) * (i % 2 ? 13 : 15)} stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        })}
      </svg>
      <span>stipend</span>
    </Link>
  )
}

function ThemeBtn({ dark, set }: { dark: boolean; set: (v: boolean) => void }) {
  return (
    <button className="icon-btn" onClick={() => set(!dark)} aria-label={dark ? 'Light mode' : 'Dark mode'}>
      {dark
        ? <svg viewBox="0 0 24 24" width="18" height="18"><circle cx="12" cy="12" r="4.5" fill="currentColor" /><g stroke="currentColor" strokeWidth="2" strokeLinecap="round">{[0, 45, 90, 135, 180, 225, 270, 315].map((r) => <line key={r} x1="12" y1="2.5" x2="12" y2="4.5" transform={`rotate(${r} 12 12)`} />)}</g></svg>
        : <svg viewBox="0 0 24 24" width="18" height="18"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" fill="currentColor" /></svg>}
    </button>
  )
}

function WalletBtn() {
  const w = useWallet(); const s = useSession()
  if (!w.ready) return <button className="btn ghost sm" disabled>Wallet…</button>
  if (!w.address) return <button className="btn sm" onClick={w.connect}>Connect</button>
  if (s.me?.addr !== w.address) return <button className="btn sm" onClick={s.signIn} disabled={s.signing}>{s.signing ? 'Check wallet…' : 'Sign in'}</button>
  return (
    <div className="wallet-pill">
      <span className="bal">{fmt.usd(s.me?.balanceUsd ?? 0)}</span>
      <button className="btn ghost sm" onClick={s.signOut} title="Disconnect">{fmt.short(w.address)}</button>
    </div>
  )
}

function Nav({ dark, setDark, app }: { dark: boolean; setDark: (v: boolean) => void; app: boolean }) {
  const [scrolled, setScrolled] = useState(false)
  const [open, setOpen] = useState(false)
  const loc = useLocation()
  useEffect(() => { const f = () => setScrolled(scrollY > 8); f(); addEventListener('scroll', f, { passive: true }); return () => removeEventListener('scroll', f) }, [])
  useEffect(() => setOpen(false), [loc.pathname])
  return (
    <header className={'nav' + (scrolled || app ? ' solid' : '') + (open ? ' open' : '')}>
      <Logo />
      <nav className="links">
        <NavLink to="/app">Vault</NavLink>
        <NavLink to="/chat">Chat</NavLink>
        <NavLink to="/keys">API</NavLink>
        <NavLink to="/ledger">Ledger</NavLink>
        <NavLink to="/docs">Docs</NavLink>
      </nav>
      <div className="right">
        <a
          href={X_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="icon-btn x-btn"
          aria-label={`Stipend on X (${X_HANDLE})`}
          title={X_HANDLE}
        >
          <XIcon size={16} />
        </a>
        <a
          href={GITHUB_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="icon-btn gh-btn"
          aria-label="Stipend on GitHub"
          title="GitHub"
        >
          <GitHubIcon size={18} />
        </a>
        <ThemeBtn dark={dark} set={setDark} />
        {app ? <WalletBtn /> : <Link to="/app" className="btn sm">Open the app</Link>}
        <button className="icon-btn burger" onClick={() => setOpen(!open)} aria-label="Menu"><span /><span /></button>
      </div>
    </header>
  )
}

class WalletBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? this.props.fallback : this.props.children }
}

function AppShell({ dark, setDark, children }: { dark: boolean; setDark: (v: boolean) => void; children: ReactNode }) {
  const inner = (
    <SessionProvider>
      <Nav dark={dark} setDark={setDark} app />
      <div className="strip page-strip" aria-hidden><i /><i /></div>
      <main className="page">
        <Suspense fallback={null}>{children}</Suspense>
      </main>
    </SessionProvider>
  )
  return (
    <Suspense fallback={<><Nav dark={dark} setDark={setDark} app={false} /><main className="page" /></>}>
      <WalletBoundary fallback={inner}>
        <PrivyRoot dark={dark}>{inner}</PrivyRoot>
      </WalletBoundary>
    </Suspense>
  )
}

export default function App() {
  const [dark, setDark] = useTheme()
  const loc = useLocation()
  useEffect(() => { scrollTo(0, 0) }, [loc.pathname])
  const shell = (el: ReactNode) => <AppShell dark={dark} setDark={setDark}>{el}</AppShell>
  return (
    <>
      <Sky dark={dark} />
      <Routes>
        <Route path="/" element={<><Nav dark={dark} setDark={setDark} app={false} /><Home /></>} />
        <Route path="/app" element={shell(<AppPage />)} />
        <Route path="/chat" element={shell(<Chat />)} />
        <Route path="/keys" element={shell(<Keys />)} />
        <Route path="/ledger" element={shell(<Ledger />)} />
        <Route path="/docs" element={shell(<Docs />)} />
        <Route path="*" element={<><Nav dark={dark} setDark={setDark} app={false} /><main className="page"><div className="card narrow"><h2 className="serif">Nothing here.</h2><Link to="/" className="btn">Back home</Link></div></main></>} />
      </Routes>
    </>
  )
}
