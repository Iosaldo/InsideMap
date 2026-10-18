"use client";

import { useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { SITE, isPlaceholder } from "@/lib/site";

const TOPICS = [
  { id: "support", label: "Support", email: "support" },
  { id: "problem", label: "Report a problem", email: "support" },
  { id: "billing", label: "Payment problem", email: "support" },
  { id: "access", label: "Access problem", email: "support" },
  { id: "privacy", label: "Privacy", email: "privacy" },
  { id: "sales", label: "Commercial", email: "sales" },
  { id: "security", label: "Security", email: "security" },
] as const;

type TopicId = (typeof TOPICS)[number]["id"];

export function ContactForm() {
  const params = useSearchParams();
  const initial = TOPICS.some((topic) => topic.id === params.get("topic"))
    ? (params.get("topic") as TopicId)
    : "support";
  const [topic, setTopic] = useState<TopicId>(initial);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const destination = useMemo(() => {
    const selected = TOPICS.find((item) => item.id === topic) ?? TOPICS[0];
    return SITE.emails[selected.email];
  }, [topic]);

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim() || !email.trim() || !message.trim()) {
      setNotice("Add your name, email, and a message.");
      return;
    }
    if (isPlaceholder(destination)) {
      setNotice(
        "This form cannot send mail yet. The destination is still a placeholder in the site configuration. Nothing was sent.",
      );
      return;
    }
    const subject = encodeURIComponent(`[${SITE.productName}] ${topic}`);
    const body = encodeURIComponent(`${name} <${email}>\n\n${message}`);
    window.location.href = `mailto:${destination}?subject=${subject}&body=${body}`;
    setNotice("Your mail app should open with this message. It is not sent until you send it there.");
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4" noValidate>
      <label className="grid gap-1.5 text-sm">
        Topic
        <select
          value={topic}
          onChange={(event) => setTopic(event.target.value as TopicId)}
          className="h-10 rounded-md border border-input bg-surface-inset px-2.5 text-sm"
        >
          {TOPICS.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
      </label>
      <label className="grid gap-1.5 text-sm">
        Name
        <Input value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" required className="h-10" />
      </label>
      <label className="grid gap-1.5 text-sm">
        Email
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
        Message
        <Textarea value={message} onChange={(event) => setMessage(event.target.value)} required rows={6} />
      </label>
      <p className="text-xs text-muted-foreground">
        Destination: <span className="font-mono text-foreground">{destination}</span>
      </p>
      {notice && (
        <p role="status" className="text-sm text-foreground">
          {notice}
        </p>
      )}
      <Button type="submit" size="lg" className="justify-self-start">
        Continue
      </Button>
    </form>
  );
}
