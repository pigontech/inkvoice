import { useRef, useEffect, type ComponentProps } from "react"
import { cn } from "@/lib/utils"

interface CheckboxProps
  extends Omit<ComponentProps<"input">, "type" | "checked" | "onChange" | "ref"> {
  checked?: boolean
  indeterminate?: boolean
  onCheckedChange?: (checked: boolean) => void
}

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
    <input
      {...props}
      ref={ref}
      id={id}
      type="checkbox"
      data-slot="checkbox"
      checked={checked}
      disabled={disabled}
      onChange={(e) => onCheckedChange?.(e.target.checked)}
      className={cn(
        "size-4 shrink-0 cursor-pointer rounded-[4px] border border-input accent-foreground transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
    />
  )
}

export { Checkbox }
export type { CheckboxProps }
