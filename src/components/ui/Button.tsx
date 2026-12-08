import { ButtonHTMLAttributes, ReactNode, forwardRef } from 'react'
import { Loader2 } from 'lucide-react'

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** primary: the one thing a page or dialog is for · outline: other actions · secondary: in-card actions ·
   *  danger: destructive confirmations · ghost: text-only inline actions */
  variant?: 'primary' | 'secondary' | 'outline' | 'danger' | 'ghost'
  /** sm 40px · md 44px (40px on desktop) · lg 48px (cashier surfaces) · xl 56px (pay / confirm) · icon square */
  size?: 'sm' | 'md' | 'lg' | 'xl' | 'icon'
  fullWidth?: boolean
  /** Shows a spinner and marks the button busy; the label stays so the width does not jump. */
  loading?: boolean
  iconLeft?: ReactNode
}

const sizeStyles = {
  sm: 'min-h-[40px] gap-1.5 px-4 py-2 text-sm',
  md: 'min-h-11 gap-2 px-4 py-2.5 text-sm lg:min-h-10 lg:px-6 lg:text-base',
  lg: 'min-h-[48px] gap-2 px-4 md:px-6 py-3 text-base lg:text-lg',
  xl: 'min-h-[56px] gap-2 px-6 py-3 text-base md:text-lg font-semibold',
  icon: 'h-11 w-11 md:h-10 md:w-10 shrink-0 p-0',
}

const variantStyles = {
  primary:
    'bg-primary text-white border border-primary-hover shadow-[0_1px_0_rgba(15,95,86,0.18)] hover:bg-primary-hover',
  secondary: 'glass-button bg-surface-soft text-muted border border-border hover:bg-surface-muted hover:text-fg',
  outline:
    'glass-button bg-white text-muted border border-border hover:border-hover-border hover:bg-surface-soft hover:text-primary',
  danger: 'bg-danger text-white border border-danger-hover hover:bg-danger-hover',
  ghost: 'bg-transparent text-primary border border-transparent hover:bg-primary-soft',
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      children,
      variant = 'primary',
      size = 'md',
      fullWidth = false,
      loading = false,
      iconLeft,
      className = '',
      disabled,
      ...props
    },
    ref,
  ) => {
    const base =
      'inline-flex items-center justify-center cursor-pointer font-medium rounded-full transition-colors duration-200 ' +
      'focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-white ' +
      'disabled:opacity-50 disabled:cursor-not-allowed disabled:shadow-none'
    return (
      <button
        ref={ref}
        className={`${base} ${sizeStyles[size]} ${variantStyles[variant]} ${fullWidth ? 'w-full' : ''} ${className}`}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        {...props}
      >
        {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : iconLeft}
        {children}
      </button>
    )
  },
)

Button.displayName = 'Button'
