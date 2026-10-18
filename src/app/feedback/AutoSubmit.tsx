"use client";

import { useEffect, useRef } from "react";

/** Submits the surrounding answer form once, so a click in the email is the only click needed. */
export function AutoSubmit() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    ref.current?.closest("form")?.requestSubmit();
  }, []);
  return <span ref={ref} hidden />;
}
