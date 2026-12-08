// How a core decision becomes a harness's answer, for any protocol: `defer` is no answer, and an
// `ask` becomes a `deny` where the harness cannot ask (it would otherwise run the call unprompted).
//
//   harness     the harness's display name, for refusals that say it cannot ask
//   acceptsAsk  whether an `ask` answer makes the harness prompt

// The answer for a core decision: { decision, reason }, or null to leave the call to the harness.
export function harnessAnswer(decision, { harness, acceptsAsk }) {
  if (!decision || decision.decision === 'defer') return null
  if (decision.decision === 'ask' && !acceptsAsk) return { decision: 'deny', reason: refusalReason(decision, harness) }
  return { decision: decision.decision, reason: decision.reason }
}

// An ask's reason reworded as a deny. A core ask may carry `refusal` ({ lead, scope, instead }) to
// say what to do instead; one without it keeps its own reason.
function refusalReason(decision, harness) {
  const cannotAsk = `${harness} cannot ask you to confirm it, so agents may not run it`
  if (!decision.refusal) return `${decision.reason} ${cannotAsk}.`
  const { lead, scope = '', instead } = decision.refusal
  return `${lead}. ${cannotAsk}${scope}. ${instead}`
}
