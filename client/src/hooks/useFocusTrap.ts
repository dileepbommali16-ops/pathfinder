import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "[href]",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "video[controls]",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

interface UseFocusTrapOptions {
  isOpen: boolean;
  containerRef: RefObject<HTMLElement | null>;
  initialFocusRef?: RefObject<HTMLElement | null>;
  onClose?: () => void;
}

function isElementVisible(el: HTMLElement): boolean {
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return false;
  return el.offsetParent !== null || style.position === "fixed";
}

/**
 * Traps keyboard Tab focus inside an open modal dialog (including native
 * shadow-DOM controls such as <video controls>), closes on Escape, and
 * restores focus to the previously focused element on close.
 */
export function useFocusTrap({
  isOpen,
  containerRef,
  initialFocusRef,
  onClose,
}: UseFocusTrapOptions): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) return;

    const prevFocused = document.activeElement as HTMLElement | null;
    let lastTabWasShift = false;

    const getFocusables = (): HTMLElement[] => {
      const container = containerRef.current;
      if (!container) return [];
      return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => {
          const isControlsVideo = el.tagName === "VIDEO" && el.hasAttribute("controls");
          return (isControlsVideo || el.tabIndex !== -1) && isElementVisible(el);
        }
      );
    };

    if (initialFocusRef?.current) {
      initialFocusRef.current.focus();
    } else {
      const focusables = getFocusables();
      (focusables[0] ?? containerRef.current)?.focus();
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onCloseRef.current?.();
        return;
      }
      if (e.key !== "Tab") return;

      lastTabWasShift = e.shiftKey;

      const container = containerRef.current;
      if (!container) return;

      const focusables = getFocusables();
      if (focusables.length === 0) {
        e.preventDefault();
        (initialFocusRef?.current ?? container).focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;

      // Allow native Tab traversal inside <video controls> shadow DOM;
      // handleFocusIn below wraps focus back inside the dialog once it exits.
      if (active?.tagName === "VIDEO" && active.hasAttribute("controls")) {
        return;
      }

      if (!active || !container.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };

    const handleFocusIn = (e: FocusEvent) => {
      const container = containerRef.current;
      if (!container) return;
      const target = e.target as Node | null;
      if (target && container.contains(target)) return;

      const focusables = getFocusables();
      if (focusables.length === 0) {
        (initialFocusRef?.current ?? container).focus();
        return;
      }
      (lastTabWasShift ? focusables[focusables.length - 1] : focusables[0]).focus();
    };

    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("focusin", handleFocusIn);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("focusin", handleFocusIn);
      prevFocused?.focus?.();
    };
  }, [isOpen, containerRef, initialFocusRef]);
}
