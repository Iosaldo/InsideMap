"use client";

import { useState } from "react";
import { AlertTriangle, Loader2, UserPlus } from "lucide-react";
import { toast } from "sonner";

import { Can } from "@/components/common/can";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/overlays";
import { useInviteMember } from "@/hooks/use-insight-queries";
import { ApiError } from "@/lib/api/client";
import type { Role } from "@/types/common";

/**
 * Inviting somebody into the organization.
 *
 * The dialog says plainly what an invitation is and is not: it grants access at
 * a role, and it does **not** set a password. The API creates the account with
 * none, so the person must set their own — which is the only way an invitation
 * can avoid handing somebody a credential a colleague chose. Saying so here
 * saves an administrator wondering what to send them.
 */

const ROLES: Array<{ value: Role; label: string; description: string }> = [
  { value: "viewer", label: "Viewer", description: "Read processes, signals and recommendations." },
  { value: "analyst", label: "Analyst", description: "Everything a viewer can do, plus run simulations." },
  { value: "operator", label: "Operator", description: "Acknowledge signals and edit process configuration." },
  { value: "admin", label: "Admin", description: "Decide on recommendations, manage members and integrations." },
  { value: "owner", label: "Owner", description: "Everything an admin can do, plus billing." },
];

export function InviteMemberDialog() {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<Role>("viewer");
  const [failure, setFailure] = useState<{ message: string; detail?: string } | null>(null);

  const invite = useInviteMember();

  function reset() {
    setEmail("");
    setName("");
    setRole("viewer");
    setFailure(null);
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (invite.isPending) return;

    setFailure(null);

    try {
      const member = await invite.mutateAsync({ email, name, role });
      toast.success(`${member.name} was invited as ${member.role}`, {
        description: "If they are new to InsideMap, we emailed them a link to set their password.",
      });
      setOpen(false);
      reset();
    } catch (error) {
      // Kept in the dialog rather than raised as a toast: the person is looking
      // here, and a conflict ("already a member") is something they fix in this
      // form.
      setFailure({
        message: error instanceof ApiError ? error.message : "The invitation could not be sent.",
        detail: error instanceof ApiError ? (error.detail ?? undefined) : undefined,
      });
    }
  }

  const incomplete = email.trim() === "" || name.trim() === "";

  return (
    <Can permission="members.manage">
      <Button size="sm" onClick={() => setOpen(true)}>
        <UserPlus />
        Invite member
      </Button>

      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (invite.isPending) return;
          setOpen(next);
          if (!next) reset();
        }}
      >
        <DialogContent className="max-w-md">
          <DialogTitle>Invite somebody to this organisation</DialogTitle>
          <DialogDescription asChild>
            <p className="mt-2 text-[0.8125rem] leading-relaxed text-muted-foreground">
              They get access at the role you choose. No password is set — they
              choose their own before they can sign in.
            </p>
          </DialogDescription>

          <form onSubmit={submit} className="mt-5 space-y-4" noValidate>
            <div className="space-y-2">
              <label htmlFor="invite-email" className="block text-[0.8125rem] font-medium">
                Work email
              </label>
              <Input
                id="invite-email"
                type="email"
                required
                autoFocus
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="colleague@company.com"
              />
            </div>

            <div className="space-y-2">
              <label htmlFor="invite-name" className="block text-[0.8125rem] font-medium">
                Name
              </label>
              <Input
                id="invite-name"
                required
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Their name"
              />
            </div>

            <fieldset className="m-0 min-w-0 w-full space-y-2 border-0 p-0">
              <legend className="text-[0.8125rem] font-medium">Role</legend>
              <div className="space-y-1.5">
                {ROLES.map((option) => (
                  <label
                    key={option.value}
                    className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border px-3 py-2 transition-colors hover:border-border-strong has-[:checked]:border-primary has-[:checked]:bg-primary-muted/25"
                  >
                    <input
                      type="radio"
                      name="role"
                      value={option.value}
                      checked={role === option.value}
                      onChange={() => setRole(option.value)}
                      className="mt-0.5 accent-primary"
                    />
                    <span className="min-w-0">
                      <span className="block text-[0.8125rem] font-medium">{option.label}</span>
                      <span className="block text-2xs text-muted-foreground">{option.description}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            {failure && (
              <p
                role="alert"
                className="flex items-start gap-2 rounded-md border border-critical-border bg-critical-bg px-3 py-2.5 text-[0.8125rem] text-critical"
              >
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                <span>
                  {failure.message}
                  {failure.detail && <span className="mt-0.5 block opacity-80">{failure.detail}</span>}
                </span>
              </p>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setOpen(false)}
                disabled={invite.isPending}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={incomplete || invite.isPending}>
                {invite.isPending && <Loader2 className="animate-spin" />}
                {invite.isPending ? "Inviting…" : "Send invitation"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </Can>
  );
}
