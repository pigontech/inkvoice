import type { ComponentProps } from "react";
import { Input } from "@/components/ui/input";
import { appCodeDigits, isAppCode } from "@/lib/two-factor";
import { cn } from "@/lib/utils";

interface AppCodeInputProps extends Omit<ComponentProps<typeof Input>, "value" | "onChange"> {
  value: string;
  onValueChange: (code: string) => void;
  /** All six digits are there, typed, pasted or filled in by the phone. */
  onComplete: (code: string) => void;
}

/** The field for the six digits from an authenticator app. */
export function AppCodeInput({
  value,
  onValueChange,
  onComplete,
  className,
  ...props
}: AppCodeInputProps) {
  return (
    <Input
      {...props}
      value={value}
      onChange={(e) => {
        const code = appCodeDigits(e.target.value);
        if (code === value) return;
        onValueChange(code);
        if (isAppCode(code)) onComplete(code);
      }}
      inputMode="numeric"
      autoComplete="one-time-code"
      className={cn("h-10 text-center font-mono text-lg tracking-[0.3em] md:text-lg", className)}
    />
  );
}
