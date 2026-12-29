// Whole percent of a context window in use; null until the session's first response.
export type ContextPercent = number | null

// Index of the color level the person closed the row at; null while the row is open.
export type ClosedLevel = number | null

// One piece of a status-line segment and the tone the shared renderer gives it.
export type LimitFragment = { text: string; tone: string }

// The 5h and weekly segments as the terminal status line renders them; null off a subscription or
// before the first response reports a rate limit.
export type LimitSegments = LimitFragment[][] | null

declare module 'claude-code' {
  interface PluginState {
    'context-row': {
      // Share of the model's full window: decides the row's color and whether it shows.
      percent: ContextPercent
      // Share of the auto-compact window, which can be smaller: the figure the row prints.
      compactPercent: ContextPercent
      closedLevel: ClosedLevel
      limits: LimitSegments
    }
  }
}
