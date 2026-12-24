import { useState } from "react";

/**
 * Runs an action unless one with the same name is running. `onChange` gets the
 * names of those. An action that goes to another page gives "leaving": its
 * button stays off until that page is there.
 */
export function oneAtATime(onChange: (running: ReadonlySet<string>) => void) {
  const running = new Set<string>();
  return async (name: string, action: () => Promise<unknown>) => {
    if (running.has(name)) return;
    running.add(name);
    onChange(new Set(running));
    let outcome: unknown;
    try {
      outcome = await action();
    } finally {
      if (outcome !== "leaving") {
        running.delete(name);
        onChange(new Set(running));
      }
    }
  };
}

/**
 * For buttons that must not do their work twice: a second click does nothing
 * while the first one runs, also when it comes before the next render.
 * `running` has the names of what runs, for the look of their buttons.
 */
export function useOneAtATime() {
  const [running, setRunning] = useState<ReadonlySet<string>>(new Set());
  const [run] = useState(() => oneAtATime(setRunning));
  return { running, run };
}
