"use client";

import { useEffect, useState } from "react";
import { WelcomeArrow, WelcomeIcon } from "@/components/app/WelcomeIcons";
import { Mark } from "@/components/brand/Logo";
import { hasMarketplaceLogo, MarketplaceLogo } from "@/components/brand/MarketplaceLogo";
import { ChannelChip } from "@/components/ui";
import { type SetupStep, secondsLeft, setupSeconds } from "@/domain/setup-steps";

/**
 * "Let's get you fully synced": the orange banner with its countdown ring, and one card per step.
 * The steps come from the server (what is really connected, waiting and switched on); this only
 * ticks the clock. The clock runs from when the seller finished the welcome, or from page load.
 */

const R = 88;
const C = 2 * Math.PI * R;

function Chip({ step }: { step: SetupStep }) {
  if (step.kind === "connect" && step.channel)
    return hasMarketplaceLogo(step.channel) ? (
      <MarketplaceLogo channel={step.channel} size={30} />
    ) : (
      <ChannelChip channel={step.channel} />
    );
  if (step.kind === "connect-any") return <Mark size={20} />;
  return <WelcomeIcon name={step.kind === "review" ? "check" : "power"} size={26} strokeWidth={2} />;
}

export function SetupSteps({
  shop,
  steps,
  startedAt,
}: {
  shop: string;
  steps: readonly SetupStep[];
  /** ISO time the seller finished the welcome, if known. */
  startedAt: string | null;
}) {
  const total = setupSeconds(steps);
  const [left, setLeft] = useState(total);
  const done = steps.filter((s) => s.done).length;
  const allDone = done === steps.length;
  const current = steps.findIndex((s) => !s.done);

  useEffect(() => {
    const parsed = startedAt ? Date.parse(startedAt) : Number.NaN;
    const from = Number.isNaN(parsed) ? Date.now() : parsed;
    const tick = () => setLeft(secondsLeft(total, Date.now() - from));
    tick();
    if (allDone) return;
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [startedAt, total, allDone]);

  const clock = allDone ? "Done" : `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;

  return (
    <div className="mb-10">
      <section className="cta-banner cta-curve grid grid-cols-[1fr_auto] items-center gap-9 rounded-3xl px-11 py-10 max-[860px]:grid-cols-1 max-[860px]:p-7">
        <div className="relative z-10">
          <div className="text-[15px] font-medium text-cream">{shop || "Your shop"}</div>
          <h2 className="mt-1.5 mb-2.5 text-[clamp(34px,4vw,48px)] leading-[1.15] font-medium tracking-[-0.022em]">
            Let's get you <i className="font-bold">fully synced.</i>
          </h2>
          <p className="m-0 max-w-[48ch] text-cream">
            Do these in order. When the last one is ticked, every shop stays in step by itself.
          </p>
          <div
            className="mt-[26px] h-2.5 max-w-[560px] overflow-hidden rounded-[10px] bg-cream/30"
            role="progressbar"
            aria-label="Set-up progress"
            aria-valuemin={0}
            aria-valuemax={steps.length}
            aria-valuenow={done}
          >
            <i
              className="block h-full rounded-[10px] bg-cream transition-[width] duration-700 motion-reduce:transition-none"
              style={{ width: `${(done / steps.length) * 100}%` }}
            />
          </div>
          <div className="mt-2.5 text-[15px] font-medium text-cream">
            {allDone ? "All done. Mastore is keeping your shops in step." : `${done} of ${steps.length} done`}
          </div>
        </div>
        <div className="relative z-10 h-44 w-44 flex-none">
          <svg viewBox="0 0 200 200" aria-hidden="true" className="h-full w-full -rotate-90">
            <circle cx="100" cy="100" r={R} fill="none" strokeWidth="10" className="stroke-cream/30" />
            <circle
              cx="100"
              cy="100"
              r={R}
              fill="none"
              strokeWidth="10"
              strokeLinecap="round"
              className="stroke-cream transition-[stroke-dashoffset] duration-1000 ease-linear motion-reduce:transition-none"
              strokeDasharray={C}
              strokeDashoffset={C * (1 - (total ? left / total : 0))}
            />
          </svg>
          <div className="absolute inset-0 grid place-items-center text-center">
            <div>
              <b className="tnum block text-[42px] leading-none font-medium tracking-[-0.03em]">{clock}</b>
              <span className="mt-1.5 block t-small text-cream">to fully synced</span>
            </div>
          </div>
        </div>
      </section>

      <ol className="mt-6 flex list-none flex-col gap-3.5 p-0">
        {steps.map((s, i) => {
          const state = s.done ? "done" : i === current ? "now" : "wait";
          const external = s.href.startsWith("/connect/");
          return (
            <li
              key={s.key}
              className={`card grid grid-cols-[56px_1fr_auto] items-center gap-5 px-6 py-[22px] transition-[border-color,box-shadow,opacity] duration-300 max-[860px]:grid-cols-[48px_1fr] max-[860px]:gap-3.5 ${
                state === "now" ? "border-orange-600 shadow-[0_0_0_4px_var(--color-orange-100),var(--shadow-lift)]" : ""
              } ${state === "wait" ? "opacity-60" : ""}`}
            >
              <div
                className={`grid h-14 w-14 place-items-center rounded-2xl max-[860px]:h-12 max-[860px]:w-12 ${s.done ? "bg-ok-tint" : "bg-orange-100"}`}
              >
                <Chip step={s} />
              </div>
              <div className="min-w-0">
                <div className="t-small font-semibold text-orange-600">Step {i + 1}</div>
                <h3
                  className={`mt-0.5 mb-1 text-[22px] font-medium tracking-[-0.015em] ${s.done ? "text-ink-3" : "text-ink"}`}
                >
                  {s.title}
                </h3>
                <p className="m-0 text-[15px] text-ink-2">{s.body}</p>
              </div>
              <div className="flex items-center gap-4 max-[860px]:col-span-full max-[860px]:justify-between">
                <span className="text-[15px] whitespace-nowrap text-ink-3">
                  {s.minutes < 1 ? "15 sec" : `${s.minutes} min`}
                </span>
                {s.done ? (
                  <span className="inline-flex h-10 items-center gap-2 rounded-xl bg-ok-tint px-4 text-[15px] font-semibold text-ok-ink">
                    Done
                  </span>
                ) : state === "now" ? (
                  // A plain link: connect starts go to the marketplace, so no prefetching.
                  <a href={s.href} className="btn btn-primary h-14 gap-2.5 rounded-2xl px-7 text-[17px]">
                    {s.action}
                    <WelcomeArrow />
                    {external ? <span className="sr-only">(opens the marketplace's sign-in)</span> : null}
                  </a>
                ) : (
                  <span className="btn btn-secondary pointer-events-none h-14 gap-2.5 rounded-2xl px-7 text-[17px]">
                    {s.action}
                    <WelcomeArrow />
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
