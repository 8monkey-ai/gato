import { connect } from "node:http2";

// Sends one POST over cleartext HTTP/2 with prior knowledge, as a proxy in front of the harness can.
export async function postOverHttp2(
  url: string,
  headers: Record<string, string>,
  body: string,
) {
  const { origin, pathname } = new URL(url);
  const session = connect(origin);
  try {
    const request = session.request({
      ":method": "POST",
      ":path": pathname,
      ...headers,
    });
    request.end(body);
    const [status] = await Promise.all([
      new Promise<number>((resolve, reject) => {
        request.on("response", (head) => resolve(Number(head[":status"])));
        request.on("error", reject);
        session.on("error", reject);
      }),
      new Promise((resolve) => request.on("end", resolve).resume()),
    ]);
    return status;
  } finally {
    session.close();
  }
}
