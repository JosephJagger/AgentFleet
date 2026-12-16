import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "../lib/api";
import { t } from "../i18n";
export type ImageLoading = "on-demand" | "automatic";
const ImagePolicy = createContext<{ loading: ImageLoading; request: () => void } | null>(null);
export function useImageLoading(enabled = true) {
  const policy = useContext(ImagePolicy);
  const request = policy?.request;
  useEffect(() => { if (enabled) request?.(); }, [enabled, request]);
  return policy?.loading ?? "on-demand";
}
export function ProjectImagePolicy({ projectId, children }: {projectId:string;children:ReactNode}) {
  const [requested, setRequested] = useState<string>();
  const [policy, setPolicy] = useState<{id:string;loading:ImageLoading}>();
  const request = useCallback(() => setRequested(projectId), [projectId]);
  useEffect(() => {
    if (requested !== projectId) return;
    let active = true;
    Promise.resolve().then(() => active ? api.projectImagePolicy(projectId) : undefined).then(value => {
      if (active && value) setPolicy({id:projectId,loading:value.loading});
    }).catch(() => {});
    return () => { active = false; };
  }, [projectId, requested]);
  const value = useMemo(() => ({ request, loading: policy?.id === projectId ? policy.loading : "on-demand" as const }), [policy, projectId, request]);
  return <ImagePolicy.Provider value={value}>{children}</ImagePolicy.Provider>;
}
export function ProjectImageSettings({ projectId }: {projectId:string}) {
  const [loading, setLoading] = useState<ImageLoading>("on-demand");
  const [saved, setSaved] = useState<ImageLoading>("on-demand");
  const [ready, setReady] = useState(false), [busy,setBusy] = useState(false), [error,setError] = useState("");
  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => api.projectImagePolicy(projectId)).then(value => { if(active && value) {setLoading(value.loading);setSaved(value.loading);setReady(true);} }).catch(() => {if(active)setError(t("图片设置读取失败，请重新打开设置。"));});
    return () => {active = false;};
  }, [projectId]);
  return <div className="history-policy-form">
    <label className="settings-field"><span>{t("会话图片")}</span><select aria-label={t("会话图片")} value={loading} disabled={!ready || busy} onChange={event=>setLoading(event.target.value as ImageLoading)}>
      <option value="on-demand">{t("点击后加载（推荐）")}</option><option value="automatic">{t("自动加载")}</option>
    </select></label>
    <p className="subtle">{t("仅影响面板显示，不影响智能体使用图片。")}</p>
    {error && <p role="alert">{error}</p>}
    <button className="button" type="button" disabled={!ready || busy || saved === loading} onClick={async()=>{setBusy(true);setError("");try{await api.saveProjectImagePolicy(projectId,loading);setSaved(loading);}catch(e){setError(e instanceof Error?e.message:t("操作未完成，请稍后重试"));}finally{setBusy(false);}}}>{busy?t("正在保存…"):t("保存图片设置")}</button>
  </div>;
}
