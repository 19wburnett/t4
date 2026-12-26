import { type RefObject, useEffect, useRef } from "react";

/**
 * False once what started some work is gone from the screen, so an email that took a while to
 * arrive does not turn up where nobody waits for it any more.
 */
export function useStillOpen(): Readonly<RefObject<boolean>> {
  const isOpen = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only leaving the screen says so
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);
  return isOpen;
}
