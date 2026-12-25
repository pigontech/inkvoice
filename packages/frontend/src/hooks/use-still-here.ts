import { useCallback, useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";

/**
 * Tells whether somebody is still on the page that asks. A late answer asks it
 * before it takes them elsewhere. The address alone tells too little: a new form
 * has the one of the form before it. Being on the screen does too: a page that was
 * left stays there while the code of the next one is on its way, but the address
 * changes at once.
 */
export function useStillHere(): () => boolean {
  const { pathname } = useLocation();
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  return useCallback(() => shown.current && window.location.pathname === pathname, [pathname]);
}
