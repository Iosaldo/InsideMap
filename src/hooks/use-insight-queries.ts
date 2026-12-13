"use client";

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryOptions,
} from "@tanstack/react-query";

import * as aiChangesApi from "@/lib/api/ai-changes.api";
import * as billingApi from "@/lib/api/billing.api";
import * as eventsApi from "@/lib/api/events.api";
import * as integrationsApi from "@/lib/api/integrations.api";
import * as organizationApi from "@/lib/api/organization.api";
import * as overviewApi from "@/lib/api/overview.api";
import * as processesApi from "@/lib/api/processes.api";
import * as recommendationsApi from "@/lib/api/recommendations.api";
import * as searchApi from "@/lib/api/search.api";
import * as signalsApi from "@/lib/api/signals.api";
import * as simulationsApi from "@/lib/api/simulations.api";
import { queryKeys } from "@/lib/api/query-keys";
import type { Role } from "@/types/common";
import type { Recommendation } from "@/types/recommendation";
import type { Signal } from "@/types/signal";

/**
 * Thin typed wrappers around the api layer.
 *
 * Components never import an `*.api.ts` module directly — they use these hooks,
 * which keeps cache keys, invalidation and optimistic updates in one place.
 */

type QueryOpts<T> = Omit<UseQueryOptions<T, Error, T>, "queryKey" | "queryFn">;

/* -------------------------------------------------------------- overview -- */

export function useDashboardOverview(
  options?: QueryOpts<Awaited<ReturnType<typeof overviewApi.getDashboardOverview>>>,
) {
  return useQuery({
    queryKey: queryKeys.overview.dashboard(),
    queryFn: () => overviewApi.getDashboardOverview(),
    ...options,
  });
}

export function useOverviewKpis(options?: QueryOpts<Awaited<ReturnType<typeof overviewApi.getOverviewKpis>>>) {
  return useQuery({
    queryKey: queryKeys.overview.kpis(),
    queryFn: () => overviewApi.getOverviewKpis(),
    ...options,
  });
}

export function useOperationalHealth() {
  return useQuery({
    queryKey: queryKeys.overview.health(),
    queryFn: () => overviewApi.getOperationalHealth(),
  });
}

export function useEmergingRisks() {
  return useQuery({
    queryKey: queryKeys.overview.risks(),
    queryFn: () => overviewApi.listEmergingRisks(),
  });
}

export function useEventVolume() {
  return useQuery({
    queryKey: queryKeys.overview.volume(),
    queryFn: () => overviewApi.getEventVolume(),
  });
}

/* ------------------------------------------------------------- processes -- */

export function useProcesses(params: processesApi.ProcessListParams = {}) {
  return useQuery({
    queryKey: queryKeys.processes.list(params),
    queryFn: () => processesApi.listProcesses(params),
  });
}

export function useProcess(id: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.processes.detail(id),
    queryFn: () => processesApi.getProcess(id),
    enabled: enabled && Boolean(id),
  });
}

export function useProcessGraph(id: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.processes.graph(id),
    queryFn: () => processesApi.getProcessGraph(id),
    enabled: enabled && Boolean(id),
  });
}

export function useProcessOptions() {
  return useQuery({
    queryKey: queryKeys.processes.options(),
    queryFn: () => processesApi.listProcessOptions(),
    staleTime: 5 * 60_000,
  });
}

export function useProcessDomains() {
  return useQuery({
    queryKey: queryKeys.processes.domains(),
    queryFn: () => processesApi.listProcessDomains(),
    staleTime: 5 * 60_000,
  });
}

/* ------------------------------------------------------------ AI changes -- */

export function useAiChanges(
  query: Parameters<typeof aiChangesApi.listAiChanges>[0] = {},
  enabled = true,
) {
  return useQuery({
    queryKey: queryKeys.ai.changes(query),
    queryFn: () => aiChangesApi.listAiChanges(query),
    enabled,
  });
}

