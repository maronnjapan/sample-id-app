/**
 * このプロセスの動きの記録（../../trace）。どのロールの仕組みでもない、動きを見るための道具である。
 *
 * 受けたリクエストと応答、処理の途中のメモ（アクセストークンと scope の確認）を ../../traces/app3/mcp-server-y-logs.jsonl に記録し、要点を端末にも出す。
 * このプロセスが送るリクエスト（中央 IdP の JWK Set の取得）にも、MCP サーバー Y として名乗らせる。
 */
import { createTracer } from '@wag-sample/trace';

export const tracer = createTracer({ process: 'mcp-server-y-logs', file: '../../traces/app3/mcp-server-y-logs.jsonl' });

/** MCP サーバー Y。メモはこの名前で記録する。 */
export const mcpServer = tracer.as({ lane: 'mcp-y', name: 'MCP サーバー Y' });

tracer.identifyOutgoingRequests(mcpServer.party);
