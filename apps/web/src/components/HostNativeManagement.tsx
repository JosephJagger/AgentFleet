import { BedrockPanel } from "./BedrockPanel";
import { NativeImportPanel } from "./NativeImportPanel";
import { SkillRootsPanel } from "./SkillRootsPanel";
import { SettingsSections } from "./SettingsSections";
import { User, Plug, Server, FlaskConical } from "lucide-react";
import { useState } from "react";
import { useNativeOperations } from "./useNativeOperations";
import { t, systemText } from "../i18n";
import type { Machine } from "../lib/types";
import { CodexOperationsPanel } from "./CodexOperationsPanel";
export function HostNativeManagement({ machine }: { machine: Machine }) {
  const [section, setSection] = useState<"account" | "integrations" | "environment" | "experimental">("account");
  const { operations, error, reload } = useNativeOperations(machine.id, 4_000);
  return <div><h3>{t("主机账号与原生环境")}</h3><p>{t("直接管理所选主机的账号、额度、插件和原生环境，无需选择或创建会话。变更仅影响此主机，不会同步账号到其他主机。")}</p>
    <SettingsSections label={t("主机原生管理分类")} value={section} onChange={setSection} items={[
      {id:"account",label:t("账号与额度"),icon:<User size={17}/>}, {id:"integrations",label:t("插件与连接"),icon:<Plug size={17}/>}, {id:"environment",label:t("运行环境"),icon:<Server size={17}/>}, {id:"experimental",label:t("实验功能"),icon:<FlaskConical size={17}/>},
    ]}/>
    {section === "account" && <BedrockPanel machine={machine} hostOperations={operations} onChanged={reload}/>}
    {section === "integrations" && <SkillRootsPanel machine={machine} hostOperations={operations} onChanged={reload}/>}
    {section === "environment" && <NativeImportPanel machine={machine} hostOperations={operations} onChanged={reload}/>}
    {error ? <p role="alert">{systemText(error)}</p> : <CodexOperationsPanel key={section} machine={machine} hostOperations={operations} groups={[section]} title={{account:"账号与额度",integrations:"插件与连接",environment:"运行环境",experimental:"实验功能"}[section]} initialOperation={{account:"account.read",integrations:"plugin.catalog",environment:"provider.read",experimental:"memory.status"}[section] as "account.read" | "plugin.catalog" | "provider.read" | "memory.status"} onChanged={reload} />}
  </div>;
}
