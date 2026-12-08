import { InputHTMLAttributes, forwardRef, useId } from 'react'

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string
  error?: string
  fullWidth?: boolean
  /** Fully rounded, as on the login and sign-up pages; elsewhere fields use the softer app radius. */
  pill?: boolean
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ label, error, fullWidth = false, pill = false, id, className = '', ...props }, ref) => {
    const defaultId = useId()
    const inputId = id || defaultId
    const errorId = error ? `${inputId}-error` : undefined
    return (
      <div className={`${fullWidth ? 'w-full' : ''}`}>
        {label && (
          <label htmlFor={inputId} className="block text-sm font-semibold text-muted mb-2">
            {label}
          </label>
        )}
        <input
          ref={ref}
          id={inputId}
          aria-invalid={!!error}
          aria-describedby={errorId}
          className={`
            input-mobile w-full
            bg-white text-fg
            border border-border
            ${pill ? 'rounded-[40px]' : 'rounded-lg'}
            focus:outline-none focus:border-primary focus:ring-2 focus:ring-focus-ring/35
            transition-all duration-200
            disabled:opacity-50 disabled:cursor-not-allowed
            placeholder:text-muted-soft
            ${error ? 'border-danger focus:border-danger' : ''}
            ${className}
          `}
          {...props}
        />
        {error && (
          <p id={errorId} className="mt-1 text-sm text-red-600">
            {error}
          </p>
        )}
      </div>
    )
  },
)

Input.displayName = 'Input'

interface TextareaProps extends InputHTMLAttributes<HTMLTextAreaElement> {
  label?: string
  error?: string
  rows?: number
  fullWidth?: boolean
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ label, error, rows = 4, fullWidth = false, id, className = '', ...props }, ref) => {
    const defaultId = useId()
    const inputId = id || defaultId
    const errorId = error ? `${inputId}-error` : undefined
    return (
      <div className={`${fullWidth ? 'w-full' : ''}`}>
        {label && (
          <label htmlFor={inputId} className="block text-sm font-semibold text-muted mb-2">
            {label}
          </label>
        )}
        <textarea
          ref={ref}
          id={inputId}
          rows={rows}
          aria-invalid={!!error}
          aria-describedby={errorId}
          className={`
            input-mobile w-full
            bg-white text-fg
            border border-border
            rounded-lg
            focus:outline-none focus:border-primary focus:ring-2 focus:ring-focus-ring/35
            transition-all duration-200
            disabled:opacity-50 disabled:cursor-not-allowed
            placeholder:text-muted-soft
            resize-none
            ${error ? 'border-danger focus:border-danger' : ''}
            ${className}
          `}
          {...props}
        />
        {error && (
          <p id={errorId} className="mt-1 text-sm text-red-600">
            {error}
          </p>
        )}
      </div>
    )
  },
)

Textarea.displayName = 'Textarea'

interface SelectProps extends InputHTMLAttributes<HTMLSelectElement> {
  label?: string
  error?: string
  options: { value: string; label: string }[]
  fullWidth?: boolean
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(
  ({ label, error, options, fullWidth = false, id, className = '', ...props }, ref) => {
    const defaultId = useId()
    const inputId = id || defaultId
    const errorId = error ? `${inputId}-error` : undefined
    return (
      <div className={`${fullWidth ? 'w-full' : ''}`}>
        {label && (
          <label htmlFor={inputId} className="block text-sm font-semibold text-muted mb-2">
            {label}
          </label>
        )}
        <select
          ref={ref}
          id={inputId}
          aria-invalid={!!error}
          aria-describedby={errorId}
          className={`
            input-mobile w-full
            bg-white text-fg
            border border-border
            rounded-lg
            focus:outline-none focus:border-primary focus:ring-2 focus:ring-focus-ring/35
            transition-all duration-200
            disabled:opacity-50 disabled:cursor-not-allowed
            ${error ? 'border-danger focus:border-danger' : ''}
            ${className}
          `}
          {...props}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        {error && (
          <p id={errorId} className="mt-1 text-sm text-red-600">
            {error}
          </p>
        )}
      </div>
    )
  },
)

Select.displayName = 'Select'
