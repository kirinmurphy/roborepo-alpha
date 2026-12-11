import { conditionTemplate, setText, shortDate } from "./conditions-dom.js";
import { repositoryLabel, EVENT_NAMES } from "./conditions-format.js";
import { focusChartOn } from "./where-tokens-go.js";

export function renderConditionChanges(report, form, enabled) {
  const container = document.getElementById("condition-changes");
  container.replaceChildren();
  form.setEnabled(enabled);
  for (const change of report?.changes ?? []) {
    const card = conditionTemplate("condition-change-template");
    card.id = `change-${encodeURIComponent(change.marker.marker_id)}`;
    card.tabIndex = -1;
    setText(card, "h3", change.marker.title);
    setText(card, "[data-change-time]", `effective ${shortDate(change.marker.effective_at ?? change.marker.ts)}`);
    const scope = change.marker.scope === "all" ? "everywhere" : repositoryLabel(change.marker.repository_id);
    setText(card, "[data-change-scope]", `Watching ${(change.marker.watching_kinds ?? []).map((kind) => EVENT_NAMES[kind] ?? kind).join(" & ") || "no event kinds"} · ${scope}`);
    // The report words each verdict; the page only shows it.
    for (const comparison of changeVerdicts(change)) {
      const view = comparison.status;
      const item = conditionTemplate("condition-change-verdict-template");
      item.classList.add(view.state);
      setText(item, "strong", comparison.metric ? `${comparison.metric_label}: ${view.label}` : `${EVENT_NAMES[comparison.event_kind] ?? comparison.event_kind}: ${view.label}`);
      // Two bars, the share of sessions with the problem before and after, scaled to the larger.
      const { before, after } = comparison;
      if (!comparison.metric && before?.observations && after?.observations) {
        const bars = item.querySelector("[data-bars]");
        const top = Math.max(before.rate, after.rate, 0.0001);
        bars.querySelector("[data-before]").style.height = `${Math.max(2, Math.round((before.rate / top) * 100))}%`;
        bars.querySelector("[data-after]").style.height = `${Math.max(2, Math.round((after.rate / top) * 100))}%`;
        bars.hidden = false;
      }
      setText(item, "p", view.detail);
      card.querySelector("[data-change-verdicts]").appendChild(item);
    }
    if (!changeVerdicts(change).length) setText(card, "[data-change-verdicts]", "Recorded · no watched problems selected.");
    const effective = Date.parse(change.marker.effective_at ?? change.marker.ts);
    const onChart = card.querySelector("[data-on-chart]");
    onChart.hidden = !Number.isFinite(effective);
    onChart.onclick = () => focusChartOn(effective, change.marker.title);
    const edit = card.querySelector("button:not([data-on-chart])");
    edit.disabled = !enabled;
    edit.onclick = () => form.open(change.marker);
    container.appendChild(card);
  }
  if (!container.children.length) container.textContent = "Record a change when you act on a recommendation, then check whether problems become less frequent.";
}

// The metric verdict, when the change names a metric, then one verdict per watched problem kind.
export function changeVerdicts(change) {
  return [change.metric_comparison, ...change.comparisons].filter(Boolean);
}
