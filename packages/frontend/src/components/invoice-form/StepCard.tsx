import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface StepCardProps {
  step: number;
  done: boolean;
  title: string;
  titleId: string;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}

/** A numbered form section; the number turns into a check once the step is filled in. */
export function StepCard({
  step,
  done,
  title,
  titleId,
  aside,
  children,
  className,
}: StepCardProps) {
  return (
    <section
      aria-labelledby={titleId}
      className={cn("rounded-lg border border-border bg-card p-4 text-sm", className)}
    >
      <div className="mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <span
          aria-hidden="true"
          className={cn(
            "flex size-[22px] shrink-0 items-center justify-center rounded-full text-xs font-semibold",
            done ? "bg-success-soft text-success" : "bg-brand text-brand-foreground",
          )}
        >
          {done ? <Check className="size-3.5" strokeWidth={3} /> : step}
        </span>
        <h2 id={titleId} className="text-[15px] leading-[22px] font-semibold">
          {title}
        </h2>
        {aside && (
          <div className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
            {aside}
          </div>
        )}
      </div>
      {children}
    </section>
  );
}
