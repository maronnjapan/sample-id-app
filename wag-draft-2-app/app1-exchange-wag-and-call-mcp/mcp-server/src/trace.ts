/**
 * このプロセスの動きの記録（../../trace）。どのロールの仕組みでもない、動きを見るための道具である。
 *
 * 受けたリクエストと応答、処理の途中のメモを ../../traces/app1/mcp-server.jsonl に記録し、要点を端末にも出す。
 * このプロセスが送るリクエスト（認可サーバーの JWK Set の取得）にも、MCP サーバーとして名乗らせる。
 */
import { createTracer } from '@wag-sample/trace';

export const tracer = createTracer({ process: 'mcp-server', file: '../../traces/app1/mcp-server.jsonl' });

/** MCP サーバー。メモはこの名前で記録する。 */
export const mcpServer = tracer.as({ lane: 'mcp', name: 'MCP サーバー' });

tracer.identifyOutgoingRequests(mcpServer.party);
