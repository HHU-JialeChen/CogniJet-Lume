"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { getToken, setToken } from "@/lib/api";

function FlowIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-5 w-5"
      aria-hidden="true"
    >
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
      <path d="M6.5 10v2.5A1.5 1.5 0 0 0 8 14h4.5" />
      <path d="M17.5 14v-2.5A1.5 1.5 0 0 0 16 10h-4.5" />
    </svg>
  );
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    setReady(true);
  }, [router]);

  function logout() {
    setToken(null);
    router.replace("/login");
  }

  if (!ready) return null;

  const nav = [
    { href: "/library", label: "文献库", icon: "/icons/文献库.png" },
    { href: "/chat", label: "问答", icon: "/icons/问答.png" },
    { href: "/write", label: "写作", icon: "/icons/写作.png" },
    { href: "/flows", label: "工作流", iconSvg: <FlowIcon /> },
    { href: "/settings", label: "设置", icon: "/icons/设置.png" },
  ];

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex items-center justify-between border-b bg-white px-6 py-3">
        <div className="flex items-center gap-6">
          <Link
            href="/"
            className={`flex items-center gap-2 rounded-lg px-2 py-1 text-lg font-bold transition ${
              pathname === "/" ? "bg-indigo-50 text-accent" : "text-accent hover:bg-slate-100"
            }`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/icons/logo.png" alt="CJL" className="h-7 w-7 rounded-md" />
            <span>CJL</span>
          </Link>
          <nav className="flex gap-1">
            {nav.map((n) => {
              const active = pathname.startsWith(n.href);
              return (
                <Link
                  key={n.href}
                  href={n.href}
                  className={`flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm transition ${
                    active
                      ? "bg-indigo-50 font-medium text-accent"
                      : "text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  {n.iconSvg ?? (
                    <img
                      src={n.icon}
                      alt=""
                      aria-hidden="true"
                      className={`h-5 w-5 transition ${active ? "" : "opacity-60 grayscale"}`}
                    />
                  )}
                  <span>{n.label}</span>
                </Link>
              );
            })}
          </nav>
        </div>
        <div className="flex items-center gap-3 text-sm">
          <button onClick={logout} className="text-slate-500 hover:text-red-600">
            退出
          </button>
        </div>
      </header>
      <main className="flex-1 p-6">{children}</main>
    </div>
  );
}