export function useAiChangeChain(id: string | null) {
  return useQuery({
    queryKey: queryKeys.ai.chain(id ?? ""),
    queryFn: () => aiChangesApi.getAiChangeChain(id!),
    enabled: Boolean(id),
  });
}

export function useAiImpact(
  query: Parameters<typeof aiChangesApi.getAiImpact>[0] = {},
  enabled = true,
) {
  return useQuery({
    queryKey: queryKeys.ai.impact(query),
    queryFn: () => aiChangesApi.getAiImpact(query),
    enabled,
  });
}

/* ---------------------------------------------------------------- events -- */

export function useEvents(query: eventsApi.EventQuery = {}) {
  return useQuery({
    queryKey: queryKeys.events.list(query),
    queryFn: () => eventsApi.listEvents(query),
    placeholderData: (previous) => previous,
  });
}

export function useEvent(id: string | null) {
  return useQuery({
    queryKey: queryKeys.events.detail(id ?? ""),
    queryFn: () => eventsApi.getEvent(id!),
    enabled: Boolean(id),
  });
}

export function useRelatedEvents(id: string | null) {
  return useQuery({
    queryKey: queryKeys.events.related(id ?? ""),
    queryFn: () => eventsApi.listRelatedEvents(id!),
    enabled: Boolean(id),
  });
}

export function useEventHistogram(query: eventsApi.EventQuery = {}) {
  return useQuery({
    queryKey: queryKeys.events.histogram(query),
    queryFn: () => eventsApi.getEventHistogram(query),
    placeholderData: (previous) => previous,
  });
}

export function useEventFacets() {
  return useQuery({
    queryKey: queryKeys.events.facets(),
    queryFn: () => eventsApi.listEventFacets(),
    staleTime: 5 * 60_000,
  });
}

/* --------------------------------------------------------------- signals -- */

export function useSignals(query: signalsApi.SignalQuery = {}) {
  return useQuery({
    queryKey: queryKeys.signals.list(query),
    queryFn: () => signalsApi.listSignals(query),
    placeholderData: (previous) => previous,
  });
}

export function useSignal(id: string | null) {
  return useQuery({
    queryKey: queryKeys.signals.detail(id ?? ""),
    queryFn: () => signalsApi.getSignal(id!),
    enabled: Boolean(id),
  });
}

export function useSignalEvents(id: string | null) {
  return useQuery({
    queryKey: queryKeys.signals.events(id ?? ""),
    queryFn: () => signalsApi.listSignalEvents(id!),
    enabled: Boolean(id),
  });
}

/**
 * Acknowledging is safe to show immediately — it is reversible and low stakes —
 * so the cache is updated optimistically and rolled back on failure.
 */
export function useAcknowledgeSignal() {
  const client = useQueryClient();
  return useMutation({
    // `actor` is used for the optimistic display only and is never sent: the
    // API records who acknowledged from the credential that proved the request.
    mutationFn: ({ id }: { id: string; actor: string }) => signalsApi.acknowledgeSignal(id),
    onMutate: async ({ id, actor }) => {
      await client.cancelQueries({ queryKey: queryKeys.signals.detail(id) });
      const previous = client.getQueryData<Signal>(queryKeys.signals.detail(id));
      if (previous) {
        client.setQueryData<Signal>(queryKeys.signals.detail(id), {
          ...previous,
          state: "acknowledged",
          acknowledgedBy: actor,
        });
      }
      return { previous };
    },
    onError: (_error, { id }, context) => {
      if (context?.previous) client.setQueryData(queryKeys.signals.detail(id), context.previous);
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.signals.all });
      void client.invalidateQueries({ queryKey: queryKeys.overview.all });
    },
  });
}

export function useMuteSignal() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => signalsApi.muteSignal(id),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.signals.all });
      void client.invalidateQueries({ queryKey: queryKeys.overview.all });
    },
  });
}

/* ------------------------------------------------------- recommendations -- */

export function useRecommendations(query: recommendationsApi.RecommendationQuery = {}) {
  return useQuery({
    queryKey: queryKeys.recommendations.list(query),
    queryFn: () => recommendationsApi.listRecommendations(query),
    placeholderData: (previous) => previous,
  });
}

