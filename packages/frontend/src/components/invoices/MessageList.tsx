import { activityTime } from "@/lib/activity";
import { cn } from "@/lib/utils";

/** A message about an invoice, from the customer in the portal or from the business. */
export interface InvoiceMessage {
  id: string;
  author_type: string;
  author_name: string | null;
  body: string;
  created_at: string;
}

/** The messages about an invoice, oldest first. The labels say who is who to the reader. */
export function MessageList({
  messages,
  customerLabel,
  staffLabel,
}: {
  messages: InvoiceMessage[];
  customerLabel: string;
  staffLabel: string;
}) {
  return (
    <ul className="space-y-2">
      {messages.map((message) => {
        const staff = message.author_type === "staff";
        return (
          <li
            key={message.id}
            className={cn(
              "rounded-md border p-3 text-sm",
              staff ? "border-primary/20 bg-primary/5" : "bg-card",
            )}
          >
            <div className="mb-1 flex flex-wrap items-center justify-between gap-x-3 text-xs">
              <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
                {message.author_name}
                <span className="ml-1.5 text-muted-foreground">
                  · {staff ? staffLabel : customerLabel}
                </span>
              </span>
              <span className="text-muted-foreground tabular-nums">
                {activityTime(message.created_at)}
              </span>
            </div>
            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{message.body}</p>
          </li>
        );
      })}
    </ul>
  );
}
