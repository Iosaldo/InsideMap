import { isPlaceholder } from "@/lib/site";

/** Renders TODO fragments as marked placeholders so they are obvious in the page. */
export function PlaceholderText({ text }: { text: string }) {
  const parts = text.split(/(TODO:[^.]+(?:\.|$))/g);
  return (
    <>
      {parts.map((part, index) =>
        isPlaceholder(part) ? (
          <span
            key={`${index}-${part.slice(0, 24)}`}
            className="mx-0.5 inline rounded border border-dashed border-border bg-surface-inset px-1.5 py-0.5 font-mono text-[0.75rem] text-foreground"
          >
            {part.replace(/\.$/, "")}
          </span>
        ) : (
          <span key={`${index}-${part.slice(0, 12)}`}>{part}</span>
        ),
      )}
    </>
  );
}
