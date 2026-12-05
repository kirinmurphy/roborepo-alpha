import { portalGetJson, portalPostJson } from "/portal/shared/api.js";
import { fetchSetupState } from "/portal/shared/setup-api.js";
import { setSourceEnabled } from "/portal/shared/repository-sources-api.js";

export { fetchSetupState, setSourceEnabled };

export function refreshHarnesses() {
  return portalPostJson("/api/config/harnesses/refresh", {});
}

export function setHarnessEnabled(id, enabled) {
  return portalPostJson(`/api/config/harnesses/${encodeURIComponent(id)}/enabled`, { enabled });
}

export function setTelemetryEnabled(enabled) {
  return portalPostJson("/api/config/packages", { id: "telemetry", enabled });
}

export function refreshDeveloperRuntime() {
  return portalPostJson("/api/developer-runtime/refresh", {});
}

export function fetchHomeOverview() {
  return portalGetJson("/api/home");
}

// What RoboRepo keeps on disk: { description, items: [{ id, label, path, bytes, maxBytes, over,
// spared }] }.
export function fetchStores() {
  return portalGetJson("/api/maintenance/stores");
}

// Uninstall. The list of what goes is a GET that changes nothing; the uninstall itself also needs
// the explicit confirm flag the server checks, beyond the portal's origin and token guard.
export function fetchUninstallPreview() {
  return portalGetJson("/api/maintenance/uninstall/preview");
}

export function executeUninstall() {
  return portalPostJson("/api/maintenance/uninstall", { confirm: true });
}
