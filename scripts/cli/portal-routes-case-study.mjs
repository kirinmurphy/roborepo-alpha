// /api/case-study/settings: the case study folder the Config page asks for when the case-study package
// turns on, and changes from that package's row. A POST passes the portal's origin and token check
// in route(), as /api/config/permissions does; that is the same trust as the portal's other config
// writes, while an agent's own route, `roborepo case-study config`, still asks first.
import { readSettings } from "../../modules/case-study/settings.mjs";
import { savePackageSetup } from "./package-setup.mjs";
import { readJsonBody, send } from "./portal-routes-http.mjs";
import { defineRoutes } from "./portal-router.mjs";
import { STATE_ROOT } from "./roots.mjs";

const json = (res, status, body) => send(res, status, "application/json", JSON.stringify(body));

export const caseStudyRoutes = defineRoutes([
  {
    method: "GET",
    path: "/api/case-study/settings",
    handler: (req, res) => {
      try {
        json(res, 200, { destination: readSettings(STATE_ROOT).destination ?? null });
      } catch (error) {
        json(res, 500, { error: error.message });
      }
      return true;
    },
  },
  {
    method: "POST",
    path: "/api/case-study/settings",
    handler: (req, res) => {
      readJsonBody(req, (body, err) => {
        if (err) return json(res, 400, { error: "invalid JSON body" });
        if (typeof body?.destination !== "string") return json(res, 400, { error: "expected { destination: string }" });
        try {
          json(res, 200, { ok: true, destination: savePackageSetup("case-study-folder", body.destination) });
        } catch (error) {
          json(res, 400, { error: error.message });
        }
      });
      return true;
    },
  },
]);
