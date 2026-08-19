"use client";

import { useState } from "react";

import { CreatedCredentialsPanel } from "@/features/auth/created-credentials";
import { SignUpForm, type CreatedCredentials } from "@/features/auth/sign-up-form";

/**
 * Two steps, one page: the form, then the credentials it produced.
 *
 * The handoff is kept in component state and nowhere else. Putting it in a
 * store, a query cache or the URL would mean an unrecoverable secret outliving
 * the moment it is meant to be copied in.
 */
export function SignUpFlow() {
  const [created, setCreated] = useState<CreatedCredentials | null>(null);

  if (created) return <CreatedCredentialsPanel created={created} />;
  return <SignUpForm onCreated={setCreated} />;
}
