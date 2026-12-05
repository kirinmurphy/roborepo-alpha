// Section 1, "Where your tokens go": tokens over time, stacked into re-read context, new context
// and output, with a flag at each change that could move the trend. The reader picks the range and
// the step; selecting a flag zooms to the time around it. Three figures sit under the chart.
import { conditionTemplate, setText } from "./conditions-dom.js";
import { compositionParts } from "./report-model.js";
import { tokShort, shareLabel } from "./token-format.js";
import { RANGES, STEPS, autoStep, availableSteps, rangeWindow, tokenSeries, seriesTotals, chartEvents } from "./token-series.js";

const SVG = "http://www.w3.org/2000/svg";
// The chart is drawn at the width it is shown at, so its text stays at the page's size; its height
// is fixed so a wide window does not make it tall.
let WIDTH = 720;
const HEIGHT = 130;
const PLOT = { left: 44, right: 8, top: 22, bottom: 24 };
const PART_KEYS = ["reread", "new", "output"];

// The reader's choices outlive the page's polls: a new report redraws with the same view.
const view = { range: "all", step: "auto", focus: null };
let lastData = null;

export function renderWhereTokensGo(data) {
  lastData = data;
  wireControls();
  drawChart(data);
  const composition = data.composition;
  const figures = document.getElementById("composition-figures");
  figures.replaceChildren(
    figure("Tokens this week", tokShort(composition?.week?.total), `${tokShort(composition?.all?.total)} in this report`),
    concentrationFigure(composition?.concentration),
    startupFigure(data.startup_context),
  );
}

// Zoom the chart to the day around a moment and bring it into view, for "Show on chart".
export function focusChartOn(ms, label) {
  view.focus = { ms, label };
  redraw();
  document.getElementById("where-tokens-go")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function wireControls() {
  const ranges = document.getElementById("series-ranges");
  if (ranges.dataset.wired) return;
  ranges.dataset.wired = "1";
  for (const range of Object.keys(RANGES)) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.range = range;
    button.textContent = range === "all" ? "All" : range;
    button.onclick = () => {
      view.range = range;
      view.focus = null;
      redraw();
    };
    ranges.appendChild(button);
  }
  document.getElementById("series-step").onchange = (event) => {
    view.step = event.target.value;
    redraw();
  };
  document.getElementById("series-focus-reset").onclick = () => {
    view.focus = null;
    redraw();
  };
}

const redraw = () => lastData && drawChart(lastData);

function drawChart(data) {
  const timeline = data.timeline ?? [];
  const chart = document.getElementById("series-chart");
  const frame = rangeWindow(timeline, view.focus ? "24h" : view.range, view.focus?.ms ?? null);
  for (const button of document.querySelectorAll("#series-ranges button")) button.setAttribute("aria-pressed", String(!view.focus && button.dataset.range === view.range));
  const focusNote = document.getElementById("series-focus");
  focusNote.hidden = !view.focus;
  if (view.focus) setText(focusNote, "[data-focus-label]", `Around "${view.focus.label}", ${new Date(view.focus.ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`);
  chart.replaceChildren();
  WIDTH = Math.max(320, Math.round(chart.getBoundingClientRect().width) || 720);
  chart.setAttribute("viewBox", `0 0 ${WIDTH} ${HEIGHT}`);
  if (!frame) {
    chart.setAttribute("aria-label", "No token captures to chart yet");
    renderLegend(compositionParts(null));
    return;
  }
  const span = frame.to - frame.from;
  const steps = availableSteps(span);
  const step = view.step !== "auto" && steps.includes(view.step) ? view.step : steps.includes(autoStep(span)) ? autoStep(span) : steps.at(-1) ?? "week";
  renderStepOptions(steps, step);
  const series = tokenSeries(timeline, { ...frame, step });
  const parts = compositionParts(seriesTotals(series));
  renderLegend(parts);
  chart.setAttribute("aria-label", `Tokens per ${step}: ${parts.map((part) => `${part.label} ${shareLabel(part.share)}`).join(", ")}`);
  drawBars(chart, series, step);
  drawEvents(chart, chartEvents(data), series);
}

function renderStepOptions(steps, step) {
  const select = document.getElementById("series-step");
  const options = ["auto", ...Object.keys(STEPS)];
  select.replaceChildren(...options.map((value) => {
    const option = new Option(value === "auto" ? `Auto (${step})` : `By ${value}`, value);
    option.disabled = value !== "auto" && !steps.includes(value);
    return option;
  }));
  select.value = view.step !== "auto" && steps.includes(view.step) ? view.step : "auto";
}

