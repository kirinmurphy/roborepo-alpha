// The startup inventory: what loads before any work, largest first. The evidence of the startup
// card, or of a card of its own when the startup action has none.
import { conditionTemplate, setText } from "./conditions-dom.js";
import { startupInventory } from "./report-model.js";
import { fmt, tokShort } from "./token-format.js";

export function renderStartupInventory(host, config, report) {
  const inventory = startupInventory(config, report);
  const block = conditionTemplate("startup-inventory-template");
  // Estimates keep the "~" the Agents page gives them; the measured figure is the total to
  // reconcile them against.
  const measured = inventory.measured_median == null
    ? "Startup not measured yet"
    : `${tokShort(inventory.measured_median)} measured at start (median)`;
  const estimated = inventory.estimated_total == null ? "" : ` · ~${tokShort(inventory.estimated_total)} from rules and skill listings`;
  setText(block, "[data-summary]", measured + estimated);
  const list = block.querySelector("[data-rows]");
  for (const row of inventory.rows) {
    const item = conditionTemplate("startup-inventory-row-template");
    const link = item.querySelector("a");
    link.textContent = row.label;
    link.href = row.href;
    link.title = "Open the Agents page to turn this package off";
    setText(item, "[data-tokens]", `~${tokShort(row.tokens)}`);
    item.title = `~${fmt(row.tokens)} tokens`;
    list.appendChild(item);
  }
  if (!inventory.rows.length) list.replaceWith(Object.assign(document.createElement("p"), { className: "empty-msg", textContent: "No package adds startup context." }));
  const mcp = block.querySelector("[data-mcp]");
  mcp.hidden = !inventory.mcp_servers.length;
  mcp.textContent = `MCP servers (not sized): ${inventory.mcp_servers.join(", ")}`;
  mcp.title = "Their tool definitions also load at startup, but their size is not recorded";
  host.replaceChildren(block);
}
