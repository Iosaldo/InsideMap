import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

export function CheckoutResult({
  title,
  body,
  actionLabel,
  href,
}: {
  title: string;
  body: string;
  actionLabel: string;
  href: string;
}) {
  return (
    <Card>
      <CardContent className="space-y-4 p-6">
        <div className="space-y-1.5">
          <h2 className="text-base font-semibold tracking-[-0.01em]">{title}</h2>
          <p className="max-w-prose text-sm leading-relaxed text-muted-foreground">{body}</p>
        </div>
        <Button asChild>
          <Link href={href}>{actionLabel}</Link>
        </Button>
      </CardContent>
    </Card>
  );
}
