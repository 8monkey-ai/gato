import { readFileSync } from "node:fs";
import { createSecureServer } from "node:http2";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

// A self-signed certificate for 127.0.0.1. The application trusts it through NODE_EXTRA_CA_CERTS.
export const certificateFile = join(import.meta.dir, "tls/cert.pem");
const tls = {
  cert: readFileSync(certificateFile),
  key: readFileSync(join(import.meta.dir, "tls/key.pem")),
};

// A model gateway over HTTPS that answers only the model list and records the HTTP version of each request.
export async function startFakeTlsGateway(offers: "http2" | "http1.1") {
  const versions: string[] = [];
  const handle = (
    request: { httpVersion: string },
    response: {
      setHeader(name: string, value: string): void;
      end(body: string): void;
    },
  ) => {
    versions.push(request.httpVersion);
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ data: [{ id: "test/agent" }] }));
  };
  const server =
    offers === "http2"
      ? createSecureServer({ ...tls, allowHTTP1: true }, handle)
      : createServer(tls, handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `https://127.0.0.1:${port}/api/v1`,
    versions,
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}
