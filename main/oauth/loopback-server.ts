import http from "node:http";
import { URL } from "node:url";

export class LoopbackServerError extends Error {}

export const waitForOAuthCallback = (
  redirectUri: string,
  state: string,
  signal: AbortSignal,
): Promise<URLSearchParams> => {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const target = new URL(redirectUri);
    if (target.protocol !== "http:") {
      reject(new LoopbackServerError("Redirect URI must use http scheme"));
      return;
    }

    const server = http.createServer((req, res) => {
      if (!req.url) {
        res.writeHead(400);
        res.end();
        return;
      }
      const requestUrl = new URL(req.url, `http://${target.host}`);
      if (requestUrl.pathname !== target.pathname) {
        res.writeHead(404);
        res.end();
        return;
      }
      if (requestUrl.searchParams.get("state") !== state) {
        res.writeHead(400);
        res.end();
        return;
      }

      const content = Buffer.from(
        "<html><body><h1>Authentication Complete</h1><p>You may close this window.</p></body></html>",
        "utf8",
      );
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": content.length,
      });
      res.end(content);

      cleanup();
      resolve(requestUrl.searchParams);
    });

    server.on("error", (err) => {
      cleanup();
      reject(err);
    });

    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
      server.close();
    };

    const onAbort = () => {
      cleanup();
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });

    const port = target.port ? Number(target.port) : 80;

    server.listen({ host: target.hostname, port });
  });
};
