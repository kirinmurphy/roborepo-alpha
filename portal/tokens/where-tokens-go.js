// Section 1, "Where your tokens go": one bar splitting tokens into re-read context, new context
// and output, and three figures beside it.
import { conditionTemplate, setText } from "./conditions-dom.js";
import { compositionParts, overstatedNote } from "./report-model.js";
import { tokShort, shareLabel } from "./token-format.js";

export function renderWhereTokensGo(data) {
  const composition = data.composition;
  const parts = compositionParts(composition?.all);
  const bar = document.getElementById("composition-bar");
  const legend = document.getElementById("composition-legend");
  bar.replaceChildren();
  legend.replaceChildren();
  bar.setAttribute("aria-label", parts.map((part) => `${part.label} ${shareLabel(part.share)}`).join(", "));
  for (const part of parts) {
    const segment = document.createElement("span");
    segment.className = `composition-segment composition-${part.key}`;
    // A part too small to see still gets a sliver, so the bar never implies it is zero.
    segment.style.flexGrow = String(part.tokens > 0 ? Math.max(part.share, 0.004) : 0);
    bar.appendChild(segment);
    const item = conditionTemplate("composition-legend-template");
    item.querySelector("[data-swatch]").classList.add(`composition-${part.key}`);
    setText(item, "[data-label]", part.label);
    setText(item, "[data-share]", shareLabel(part.share));
    setText(item, "[data-tokens]", `${tokShort(part.tokens)} tokens`);
    legend.appendChild(item);
  }

  const figures = document.getElementById("composition-figures");
  figures.replaceChildren(
    figure("Tokens this week", tokShort(composition?.week?.total), `${tokShort(composition?.all?.total)} in this report`),
    concentrationFigure(composition?.concentration),
    startupFigure(data.startup_context),
  );

  const note = document.getElementById("composition-overstated");
  const text = overstatedNote(composition);
  note.hidden = !text;
  note.textContent = text ?? "";
}

function concentrationFigure(concentration) {
  if (!concentration?.sessions) return figure("Held by the largest sessions", "—", "no sessions with token data");
  // With no more sessions than the group size, the largest sessions are all of them and the share
  // is always 100%, so only the median says anything.
  if (concentration.sessions <= concentration.largest_count) {
    return figure("Median session", tokShort(concentration.median_session_tokens), `${concentration.sessions} session${concentration.sessions === 1 ? "" : "s"} · too few to single out the largest`);
  }
  return figure(
    `Held by the ${concentration.largest_count} largest sessions`,
    shareLabel(concentration.largest_share),
    `of ${concentration.sessions} sessions · median session ${tokShort(concentration.median_session_tokens)}`,
  );
}

// Sessions captured before context size was recorded are left out of the median, with the count.
function startupFigure(startup) {
  if (startup?.median == null) return figure("Median startup context", "not measured yet", "recorded for sessions captured from now on");
  const unknown = startup.unknown_sessions ? ` · ${startup.unknown_sessions} not measured` : "";
  return figure("Median startup context", tokShort(startup.median), `${startup.measured_sessions} session${startup.measured_sessions === 1 ? "" : "s"} measured${unknown}`);
}

function figure(label, value, note) {
  const item = conditionTemplate("composition-figure-template");
  setText(item, "[data-label]", label);
  setText(item, "[data-value]", value);
  setText(item, "[data-note]", note);
  return item;
}