export function useRecommendation(id: string | null) {
  return useQuery({
    queryKey: queryKeys.recommendations.detail(id ?? ""),
    queryFn: () => recommendationsApi.getRecommendation(id!),
    enabled: Boolean(id),
  });
}

export function useRecommendationEvidence(id: string | null) {
  return useQuery({
    queryKey: queryKeys.recommendations.evidence(id ?? ""),
    queryFn: () => recommendationsApi.listRecommendationEvidence(id!),
    enabled: Boolean(id),
  });
}

/**
 * Decisions are *not* optimistic. Approving a change is a consequential,
 * audited action, and showing it as done before the server agrees would be a
 * lie in exactly the place where the product's credibility is decided.
 */
export function useRecordDecision() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: recommendationsApi.DecisionInput) => recommendationsApi.recordDecision(input),
    onSuccess: (updated: Recommendation) => {
      client.setQueryData(queryKeys.recommendations.detail(updated.id), updated);
      void client.invalidateQueries({ queryKey: queryKeys.recommendations.all });
      void client.invalidateQueries({ queryKey: queryKeys.organization.audit() });
    },
  });
}

/* ----------------------------------------------------------- simulations -- */

export function useSimulations() {
  return useQuery({
    queryKey: queryKeys.simulations.list(),
    queryFn: () => simulationsApi.listSimulations(),
  });
}

export function useSimulation(id: string | null) {
  return useQuery({
    queryKey: queryKeys.simulations.detail(id ?? ""),
    queryFn: () => simulationsApi.getSimulation(id!),
    enabled: Boolean(id),
  });
}

export function useLeverLibrary() {
  return useQuery({
    queryKey: queryKeys.simulations.levers(),
    queryFn: () => simulationsApi.getLeverLibrary(),
    staleTime: Infinity,
  });
}

export function useRunSimulation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: simulationsApi.RunSimulationInput) => simulationsApi.runSimulation(input),
    onSuccess: (simulation) => {
      client.setQueryData(queryKeys.simulations.detail(simulation.id), simulation);
      void client.invalidateQueries({ queryKey: queryKeys.simulations.list() });
    },
  });
}

/* ---------------------------------------------------------- integrations -- */

export function useIntegrations(query: integrationsApi.IntegrationQuery = {}) {
  return useQuery({
    queryKey: queryKeys.integrations.list(query),
    queryFn: () => integrationsApi.listIntegrations(query),
  });
}

export function useCreateIntegration() {
  const client = useQueryClient();

  return useMutation({
    mutationFn: integrationsApi.createIntegration,
    onSuccess: () => {
      // Both the grid and the catalogue's `connected` flags are now stale.
      void client.invalidateQueries({ queryKey: queryKeys.integrations.all });
      void client.invalidateQueries({ queryKey: queryKeys.organization.audit() });
    },
  });
}

export function useSetIntegrationState() {
  const client = useQueryClient();

  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: "connect" | "disconnect" }) =>
      integrationsApi.setIntegrationState(id, action),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.integrations.all });
      void client.invalidateQueries({ queryKey: queryKeys.organization.audit() });
    },
  });
}

export function useUpdateIntegration() {
  const client = useQueryClient();

  return useMutation({
    mutationFn: ({
      id,
      patch,
    }: {
      id: string;
      patch: { name?: string; settings?: Record<string, unknown> };
    }) => integrationsApi.updateIntegration(id, patch),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.integrations.all });
      void client.invalidateQueries({ queryKey: queryKeys.organization.audit() });
    },
  });
}

/**
 * Starts an authorization. Deliberately no cache invalidation: nothing has
 * changed yet, and the browser is about to leave for the provider anyway.
 */
export function useBeginIntegrationOAuth() {
  return useMutation({
    mutationFn: (vendor: string) => integrationsApi.beginIntegrationOAuth(vendor),
  });
}

