import { ChevronDown, Menu, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, useLocation } from 'react-router-dom'
import { loadSession } from '../live/api'
import { cn } from '../lib/cn'
import { navItems, type NavEntry } from '../lib/site'
import { Button } from './Button'
import { Icon } from './Icon'
import { Wordmark } from './Wordmark'

/** Opens the dashboard with the connect-agent flow ready; signs the visitor in first if needed. */
const CONNECT_PATH = '/app/agents?connect=1'

/** Flat white bar with a hairline underneath, as on oryne.org. */
const bar = 'border-b border-charcoal/12 bg-white'

/**
 * One way in, two places to land. Both sign in the same way; the choice is
 * only where you arrive afterwards.
 */
const signInOptions = [
  { to: '/app', title: 'As a user', text: 'Your wallet, agents, limits and approvals' },
  { to: '/app/developers', title: 'As a developer', text: 'API keys, playground, logs and webhooks' },
]

/** "Sign in" with a small menu: user (dashboard) or developer (developer console). */
function SignInMenu() {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <div ref={root} className="relative max-lg:hidden">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="sign-in-menu"
        onClick={() => setOpen((value) => !value)}
        className="inline-flex items-center gap-1 px-3 py-2 text-sm text-charcoal/70 transition-colors hover:text-charcoal"
      >
        Sign in
        <Icon icon={ChevronDown} size={14} className={cn('transition-transform duration-200', open && 'rotate-180')} />
      </button>
      {open && (
        <div
          id="sign-in-menu"
          role="menu"
          aria-label="Sign in as"
          className="absolute right-0 top-full mt-3 w-72 border border-charcoal/15 bg-white p-2 shadow-[0_16px_40px_-16px_rgba(32,32,32,0.35)]"
        >
          {signInOptions.map((option) => (
            <Link
              key={option.to}
              to={option.to}
              role="menuitem"
              onClick={() => setOpen(false)}
              className="block px-4 py-3 transition-colors hover:bg-charcoal/[0.05] focus-visible:bg-charcoal/[0.05]"
            >
              <span className="block text-sm font-medium text-charcoal">{option.title}</span>
              <span className="mt-0.5 block text-xs leading-relaxed text-muted">{option.text}</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  )
}

/** A link in a dropdown: external ones open in a new tab. */
function EntryLink({ entry, onClick, className, children }: { entry: NavEntry; onClick?: () => void; className?: string; children: React.ReactNode }) {
  return entry.href ? (
    <a href={entry.href} target="_blank" rel="noopener noreferrer" role="menuitem" onClick={onClick} className={className}>
      {children}
    </a>
  ) : (
    <Link to={entry.to!} role="menuitem" onClick={onClick} className={className}>
      {children}
    </Link>
  )
}

/** A top-level group with a dropdown: opens on hover or click, closes on Escape or a click outside. */
function NavMenu({ label, entries }: { label: string; entries: NavEntry[] }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const timer = useRef<number>(0)
  const { pathname } = useLocation()

  useEffect(() => setOpen(false), [pathname])
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const id = `menu-${label.toLowerCase()}`
  return (
    <div
      ref={root}
      className="relative"
      onMouseEnter={() => {
        window.clearTimeout(timer.current)
        setOpen(true)
      }}
      onMouseLeave={() => {
        timer.current = window.setTimeout(() => setOpen(false), 140)
      }}
    >
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          'inline-flex items-center gap-1 px-3 py-2 text-[0.9rem] transition-colors duration-200',
          open ? 'text-charcoal' : 'text-charcoal/70 hover:text-charcoal',
        )}
      >
        {label}
        <Icon icon={ChevronDown} size={14} className={cn('transition-transform duration-200', open && 'rotate-180')} />
      </button>
      {open && (
        <div
          id={id}
          role="menu"
          aria-label={label}
          className="absolute left-1/2 top-full w-80 -translate-x-1/2 pt-3"
        >
          <div className="border border-charcoal/15 bg-white p-2 shadow-[0_16px_40px_-16px_rgba(32,32,32,0.35)]">
            {entries.map((entry) => (
              <EntryLink
                key={entry.label}
                entry={entry}
                onClick={() => setOpen(false)}
                className="block px-4 py-3 transition-colors hover:bg-charcoal/[0.05] focus-visible:bg-charcoal/[0.05]"
              >
                <span className="block text-sm font-medium text-charcoal">{entry.label}</span>
                {entry.text && <span className="mt-0.5 block text-xs leading-relaxed text-muted">{entry.text}</span>}
              </EntryLink>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

export function Navigation() {
  const [open, setOpen] = useState(false)
  const [scrolled, setScrolled] = useState(false)
  const close = () => setOpen(false)
  // Signed in already: straight to the dashboard. Otherwise: sign in, as a user or a developer.
  const [signedIn] = useState(() => loadSession() !== null)

  // A touch more solid once the page scrolls under it.
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  useEffect(() => {
    if (!open) return

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    const desktop = window.matchMedia('(min-width: 1024px)')
    const onBreakpoint = () => desktop.matches && setOpen(false)

    document.addEventListener('keydown', onKeyDown)
    desktop.addEventListener('change', onBreakpoint)
    document.body.style.overflow = 'hidden'

    return () => {
      document.removeEventListener('keydown', onKeyDown)
      desktop.removeEventListener('change', onBreakpoint)
      document.body.style.overflow = ''
    }
  }, [open])

  return (
    <>
      <header className="fixed inset-x-0 top-0 z-50">
        <div
          className={cn(
            'text-charcoal transition-shadow duration-300 [--tone-accent:var(--color-orange-deep)]',
            bar,
            scrolled && 'shadow-[0_8px_24px_-16px_rgba(32,32,32,0.3)]',
          )}
        >
          <div className="mx-auto flex h-[4.5rem] max-w-[90rem] items-center gap-6 px-6 md:px-10 lg:grid lg:grid-cols-[1fr_auto_1fr] lg:px-16">
            <Link to="/" onClick={close} aria-label="Oryne, home" className="shrink-0 text-[0.9375rem]">
              <Wordmark />
            </Link>

            <nav aria-label="Primary" className="hidden items-center gap-1 lg:flex">
              {navItems.map((item) =>
                item.menu ? (
                  <NavMenu key={item.label} label={item.label} entries={item.menu} />
                ) : (
                  <NavLink
                    key={item.to}
                    to={item.to!}
                    end
                    className={({ isActive }) =>
                      cn(
                        'px-3 py-2 text-[0.9rem] transition-colors duration-200',
                        isActive ? 'text-charcoal' : 'text-charcoal/70 hover:text-charcoal',
                      )
                    }
                  >
                    {item.label}
                  </NavLink>
                ),
              )}
            </nav>

            <div className="ml-auto flex items-center gap-2 lg:justify-self-end">
              {signedIn ? (
                <Link
                  to="/app"
                  className="px-3 py-2 text-sm text-charcoal/70 transition-colors hover:text-charcoal max-lg:hidden"
                >
                  Dashboard
                </Link>
              ) : (
                <SignInMenu />
              )}
              <Button to={CONNECT_PATH} variant="accent" size="sm" className="max-lg:hidden">
                Connect agent
              </Button>
              <button
                type="button"
                className="flex h-10 items-center justify-center border border-charcoal px-3 hover:bg-charcoal/[0.06] lg:hidden"
                aria-label={open ? 'Close menu' : 'Open menu'}
                aria-expanded={open}
                aria-controls="mobile-menu"
                onClick={() => setOpen((value) => !value)}
              >
                <Icon icon={open ? X : Menu} size={22} />
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Full-screen menu below the floating bar; the page behind it doesn't scroll. */}
      {open && (
        <div id="mobile-menu" className="tone-navy fixed inset-0 z-40 overflow-y-auto pt-[4.5rem] lg:hidden">
          <div className="flex min-h-full flex-col px-6 pb-10 pt-4 md:px-10">
            <nav aria-label="Mobile">
              <ul>
                {navItems.map((item) => (
                  <li key={item.label} className="border-b border-line py-5">
                    {item.menu ? (
                      <>
                        <p className="type-label text-cream/55">{item.label}</p>
                        <ul className="mt-3 space-y-1">
                          {item.menu.map((entry) => (
                            <li key={entry.label}>
                              {entry.href ? (
                                <a href={entry.href} target="_blank" rel="noopener noreferrer" onClick={close} className="block py-1.5 text-2xl font-semibold tracking-[-0.03em] text-cream">
                                  {entry.label}
                                </a>
                              ) : (
                                <Link to={entry.to!} onClick={close} className="block py-1.5 text-2xl font-semibold tracking-[-0.03em] text-cream">
                                  {entry.label}
                                </Link>
                              )}
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : (
                      <NavLink to={item.to!} end onClick={close} className="block text-2xl font-semibold tracking-[-0.03em] text-cream">
                        {item.label}
                      </NavLink>
                    )}
                  </li>
                ))}
              </ul>
            </nav>
            <div className="mt-auto grid gap-3 pt-10" onClick={close}>
              <Button to={CONNECT_PATH} variant="accent" className="w-full">
                Connect agent
              </Button>
              {signedIn ? (
                <Button to="/app" variant="outlineLight" className="w-full">
                  Dashboard
                </Button>
              ) : (
                signInOptions.map((option) => (
                  <Button key={option.to} to={option.to} variant="outlineLight" className="w-full">
                    Sign in {option.title.toLowerCase()}
                  </Button>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
