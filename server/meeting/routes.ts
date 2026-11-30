import type { Express } from "express";
import { fileURLToPath } from "node:url";
import { adminWebAccess } from "../adminWeb";

/** Local audio preflight only. No provider, database, or paid-start dependency. */
export function registerMeetingPreflight(app: Express) {
  const assets = [
    ["/admin/meeting", "index.html", "html"],
    ["/admin/meeting/preflight.js", "preflight.js", "application/javascript"],
    ["/admin/meeting/policy.mjs", "policy.mjs", "application/javascript"],
    ["/admin/meeting/style.css", "style.css", "text/css"],
    ["/admin/meeting/meeting.js", "meeting.js", "application/javascript"],
    ["/admin/meeting/capture-worklet.js", "capture-worklet.js", "application/javascript"],
  ];
  for (const [route, file, contentType] of assets) {
    app.get(route, (_req, res, next) => {
      if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1") return res.sendStatus(404);
      next();
    }, adminWebAccess, (_req, res) => {
      res.set({
        "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'none'; media-src 'self' blob:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
        "Permissions-Policy": "microphone=(self), camera=(), display-capture=()",
        "X-Content-Type-Options": "nosniff",
      });
      res.type(contentType).sendFile(fileURLToPath(new URL(`./public/${file}`, import.meta.url)));
    });
  }
}
