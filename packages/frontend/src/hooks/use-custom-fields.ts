import { useEffect, useState } from "react";
import { api } from "@/api/client";
import type { CustomField } from "@/lib/custom-fields";

const NONE: CustomField[] = [];

/**
 * The custom fields of all places, archived ones too. Empty until they are
 * there, and when they can't be read: a form then keeps the values it has.
 */
export function useCustomFields(): CustomField[] {
  const [fields, setFields] = useState(NONE);
  useEffect(() => {
    let gone = false;
    const load = async () => {
      try {
        const { data } = await api.listCustomFields();
        if (!gone && data.length > 0) setFields(data);
      } catch {
        // The page works the same without them.
      }
    };
    load();
    return () => {
      gone = true;
    };
  }, []);
  return fields;
}
