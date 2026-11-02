"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const LINKS = [
  { href: "/", label: "Postings" },
  { href: "/applications", label: "Applications" },
  { href: "/research", label: "Research" },
  { href: "/account", label: "Account" },
];

export function NavLinks() {
  const pathname = usePathname();

  return (
    <>
      {LINKS.map((link) => {
        const active =
          link.href === "/" ? pathname === "/" : pathname.startsWith(link.href);
        return (
          <Link
            key={link.href}
            href={link.href}
            aria-current={active ? "page" : undefined}
            // A filled pill rather than a 2px underline: the underline was the only thing marking
            // the current tab and it was easy to miss against the bar's own bottom border.
            className={cn(
              "inline-flex h-8 items-center rounded-md px-3 text-sm transition-colors",
              active
                ? "bg-secondary font-medium text-foreground shadow-[inset_0_0_0_1px] shadow-foreground/10"
                : "text-muted-foreground hover:bg-secondary/50 hover:text-foreground"
            )}
          >
            {link.label}
          </Link>
        );
      })}
    </>
  );
}
