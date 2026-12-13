// POST /api/config/packages/setup `{ packageId, value }`: saves the value a package's setup asks for
// (package-setup.mjs) when the Agents page asks it after an enable, or from the package's row. A
// POST passes the portal's origin and token check in route(), as /api/config/permissions does; that
// is the same trust as the portal's other config writes, while an agent's own route to a setting
// (such as `roborepo case-study config`) still asks first.
import { loadPackageCatalog } from "./package-catalog.mjs";
import { savePackageSetup } from "./package-setup.mjs";
import { readJsonBody, send } from "./portal-routes-http.mjs";
import { defineRoutes } from "./portal-router.mjs";

const json = (res, status, body) => send(res, status, "application/json", JSON.stringify(body));

export const packageSetupRoutes = defineRoutes([
  {
    method: "POST",
    path: "/api/config/packages/setup",
    handler: (req, res) => {
      readJsonBody(req, (body, err) => {
        if (err) return json(res, 400, { error: "invalid JSON body" });
        if (typeof body?.packageId !== "string" || typeof body?.value !== "string") {
          return json(res, 400, { error: "expected { packageId: string, value: string }" });
        }
        try {
          const pkg = loadPackageCatalog().find((entry) => entry.id === body.packageId);
          if (!pkg?.setup) return json(res, 404, { error: `${body.packageId} has no setup` });
          json(res, 200, { ok: true, value: savePackageSetup(pkg, body.value) });
        } catch (error) {
          json(res, 400, { error: error.message });
        }
      });
      return true;
    },
  },
]);