export function useIntegrationResources(id: string | null) {
  return useQuery({
    queryKey: [...queryKeys.integrations.detail(id ?? ""), "resources"],
    queryFn: () => integrationsApi.listIntegrationResources(id!),
    enabled: id !== null,
    // Refetching a repository list while somebody is reading it just makes the
    // rows move under the cursor.
    staleTime: 5 * 60 * 1000,
  });
}

export function useSelectIntegrationResource() {
  const client = useQueryClient();

  return useMutation({
    mutationFn: ({ id, resource }: { id: string; resource: string }) =>
      integrationsApi.selectIntegrationResource(id, resource),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.integrations.all });
      void client.invalidateQueries({ queryKey: queryKeys.organization.audit() });
    },
  });
}

export function useTestIntegration() {
  return useMutation({
    mutationFn: (id: string) => integrationsApi.testIntegration(id),
  });
}

export function useSyncIntegration() {
  const client = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => integrationsApi.syncIntegration(id),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.integrations.all });
      void client.invalidateQueries({ queryKey: queryKeys.organization.audit() });
    },
  });
}

export function useProbeIntegrationConnection() {
  return useMutation({
    mutationFn: integrationsApi.probeIntegrationConnection,
  });
}

export function useUpdateIntegrationConnection() {
  const client = useQueryClient();

  return useMutation({
    mutationFn: ({
      id,
      connection,
    }: {
      id: string;
      connection: integrationsApi.PostgresConnectionInput;
    }) => integrationsApi.updateIntegrationConnection(id, connection),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.integrations.all });
    },
  });
}

export function useMapIntegrationResources() {
  const client = useQueryClient();

  return useMutation({
    mutationFn: ({
      id,
      resources,
    }: {
      id: string;
      resources: Array<{
        resource: string;
        mapping: integrationsApi.PostgresTableMapping;
      }>;
    }) => integrationsApi.mapIntegrationResources(id, resources),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.integrations.all });
      void client.invalidateQueries({ queryKey: queryKeys.organization.audit() });
    },
  });
}

export function useCreateWebhook() {
  const client = useQueryClient();

  return useMutation({
    mutationFn: organizationApi.createWebhook,
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.organization.webhooks() });
      void client.invalidateQueries({ queryKey: queryKeys.organization.audit() });
    },
  });
}

export function useUpdateWebhook() {
  const client = useQueryClient();

  return useMutation({
    mutationFn: ({
      id,
      patch,
    }: {
      id: string;
      patch: Parameters<typeof organizationApi.updateWebhook>[1];
    }) => organizationApi.updateWebhook(id, patch),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.organization.webhooks() });
    },
  });
}

export function useDeleteWebhook() {
  const client = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => organizationApi.deleteWebhook(id),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.organization.webhooks() });
      void client.invalidateQueries({ queryKey: queryKeys.organization.audit() });
    },
  });
}

export function useDeleteIntegration() {
  const client = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => integrationsApi.deleteIntegration(id),
    onSuccess: () => {
      // The catalogue's `connected` flags move too — a deleted vendor becomes
      // connectable again.
      void client.invalidateQueries({ queryKey: queryKeys.integrations.all });
      void client.invalidateQueries({ queryKey: queryKeys.organization.audit() });
    },
  });
}

export function useIntegrationCatalogue(enabled = true) {
  return useQuery({
    queryKey: queryKeys.integrations.catalogue(),
    queryFn: () => integrationsApi.getCatalogue(),
    // Only `connected` varies per organization, and that changes when an
    // integration is added or removed — both of which invalidate this key.
    staleTime: 5 * 60 * 1000,
    enabled,
  });
}

/* ---------------------------------------------------------- organization -- */

export function useCurrentUser() {
  return useQuery({
    queryKey: queryKeys.organization.currentUser(),
    queryFn: () => organizationApi.getCurrentUser(),
    staleTime: Infinity,
  });
}

export function useMembers(query: organizationApi.MemberQuery = {}) {
  return useQuery({
    queryKey: queryKeys.organization.members(query),
    queryFn: () => organizationApi.listMembers(query),
  });
}

