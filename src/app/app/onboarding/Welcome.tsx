"use client";

import { type CSSProperties, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { WelcomeArrow, WelcomeIcon } from "@/components/app/WelcomeIcons";
import { Logo } from "@/components/brand/Logo";
import { MarketplaceLogo } from "@/components/brand/MarketplaceLogo";
import { Button, Notice } from "@/components/ui";
import { contactPhone } from "@/domain/phone";
import { PLANS } from "@/domain/plans";
import { SELLS_ON, type SellsOn } from "@/domain/sells-on";
import { plannedSteps, setupMinutes } from "@/domain/setup-steps";
import {
  article,
  type FactIcon,
  listWords,
  NEW_ITEMS_PER_MONTH,
  ORDERS_PER_MONTH,
  type VolumeRange,
  WELCOME_CATEGORIES,
  type WelcomeCategoryId,
  welcomeCategory,
  welcomeFacts,
  welcomeSavings,
  wholePounds,
} from "@/domain/welcome-savings";
import { createWorkspace, markWelcomeStep } from "./actions";

/**
 * The new-seller welcome: four steps on one cream sheet (your shop, what you sell, the facts, your
 * savings), then one submit to createWorkspace. Matches the founder-approved design; do not restyle.
 */

const STEP_NAMES = ["Your shop", "Your sales", "The facts", "Your savings"] as const;
const NEXT_LABEL = ["Continue", "Show me the facts", "See what Mastore saves me"] as const;
/** The same, short enough to sit beside Back on a phone. */
const NEXT_LABEL_SHORT = ["Continue", "See the facts", "See my savings"] as const;
/** Answers that are not a place the seller sells, so they are left out of the counts and the headline. */
const NOT_A_PLACE: readonly SellsOn[] = ["none"];
const NOT_NAMED: readonly SellsOn[] = ["none", "other"];

function useReducedMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    const q = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduce(q.matches);
    const on = () => setReduce(q.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return reduce;
}

function Tick() {
  return (
    <span className="tick" aria-hidden="true">
      <svg
        aria-hidden="true"
        width={12}
        height={12}
        viewBox="0 0 24 24"
        fill="none"
        stroke="#fff"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M5 12l5 5 9-10" />
      </svg>
    </span>
  );
}

function FactIconTile({ icon }: { icon: FactIcon }) {
  return (
    <div className="grid h-12 w-12 place-items-center rounded-[14px] bg-orange-100">
      {icon === "ebay" || icon === "amazon" ? (
        <MarketplaceLogo channel={icon} size={26} />
      ) : (
        <WelcomeIcon name={icon} />
      )}
    </div>
  );
}

function Slider({
  id,
  label,
  range,
  value,
  onChange,
}: {
  id: string;
  label: string;
  range: VolumeRange;
  value: number;
  onChange: (n: number) => void;
}) {
  const p = ((value - range.min) / (range.max - range.min)) * 100;
  return (
    <div className="card mb-4 px-6 py-[22px]">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-[17px] font-semibold">
          {label}
        </label>
        <output
          htmlFor={id}
          className="tnum text-[32px] font-medium tracking-[-0.02em] text-orange-600"
          aria-live="polite"
        >
          {value.toLocaleString("en-GB")}
        </output>
      </div>
      <input
        type="range"
        id={id}
        className="range"
        min={range.min}
        max={range.max}
        step={range.step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ "--p": `${p}%` } as CSSProperties}
      />
    </div>
  );
}

/** Confetti in the brand's colours when the savings appear. Skipped with reduced motion. */
function burst(canvas: HTMLCanvasElement | null) {
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return;
  const W = window.innerWidth;
  const H = window.innerHeight;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const cols = ["#ff5b32", "#fe734e", "#fdb69a", "#fff2cf", "#fee3d0"];
  const ps = Array.from({ length: 140 }, (_, i) => ({
    x: W / 2,
    y: H * 0.38,
    vx: (Math.random() - 0.5) * 16,
    vy: -Math.random() * 12 - 4,
    s: Math.random() * 8 + 4,
    c: cols[i % 5] as string,
    a: 1,
    r: Math.random() * 6,
  }));
  const t0 = performance.now();
  const frame = (t: number) => {
    ctx.clearRect(0, 0, W, H);
    for (const p of ps) {
      p.vy += 0.32;
      p.x += p.vx;
      p.y += p.vy;
      p.a -= 0.009;
      p.r += 0.12;
      ctx.save();
      ctx.globalAlpha = Math.max(p.a, 0);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.r);
      ctx.fillStyle = p.c;
      ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2);
      ctx.restore();
    }
    if (t - t0 < 3000) requestAnimationFrame(frame);
    else ctx.clearRect(0, 0, W, H);
  };
  requestAnimationFrame(frame);
}

