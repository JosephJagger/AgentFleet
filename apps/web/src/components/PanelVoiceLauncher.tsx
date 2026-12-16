import { Headset } from "lucide-react";
import { lazy, Suspense, useState, type ComponentProps } from "react";
import { t } from "../i18n";
import { useIOSCallActive } from "../lib/ios-voice";
import { readReloadConnection } from "../lib/reload-connections";
import { RouteLoadBoundary } from "./RouteLoadBoundary";

const VoiceControl = lazy(() => import("./PanelVoiceControl").then(m => ({ default: m.PanelVoiceControl })));
export function PanelVoiceLauncher(props: ComponentProps<typeof VoiceControl>) {
  const [opened, setOpened] = useState(false);
  const [restoring] = useState(() => Boolean(readReloadConnection("voice")));
  // An existing Swift call must remain reachable, including after dismissing
  // its sheet. Never open a second microphone from the Web panel during it.
  const nativeCall = useIOSCallActive();
  const button = <div className={nativeCall ? "panel-voice-launcher panel-voice-control" : "panel-voice-launcher"}>
    <button className="button button--secondary" type="button" aria-label={t(nativeCall ? "总控通话控制" : "面板语音总控")} aria-expanded={false} onClick={nativeCall ? undefined : () => setOpened(true)}>
      <Headset size={18}/><span>{t("语音总控")}</span>
    </button>
  </div>;
  if (nativeCall || (!opened && !restoring && !props.liveInteractions)) return button;
  return <RouteLoadBoundary><Suspense fallback={button}>
    <VoiceControl {...props} initiallyExpanded={opened} />
  </Suspense></RouteLoadBoundary>;
}