function renderLegend(parts) {
  const legend = document.getElementById("composition-legend");
  legend.replaceChildren();
  for (const part of parts) {
    const item = conditionTemplate("composition-legend-template");
    item.querySelector("[data-swatch]").classList.add(`composition-${part.key}`);
    setText(item, "[data-label]", part.label);
    setText(item, "[data-share]", shareLabel(part.share));
    setText(item, "[data-tokens]", `${tokShort(part.tokens)} tokens`);
    item.title = `${part.label}: ${tokShort(part.tokens)} tokens in the range shown`;
    legend.appendChild(item);
  }
}

const plotHeight = HEIGHT - PLOT.top - PLOT.bottom;
const plotWidthNow = () => WIDTH - PLOT.left - PLOT.right;
const xOf = (series, ms) => {
  const from = series[0].start;
  const to = series.at(-1).end;
  return PLOT.left + ((ms - from) / Math.max(1, to - from)) * plotWidthNow();
};

function drawBars(chart, series, step) {
  const max = Math.max(1, ...series.map((bucket) => bucket.total));
  const yOf = (value) => PLOT.top + plotHeight - (value / max) * plotHeight;
  for (const fraction of [0, 0.5, 1]) {
    const y = yOf(max * fraction);
    chart.appendChild(svg("line", { x1: PLOT.left, x2: WIDTH - PLOT.right, y1: y, y2: y, class: "series-grid" }));
    chart.appendChild(svg("text", { x: PLOT.left - 6, y: y + 4, class: "series-axis", "text-anchor": "end" }, tokShort(max * fraction)));
  }
  const slot = plotWidthNow() / series.length;
  const width = Math.max(1, slot * 0.78);
  series.forEach((bucket, index) => {
    const x = PLOT.left + index * slot + (slot - width) / 2;
    let top = PLOT.top + plotHeight;
    const group = svg("g", { class: "series-bar" });
    for (const key of PART_KEYS) {
      const height = (bucket[key] / max) * plotHeight;
      if (height <= 0) continue;
      top -= height;
      group.appendChild(svg("rect", { x, y: top, width, height, class: `series-${key}` }));
    }
    const share = (key) => (bucket.total ? shareLabel(bucket[key] / bucket.total) : "0%");
    group.appendChild(svg("title", {}, `${bucketLabel(bucket.start, step, true)}: ${tokShort(bucket.total)} tokens · ${share("reread")} re-read · ${share("new")} new · ${share("output")} output · ${bucket.sessions} session${bucket.sessions === 1 ? "" : "s"}`));
    // A transparent hit area keeps thin bars hoverable.
    group.appendChild(svg("rect", { x: PLOT.left + index * slot, y: PLOT.top, width: slot, height: plotHeight, class: "series-hit" }));
    chart.appendChild(group);
  });
  const labelEvery = Math.max(1, Math.ceil(series.length / 6));
  series.forEach((bucket, index) => {
    if (index % labelEvery) return;
    chart.appendChild(svg("text", { x: PLOT.left + index * slot + slot / 2, y: HEIGHT - 6, class: "series-axis", "text-anchor": "middle" }, bucketLabel(bucket.start, step)));
  });
}

function drawEvents(chart, events, series) {
  const from = series[0].start;
  const to = series.at(-1).end;
  for (const event of events) {
    const ms = Date.parse(event.ts);
    if (ms < from || ms > to) continue;
    const x = xOf(series, ms);
    const flag = svg("g", { class: `series-flag series-flag-${event.kind}`, tabindex: "0", role: "button" });
    flag.setAttribute("aria-label", `${event.label}: show the day around it`);
    flag.appendChild(svg("line", { x1: x, x2: x, y1: PLOT.top - 10, y2: PLOT.top + plotHeight }));
    flag.appendChild(svg("path", { d: `M${x} ${PLOT.top - 14}h9l-3 4 3 4h-9z` }));
    flag.appendChild(svg("title", {}, `${event.label} · ${new Date(ms).toLocaleString()} · select to zoom in`));
    const zoom = () => {
      view.focus = { ms, label: event.label };
      redraw();
    };
    flag.addEventListener("click", zoom);
    flag.addEventListener("keydown", (key) => (key.key === "Enter" || key.key === " ") && (key.preventDefault(), zoom()));
    chart.appendChild(flag);
  }
}

function bucketLabel(ms, step, full = false) {
  const date = new Date(ms);
  const day = date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  if (step === "hour") return full || date.getHours() === 0 ? `${day} ${date.toLocaleTimeString(undefined, { hour: "numeric" })}` : date.toLocaleTimeString(undefined, { hour: "numeric" });
  return step === "week" ? (full ? `Week of ${day}` : day) : day;
}

function svg(name, attributes, text) {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  if (text != null) node.textContent = text;
  return node;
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
