/** Installs structured HTTP request logging with the application's logger. */

import crypto from "node:crypto";
import type { Express } from "express";
import { pinoHttp } from "pino-http";
import type { Logger } from "pino";

export function applyRequestLogger(app: Express, logger: Logger): void {
  app.use(
    pinoHttp({
      logger,
      genReqId(req) {
        const headerId = req.headers["x-request-id"];
        if (typeof headerId === "string" && headerId.trim().length > 0) {
          return headerId.trim();
        }
        return crypto.randomUUID().slice(0, 8);
      },
      autoLogging: {
        ignore: (req) => req.url === "/api/health" || req.url === "/health",
      },
      customLogLevel(_req, res, err) {
        if (err || res.statusCode >= 500) {
          return "error";
        }
        if (res.statusCode >= 400) {
          return "warn";
        }
        return "info";
      },
      customSuccessMessage(req, res, responseTime) {
        return `${req.method ?? "REQ"} ${req.url ?? ""} ${String(res.statusCode)} (${String(Math.round(responseTime))}ms)`;
      },
      customErrorMessage(req, res, err) {
        return `${req.method ?? "REQ"} ${req.url ?? ""} ${String(res.statusCode)} - ${err.message}`;
      },
      serializers: {
        req(req: { id?: unknown; method?: string; url?: string }) {
          return {
            id: req.id,
            method: req.method,
            url: req.url,
          };
        },
        res(res: { statusCode?: number }) {
          return {
            statusCode: res.statusCode,
          };
        },
      },
    }),
  );
}
