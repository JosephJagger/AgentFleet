import {t} from '../i18n';
import {api} from './api';
import type {HostOperation} from './types';

export async function waitForModelRefresh(operation:HostOperation, signal:AbortSignal, waitForCatalog=false){
  const deadline = Date.now() + 60_000;
  while (["accepted", "running"].includes(operation.state) || (waitForCatalog && operation.state==="succeeded" && operation.result?.catalogReported!==true)) {
    if (signal.aborted) return;
    if (Date.now() >= deadline) throw new Error(t("主机仍在读取模型，请稍后重试。"));
    await new Promise<void>(resolve => {
      const finish = () => { clearTimeout(timer); signal.removeEventListener("abort", finish); resolve(); };
      const timer = setTimeout(finish, 5_000);
      signal.addEventListener("abort", finish, {once:true});
    });
    if (signal.aborted) return;
    operation = await api.readHostOperation(operation.id, signal);
  }
  if (signal.aborted) return;
  if (operation.state !== "succeeded") throw new Error(operation.error?.message ?? t("模型加载失败，请重试。"));
}
