// Codex-native projection of resolved credential intent. Rendering is not runtime certification:
// callers must verify the selected profile and platform with the native enforcement runner.

// On macOS, a Codex deny pattern with a wildcard in its file name (`*.pem`, `.env.*.local`) stops
// every sandboxed command from deleting or renaming a folder anywhere the pattern reaches, while an
// exact file name does not. Codex therefore gets exact names for each such shared pattern, and the
// `*.pem` wildcard only in personal download folders, where folders are rarely deleted by an agent.
// The price: an unusually named key inside a project (`my-server.pem`, `.env.preview.local`) is
// readable to Codex. `cert.pem` is left out because it is the usual name of the public certificate
// bundles that `curl` and `npm` read.
export const CODEX_FILENAME_WILDCARD_REPLACEMENTS = Object.freeze({
  "//**/*.pem": Object.freeze([
    "//**/key.pem", "//**/privkey.pem", "//**/private.pem", "//**/private-key.pem", "//**/private_key.pem",
    "//**/server.key.pem", "//**/server-key.pem", "//**/client-key.pem", "//**/id_rsa.pem", "//**/id_ed25519.pem",
    "~/Downloads/**/*.pem", "~/Desktop/**/*.pem",
  ]),
  "//**/.env.*.local": Object.freeze([
    "//**/.env.development.local", "//**/.env.production.local", "//**/.env.test.local", "//**/.env.staging.local",
  ]),
});

// Codex on Linux expands each deny glob into the files that exist when a command starts, and refuses
// one anchored at the filesystem root (`/**/.env`: "cannot be safely expanded"), which stops every
// session from starting. Linux therefore gets each root-anchored pattern twice, under the home folder
// and under /tmp, where agents and tools put scratch copies. Other platforms keep the root pattern,
// which macOS enforces as written.
export const CODEX_LINUX_GLOB_ROOTS = Object.freeze(["~/**/", "/tmp/**/"]);

// True when the last path segment holds a wildcard (`*`, `?`, `[`). A trailing `**`, everything
// under a folder, is not a file name.
export function hasFilenameWildcard(pattern) {
  const name = pattern.split("/").at(-1);
  return name !== "**" && /[*?[]/.test(name);
}

export function codexCredentialPermissions(behaviors, { platform = process.platform } = {}) {
  const secrets = behaviors.find((behavior) => behavior.id === "read-secrets");
  if (secrets?.bucket !== "deny") {
    return {
      paths: [],
      notes: secrets?.bucket === "ask" ? ["Credential path-specific prompting is unsupported; no credential denies rendered."] : [],
    };
  }
  // A filename wildcard with no replacement is kept as written: protection wins over folder
  // deletion. codex-credential-projection-check fails on any such pattern in the shipped manifest.
  const shared = (secrets.paths ?? []).flatMap((pattern) => CODEX_FILENAME_WILDCARD_REPLACEMENTS[pattern] ?? [pattern]);
  const paths = shared.flatMap((pattern) => {
    // Claude spells absolute anchors with two slashes; Codex accepts one. Home anchors resolve
    // in the runtime's home, so packed output never captures the builder's home directory.
    if (pattern.startsWith("~/")) return [pattern];
    const absolute = pattern.startsWith("//") ? pattern.slice(1) : pattern;
    if (!absolute.startsWith("/")) throw new Error(`Unsupported Codex credential anchor: ${pattern}`);
    if (platform === "linux" && absolute.startsWith("/**/")) return CODEX_LINUX_GLOB_ROOTS.map((root) => `${root}${absolute.slice(4)}`);
    return [absolute];
  });
  return {
    paths: [...new Set(paths)],
    notes: [
      "Credential denies block reads and writes inside the selected native sandbox.",
      "Enforcement requires runtime verification; browser, MCP and escalated processes are unverified.",
      platform === "linux"
        ? "Linux: Codex refuses root-anchored globs, so each is matched under ~ and /tmp only, against the files that exist when a command starts."
        : "Unbounded deny globs require platform support; Linux and Windows coverage is unverified.",
      "Filename wildcards become exact names, so folders stay deletable; *.pem stays a wildcard only in ~/Downloads and ~/Desktop.",
    ],
  };
}

// The Config panel's credential row says how Codex's list differs from the shared one.
export const CODEX_CREDENTIAL_NOTE = "it matches key and .env files by exact name, so folders stay deletable on macOS; an unusually named key inside a project (my-server.pem, .env.preview.local) stays readable, and *.pem is matched by wildcard only in ~/Downloads and ~/Desktop";
