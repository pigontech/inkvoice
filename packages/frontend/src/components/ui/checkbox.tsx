import { useRef, useEffect, type ComponentProps } from "react"
import { CheckIcon, MinusIcon } from "lucide-react"
import { cn } from "@/lib/utils"

interface CheckboxProps
  extends Omit<ComponentProps<"input">, "type" | "checked" | "onChange" | "ref"> {
  checked?: boolean
  indeterminate?: boolean
  onCheckedChange?: (checked: boolean) => void
}

/**
 * A native checkbox drawn in the app's colors: the box takes the field border,
 * and the brand fill with its own foreground when checked, as the Switch does.
 * `className` goes on the box, so it sizes and places it.
 */
function Checkbox({
  id,
  checked = false,
  indeterminate = false,
  onCheckedChange,
  disabled,
  className,
  ...props
}: CheckboxProps) {
  const ref = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (ref.current) {
      ref.current.indeterminate = indeterminate
    }
  }, [indeterminate])

  return (
    <span
      data-slot="checkbox"
      className={cn("relative inline-flex size-4 shrink-0 align-middle", className)}
    >
      <input
        {...props}
        ref={ref}
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onCheckedChange?.(e.target.checked)}
        className="peer m-0 size-full cursor-pointer appearance-none rounded-[4px] border border-input bg-background transition-colors outline-none checked:border-brand checked:bg-brand indeterminate:border-brand indeterminate:bg-brand focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive dark:bg-input/30 dark:checked:bg-brand dark:indeterminate:bg-brand"
      />
      <CheckIcon
        aria-hidden="true"
        strokeWidth={3}
        className="pointer-events-none absolute inset-0 m-auto size-[75%] text-brand-foreground opacity-0 peer-checked:opacity-100 peer-indeterminate:opacity-0"
      />
      <MinusIcon
        aria-hidden="true"
        strokeWidth={3}
        className="pointer-events-none absolute inset-0 m-auto size-[75%] text-brand-foreground opacity-0 peer-indeterminate:opacity-100"
      />
    </span>
  )
}

export { Checkbox }
export type { CheckboxProps }