/** The yearly figure counting up, as on the design. */
function CountUp({ to, reduce }: { to: number; reduce: boolean }) {
  const [shown, setShown] = useState(reduce ? to : 0);
  useEffect(() => {
    if (reduce) {
      setShown(to);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const f = (t: number) => {
      const p = Math.min(1, (t - t0) / 1400);
      setShown(to * (1 - (1 - p) ** 3));
      if (p < 1) raf = requestAnimationFrame(f);
    };
    raf = requestAnimationFrame(f);
    return () => cancelAnimationFrame(raf);
  }, [to, reduce]);
  return <>{wholePounds(shown)}</>;
}

export function Welcome({
  error,
  connectable,
}: {
  error: string | null;
  connectable: readonly { channel: string; name: string; href: string }[];
}) {
  const [step, setStep] = useState(1);
  const [shop, setShop] = useState("");
  const [phone, setPhone] = useState("");
  const [phoneTouched, setPhoneTouched] = useState(false);
  const [where, setWhere] = useState<SellsOn[]>([]);
  const [category, setCategory] = useState<WelcomeCategoryId | null>(null);
  const [orders, setOrders] = useState(ORDERS_PER_MONTH.start);
  const [newItems, setNewItems] = useState(NEW_ITEMS_PER_MONTH.start);
  const reduce = useReducedMotion();
  const scroll = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement[]>([]);
  const fx = useRef<HTMLCanvasElement>(null);
  const moved = useRef(false);

  const phoneOk = contactPhone(phone) !== null;
  const shopOk = shop.trim().length >= 2;
  const cat = welcomeCategory(category);
  const places = where.filter((w) => !NOT_A_PLACE.includes(w)).length;
  const answers = { places, oneOff: cat?.oneOff ?? false, ordersPerMonth: orders, newItemsPerMonth: newItems };
  const savings = welcomeSavings(answers);
  const named = SELLS_ON.filter((o) => where.includes(o.id) && !NOT_NAMED.includes(o.id)).map((o) => o.label);
  const minutes = setupMinutes(plannedSteps(where, connectable));

  // Only shown once they have left the field, so nobody is told off while still typing.
  const phoneWrong = phoneTouched && phone.trim() !== "" && !phoneOk;

  let msg = "";
  if (step === 1) {
    if (!shopOk) msg = "Add your shop name";
    else if (!phoneOk) msg = "Add your mobile number";
    else if (where.length === 0) msg = "Tick where you sell";
  }
  if (step === 2 && !cat) msg = "Pick what you mostly sell";

  // A new step starts at the top, with focus on its heading so a screen reader hears where it is.
  useEffect(() => {
    if (!moved.current) return;
    if (scroll.current) scroll.current.scrollTop = 0;
    heading.current[step - 1]?.focus();
    if (step === 4 && !reduce) burst(fx.current);
  }, [step, reduce]);

  // The page behind stays still: only the welcome scrolls.
  useEffect(() => {
    const html = document.documentElement;
    const before = html.style.overflow;
    html.style.overflow = "hidden";
    document.body.style.overflow = "hidden";
    return () => {
      html.style.overflow = before;
      document.body.style.overflow = "";
    };
  }, []);

  // The furthest step each seller reaches is kept on their account, so a drop-off is seen even
  // when they turned analytics cookies down.
  useEffect(() => {
    markWelcomeStep(1).catch(() => undefined);
  }, []);

  function go(n: number) {
    moved.current = true;
    setStep(n);
    if (n > step) markWelcomeStep(n).catch(() => undefined);
  }

  function next() {
    if (msg || step >= 4) return;
    go(step + 1);
  }

  function toggleWhere(id: SellsOn) {
    setWhere((w) => (w.includes(id) ? w.filter((x) => x !== id) : [...w, id]));
  }

  // Enter in a field moves on instead of sending the form before the last step.
  function onKeyDown(e: KeyboardEvent<HTMLFormElement>) {
    if (e.key !== "Enter" || step === 4) return;
    if (e.target instanceof HTMLInputElement) {
      e.preventDefault();
      next();
    }
  }

  const headingRef = (i: number) => (el: HTMLHeadingElement | null) => {
    if (el) heading.current[i] = el;
  };
  const h2 =
    "mb-3.5 text-[clamp(30px,4.6vw,56px)] leading-[1.1] font-medium tracking-[-0.025em] text-ink text-balance outline-none";
  const kicker = "mb-2.5 text-[15px] font-medium text-orange-600";
  const intro = "mb-10 max-w-[56ch] text-[19px] text-ink-2 max-[860px]:mb-7 max-[860px]:text-[17px]";
  const fieldLabel = "mb-2.5 block text-[17px] font-semibold";
  const help = "mt-2 text-[15px] text-ink-3";
  const bigField = "h-[60px] rounded-[14px] px-[18px] text-[18px]";

  const fcard = "card flex flex-col gap-2.5 p-7 max-[860px]:p-5";
  const num = (size: string) => `tnum mt-1.5 ${size} leading-[1.05] font-medium tracking-[-0.03em] text-orange-600`;
  const h4 = "m-0 text-[20px] leading-[1.35] font-medium tracking-[-0.015em]";
  const src = "mt-auto pt-1.5 t-small text-ink-3";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={`welcome-h${step}`}
      className="fixed inset-0 z-[45] grid h-dvh place-items-center overscroll-none bg-ink-2/40 p-6 backdrop-blur-[4px] max-[860px]:p-2.5"
    >
      <form
        action={createWorkspace}
        onKeyDown={onKeyDown}
        onSubmit={(e) => {
          // Before the last step, or without a usable number, the form is not sent: a refused number
          // would reload the welcome at step 1 and lose every answer.
          if (step !== 4 || !phoneOk) {
            e.preventDefault();
            setPhoneTouched(true);
          }
        }}
        className="flex h-full max-h-[960px] w-[min(1240px,100%)] flex-col overflow-hidden rounded-[28px] border border-white/60 bg-page shadow-[inset_0_1px_0_rgba(255,255,255,.7),0_40px_100px_-40px_rgba(26,26,26,.45)] max-[860px]:max-h-none max-[860px]:rounded-[22px]"
      >
        {/* Everything the server needs, whichever step is showing. */}
        {where.map((w) => (
          <input key={w} type="hidden" name="sells_on" value={w} />
        ))}
        <input type="hidden" name="category" value={category ?? ""} />
        <input type="hidden" name="orders_per_month" value={orders} />
        <input type="hidden" name="new_items_per_month" value={newItems} />

        <div className="flex items-center gap-6 border-b border-line px-9 py-[22px] max-[860px]:gap-4 max-[860px]:px-4 max-[860px]:py-3.5">
          <span className="max-[860px]:hidden">
            <Logo size={24} />
          </span>
          <span className="hidden max-[860px]:inline-flex">
            <Logo size={18} />
          </span>
          <div className="ml-auto flex max-w-[420px] flex-1 flex-col gap-2">
            <div className="flex justify-between t-small text-ink-2">
              <span>{STEP_NAMES[step - 1]}</span>
              <b className="font-semibold text-orange-600">Step {step} of 4</b>
            </div>
            <div
              className="h-1.5 rounded-md bg-line"
              role="progressbar"
              aria-label="Welcome progress"
              aria-valuemin={1}
              aria-valuemax={4}
              aria-valuenow={step}
            >
              <i
                className="block h-full rounded-md bg-orange-600 transition-[width] duration-500 motion-reduce:transition-none"
                style={{ width: `${step * 25}%` }}
              />
            </div>
          </div>
        </div>

        <div ref={scroll} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className="mx-auto max-w-[820px] px-7 pt-12 pb-8 max-[860px]:px-5 max-[860px]:pt-6 max-[860px]:pb-6">
            {/* 1. Your shop */}
            <section hidden={step !== 1} className={step === 1 ? "welcome-rise" : ""}>
              <div className={kicker}>Welcome to Mastore</div>
              <h2 id="welcome-h1" ref={headingRef(0)} tabIndex={-1} className={h2}>
                Let's set up your <span className="em">shop.</span>
              </h2>
              <p className={intro}>A few quick answers and you're in.</p>
              {error ? <Notice kind="error">{error}</Notice> : null}
              <div className="mb-[30px]">
                <label htmlFor="name" className={fieldLabel}>
                  Shop name
                </label>
                <input
                  id="name"
                  name="name"
                  className={`field ${bigField}`}
                  required
                  minLength={2}
                  maxLength={60}
                  placeholder="Northside Vintage"
                  autoComplete="organization"
                  aria-describedby="name-help"
                  value={shop}
                  onChange={(e) => setShop(e.target.value)}
                />
                <div id="name-help" className={help}>
                  The name you sell under. You can change it later.
                </div>
              </div>
              <div className="mb-[30px] max-[860px]:mb-6">
                <label htmlFor="phone" className={fieldLabel}>
                  Mobile number
                </label>
                <input
                  id="phone"
                  name="phone"
                  type="tel"
                  inputMode="tel"
                  className={`field ${bigField}`}
                  required
                  maxLength={24}
                  placeholder="07700 900123"
                  autoComplete="tel"
                  aria-describedby="phone-help"
                  aria-invalid={phoneWrong}
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  onBlur={() => setPhoneTouched(true)}
                />
                {phoneWrong ? (
                  <div className="mt-2 text-[15px] font-medium text-bad-ink" role="alert">
                    That number won't work. A UK mobile starts 07, like 07700 900123. Outside the UK, start with your
                    country code, like +353.
                  </div>
                ) : null}
                <div id="phone-help" className={help}>
                  So we can help you get connected, and reach you fast if a connection needs attention. Never shared.
                </div>
              </div>
              <fieldset className="m-0 mb-[30px] min-w-0 border-0 p-0">
                <legend className={fieldLabel}>Where do you sell?</legend>
                <div className="flex flex-wrap gap-2.5">
                  {SELLS_ON.map((o) => (
                    <button
                      key={o.id}
                      type="button"
                      className="chip-toggle"
                      aria-pressed={where.includes(o.id)}
                      onClick={() => toggleWhere(o.id)}
                    >
                      <Tick />
                      <MarketplaceLogo channel={o.id} />
                      {o.label}
                    </button>
                  ))}
                </div>
                <div className={help}>Tick all that apply.</div>
              </fieldset>
            </section>

            {/* 2. What do you sell */}
            <section hidden={step !== 2} className={step === 2 ? "welcome-rise" : ""}>
              <div className={kicker}>Your sales</div>
              <h2 id="welcome-h2" ref={headingRef(1)} tabIndex={-1} className={h2}>
                What do you <span className="em">sell?</span>
              </h2>
              <p className={intro}>
                Rough numbers are fine. We use them to show you the facts and savings for your shop.
              </p>
              <fieldset className="m-0 mb-[30px] min-w-0 border-0 p-0">
                <legend className={fieldLabel}>Mostly</legend>
                <div className="flex flex-wrap gap-2.5">
                  {WELCOME_CATEGORIES.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      className="chip-toggle"
                      aria-pressed={category === c.id}
                      onClick={() => setCategory(c.id)}
                    >
                      <Tick />
                      {c.label}
                    </button>
                  ))}
                </div>
              </fieldset>
              <Slider id="orders" label="Orders a month" range={ORDERS_PER_MONTH} value={orders} onChange={setOrders} />
              <Slider
                id="newItems"
                label="New items you list a month"
                range={NEW_ITEMS_PER_MONTH}
                value={newItems}
                onChange={setNewItems}
              />
            </section>

            {/* 3. The facts */}
            <section hidden={step !== 3} className={step === 3 ? "welcome-rise" : ""}>
              <div className={kicker}>The facts</div>
              <h2 id="welcome-h3" ref={headingRef(2)} tabIndex={-1} className={h2}>
                {cat ? (
                  <>
                    The facts for {article(cat.noun)} {cat.noun} seller
                    {named.length ? (
                      <>
                        {" "}
                        on <span className="em">{listWords(named)}.</span>
                      </>
                    ) : (
                      "."
                    )}
                  </>
                ) : null}
              </h2>
              <p className={intro}>
                From independent research and the marketplaces' own rules, then worked out with your numbers.
              </p>
              {cat && step >= 3 ? (
                <div className="grid grid-cols-2 gap-4 max-[860px]:grid-cols-1">
                  {welcomeFacts({ ...answers, category: cat, sellsOn: where }).map((f) => (
                    <div key={f.text} className={`${fcard} ${f.yours ? "border-orange-300 bg-white" : ""}`}>
                      {f.yours ? (
                        <span className="self-start rounded-[10px] bg-orange-100 px-2.5 py-[5px] text-[13px] font-semibold text-orange-600">
                          From your answers
                        </span>
                      ) : (
                        <FactIconTile icon={f.icon} />
                      )}
                      <div className={num("text-[52px]")}>{f.num}</div>
                      <h4 className={h4}>{f.text}</h4>
                      <div className={src}>{f.source}</div>
                    </div>
                  ))}
                </div>
              ) : null}
            </section>

            {/* 4. Your savings */}
            <section hidden={step !== 4} className={step === 4 ? "welcome-rise" : ""}>
              <div className={kicker}>Your savings</div>
              <h2 id="welcome-h4" ref={headingRef(3)} tabIndex={-1} className={h2}>
                Here's what Mastore <span className="em">gives you back.</span>
              </h2>
              {step === 4 ? (
                <>
                  <div className="cta-banner cta-curve rounded-3xl p-11 max-[860px]:p-7">
                    <div className="relative z-10">
                      {savings.netMinor > 0 ? (
                        <>
                          <div className="text-[16px] text-cream">
                            {shop.trim() || "Your shop"}, back in your pocket
                          </div>
                          <div className="tnum mt-2.5 mb-2 text-[clamp(64px,9vw,112px)] leading-none font-medium tracking-[-0.04em]">
                            <CountUp to={savings.netMinor} reduce={reduce} />
                          </div>
                          <div className="text-[20px] text-cream">a year, after paying for Mastore.</div>
                          <div className="mt-[22px] inline-block rounded-xl bg-cream px-4 py-2.5 text-[16px] font-semibold text-orange-600">
                            Pays for itself {savings.timesOver} times over
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="text-[16px] text-cream">{shop.trim() || "Your shop"}, back every year</div>
                          <div className="tnum mt-2.5 mb-2 text-[clamp(64px,9vw,112px)] leading-none font-medium tracking-[-0.04em]">
                            {savings.hoursSavedYear} hours
                          </div>
                          <div className="text-[20px] text-cream">
                            of your time, and no more selling the same item twice.
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-4 max-[860px]:grid-cols-1">
                    <div className={fcard}>
                      <FactIconTile icon="clock" />
                      <div className={num("text-[44px]")}>{savings.hoursSavedYear} hours</div>
                      <h4 className={h4}>of your time back a year.</h4>
                      <p className="m-0 text-[16px] leading-[1.55] text-ink-2">
                        By hand you spend about {Math.round(savings.hoursMonth)} hours a month:{" "}
                        {Math.round(savings.copyHoursMonth)} copying {newItems} new listings to {savings.extra} more{" "}
                        {savings.extra === 1 ? "site" : "sites"}, and {Math.round(savings.stockHoursMonth)} fixing stock
                        after {orders} orders. With Mastore you list once and it publishes everywhere, and stock updates
                        itself after every sale. We count 80% of that time as saved, leaving room for checks.
                      </p>
                      <div className="mt-1.5 flex justify-between gap-3 border-t border-line pt-3 text-[16px] font-semibold text-ink">
                        <span>{savings.hoursSavedYear} hours at £15 an hour</span>
                        <span>{wholePounds(savings.timeValueMinor)}</span>
                      </div>
                    </div>
                    <div className={fcard}>
                      <FactIconTile icon="sync" />
                      <div className={num("text-[44px]")}>{savings.doubleSalesYear}</div>
                      <h4 className={h4}>items a year no longer sold twice.</h4>
                      <p className="m-0 text-[16px] leading-[1.55] text-ink-2">
                        Selling the same stock in {savings.places} places, about {savings.doubleSaleRate * 100} in 100
                        orders lands on something that already sold elsewhere
                        {answers.oneOff ? " (higher for one-of-a-kind stock)" : ""}. Each one costs you the sale, the
                        fees the marketplace keeps, and the refund. Mastore takes an item off every other site within
                        seconds of a sale.
                      </p>
                      <div className="mt-1.5 flex justify-between gap-3 border-t border-line pt-3 text-[16px] font-semibold text-ink">
                        <span>{savings.doubleSalesYear} at about £25 each</span>
                        <span>{wholePounds(savings.doubleSalesValueMinor)}</span>
                      </div>
                    </div>
                  </div>
                  <div className="mt-4 flex flex-wrap justify-between gap-4 rounded-2xl border border-dashed border-line-strong px-6 py-5 text-[16px] text-ink-2">
                    <span>
                      Mastore {PLANS[savings.planId].name}, {wholePounds(PLANS[savings.planId].monthly)} a month. Your
                      first 14 days are free.
                    </span>
                    <b className="font-semibold text-ink">{wholePounds(savings.planYearMinor)} a year</b>
                  </div>
                  <p className="mt-4 t-small text-ink-3">
                    These are estimates from your answers, not promises. Every assumption is shown above.
                  </p>
                </>
              ) : null}
            </section>
          </div>
        </div>

        <div className="border-t border-line bg-surface/78 px-9 py-[18px] backdrop-blur-[20px] backdrop-saturate-[1.8] max-[860px]:px-4 max-[860px]:pt-2.5 max-[860px]:pb-[max(12px,env(safe-area-inset-bottom))]">
          {/* What is still missing: beside the buttons on a wide screen, above them on a phone. */}
          <p
            className={`mb-2 hidden text-center text-[14px] text-ink-3 ${msg ? "max-[860px]:block" : ""}`}
            aria-live="polite"
          >
            {msg}
          </p>
          <div className="flex items-center gap-4 max-[860px]:gap-2.5">
            {step > 1 ? (
              <Button
                type="button"
                tone="secondary"
                className="h-14 rounded-2xl px-6 text-[17px] max-[860px]:h-[52px] max-[860px]:px-5"
                onClick={() => go(step - 1)}
              >
                Back
              </Button>
            ) : null}
            <span className="ml-auto text-[15px] text-ink-3 max-[860px]:hidden">{msg}</span>
            {step < 4 ? (
              <Button
                type="button"
                className="h-14 gap-2.5 rounded-2xl px-7 text-[17px] max-[860px]:h-[52px] max-[860px]:flex-1 max-[860px]:px-4 max-[860px]:text-[16px]"
                disabled={Boolean(msg)}
                onClick={next}
              >
                <span className="max-[860px]:hidden">{NEXT_LABEL[step - 1]}</span>
                <span className="hidden max-[860px]:inline">{NEXT_LABEL_SHORT[step - 1]}</span> <WelcomeArrow />
              </Button>
            ) : (
              <Button
                type="submit"
                className="h-14 gap-2.5 rounded-2xl px-7 text-[17px] max-[860px]:h-[52px] max-[860px]:flex-1 max-[860px]:px-4 max-[860px]:text-[16px]"
                disabled={Boolean(msg)}
                pending="Setting up your shop…"
              >
                Set it up now<span className="max-[860px]:hidden">, about {minutes} minutes</span> <WelcomeArrow />
              </Button>
            )}
          </div>
        </div>
      </form>
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-50">
        <canvas ref={fx} className="h-full w-full" />
      </div>
    </div>
  );
}
