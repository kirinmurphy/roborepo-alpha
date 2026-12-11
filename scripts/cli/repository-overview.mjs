import { repositoryIdForUrlKey } from "../../modules/repositories/index.mjs";
import { withPullRequests } from "./repository-pull-requests.mjs";
import {
  composeHomeOverview,
  composeRepositoryDetail,
  plansDomainState,
  runtimeDomainState,
  telemetryDomainState,
  unavailableState,
} from "./repository-overview-projections.mjs";

// `loadAutoDiscoveryEnabled` lets Home choose between its empty states and the compact Enable
// prompt; an unreadable answer is treated as off, since off is what Runtime then does too.
export function createRepositoryOverviewService({ loadRegistry, loadRuntime, loadPlans, loadTelemetry, loadAutoDiscoveryEnabled = () => false, loadPlanCloseEnabled = () => true, now = () => new Date(), loadMockHomeOverview = null, mockHomeEnabled = false, pullRequestStatuses = null }) {
  function loadHome() {
    const registry = loadRegistry();
    if (mockHomeEnabled && Object.keys(registry.repositories || {}).length === 0 && loadMockHomeOverview) {
      let enabled = false;
      try { enabled = loadAutoDiscoveryEnabled() === true; } catch {}
      return { ...loadMockHomeOverview({ now: now().toISOString() }), autoDiscovery: { enabled }, sync: { state: "synced" } };
    }
    const runtimeState = safely(loadRuntime, runtimeDomainState, "Runtime data is unavailable");
    const overview = composeHomeOverview({
      registry,
      runtimeState,
      plansState: safely(loadPlans, plansDomainState, "Plans data is unavailable"),
      telemetryState: safely(loadTelemetry, telemetryDomainState, "Tokens data is unavailable"),
      planCloseEnabled: planCloseEnabled(),
      now: now(),
    });
    let enabled = false;
    try { enabled = loadAutoDiscoveryEnabled() === true; } catch {}
    return { ...withPullRequests(overview, pullRequestStatuses), autoDiscovery: { enabled }, sync: syncState(runtimeState, enabled) };
  }

  function loadDetail({ urlKey }) {
    const registry = loadRegistry();
    const repositoryId = repositoryIdForUrlKey(registry, urlKey);
    if (!repositoryId) throw notFound(urlKey);
    const home = composeHomeOverview({
      registry,
      runtimeState: safely(loadRuntime, runtimeDomainState, "Runtime data is unavailable"),
      plansState: safely(loadPlans, plansDomainState, "Plans data is unavailable"),
      telemetryState: safely(loadTelemetry, telemetryDomainState, "Tokens data is unavailable"),
      planCloseEnabled: planCloseEnabled(),
      now: now(),
    });
    const detail = composeRepositoryDetail(registry.repositories[repositoryId], home);
    if (!detail) throw notFound(urlKey);
    return { updatedAt: home.updatedAt, repository: detail };
  }

  // An unreadable package state counts as enabled, which offers nothing; offering the hook by
  // mistake would be the worse error.
  function planCloseEnabled() {
    try { return loadPlanCloseEnabled() !== false; } catch { return true; }
  }

  return { loadHome, loadDetail };
}

function syncState(runtimeState, autoDiscoveryEnabled) {
  if (!autoDiscoveryEnabled) return { state: "synced" };
  const refresh = runtimeState.data?.refresh;
  if (runtimeState.status === "unavailable" || refresh?.state === "failed") return { state: "failed" };
  if (refresh?.state === "refreshing" || !Number.isInteger(refresh?.generation)) return { state: "syncing" };
  return { state: "synced" };
}

function safely(loader, project, message) {
  try {
    return project(loader());
  } catch (error) {
    return unavailableState(`${message}: ${String(error?.message || error)}`);
  }
}

function notFound(urlKey) {
  const error = new Error(`unknown repository: ${urlKey}`);
  error.code = "NOT_FOUND";
  return error;
}
