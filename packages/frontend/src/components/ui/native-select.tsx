import * as React from "react"
import { cn } from "@/lib/utils"

/**
 * The dropdown for a short list: a native select drawn like the other fields
 * (the form-select class), which phones open in their own picker. A long list
 * to search uses SearchSelect, whose field looks the same.
 */
function NativeSelect({ className, ...props }: React.ComponentProps<"select">) {
  return (
    <select
      data-slot="native-select"
      className={cn("form-select", className)}
      {...props}
    />
  )
}

export { NativeSelect }
