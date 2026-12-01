import { createHash } from "node:crypto";

export function collectorMessage(method, path, timestamp, body) {
  const digest = createHash("sha256").update(body).digest("hex");
  return Buffer.from(`${method}\n${path}\n${timestamp}\n${digest}`);
}
