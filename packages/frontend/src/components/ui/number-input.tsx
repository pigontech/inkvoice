import * as React from "react"
import { useEffect, useRef, useState } from "react"
import { Input } from "@/components/ui/input"
import { readNumber } from "@/lib/read-number"
import { selectOnEntry } from "@/lib/select-on-entry"
import { cn, decimalMark } from "@/lib/utils"

interface NumberInputProps
  extends Omit<React.ComponentProps<"input">, "type" | "value" | "onChange" | "min" | "max" | "step"> {
  value: number | string | undefined | null
  onValueChange: (value: number) => void
  /** For an optional number: called when the field is left empty, which otherwise becomes `min`. */
  onEmpty?: () => void
  min?: number
  max?: number
  /** Rounds to exactly this many decimals and shows them all (2 shows 19.00). */
  decimals?: number
  /**
   * Rounds to at most this many decimals and shows no trailing zeros (3 shows 9.975 and 19).
   * With `decimals` too, it shows at least that many (2 and 6 show 19.00 and 0.025).
   */
  maxDecimals?: number
  allowNegative?: boolean
  integer?: boolean
  /** Reports the value while it is typed too, for totals that count along; else once the field is left. */
  live?: boolean
}

/**
 * What stays of the text while it is typed: digits, marks, and a minus in front
 * where one may be. A whole number ends at its first mark, which stays, so that
 * the 5 of "1.5" is not taken for a second digit.
 */
function sanitize(input: string, opts: { allowNegative: boolean; integer: boolean }): string {
  const minus = opts.allowNegative && /^[-\u2212]/.test(input) ? "-" : ""
  const rest = opts.integer ? (input.match(/\d+[.,]?/)?.[0] ?? "") : input.replace(/[^\d.,\s'\u2019]/g, "")
  return minus + rest
}

/** The value with the decimal mark that amounts have on screen. */
function formatForDisplay(
  value: number | string | undefined | null,
  decimals?: number,
  maxDecimals?: number,
): string {
  return plainNumber(value, decimals, maxDecimals).replace(".", decimalMark())
}

function plainNumber(
  value: number | string | undefined | null,
  decimals?: number,
  maxDecimals?: number,
): string {
  if (value === undefined || value === null || value === "") return ""
  const num = typeof value === "string" ? parseFloat(value) : value
  if (Number.isNaN(num)) return ""
  if (maxDecimals !== undefined) {
    const shown = String(parseFloat(num.toFixed(maxDecimals)))
    const places = shown.split(".")[1]?.length ?? 0
    return decimals !== undefined && places < decimals ? num.toFixed(decimals) : shown
  }
  if (decimals !== undefined) return num.toFixed(decimals)
  return String(num)
}

/** True while a `live` field is being typed in, so a page that saves by itself can wait for the end. */
function isTypingNumber(): boolean {
  return document.querySelector("[data-typing]") !== null
}

function NumberInput({
  value,
  onValueChange,
  onEmpty,
  min = 0,
  max,
  decimals,
  maxDecimals,
  allowNegative = false,
  integer = false,
  live = false,
  className,
  onFocus: onFocusProp,
  onBlur: onBlurProp,
  onKeyDown: onKeyDownProp,
  ...props
}: NumberInputProps) {
  const isFocused = useRef(false)
  const [entry] = useState(selectOnEntry)
  const [typing, setTyping] = useState(false)
  const shown = formatForDisplay(value, decimals, maxDecimals)
  const [displayValue, setDisplayValue] = useState(shown)

  useEffect(() => {
    if (!isFocused.current) setDisplayValue(shown)
  }, [value, shown])

  const handleFocus = (e: React.FocusEvent<HTMLInputElement>) => {
    isFocused.current = true
    entry.entered(e.target)
    onFocusProp?.(e)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    entry.keyPressed(e.currentTarget)
    onKeyDownProp?.(e)
  }

  const rounded = (number: number) => {
    const places = maxDecimals ?? decimals
    return places === undefined ? number : parseFloat(number.toFixed(places))
  }

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = sanitize(e.target.value, { allowNegative, integer })
    setDisplayValue(raw)
    if (!live) return
    setTyping(true)
    // The lowest value waits until the field is left, as "0" may become 0.5, and so does one out of range.
    const typed = rounded(readNumber(raw))
    if (typed > min && (max === undefined || typed <= max)) onValueChange(typed)
  }

  const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    isFocused.current = false
    entry.left()
    setTyping(false)
    const parsed = readNumber(displayValue)
    if (onEmpty && (displayValue.trim() === "" || Number.isNaN(parsed))) {
      setDisplayValue("")
      onEmpty()
      onBlurProp?.(e)
      return
    }
    let final = Number.isNaN(parsed) ? min : parsed
    if (min !== undefined && final < min) final = min
    if (max !== undefined && final > max) final = max
    final = rounded(final)
    setDisplayValue(formatForDisplay(final, decimals, maxDecimals))
    onValueChange(final)
    onBlurProp?.(e)
  }

  return (
    <Input
      {...props}
      type="text"
      inputMode={integer ? "numeric" : "decimal"}
      className={cn("tabular-nums", className)}
      value={displayValue}
      data-typing={typing || undefined}
      onFocus={handleFocus}
      onKeyDown={handleKeyDown}
      onChange={handleChange}
      onBlur={handleBlur}
    />
  )
}

export { NumberInput, formatForDisplay, isTypingNumber, sanitize }
