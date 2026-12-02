// /api/workspace routes: where the user's own skills live (the workspace), for the Agents page's
// Local tab. Read where it is, preview a move, move it, or keep it where it is. Each call is the one
// workspace-move.mjs call `roborepo workspace move` makes.
import { send, readJsonBody } from "./portal-routes-http.mjs";
import { defineRoutes } from "./portal-router.mjs";
import {
  WorkspaceMoveError,
  applyWorkspaceInChild,
  keepWorkspace,
  moveWorkspace,
  planWorkspaceMove,
  workspaceInfo,
} from "./workspace-move.mjs";

const STATUS_BY_CODE = { usage: 400, refused: 409, failed: 500 };

function sendJson(res, status, body) {
  send(res, status, "application/json", JSON.stringify(body));
}

function sendError(res, error) {
  if (!(error instanceof WorkspaceMoveError)) throw error;
  sendJson(res, STATUS_BY_CODE[error.code] || 500, { error: { message: error.message, code: error.code } });
}

function withBody(req, res, handler) {
  readJsonBody(req, async (body, err) => {
    if (err) return sendJson(res, 400, { error: { message: "invalid JSON body", code: "usage" } });
    try {
      await handler(body && typeof body === "object" && !Array.isArray(body) ? body : {});
    } catch (error) {
      if (error instanceof WorkspaceMoveError) sendError(res, error);
      else sendJson(res, 500, { error: { message: String(error?.message || error), code: "failed" } });
    }
  });
  return true;
}

export const workspaceRoutes = defineRoutes([
  {
    method: "GET",
    path: "/api/workspace",
    handler: (req, res) => {
      sendJson(res, 200, workspaceInfo());
      return true;
    },
  },
  {
    // Where a move to ?path= would put the workspace, so the dialog can say so before it happens.
    method: "GET",
    path: "/api/workspace/move",
    handler: (req, res, { qs }) => {
      try {
        sendJson(res, 200, planWorkspaceMove(new URLSearchParams(qs).get("path")));
      } catch (error) {
        sendError(res, error);
      }
      return true;
    },
  },
  {
    // Copies (or adopts), repoints this server, then re-applies to the harnesses in a child process.
    method: "POST",
    path: "/api/workspace/move",
    handler: (req, res) => withBody(req, res, async ({ path }) => {
      const moved = moveWorkspace(path);
      let applied = null;
      let applyError = null;
      try {
        applied = await applyWorkspaceInChild();
      } catch (error) {
        applyError = error.message;
      }
      sendJson(res, 200, { ...moved, applied: applyError === null, applyError, output: applied, workspace: workspaceInfo() });
    }),
  },
  {
    method: "POST",
    path: "/api/workspace/keep",
    handler: (req, res) => withBody(req, res, async () => sendJson(res, 200, keepWorkspace())),
  },
]);
