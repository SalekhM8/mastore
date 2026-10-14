"use client";

import { useState } from "react";
import { Button } from "@/components/ui";

/** A value with a Copy button; if the clipboard is refused, the text is selected for the seller to copy. */
export function CopyText({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <code id="copy-value" className="field min-w-0 flex-1 select-all break-all font-mono text-[14px]">
        {value}
      </code>
      <Button
        type="button"
        tone="secondary"
        size="sm"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          } catch {
            const el = document.getElementById("copy-value");
            if (el) window.getSelection()?.selectAllChildren(el);
          }
        }}
      >
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}
