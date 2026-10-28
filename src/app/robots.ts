import type { MetadataRoute } from "next";

/**
 * Public marketing pages may be indexed. Account, recovery and console
 * surfaces must not — they are either credentialled or they carry tokens in
 * the URL.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: [
        "/login",
        "/signup",
        "/verify-email",
        "/forgot-password",
        "/reset-password",
        "/login/callback",
        "/onboarding/",
        "/dashboard",
        "/processes",
        "/process-map",
        "/events",
        "/signals",
        "/recommendations",
        "/simulations",
        "/integrations",
        "/team",
        "/audit",
        "/settings",
        "/api/",
      ],
    },
  };
}
