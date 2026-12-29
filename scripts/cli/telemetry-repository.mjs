// Read-time canonical repository resolution for telemetry events. An event belongs to the
// repository its own repository_id names; an event without one belongs to no repository. Nothing is
// inferred from labels or hashes, and the spool is never rewritten. Provenance is exposed so UI can
// explain how a record was matched. This is also where a repository gets the name reports show.
import { resolveRegistryAlias } from "../../modules/repositories/schema.mjs";

// Shown for every event captured outside a Git repository.
const NO_REPOSITORY = "no repo";

// Resolve one event to { repositoryId, provenance }. Provenance is one of:
//   direct      — the record carries a canonical repository_id
//   unresolved  — it does not; the record stays unassociated
export function repositoryRefForEvent(event) {
  const repositoryId = event?.repo?.repository_id;
  return repositoryId && typeof repositoryId === "string" ? { repositoryId, provenance: "direct" } : { repositoryId: null, provenance: "unresolved" };
}

// Returns the function that names an event's repository. `events` must hold every event it will be
// asked about, because a name is made unique among the repositories they mention. Each repository ID
// gets a name of its own, so grouping by name groups by repository. `repo.label` cannot do that: it
// is the checkout's folder name, which differs in every worktree.
export function repositoryNames(events, registry = null) {
  const repositories = new Map();
  for (const event of events) {
    const id = canonicalId(event, registry);
    if (id && !repositories.has(id)) repositories.set(id, describeRepository(id, event, registry?.repositories?.[id]));
  }
  const names = uniqueNames([...repositories.values()]);
  return (event) => names.get(canonicalId(event, registry)) ?? NO_REPOSITORY;
}

function canonicalId(event, registry) {
  const { repositoryId } = repositoryRefForEvent(event);
  return repositoryId && resolveRegistryAlias(registry, repositoryId);
}

// `key` tells apart repositories whose name and owner both match.
function describeRepository(id, event, record) {
  if (record) return { id, name: record.displayName, owner: firstPathSegment(record.providerUrl), key: record.urlKey };
  if (!id.startsWith("git:")) return { id, name: event.repo.label || id, owner: null, key: id };
  const remote = id.slice("git:".length);
  return { id, name: remote.split("/").at(-1), owner: firstPathSegment(`https://${remote}`), key: id };
}

// The portal's repo filter tells repositories with one name apart the same way
// (disambiguatedLabels in portal/shared/repository-scope-choices.js). A suffixed name can still
// equal another repository's own name, so every repository in a clash moves to its next, more
// specific label until none is shared.
function uniqueNames(repositories) {
  const ownerCounts = countsOf(repositories.map(ownedName));
  const choices = repositories.map((repository) => {
    const { id, name, owner, key } = repository;
    const suffix = owner && ownerCounts.get(ownedName(repository)) === 1 ? owner : key;
    const suffixed = [`${name} (${suffix})`, `${name} (${id})`];
    return name === NO_REPOSITORY ? suffixed : [name, ...suffixed];
  });
  for (;;) {
    const counts = countsOf(choices.map(([label]) => label));
    const clashing = choices.filter((labels) => labels.length > 1 && counts.get(labels[0]) > 1);
    if (!clashing.length) break;
    for (const labels of clashing) labels.shift();
  }
  return new Map(repositories.map(({ id }, index) => [id, choices[index][0]]));
}

const ownedName = ({ name, owner }) => JSON.stringify([name, owner]);

function countsOf(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

function firstPathSegment(url) {
  try {
    return new URL(url).pathname.split("/").filter(Boolean)[0] ?? null;
  } catch {
    return null;
  }
}
