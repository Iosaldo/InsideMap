import Link from "next/link";

import { BrandMark } from "@/components/landing/brand-mark";
import { FooterLegalLinks } from "@/components/landing/footer-legal-links";
import { SITE, isPlaceholder } from "@/lib/site";

const companyLine = [SITE.company.legalName, SITE.company.address, SITE.company.vatId].filter(
  (part) => !isPlaceholder(part),
);

export function LandingFooter() {
  return (
    <footer className="border-t border-border">
      <div className="mx-auto max-w-7xl px-6 py-12 lg:px-8">
        <div className="flex flex-col gap-10 lg:flex-row lg:justify-between">
          <div className="max-w-xs">
            <Link href="/" aria-label={`${SITE.productName} home`}>
              <BrandMark />
            </Link>
            {companyLine.length > 0 && (
              <p className="mt-4 text-xs leading-relaxed text-muted-foreground">{companyLine.join(" · ")}</p>
            )}
          </div>
          <div className="min-w-0 flex-1 lg:max-w-3xl">
            <FooterLegalLinks />
          </div>
        </div>
        <p className="mt-10 text-2xs text-faint-foreground">
          © {new Date().getFullYear()} {SITE.productName}
        </p>
      </div>
    </footer>
  );
}
