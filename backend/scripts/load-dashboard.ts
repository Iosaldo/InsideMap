/**
 * Concurrent login + dashboard load against a running API.
 *
 * Creates N users via DIRECT_URL, hits :4000, deletes them in `finally`.
 *
 *   npx tsx scripts/load-dashboard.ts
 *   USERS=10 npx tsx scripts/load-dashboard.ts
 *
 * AUTH_RATE_LIMIT_PER_MINUTE on the API must be >= N (default 20). For 25
 * users, raise it on the Nest process for the trial.
 *
 * Do not log DATABASE_URL / DIRECT_URL — they carry the password.
 */

import "../src/config/load-env";

import { randomBytes } from "node:crypto";
import { Agent, fetch } from "undici";
import { PrismaClient } from "@prisma/client";

import { PasswordService } from "../src/modules/auth/password.service";

const USERS = Math.max(1, Number.parseInt(process.env.USERS ?? "1", 10) || 1);
const API = (process.env.API_BASE_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const PREFIX = process.env.API_BASE_PATH ?? "/api/v1";
const PASSWORD = "LoadDash-trial-12";
const STAMP = Date.now().toString(36);

function id(kind: string): string {
  return `${kind}_${randomBytes(8).toString("hex")}`;
}

function percentile(sorted: number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1);
  return sorted[Math.max(0, index)]!;
}

function summarise(label: string, samples: number[]): string {
  if (samples.length === 0) return `${label}: n=0`;
  const sorted = [...samples].sort((a, b) => a - b);
  return [
    `${label}: n=${sorted.length}`,
    `min=${sorted[0]}`,
    `p50=${percentile(sorted, 0.5)}`,
    `p95=${percentile(sorted, 0.95)}`,
    `p99=${percentile(sorted, 0.99)}`,
    `max=${sorted[sorted.length - 1]}`,
  ].join(" ");
}

interface Account {
  email: string;
  organizationId: string;
  userId: string;
}

async function jsonStatus(
  dispatcher: Agent,
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string },
): Promise<{ status: number; ms: number; body: unknown }> {
  const started = Date.now();
  const response = await fetch(url, { ...init, dispatcher });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, ms: Date.now() - started, body };
}

function errorCode(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const error = (body as { error?: { code?: string } }).error;
  return typeof error?.code === "string" ? error.code : null;
}

async function main(): Promise<void> {
  const direct = process.env.DIRECT_URL;
  if (!direct) {
    throw new Error("DIRECT_URL is required to create and delete load-test users");
  }

  const prisma = new PrismaClient({ datasources: { db: { url: direct } } });
  const passwords = new PasswordService();
  const dispatcher = new Agent({ connections: Math.max(16, USERS), connect: { family: 4 } });
  const orgId = id("org");
  const accounts: Account[] = [];

  let maxConnections: string | number | null = null;
  try {
    const rows = await prisma.$queryRaw<Array<{ max_connections: unknown }>>`SHOW max_connections`;
    maxConnections = rows[0]?.max_connections ?? null;
  } catch (error) {
    maxConnections = error instanceof Error ? `unavailable (${error.message})` : "unavailable";
  }

  console.log(
    JSON.stringify({
      users: USERS,
      api: `${API}${PREFIX}`,
      max_connections: maxConnections,
      note: "instances × DATABASE_POOL_SIZE must stay below the pooler client cap; do not raise pool_timeout to hide P2024",
    }),
  );

  const wallStart = Date.now();
  try {
    const passwordHash = await passwords.hash(PASSWORD);
    await prisma.organization.create({
      data: {
        id: orgId,
        name: `Load dashboard ${STAMP}`,
        slug: `load-dash-${STAMP}`,
        plan: "STARTER",
        region: "eu-west-1",
      },
    });

    for (let i = 0; i < USERS; i += 1) {
      const userId = id("usr");
      const email = `load-dash-${STAMP}-${i}@example.test`;
      await prisma.user.create({
        data: {
          id: userId,
          email,
          name: `Load ${i}`,
          passwordHash,
          status: "ACTIVE",
          emailVerifiedAt: new Date(),
        },
      });
      await prisma.membership.create({
        data: {
          id: id("mem"),
          organizationId: orgId,
          userId,
          role: "OWNER",
          status: "ACTIVE",
          joinedAt: new Date(),
        },
      });
      accounts.push({ email, organizationId: orgId, userId });
    }

    const flows = await Promise.all(
      accounts.map(async (account) => {
        const login = await jsonStatus(dispatcher, `${API}${PREFIX}/auth/login`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            email: account.email,
            password: PASSWORD,
            organizationId: account.organizationId,
          }),
        });

        const accessToken =
          login.status === 200 &&
          login.body &&
          typeof login.body === "object" &&
          "data" in login.body &&
          (login.body as { data?: { accessToken?: string } }).data?.accessToken
            ? (login.body as { data: { accessToken: string } }).data.accessToken
            : null;

        if (!accessToken) {
          return {
            loginStatus: login.status,
            loginMs: login.ms,
            dashStatus: 0,
            dashMs: 0,
            loginCode: errorCode(login.body),
            dashCode: null as string | null,
            complete: false,
          };
        }

        const dash = await jsonStatus(dispatcher, `${API}${PREFIX}/overview/dashboard`, {
          method: "GET",
          headers: { authorization: `Bearer ${accessToken}` },
        });

        return {
          loginStatus: login.status,
          loginMs: login.ms,
          dashStatus: dash.status,
          dashMs: dash.ms,
          loginCode: errorCode(login.body),
          dashCode: errorCode(dash.body),
          complete: dash.status === 200,
        };
      }),
    );

    const loginMs = flows.map((flow) => flow.loginMs);
    const dashMs = flows.filter((flow) => flow.dashStatus > 0).map((flow) => flow.dashMs);
    const statuses = (kind: "login" | "dash") => {
      const list = flows.map((flow) => (kind === "login" ? flow.loginStatus : flow.dashStatus));
      return {
        "2xx": list.filter((status) => status >= 200 && status < 300).length,
        "4xx": list.filter((status) => status >= 400 && status < 500).length,
        "5xx": list.filter((status) => status >= 500).length,
        other: list.filter((status) => status < 200).length,
      };
    };

    const p2024 = flows.filter(
      (flow) => flow.loginCode === "database_unavailable" || flow.dashCode === "database_unavailable",
    ).length;

    const report = {
      users: USERS,
      wallMs: Date.now() - wallStart,
      completeDashboards: flows.filter((flow) => flow.complete).length,
      p2024OrDatabaseUnavailable: p2024,
      login: statuses("login"),
      dashboard: statuses("dash"),
      loginLatency: summarise("login", loginMs),
      dashboardLatency: summarise("dashboard", dashMs),
    };

    console.log(JSON.stringify(report, null, 2));
    console.log(report.loginLatency);
    console.log(report.dashboardLatency);
  } finally {
    await prisma.user.deleteMany({ where: { id: { in: accounts.map((account) => account.userId) } } });
    await prisma.organization.deleteMany({ where: { id: orgId } });
    await passwords.onModuleDestroy();
    await dispatcher.close();
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  if (error instanceof Error && error.cause) console.error(error.cause);
  process.exit(1);
});
