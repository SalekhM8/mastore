"use client";

import type { ComponentProps, ReactNode } from "react";
import { useFormStatus } from "react-dom";

/**
 * A submit button that shows it is working: while its form is submitting it is disabled and shows a
 * spinner (or `pending` text), so a second press can never send the form twice.
 */
export function SubmitButton({
  children,
  pending,
  className = "",
  ...props
}: ComponentProps<"button"> & { pending?: ReactNode }) {
  const status = useFormStatus();
  const busy = status.pending;
  return (
    <button
      {...props}
      type="submit"
      disabled={busy || props.disabled}
      aria-busy={busy || undefined}
      className={`${className} ${busy ? "cursor-wait" : ""}`}
    >
      {busy ? (
        <>
          <span
            aria-hidden="true"
            className="inline-block h-4 w-4 flex-none animate-spin rounded-full border-2 border-current border-t-transparent"
          />
          {pending ?? children}
        </>
      ) : (
        children
      )}
    </button>
  );
}
