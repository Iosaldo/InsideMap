import type { LegalBlock } from "@/lib/legal/documents";

export function LegalSidebar({ blocks }: { blocks: LegalBlock[] }) {
  return (
    <nav aria-label="On this page" className="lg:sticky lg:top-24 lg:self-start">
      <p className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">On this page</p>
      <ol className="mt-3 flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:pb-0">
        {blocks.map((block) => (
          <li key={block.id} className="shrink-0">
            <a
              href={`#${block.id}`}
              className="block rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              {block.title}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}
