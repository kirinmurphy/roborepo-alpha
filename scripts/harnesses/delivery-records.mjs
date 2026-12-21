// The folders where `roborepo delivery ci --wait` and `roborepo delivery follow-up` keep their
// records. A sandboxed shell may write them in Claude and Codex: without them one session cannot
// tell that another is already on the pull request. Beside the scratch folder (a temporary
// location), nothing else under ~/.roborepo is granted.
// Each provider renders them in its own syntax (Claude folders, Codex `/**` globs).
export const DELIVERY_RECORD_FOLDERS = Object.freeze(["~/.roborepo/delivery/ci", "~/.roborepo/delivery/follow-up"]);