/**
 * Team mutations.
 *
 * Each invalidates the member list and nothing else. Blowing the whole cache
 * would re-fetch processes, signals and the audit trail for a role change that
 * touched none of them.
 *
 * None of them is optimistic. A role change that appears to succeed and is then
 * refused leaves an administrator believing they granted access they did not,
 * which is a worse failure than a moment of latency.
 */
export function useInviteMember() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: organizationApi.InviteInput) => organizationApi.inviteMember(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.organization.all });
    },
  });
}

export function useChangeMemberRole() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, role }: { id: string; role: Role }) =>
      organizationApi.changeMemberRole(id, role),
    onSuccess: () => {
      // One invalidation covers the member list and the caller's own profile,
      // both of which live under this key. A role change can alter which
      // controls render, and a stale permission list decides that wrongly.
      void queryClient.invalidateQueries({ queryKey: queryKeys.organization.all });
    },
  });
}

export function useRemoveMember() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => organizationApi.removeMember(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.organization.all });
    },
  });
}

export function useSettings() {
  return useQuery({
    queryKey: queryKeys.organization.settings(),
    queryFn: () => organizationApi.getSettings(),
  });
}

export function useBilling(options?: QueryOpts<Awaited<ReturnType<typeof billingApi.getBilling>>>) {
  return useQuery({
    queryKey: queryKeys.organization.billing(),
    queryFn: () => billingApi.getBilling(),
    ...options,
  });
}

export function useUpdateSettings() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (
      changes: Partial<{
        sessionIdleMinutes: number;
        requireMfa: boolean;
        eventRetentionDays: number;
        signalRetentionDays: number;
        allowedCidrs: string[];
      }>,
    ) => organizationApi.updateSettings(changes),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.organization.settings(), updated);
    },
  });
}

export function useBeginMfaEnrolment() {
  return useMutation({
    mutationFn: () => organizationApi.beginMfaEnrolment(),
  });
}

export function useConfirmMfaEnrolment() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (code: string) => organizationApi.confirmMfaEnrolment(code),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.organization.currentUser() });
    },
  });
}

export function useDisableMfa() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (code: string) => organizationApi.disableMfa(code),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.organization.currentUser() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.organization.settings() });
    },
  });
}

export function useResetMemberMfa() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => organizationApi.resetMemberMfa(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.organization.all });
    },
  });
}

export function usePermissionMatrix() {
  return useQuery({
    queryKey: queryKeys.organization.permissions(),
    queryFn: () => organizationApi.getPermissionMatrix(),
    staleTime: 5 * 60_000,
  });
}

export function useAuditEntries(query: organizationApi.AuditQuery = {}) {
  return useQuery({
    queryKey: queryKeys.organization.audit(query),
    queryFn: () => organizationApi.listAuditEntries(query),
    placeholderData: (previous) => previous,
  });
}

export function useNotifications() {
  return useQuery({
    queryKey: queryKeys.organization.notifications(),
    queryFn: () => organizationApi.listNotifications(),
  });
}

export function useMarkNotificationRead() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => organizationApi.markNotificationRead(id),
    onSuccess: (notifications) => {
      client.setQueryData(queryKeys.organization.notifications(), notifications);
    },
  });
}

export function useMarkAllNotificationsRead() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => organizationApi.markAllNotificationsRead(),
    onSuccess: (notifications) => {
      client.setQueryData(queryKeys.organization.notifications(), notifications);
    },
  });
}

export function useApiKeys() {
  return useQuery({
    queryKey: queryKeys.organization.apiKeys(),
    queryFn: () => organizationApi.listApiKeys(),
  });
}

export function useWebhooks() {
  return useQuery({
    queryKey: queryKeys.organization.webhooks(),
    queryFn: () => organizationApi.listWebhooks(),
  });
}

/* ---------------------------------------------------------------- search -- */

export function useSearch(query: string) {
  return useQuery({
    queryKey: queryKeys.search(query),
    queryFn: () => searchApi.search(query),
    enabled: query.trim().length > 0,
    placeholderData: (previous) => previous,
  });
}
