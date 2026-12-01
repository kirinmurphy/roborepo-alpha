// Production finding thresholds. The oracle deliberately defines its own independent policy.
export const SPIKE_SIGMA = 2;
export const MIN_SPIKE_THRESHOLD = 50_000;
export const HEAVY_RESULT_CHARS = 40_000;
export const LOOP_REPEAT_THRESHOLD = 8;
export const LARGE_DOCUMENT_READ_CHARS = 20000;
export const REPEATED_DOCUMENT_READ_COUNT = 2;
export const DOC_EXTS = new Set([".md", ".mdx", ".rst", ".txt"]);
export const SOURCE_EXTS = new Set([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".json", ".css", ".scss", ".sh", ".py", ".rb", ".go", ".rs", ".java", ".kt", ".swift", ".php", ".cs", ".cpp", ".c", ".h", ".hpp", ".toml", ".yaml", ".yml"]);
// Recommended actions: how many are shown, and the share of the report's tokens an action must be
// able to remove before it is worth showing.
export const MAX_ACTIONS = 3;
export const ACTION_MIN_SHARE = 0.01;
// The long-sessions action fires when this many of the largest sessions hold more than this share.
export const LONG_SESSION_COUNT = 20;
export const LONG_SESSION_SHARE = 0.5;
