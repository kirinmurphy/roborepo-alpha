// The Portal-wide repository scope: the `?repo=` value Plans and Agents share,
// resolved once at the route into a canonical repository id. A urlKey is a browser key only; domain
// code receives the canonical repositoryId.
import { repositoryIdForUrlKey } from "./registry.mjs";

// Resolves a raw `repo` parameter to one of:
//   { kind: "all" }                          — no parameter (or an empty one)
//   { kind: "repository", repositoryId }     — a visible repository's urlKey
//   { kind: "unavailable" }                  — malformed, unknown, or hidden; never "all"
export function resolveRepositoryScope(registry, value) {
  if (value == null || value === "") return { kind: "all" };
  let repositoryId = null;
  try {
    repositoryId = repositoryIdForUrlKey(registry, value);
  } catch {
    // A malformed key is an unavailable scope, not a server error.
  }
  return repositoryId ? { kind: "repository", repositoryId } : { kind: "unavailable" };
}
