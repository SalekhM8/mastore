import Image from "next/image";

/**
 * The ribbon M (docs/design/source/logo-original.png, cut out of its white background) and the
 * "Mastore" wordmark from the style guide: "Ma" in a light weight, "store" in bold italic.
 */
export function Mark({ size = 28 }: { size?: number }) {
  // The mark is 1066 × 633 (full resolution, so it stays sharp at hero size); `size` is its height.
  return (
    <Image
      src="/brand/mark.png"
      alt=""
      width={Math.round((size * 1066) / 633)}
      height={size}
      priority
      className="select-none"
      draggable={false}
      style={{ width: "auto", height: size }}
    />
  );
}

export function Wordmark({ size = 24, tone = "orange" }: { size?: number; tone?: "orange" | "cream" }) {
  const colour = tone === "orange" ? "text-orange-600" : "text-cream";
  return (
    <span className={`${colour} leading-none`} style={{ fontSize: size, letterSpacing: "-0.02em" }}>
      <span style={{ fontWeight: 300 }}>Ma</span>
      <span style={{ fontWeight: 700, fontStyle: "italic" }}>store</span>
    </span>
  );
}

export function Logo({ size = 24, mark = true }: { size?: number; mark?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2" role="img" aria-label="Mastore">
      {mark ? <Mark size={Math.round(size * 0.95)} /> : null}
      <Wordmark size={size} />
    </span>
  );
}
