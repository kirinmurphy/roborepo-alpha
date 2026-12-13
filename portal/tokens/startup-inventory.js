// The startup inventory: what loads before any work, largest first. Shown in the "Trim what loads
// every call" row and always in All data.
import { conditionTemplate, setText } from "./conditions-dom.js";
import { startupInventory } from "./report-model.js";
import { fmt, tokShort } from "./token-format.js";

// `limit` keeps the largest rows and says how many more All data lists.
export function renderStartupInventory(host, config, report, { limit = Infinity } = {}) {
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
  for (const row of inventory.rows.slice(0, limit)) {
    const item = conditionTemplate("startup-inventory-row-template");
    const link = item.querySelector("a");
    link.textContent = row.label;
    link.href = row.href;
    link.title = "Open the Agents page to turn this package off";
    setText(item, "[data-tokens]", `~${fmt(row.tokens)} tokens`);
    list.appendChild(item);
  }
  const more = inventory.rows.length - limit;
  if (more > 0) list.after(Object.assign(document.createElement("p"), { textContent: `${more} smaller ${more === 1 ? "one is" : "are"} listed under All data.` }));
  if (!inventory.rows.length) list.replaceWith(Object.assign(document.createElement("p"), { className: "empty-msg", textContent: "No package adds startup context." }));
  const mcp = block.querySelector("[data-mcp]");
  mcp.hidden = !inventory.mcp_servers.length;
  mcp.textContent = `MCP servers in use (their tool definitions also load at startup; not sized): ${inventory.mcp_servers.join(", ")}`;
  host.replaceChildren(block);
}
