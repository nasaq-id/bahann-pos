interface StepperInputProps {
  label: string
  sub?: string
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
  accent?: 'blue' | 'red' | 'green'
}

const accentStyles = {
  blue: {
    ring: 'border-blue-300',
    btn: 'hover:bg-blue-50 text-blue-500',
  },
  red: {
    ring: 'border-red-300',
    btn: 'hover:bg-red-50 text-red-500',
  },
  green: {
    ring: 'border-green-300',
    btn: 'hover:bg-green-50 text-green-500',
  },
}

export function StepperInput({ label, sub, value, onChange, min = 0, max, accent = 'blue' }: StepperInputProps) {
  const { ring, btn } = accentStyles[accent]

  const decrement = () => onChange(Math.max(min, value - 1))
  const increment = () => onChange(max !== undefined ? Math.min(max, value + 1) : value + 1)

  return (
    <div className="flex flex-col items-center gap-1.5">
      <span className="text-xs font-semibold text-gray-600 tracking-wide uppercase">{label}</span>
      <div className={`flex items-center border-2 ${ring} rounded-xl overflow-hidden bg-white`}>
        <button
          type="button"
          onClick={decrement}
          className={`w-9 h-11 flex items-center justify-center font-bold text-xl transition-colors ${btn}`}
        >
          −
        </button>
        <input
          type="number"
          value={value}
          onChange={(e) => {
            const n = parseInt(e.target.value)
            if (isNaN(n)) {
              onChange(min)
              return
            }
            const clamped = max !== undefined ? Math.min(max, Math.max(min, n)) : Math.max(min, n)
            onChange(clamped)
          }}
          min={min}
          max={max}
          className="w-14 h-11 text-center font-bold text-gray-900 bg-transparent border-0 outline-none text-lg [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        />
        <button
          type="button"
          onClick={increment}
          className={`w-9 h-11 flex items-center justify-center font-bold text-xl transition-colors ${btn}`}
        >
          +
        </button>
      </div>
      {sub && <span className="text-xs text-gray-400">{sub}</span>}
    </div>
  )
}
