"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { RequireAuth } from "../lib/auth-context";
import { InstallBanner } from "./InstallBanner";

const NAV = [
  { href: "/dashboard/", label: "Home", icon: "home" },
  { href: "/family/", label: "Family", icon: "family" },
  { href: "/measurements/", label: "Vitals", icon: "vitals" },
  { href: "/reports/", label: "Reports", icon: "reports" },
  { href: "/settings/", label: "Settings", icon: "settings" },
] as const;

function NavIcon({ name, active }: { name: (typeof NAV)[number]["icon"]; active: boolean }) {
  const stroke = active ? "var(--accent)" : "var(--muted)";
  const common = {
    width: 22,
    height: 22,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke,
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true as const,
  };
  switch (name) {
    case "home":
      return (
        <svg {...common}>
          <path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1v-9.5Z" />
        </svg>
      );
    case "vitals":
      return (
        <svg {...common}>
          <path d="M3 12h3l2.5-5 3 10 2.5-5H21" />
        </svg>
      );
    case "family":
      return (
        <svg {...common}>
          <circle cx="9" cy="8" r="3" />
          <circle cx="16" cy="9" r="2.4" />
          <path d="M3.5 19c.6-3 2.8-4.8 5.5-4.8S14 16 14.5 19" />
          <path d="M13.2 19c.4-2.2 1.8-3.5 3.8-3.5 1.5 0 2.7.8 3.3 2.2" />
        </svg>
      );
    case "reports":
      return (
        <svg {...common}>
          <path d="M7 3h7l5 5v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z" />
          <path d="M14 3v5h5M9 13h6M9 17h6" />
        </svg>
      );
    case "settings":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9c.3.6.9 1 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" />
        </svg>
      );
    default:
      return null;
  }
}

export function AppShell({
  children,
  title,
  subtitle,
}: {
  children: ReactNode;
  title?: string;
  subtitle?: string;
}) {
  const pathname = usePathname() || "/";

  return (
    <RequireAuth>
      <div className="app-shell">
        <header className="app-topbar">
          <Link href="/dashboard/" className="app-brand" aria-label="Family Health home">
            <span className="app-brand-mark" aria-hidden />
            <span className="app-brand-text">Family Health</span>
          </Link>
          <div className="top-links">
            <Link href="/clinical/" className="top-link">
              Clinical
            </Link>
            <Link href="/doctor-sharing/" className="top-link">
              Share
            </Link>
          </div>
        </header>

        <main className="app-main">
          <InstallBanner />
          {title ? (
            <header className="page-intro reveal">
              <h1>{title}</h1>
              {subtitle ? <p className="muted">{subtitle}</p> : null}
            </header>
          ) : null}
          <div className="reveal-delay">{children}</div>
        </main>

        <nav className="app-bottom-nav" aria-label="Primary">
          {NAV.map((item) => {
            const active =
              pathname === item.href || pathname.startsWith(item.href.replace(/\/$/, ""));
            return (
              <Link
                key={item.href}
                href={item.href}
                className={active ? "nav-item active" : "nav-item"}
                aria-current={active ? "page" : undefined}
              >
                <NavIcon name={item.icon} active={active} />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>
      </div>
    </RequireAuth>
  );
}
