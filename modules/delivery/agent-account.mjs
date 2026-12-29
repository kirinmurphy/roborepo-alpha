// The agent's own account on the repo's host, for reads made outside an agent's shell. Agent shells
// already carry its environment; hooks and other processes do not, and would read as the user.
import { hasForgeCapability } from "../forge/index.mjs";

// `{ env }` to pass to the provider's calls, or null when agents act as the user: no account is
// signed in, or its package is off. `packageEnabled(provider)` comes from the caller, which knows
// the package state.
export function agentAccount({ provider, stateRoot, packageEnabled }) {
  if (!hasForgeCapability(provider, "agent-identity")) return null;
  const adapter = provider.adapters.agentIdentity;
  if (!adapter.readStoredLogin(stateRoot).loggedIn || !packageEnabled(provider)) return null;
  return { env: adapter.agentEnv(stateRoot) };
}
