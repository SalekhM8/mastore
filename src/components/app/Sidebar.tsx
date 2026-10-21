"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { switchWorkspace } from "@/app/app/team/actions";
import { Logo, Mark } from "@/components/brand/Logo";
import {
  IconBox,
  IconCard,
  IconChart,
  IconChat,
  IconChevron,
  IconExit,
  IconGear,
  IconHome,
  IconLink,
  IconMenu,
  IconReturn,
  IconSync,
  IconUsers,
} from "@/components/ui/icons";

/**
 * The style guide's left sidebar: line icons, 15px labels, the active item on a light-orange fill with an
 * orange bar on its left edge. Collapses to an icon rail and remembers the choice. On phones a glass top
 * bar floats over the page and the menu slides in.
 */

const NAV = [
  { href: "/app", label: "Dashboard", icon: IconHome },
  { href: "/app/catalogue", label: "Products", icon: IconBox },
  { href: "/app/sales", label: "Sales", icon: IconChart },
  { href: "/app/channels", label: "Marketplaces", icon: IconLink },
  { href: "/app/sync", label: "Updates", icon: IconSync },
  { href: "/app/returns", label: "Returns", icon: IconReturn },
  { href: "/app/assistants", label: "AI assistants", icon: IconChat },
  { href: "/app/team", label: "Team", icon: IconUsers },
  { href: "/app/billing", label: "Billing", icon: IconCard },
  { href: "/app/account", label: "Account", icon: IconGear },
] as const;

const KEY = "mastore.sidebar.collapsed";

export function Sidebar({
  email,
  workspaces = [],
  currentWorkspaceId = null,
}: {
  email: string | null;
  workspaces?: { id: string; name: string }[];
  currentWorkspaceId?: string | null;
}) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [intent, setIntent] = useState<string | null>(null);

  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem(KEY) === "1");
    } catch {}
  }, []);
  function toggle() {
    setCollapsed((c) => {
      try {
        localStorage.setItem(KEY, c ? "0" : "1");
      } catch {}
      return !c;
    });
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: close the drawer on navigation
  useEffect(() => setMobileOpen(false), [pathname]);

  const width = collapsed ? "md:w-[80px]" : "md:w-[256px]";
  const active = (href: string) => (href === "/app" ? pathname === "/app" : pathname.startsWith(href));
  const initial = (email ?? "?").slice(0, 1).toUpperCase();

  return (
    <>
      {/* Phone: floating glass bar */}
      <div className="glass sticky top-0 z-30 flex items-center justify-between border-x-0 border-t-0 px-4 py-3 md:hidden">
        <Link href="/app" aria-label="Mastore dashboard">
          <Logo size={22} />
        </Link>
        <button
          type="button"
          onClick={() => setMobileOpen(true)}
          aria-label="Open menu"
          className="btn btn-tertiary btn-sm px-2.5"
        >
          <IconMenu size={20} />
        </button>
      </div>
      {mobileOpen ? (
        <button
          type="button"
          aria-label="Close menu"
          className="fixed inset-0 z-30 bg-ink/30 md:hidden"
          onClick={() => setMobileOpen(false)}
        />
      ) : null}

      <aside
        className={`sidebar-transition fixed inset-y-0 left-0 z-40 flex w-[256px] flex-col border-r border-line bg-page md:sticky md:top-0 md:h-screen md:translate-x-0 ${width} ${mobileOpen ? "translate-x-0 shadow-[var(--shadow-lift)]" : "-translate-x-full"}`}
      >
        <div className={`flex h-[72px] items-center ${collapsed ? "md:justify-center" : ""} justify-between px-5`}>
          <Link href="/app" aria-label="Mastore dashboard" className={collapsed ? "md:hidden" : ""}>
            <Logo size={24} />
          </Link>
          {collapsed ? (
            <Link href="/app" aria-label="Mastore dashboard" className="hidden md:block">
              <Mark size={26} />
            </Link>
          ) : null}
          {!collapsed ? (
            <button
              type="button"
              onClick={toggle}
              aria-label="Collapse sidebar"
              className="hidden rounded-lg p-1.5 text-ink-3 transition-colors hover:bg-sunk hover:text-ink md:block"
            >
              <IconChevron dir="left" size={18} />
            </button>
          ) : null}
        </div>

        {workspaces.length > 1 && !collapsed ? (
          <form action={switchWorkspace} className="px-3 pb-2">
            <label htmlFor="ws-switch" className="sr-only">
              Workspace
            </label>
            <select
              id="ws-switch"
              name="workspaceId"
              defaultValue={currentWorkspaceId ?? undefined}
              onChange={(e) => e.currentTarget.form?.requestSubmit()}
              className="field h-10 w-full text-[14px]"
            >
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </form>
        ) : null}

        <nav className="mt-2 flex-1 space-y-1 px-3" aria-label="Main">
          {NAV.map(({ href, label, icon: Icon }) => {
            const on = active(href);
            return (
              <Link
                key={href}
                href={href}
                // The whole page loads the moment the pointer or a finger is on the link, not on release.
                prefetch={intent === href ? true : null}
                onMouseEnter={() => setIntent(href)}
                onTouchStart={() => setIntent(href)}
                onFocus={() => setIntent(href)}
                title={label}
                aria-current={on ? "page" : undefined}
                className={`relative flex h-11 items-center gap-3 rounded-[12px] px-3 text-[15px] font-medium transition-colors duration-200 ${on ? "bg-orange-100 text-orange-600" : "text-ink hover:bg-sunk"} ${collapsed ? "md:justify-center md:px-0" : ""}`}
              >
                {on ? (
                  <span
                    className="absolute top-2 bottom-2 -left-3 w-[3px] rounded-r-full bg-orange-600"
                    aria-hidden="true"
                  />
                ) : null}
                <Icon size={20} />
                <span className={collapsed ? "md:sr-only" : ""}>{label}</span>
              </Link>
            );
          })}
        </nav>

        <div className={`border-t border-line p-3 ${collapsed ? "md:flex md:flex-col md:items-center md:gap-2" : ""}`}>
          {collapsed ? (
            <button
              type="button"
              onClick={toggle}
              aria-label="Expand sidebar"
              className="hidden rounded-lg p-1.5 text-ink-3 hover:bg-sunk hover:text-ink md:block"
            >
              <IconChevron dir="right" size={18} />
            </button>
          ) : null}
          <div
            className={`flex items-center gap-3 px-1 ${collapsed ? "md:flex-col md:justify-center md:gap-2 md:px-0" : ""}`}
          >
            <span
              className="flex h-9 w-9 flex-none items-center justify-center rounded-full bg-orange-600 text-[14px] font-semibold text-white"
              aria-hidden="true"
            >
              {initial}
            </span>
            <div className={`min-w-0 flex-1 ${collapsed ? "md:hidden" : ""}`}>
              <div className="truncate text-[13px] text-ink-2">{email}</div>
              <form action="/auth/signout" method="post">
                <button type="submit" className="text-[13px] font-medium text-orange-600 hover:underline">
                  Sign out
                </button>
              </form>
            </div>
            {collapsed ? (
              <form action="/auth/signout" method="post" className="hidden md:block">
                <button type="submit" title="Sign out" className="rounded-lg p-1.5 text-ink-3 hover:text-ink">
                  <IconExit size={18} />
                </button>
              </form>
            ) : null}
          </div>
        </div>
      </aside>
    </>
  );
}
