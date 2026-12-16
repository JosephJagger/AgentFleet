import { Kind } from 'graphql/language/kinds.js';
import { parse } from 'graphql/language/parser.js';
import { isRecord } from './util.js';

export function isAntigravityShopifyQuery(tool: Record<string, unknown>): boolean {
  // Antigravity sends the MCP dispatcher as kind=execute without a shell command.
  if (tool.name !== 'call_mcp_tool' || tool.kind !== 'execute') return false;
  const input = tool.rawInput;
  if (!isRecord(input) || input.ServerName !== 'shopify-toolkit_shopify-store-mcp'
    || input.ToolName !== 'shopify_admin_graphql' || !isRecord(input.Arguments)) return false;
  const query = input.Arguments.query;
  if (typeof query !== 'string' || query.length > 64_000) return false;

  try {
    const { definitions } = parse(query, { noLocation: true, maxTokens: 2_000 });
    const operations = definitions.filter(node => node.kind === Kind.OPERATION_DEFINITION);
    return operations.length === 1 && operations[0]?.operation === 'query'
      && definitions.every(node => node.kind === Kind.OPERATION_DEFINITION || node.kind === Kind.FRAGMENT_DEFINITION);
  } catch {
    return false;
  }
}
