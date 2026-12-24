import { useCallback, useRef, useState } from "react";

interface Shown {
  id: string | undefined;
  key: number;
}

/** The form for an address: the one that is there stays only for the record it `made`. */
export function nextForm(shown: Shown, id: string | undefined, made: string | null): Shown {
  if (shown.id === id) return shown;
  return { id, key: id && id === made ? shown.key : shown.key + 1 };
}

/**
 * Which form an address shows. Another record gets a form of its own: in the
 * one before, it would be saved over what that one holds. Only the record a new
 * form made stays in it. `key` belongs on the form, and the form tells
 * `onCreated` which record it made.
 */
export function useOwnForm(id: string | undefined) {
  const [shown, setShown] = useState<Shown>({ id, key: 0 });
  const madeRef = useRef<string | null>(null);
  const next = nextForm(shown, id, madeRef.current);
  if (next !== shown) {
    if (next.key !== shown.key) madeRef.current = null;
    setShown(next);
  }
  const onCreated = useCallback((made: string) => {
    madeRef.current = made;
  }, []);
  return { key: shown.key, onCreated };
}
