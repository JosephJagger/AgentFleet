import { createHash } from "node:crypto";
import { AgentError } from "./errors.js";
import { sanitizeCodexResult, type CodexOperationRequest, type CodexOperationResult } from "./codex-operations.js";

const object = (v: unknown): Record<string, unknown> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
type Rpc = (method: string, params: Record<string, unknown> | null) => Promise<unknown>;

/** Never relay credentials or accept a replacement provider configuration blob. */
export async function modelProviderOperation(request: CodexOperationRequest, rpc: Rpc): Promise<CodexOperationResult | undefined> {
  const { operation, arguments: args } = request;
  if (!["providers.read", "providers.default", "providers.save"].includes(operation)) return;
  const catalog = object(await rpc("modelProvider/list", {}));
  if (!Array.isArray(catalog.data) || typeof catalog.defaultProviderId !== "string" || typeof catalog.canChangeDefault !== "boolean") {
    throw new AgentError("CODEX_PROVIDER_UNAVAILABLE", "原生提供方目录不完整，请更新或重新连接主机");
  }
  const providers = catalog.data.map(object);
  const version = createHash("sha256").update(JSON.stringify(catalog)).digest("hex");
  if (operation === "providers.read") return sanitizeCodexResult({ operation, status: "available", rows: [
    { name: "version", detail: version, status: "保存前重新核验目录；原生接口不支持原子版本锁" },
    { name: "default", detail: catalog.defaultProviderId, status: catalog.canChangeDefault ? "可修改" : "原生策略禁止修改" },
    ...providers.slice(0, 48).map(provider => ({ name: provider.id, detail: provider.name,
      status: `${String(object(provider.settings).type ?? "unknown")} · ${provider.canEdit === true ? "可编辑" : "只读"}` })),
  ] })!;
  if (args.version !== version) throw new AgentError("CODEX_CONFIG_CHANGED", "提供方配置已变化，请重新读取后保存");
  const provider = providers.find(item => item.id === args.providerId);
  if (operation === "providers.default") {
    if (!provider || catalog.canChangeDefault !== true) throw new AgentError("CODEX_PROVIDER_UNAVAILABLE", "提供方不存在或原生策略禁止更改默认值");
    const response = object(await rpc("modelProvider/default/set", { providerId: args.providerId }));
    if (response.status !== "ok" || response.overriddenMetadata != null) return { operation, status: "savedUnverified", rows: [] };
  } else {
    if (args.providerId !== undefined && (!provider || provider.canEdit !== true || object(provider.settings).type !== "customGateway")) {
      throw new AgentError("CODEX_PROVIDER_UNAVAILABLE", "只能编辑当前目录中允许修改的自定义网关");
    }
    const response = object(await rpc("modelProvider/config/write", { settings: { type: "customGateway", name: args.name, baseUrl: args.baseUrl,
      ...(args.providerId ? { providerId: args.providerId } : {}), ...(args.envKey ? { envKey: args.envKey } : {}) } }));
    const saved = object(response.provider);
    if (typeof saved.id !== "string" || saved.name !== args.name || saved.baseUrl !== args.baseUrl) return { operation, status: "savedUnverified", rows: [] };
    return sanitizeCodexResult({ operation, status: "savedRequiresReconnect", rows: [{ name: saved.id, detail: saved.name, status: "已保存网关" }] })!;
  }
  return { operation, status: "savedRequiresReconnect", rows: [] };
}
