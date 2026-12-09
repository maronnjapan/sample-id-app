import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';

/**
 * 各ロールの URL。
 * WAG の `iss` は https の URL でなければならない（draft-02 §5.1）ので、どのロールも HTTPS で動かす。
 */
export const PLATFORM = 'https://localhost:4001'; // Platform と、その Workload Identity Provider
export const AUTHORIZATION_SERVER = 'https://localhost:4002'; // Authorization Server
export const RESOURCE = 'https://localhost:4003/mcp'; // Resource Server（MCP サーバー）

/** `npm run certs` が作った証明書で、@hono/node-server を HTTPS で起動するためのオプション。 */
export const tls = {
  createServer,
  serverOptions: {
    key: readFileSync('certs/localhost-key.pem'),
    cert: readFileSync('certs/localhost.pem'),
  },
};
