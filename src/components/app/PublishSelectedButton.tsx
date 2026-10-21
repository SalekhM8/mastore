"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui";
import { IconArrowRight } from "@/components/ui/icons";

/**
 * The submit button for Publish many. Counts the ticked listings in its form, so the number on the
 * button is what will be published.
 */
export function PublishSelectedButton({ initial }: { initial: number }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [count, setCount] = useState(initial);
  useEffect(() => {
    const form = ref.current?.form;
    if (!form) return;
    const recount = () => setCount(form.querySelectorAll<HTMLInputElement>('input[name="pairs"]:checked').length);
    recount();
    form.addEventListener("change", recount);
    return () => form.removeEventListener("change", recount);
  }, []);
  return (
    <Button ref={ref} type="submit" disabled={count === 0}>
      Publish {count} listing{count === 1 ? "" : "s"} <IconArrowRight size={18} />
    </Button>
  );
}
