import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { type Navigator, type To, UNSAFE_NavigationContext, useLocation } from "react-router-dom";

/** Where a navigation is going. */
export interface LeaveTarget {
  pathname: string;
  search: string;
  hash: string;
}

interface Guard {
  /** Whether going to `to` loses the changes. `to` is null when it is not known, as with navigate(-1). */
  blocks: (to: LeaveTarget | null) => boolean;
  /** Asks the user, and calls `leave` if they agree to lose the changes. */
  ask: (leave: () => void) => void;
}

// The forms that have unsaved changes, newest last. The newest one that a
// navigation would lose asks, and its answer covers the others.
const guards: Guard[] = [];
let uninstall: (() => void) | null = null;

function guardFor(to: LeaveTarget | null): Guard | null {
  for (let i = guards.length - 1; i >= 0; i--) {
    if (guards[i].blocks(to)) return guards[i];
  }
  return null;
}

/** The browser history position React Router keeps in history.state. */
function historyIndex(): number | null {
  const idx = (window.history.state as { idx?: unknown } | null)?.idx;
  return typeof idx === "number" ? idx : null;
}

function targetOf(to: To): LeaveTarget {
  if (typeof to === "string") {
    const url = new URL(to, window.location.href);
    return { pathname: url.pathname, search: url.search, hash: url.hash };
  }
  return {
    pathname: to.pathname ?? window.location.pathname,
    search: to.search ?? "",
    hash: to.hash ?? "",
  };
}

// Where the browser is in its history while a guard is up, so a blocked back
// or forward can be undone.
let index: number | null = null;
// A confirmed back or forward, which the router must see.
let passNextPop = false;
// The step back to the form after a blocked back or forward, which it must not.
let swallowNextPop = false;

/**
 * The browser's back and forward buttons. Listeners on window run in the
 * order they were added, so this one has to be added before the router adds
 * its own: App imports this module for that. It can then keep a blocked move
 * from the router, which never re-renders the page.
 */
function onPopState(e: PopStateEvent) {
  if (swallowNextPop) {
    swallowNextPop = false;
    e.stopImmediatePropagation();
    return;
  }
  const next = historyIndex();
  if (passNextPop || guards.length === 0) {
    passNextPop = false;
    index = next;
    return;
  }
  const { pathname, search, hash } = window.location;
  const guard = guardFor({ pathname, search, hash });
  if (!guard || index === null || next === null || next === index) {
    index = next;
    return;
  }
  // Go back to the form, and make the move again only if the user agrees to
  // lose the changes.
  e.stopImmediatePropagation();
  const delta = next - index;
  swallowNextPop = true;
  window.history.go(-delta);
  guard.ask(() => {
    passNextPop = true;
    window.history.go(delta);
  });
}

/** Closing or reloading the tab: the browser asks its own question. */
function onBeforeUnload(e: BeforeUnloadEvent) {
  if (guards.length === 0) return;
  e.preventDefault();
  // Older browsers ask only when returnValue is set.
  e.returnValue = true;
}

if (typeof window !== "undefined") {
  window.addEventListener("popstate", onPopState);
  window.addEventListener("beforeunload", onBeforeUnload);
}

/**
 * Sends the router's own navigations (links, the sidebar, navigate()) past
 * the guards. React Router's useBlocker would do this but needs a data
 * router, and the app renders a BrowserRouter.
 */
function install(nav: Navigator): () => void {
  const { push, replace, go } = nav;
  index = historyIndex();

  const pass = (to: LeaveTarget | null, run: () => void) => {
    const guard = guardFor(to);
    if (guard) guard.ask(run);
    else run();
  };

  nav.push = (to, state, opts) =>
    pass(targetOf(to), () => {
      push(to, state, opts);
      index = historyIndex();
    });
  nav.replace = (to, state, opts) =>
    pass(targetOf(to), () => {
      replace(to, state, opts);
      index = historyIndex();
    });
  nav.go = (delta) =>
    pass(null, () => {
      passNextPop = true;
      go(delta);
    });

  return () => {
    nav.push = push;
    nav.replace = replace;
    nav.go = go;
  };
}

/**
 * Keeps a form with unsaved changes from being left by mistake. While `dirty`,
 * links, the sidebar, Cancel and the browser's back and forward buttons wait
 * for the user to agree to lose the changes, and closing or reloading the tab
 * asks the browser's own question.
 *
 * Moves within the same page (the search or hash) always go through; `allow`
 * lets more through, such as the other tabs of a page that keeps its state.
 * Pass `dirty && !saving` so the move after a save is not held up.
 */
export function useUnsavedChanges(dirty: boolean, allow?: (to: LeaveTarget) => boolean) {
  const { navigator } = useContext(UNSAFE_NavigationContext);
  const { pathname } = useLocation();
  const [pending, setPending] = useState<(() => void) | null>(null);
  const here = useRef(pathname);
  const allowRef = useRef(allow);
  here.current = pathname;
  allowRef.current = allow;

  useEffect(() => {
    if (!dirty) return;
    const guard: Guard = {
      blocks: (to) =>
        to === null || (to.pathname !== here.current && !(allowRef.current?.(to) ?? false)),
      ask: (leave) => setPending(() => leave),
    };
    if (guards.length === 0) uninstall = install(navigator);
    guards.push(guard);
    return () => {
      guards.splice(guards.indexOf(guard), 1);
      if (guards.length === 0) {
        uninstall?.();
        uninstall = null;
      }
    };
  }, [dirty, navigator]);

  return {
    /** A navigation is waiting for the user's answer. */
    asking: pending !== null,
    /** Stay on the form; the navigation is dropped. */
    stay: () => setPending(null),
    /** Lose the changes and make the navigation. */
    leave: () => {
      setPending(null);
      pending?.();
    },
  };
}

/**
 * Whether a form's values differ from their saved state: the first values of
 * a new record, or what `markSaved` was given last, such as the record once it
 * has loaded.
 */
export function useDirty<T>(value: T) {
  const json = JSON.stringify(value);
  const [saved, setSaved] = useState(json);
  const markSaved = useCallback((next: T) => setSaved(JSON.stringify(next)), []);
  return { dirty: json !== saved, markSaved };
}
