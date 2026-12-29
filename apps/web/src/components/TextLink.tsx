import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { cn } from '../lib/cn'

type TextLinkProps = {
  children: ReactNode
  /** Internal route. */
  to?: string
  /** External, mailto or in-page anchor. */
  href?: string
  className?: string
}

export function TextLink({ children, to, href, className }: TextLinkProps) {
  const classes = cn(
    'inline-flex h-10 items-center justify-center gap-2 border border-current/35 px-5 text-[0.8125rem] font-semibold tracking-[-0.005em] whitespace-nowrap transition-colors duration-300 ease-quiet hover:border-current hover:bg-current/10',
    className,
  )

  if (to) {
    return (
      <Link to={to} className={classes}>
        {children}
      </Link>
    )
  }

  return (
    <a href={href} className={classes}>
      {children}
    </a>
  )
}
