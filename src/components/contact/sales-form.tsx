"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { SITE, isPlaceholder } from "@/lib/site";

const SIZES = ["1–10", "11–50", "51–200", "201–1,000", "1,000+"] as const;

export function SalesForm() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [company, setCompany] = useState("");
  const [size, setSize] = useState<(typeof SIZES)[number]>(SIZES[0]);
  const [message, setMessage] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim() || !email.trim() || !company.trim() || !message.trim()) {
      setNotice("Add your name, work email, company, and what you need.");
      return;
    }
    const destination = SITE.emails.sales;
    if (isPlaceholder(destination)) {
      setNotice(
        "This form cannot send mail yet. The commercial address is still a placeholder in the site configuration. Nothing was sent.",
      );
      return;
    }
    const subject = encodeURIComponent(`[${SITE.productName}] Enterprise`);
    const body = encodeURIComponent(
      `${name} <${email}>\nCompany: ${company}\nTeam size: ${size}\n\n${message}`,
    );
    window.location.href = `mailto:${destination}?subject=${subject}&body=${body}`;
    setNotice("Your mail app should open with this message. It is not sent until you send it there.");
  }

  return (
    <form onSubmit={onSubmit} className="grid max-w-xl gap-4" noValidate>
      <label className="grid gap-1.5 text-sm">
        Name
        <Input value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" required className="h-10" />
      </label>
      <label className="grid gap-1.5 text-sm">
        Work email
        <Input
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          autoComplete="email"
          required
          className="h-10"
        />
      </label>
      <label className="grid gap-1.5 text-sm">
        Company
        <Input
          value={company}
          onChange={(event) => setCompany(event.target.value)}
          autoComplete="organization"
          required
          className="h-10"
        />
      </label>
      <label className="grid gap-1.5 text-sm">
        Team size
        <select
          value={size}
          onChange={(event) => setSize(event.target.value as (typeof SIZES)[number])}
          className="h-10 rounded-md border border-input bg-surface-inset px-2.5 text-sm"
        >
          {SIZES.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </label>
      <label className="grid gap-1.5 text-sm">
        What do you need?
        <Textarea
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          required
          rows={6}
          placeholder="Seats, connectors, SSO, or the contract you want to discuss."
        />
      </label>
      {notice && (
        <p role="status" className="text-sm text-foreground">
          {notice}
        </p>
      )}
      <Button type="submit" size="lg" className="justify-self-start">
        Contact sales
      </Button>
    </form>
  );
}
