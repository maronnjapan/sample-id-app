/**
 * このプロセスの動きの記録（../../trace）。どのロールの仕組みでもない、動きを見るための道具である。
 *
 * 受けたリクエストと応答、処理の途中のメモ（アクセストークンと scope の確認）を ../../traces/app3/mcp-server-x-tickets.jsonl に記録し、要点を端末にも出す。
 * このプロセスが送るリクエスト（中央 IdP の JWK Set の取得）にも、MCP サーバー X として名乗らせる。
 */
import { createTracer } from '@wag-sample/trace';

export const tracer = createTracer({ process: 'mcp-server-x-tickets', file: '../../traces/app3/mcp-server-x-tickets.jsonl' });

/** MCP サーバー X。メモはこの名前で記録する。 */
export const mcpServer = tracer.as({ lane: 'mcp-x', name: 'MCP サーバー X' });

tracer.identifyOutgoingRequests(mcpServer.party);
