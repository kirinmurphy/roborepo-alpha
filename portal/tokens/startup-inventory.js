// The startup inventory: what loads before any work, largest first. Shown under the "Trim what
// loads every call" action and always in Explore.
import { conditionTemplate, setText } from "./conditions-dom.js";
import { startupInventory } from "./report-model.js";
import { fmt, tokShort } from "./token-format.js";

export function renderStartupInventory(host, config, report) {
  const inventory = startupInventory(config, report);
  const block = conditionTemplate("startup-inventory-template");
  // Estimates keep the "~" the Agents page gives them; the measured figure is the total to
  // reconcile them against.
  const measured = inventory.measured_median == null
    ? "Startup context has not been measured yet."
    : `Measured: a session starts with a median of ${tokShort(inventory.measured_median)} tokens.`;
  const estimated = inventory.estimated_total == null ? "" : ` Estimated from your rules and skill listings: ~${fmt(inventory.estimated_total)}.`;
  setText(block, "[data-summary]", measured + estimated);
  const list = block.querySelector("[data-rows]");
  for (const row of inventory.rows) {
    const item = conditionTemplate("startup-inventory-row-template");
    const link = item.querySelector("a");
    link.textContent = row.label;
    link.href = row.href;
    link.title = "Open the Agents page to turn this package off";
    setText(item, "[data-tokens]", `~${fmt(row.tokens)} tokens`);
    list.appendChild(item);
  }
  if (!inventory.rows.length) list.replaceWith(Object.assign(document.createElement("p"), { className: "empty-msg", textContent: "No package adds startup context." }));
  const mcp = block.querySelector("[data-mcp]");
  mcp.hidden = !inventory.mcp_servers.length;
  mcp.textContent = `MCP servers in use (their tool definitions also load at startup; not sized): ${inventory.mcp_servers.join(", ")}`;
  host.replaceChildren(block);
}
