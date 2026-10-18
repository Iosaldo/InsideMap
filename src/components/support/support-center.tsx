"use client";

import { useState } from "react";
import Link from "next/link";

import { SupportSearch } from "@/components/support/support-search";
import { Button } from "@/components/ui/button";
import { SUPPORT_ACTIONS, SUPPORT_CATEGORIES, type SupportCategoryId } from "@/lib/support";
import { cn } from "@/lib/utils";

export function SupportCenter() {
  const [category, setCategory] = useState<SupportCategoryId | "all">("all");

  return (
    <div className="grid gap-12">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {SUPPORT_ACTIONS.map((action) => (
          <Link
            key={action.id}
            href={action.href}
            className="rounded-lg border border-border bg-card p-4 hover:bg-accent"
          >
            <h2 className="text-sm font-semibold">{action.title}</h2>
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{action.body}</p>
          </Link>
        ))}
      </div>

      <div className="grid gap-8 lg:grid-cols-[220px_minmax(0,1fr)]">
        <nav aria-label="Help categories" className="lg:sticky lg:top-24 lg:self-start">
          <p className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">Categories</p>
          <ul className="mt-3 flex gap-2 overflow-x-auto lg:flex-col lg:overflow-visible">
            <li>
              <CategoryButton active={category === "all"} onClick={() => setCategory("all")}>
                All
              </CategoryButton>
            </li>
            {SUPPORT_CATEGORIES.map((item) => (
              <li key={item.id} id={item.id} className="scroll-mt-28">
                <CategoryButton active={category === item.id} onClick={() => setCategory(item.id)}>
                  {item.label}
                </CategoryButton>
              </li>
            ))}
          </ul>
          <Button variant="outline" className="mt-4" asChild>
            <Link href="/contact">Contact support</Link>
          </Button>
        </nav>
        <SupportSearch category={category} onCategory={setCategory} />
      </div>
    </div>
  );
}

function CategoryButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      aria-current={active ? "true" : undefined}
      onClick={onClick}
      className={cn(
        "shrink-0 rounded-md px-2 py-1 text-left text-xs",
        active ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}
