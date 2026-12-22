import { useId } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";

interface RecipientsFieldProps {
  legend: string;
  hint: string;
  /** All of the customer's addresses, the main one first. */
  addresses: string[];
  /** The ones the email goes to. */
  value: string[];
  onChange: (value: string[]) => void;
}

/** Which of a customer's addresses an email goes to. The last ticked one stays ticked. */
export function RecipientsField({
  legend,
  hint,
  addresses,
  value,
  onChange,
}: RecipientsFieldProps) {
  const id = useId();
  return (
    <fieldset className="space-y-2">
      <legend className="text-xs font-medium">{legend}</legend>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {addresses.map((address, i) => {
          const checked = value.includes(address);
          return (
            <div key={address} className="flex min-w-0 items-center gap-2">
              <Checkbox
                id={`${id}-${i}`}
                checked={checked}
                disabled={checked && value.length === 1}
                onCheckedChange={(on) =>
                  onChange(addresses.filter((a) => (a === address ? on : value.includes(a))))
                }
              />
              <Label htmlFor={`${id}-${i}`} className="min-w-0 font-normal break-all">
                {address}
              </Label>
            </div>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </fieldset>
  );
}
