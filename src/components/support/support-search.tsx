"use client";

import { useMemo, useState } from "react";

import { Input } from "@/components/ui/input";
import { SUPPORT_FAQ, type SupportCategoryId } from "@/lib/support";

export function SupportSearch({
  category,
  onCategory,
}: {
  category: SupportCategoryId | "all";
  onCategory: (category: SupportCategoryId | "all") => void;
}) {
  const [query, setQuery] = useState("");

  const results = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return SUPPORT_FAQ.filter((article) => {
      if (category !== "all" && article.category !== category) return false;
      if (!needle) return true;
      return `${article.question} ${article.answer}`.toLowerCase().includes(needle);
    });
  }, [category, query]);

  return (
    <div>
      <label htmlFor="support-search" className="text-xs font-medium text-muted-foreground">
        Search help
      </label>
      <Input
        id="support-search"
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search questions"
        className="mt-2 h-10"
      />
      <p className="mt-2 text-xs text-muted-foreground">
        {results.length} {results.length === 1 ? "article" : "articles"}
      </p>
      <SupportResults articles={results} onCategory={onCategory} />
    </div>
  );
}

function SupportResults({
  articles,
  onCategory,
}: {
  articles: typeof SUPPORT_FAQ;
  onCategory: (category: SupportCategoryId | "all") => void;
}) {
  if (articles.length === 0) {
    return <p className="mt-6 text-sm text-muted-foreground">No articles match. Try another word, or contact support.</p>;
  }

  return (
    <div id="faq" className="mt-6 scroll-mt-28">
      <FaqAccordion articles={articles} onCategory={onCategory} />
    </div>
  );
}

export function FaqAccordion({
  articles,
  onCategory,
}: {
  articles: typeof SUPPORT_FAQ;
  onCategory?: (category: SupportCategoryId | "all") => void;
}) {
  const [openId, setOpenId] = useState<string | null>(articles[0]?.id ?? null);

  return (
    <div className="divide-y divide-border rounded-lg border border-border">
      {articles.map((article) => {
        const open = openId === article.id;
        const panelId = `faq-${article.id}`;
        return (
          <div key={article.id}>
            <h3>
              <button
                type="button"
                aria-expanded={open}
                aria-controls={panelId}
                onClick={() => setOpenId(open ? null : article.id)}
                className="flex w-full items-center justify-between gap-4 px-4 py-3 text-left text-sm font-medium hover:bg-accent"
              >
                {article.question}
                <span aria-hidden className="text-muted-foreground">
                  {open ? "–" : "+"}
                </span>
              </button>
            </h3>
            {open && (
              <div id={panelId} role="region" className="px-4 pb-4 text-sm leading-relaxed text-muted-foreground">
                <p>{article.answer}</p>
                {onCategory && (
                  <button
                    type="button"
                    className="mt-2 text-xs text-foreground underline-offset-4 hover:underline"
                    onClick={() => onCategory(article.category)}
                  >
                    Show this category
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
