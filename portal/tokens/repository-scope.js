// Tokens' side of the shared repository scope (portal/shared/repository-scope.js): which report URL
// to fetch, the unavailable state, and the note that the demo report ignores the scope. app.js
// calls these; the selector itself lives in the portal's repository sub-header row.
import {
  OUTSIDE_ACTIVITY_SCOPE,
  currentRepositoryScope,
  isRepositoryScopeUnavailable,
  onRepositoryScopeChange,
  withRepositoryScope,
} from "/portal/shared/repository-scope.js";
import { onRepositoryScopeResolved, repositoryScopeUnavailableNotice } from "/portal/shared/repository-scope-selector.js";
import { onRepositoriesChanged } from "/portal/shared/repository-list-change.js";

export { isRepositoryScopeUnavailable };

// `onChange` runs after the scope changes (selector, Clear, back/forward), so the page can drop its
// remembered report version — two empty scopes can share a version — and refetch. It also runs
// after a change in the Manage Repos dialog, which can move sessions between repos without
// changing the report version. The report does not repaint under an open dialog, so that refetch
// runs again once the dialog closes.
// `onResolved` runs when the selector learns what the scope names, so copy that depends on it
// (the empty-repository splash) can follow.
export function createTokensRepositoryScope({ onChange, onResolved }) {
  const unavailableHost = document.getElementById("tokens-scope-unavailable");
  const mockScopeNote = document.getElementById("mock-scope-note");
  onRepositoryScopeChange(onChange);
  let repositoriesChanged = false;
  onRepositoriesChanged(() => {
    repositoriesChanged = true;
    onChange();
  });
  document.getElementById("repository-sources-dialog")?.addEventListener("close", () => {
    if (!repositoriesChanged) return;
    repositoriesChanged = false;
    onChange();
  });
  // The demo report has no route to refuse a key, so for it the selector's own resolution decides.
  let selectorStatus = null;
  let selectedRepository = null;
  onRepositoryScopeResolved(({ scope, status, repository }) => {
    const previous = selectorStatus;
    const current = scope === currentRepositoryScope();
    selectorStatus = current ? status : null;
    selectedRepository = current ? repository ?? null : null;
    if ((previous === "unavailable") !== (selectorStatus === "unavailable")) onChange();
    onResolved?.();
  });

  return {
    isScoped: () => Boolean(currentRepositoryScope()),
    // True when the demo report is about to show for a key the selector could not resolve.
    mockScopeUnavailable: (mock) => mock && selectorStatus === "unavailable",
    // The demo report (/api/tokens/mock) is one fixed spool, so it never carries the scope.
    reportPath: (mock) => (mock ? "/api/tokens/mock" : withRepositoryScope("/api/data")),
    // The unavailable state in place of the report; the caller hides the report itself. Polls
    // land here every few seconds, so an already-shown notice is kept (and keeps focus).
    showUnavailable() {
      if (!unavailableHost.hidden) return;
      unavailableHost.replaceChildren(repositoryScopeUnavailableNotice());
      unavailableHost.hidden = false;
    },
    isUnavailable: () => !unavailableHost.hidden,
    // Returns whether the unavailable state had been showing, so the caller can restore the report.
    clearUnavailable() {
      const wasShowing = !unavailableHost.hidden;
      unavailableHost.hidden = true;
      unavailableHost.replaceChildren();
      return wasShowing;
    },
    // What the splash says when the scope has no captures: tracking is on, so the gap is about this
    // repository (or the outside activity), not about setup.
    emptyScopeCopy() {
      if (selectorStatus === "outside") {
        return {
          title: "No activity outside listed repos yet",
          body: "Every session captured so far belongs to a listed repo.",
        };
      }
      const name = selectedRepository?.displayName;
      return {
        title: name ? `No token data yet for ${name}` : "No token data yet for this repo",
        body: "Nothing has been captured in this repo so far. Start a new session there and its report will appear here.",
      };
    },
    // What the copied agent prompt says the report covers: null on the all-repos page,
    // { outside: true } for activity outside listed repos, else { name } for the selected repo,
    // named by the selector, else by the report's one repo, else by its URL key.
    promptScope(report) {
      const scope = currentRepositoryScope();
      if (!scope) return null;
      if (scope === OUTSIDE_ACTIVITY_SCOPE || selectorStatus === "outside") return { outside: true };
      const repos = [...new Set((report?.conditions?.comparisons ?? []).filter((row) => row.dimension === "repo").map((row) => row.value))];
      return { outside: false, name: selectedRepository?.displayName ?? (repos.length === 1 ? repos[0].split("/").at(-1) : scope) };
    },
    // Says so when the demo report is on screen while a repository is selected.
    markMockScope(showingMock) {
      mockScopeNote.hidden = !(showingMock && currentRepositoryScope());
    },
  };
}
