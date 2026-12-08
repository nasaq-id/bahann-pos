import { HTMLAttributes, forwardRef } from 'react'

interface CardProps extends HTMLAttributes<HTMLDivElement> {
  variant?: 'default' | 'elevated' | 'flat'
  padding?: 'none' | 'sm' | 'md' | 'lg'
}

export const Card = forwardRef<HTMLDivElement, CardProps>(
  ({ children, variant = 'default', padding = 'md', className = '', ...props }, ref) => {
    const baseStyles = `
      glass-surface bg-white rounded-xl p-4 lg:p-6
      transition-all duration-200
    `

    const variantStyles = {
      default: `
        border border-border
      `,
      elevated: `
        border border-border-strong shadow-[0_1px_2px_rgba(23,32,29,0.05)]
      `,
      flat: `
        border border-border
      `,
    }

    const paddingStyles = {
      none: '!p-0',
      sm: '!p-3',
      md: '',
      lg: '!p-3 sm:!p-3 md:p-6 md:!p-4 md:p-8',
    }

    return (
      <div
        ref={ref}
        className={`${baseStyles} ${variantStyles[variant]} ${paddingStyles[padding]} ${className}`}
        {...props}
      >
        {children}
      </div>
    )
  },
)

Card.displayName = 'Card'

export const CardHeader = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  ({ children, className = '', ...props }, ref) => {
    return (
      <div ref={ref} className={`mb-2 md:mb-4 ${className}`} {...props}>
        {children}
      </div>
    )
  },
)

CardHeader.displayName = 'CardHeader'

export const CardTitle = forwardRef<HTMLHeadingElement, HTMLAttributes<HTMLHeadingElement>>(
  ({ children, className = '', ...props }, ref) => {
    return (
      <h3 ref={ref} className={`text-base md:text-xl font-bold text-fg ${className}`} {...props}>
        {children}
      </h3>
    )
  },
)

CardTitle.displayName = 'CardTitle'

export const CardBody = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  ({ children, className = '', ...props }, ref) => {
    return (
      <div ref={ref} className={`${className}`} {...props}>
        {children}
      </div>
    )
  },
)

CardBody.displayName = 'CardBody'
