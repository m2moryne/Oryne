import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { cn } from '../lib/cn'
import { Icon } from './Icon'

type ButtonProps = {
  children: ReactNode
  variant?: 'primary' | 'accent' | 'light' | 'stellar' | 'outline' | 'outlineLight'
  size?: 'sm' | 'md'
  /** Trailing icon; nudges forward on hover. */
  icon?: LucideIcon
  /** Leading icon; stays put. */
  leadingIcon?: LucideIcon
  /** Internal route. Renders a router link. */
  to?: string
  type?: 'button' | 'submit'
  onClick?: () => void
  disabled?: boolean
  className?: string
}

const variants = {
  primary: 'border-charcoal bg-charcoal text-cream hover:border-orange-deep hover:bg-orange-deep',
  /** The call to action: orange, as on oryne.org. */
  accent: 'border-orange bg-orange text-ink hover:border-orange-deep hover:bg-orange-deep hover:text-white',
  /** Orange on dark surfaces too, so it works as the call to action there. */
  light: 'border-orange bg-orange text-ink hover:border-orange-deep hover:bg-orange-deep hover:text-white',
  /** Stellar yellow, for actions tied to the network. */
  stellar: 'border-stellar bg-stellar text-ink hover:border-ink hover:bg-ink hover:text-stellar',
  outline: 'border-charcoal/30 bg-transparent text-charcoal hover:border-charcoal hover:bg-charcoal hover:text-cream',
  /** Outline for dark surfaces, beside an orange button. */
  outlineLight: 'border-cream/40 bg-transparent text-cream hover:border-cream hover:bg-cream hover:text-ink',
}

const sizes = {
  sm: 'h-10 px-5 text-[0.8125rem]',
  md: 'h-[3.25rem] px-7 text-sm',
}

export function Button({
  children,
  variant = 'primary',
  size = 'md',
  icon,
  leadingIcon,
  to,
  type = 'button',
  onClick,
  disabled,
  className,
}: ButtonProps) {
  const classes = cn(
    'group inline-flex shrink-0 items-center justify-center gap-3 border font-semibold tracking-[-0.005em] whitespace-nowrap transition-colors duration-300 ease-quiet disabled:pointer-events-none disabled:opacity-45',
    variants[variant],
    sizes[size],
    className,
  )

  const content = (
    <>
      {leadingIcon && <Icon icon={leadingIcon} size={16} />}
      {children}
      {icon && (
        <Icon
          icon={icon}
          size={16}
          className="transition-transform duration-300 ease-quiet group-hover:translate-x-1"
        />
      )}
    </>
  )

  if (to) {
    return (
      <Link to={to} onClick={onClick} className={classes}>
        {content}
      </Link>
    )
  }

  return (
    <button type={type} onClick={onClick} disabled={disabled} className={classes}>
      {content}
    </button>
  )
}
