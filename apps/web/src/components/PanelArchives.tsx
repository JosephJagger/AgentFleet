import {
  lazy,
  Suspense,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { Archive } from "lucide-react";
import { RouteLoadBoundary } from "./RouteLoadBoundary";
import { ArchiveContext as Context, archiveErrorText as errorText } from "./ArchiveFields";
import { api } from "../lib/api";
import {
  type ArchiveTarget,
  type ArchivePreview,
  type ArchiveKind,
  setPanelCodeHandler,
} from "../lib/panel-archives";
import { t } from "../i18n";
import { ApiError } from "../lib/types";
import "../panel-archives.css";
const ArchiveDialog = lazy(() => import("./ArchiveDialog").then(module => ({ default: module.ArchiveDialog })));
export function ArchiveButton({ kind, id }: { kind: ArchiveKind; id: string }) {
  const c = useContext(Context);
  return (
    <button
      type="button"
      className={
        kind === "project" ? "project-create-session" : "button button--quiet session-archive-button"
      }
      title={t("归档")}
      onClick={() => c.open({ kind, id, action: "archive" })}
    >
      <Archive size={16} aria-hidden="true" />
      <span>{t("归档")}</span>
    </button>
  );
}
export function ArchiveProvider({
  children,
  goBind,
  onChanged,
}: {
  children: ReactNode;
  goBind: () => void;
  onChanged: () => Promise<void>;
}) {
  const [target, setTarget] = useState<ArchiveTarget>(),
    [preview, setPreview] = useState<ArchivePreview>(),
    [error, setError] = useState(""),
    [code, setCode] = useState(""),
    [name, setName] = useState(""),
    [busy, setBusy] = useState(false),
    [native, setNative] = useState(false),
    [needsBinding, setNeedsBinding] = useState(false);
  const pending = useRef<ArchiveTarget | undefined>(undefined),
    resolver = useRef<
      { resolve: (s: string) => void; reject: (e: Error) => void } | undefined
    >(undefined),
    requestId = useRef("");
  const open = (value: ArchiveTarget) => {
    requestId.current = crypto.randomUUID();
    setTarget(value);
    setPreview(undefined);
    setCode("");
    setName("");
    setError("");
    setNeedsBinding(false);
  };
  useEffect(() => {
    setPanelCodeHandler(async () => {
      const status = await api.totpStatus();
      setNeedsBinding(!status.bound);
      setCode("");
      setNative(true);
      return new Promise<string>((resolve, reject) => {
        resolver.current = { resolve, reject };
      });
    });
    return () => {
      setPanelCodeHandler(undefined);
      resolver.current?.reject(new Error("操作已取消"));
    };
  }, [goBind]);
  useEffect(() => {
    if (!target) return;
    let active = true;
    void (async () => {
      const status = await api.totpStatus();
      if (!active) return;
      if (!status.bound) {
        setNeedsBinding(true);
        return;
      }
      const data = await api.archivePreview(target.kind, target.id);
      if (active) setPreview(data);
    })().catch((e) => {
      if (active) setError(errorText(e));
    });
    return () => {
      active = false;
    };
  }, [target, goBind]);
  const close = () => {
    if (busy) return;
    setTarget(undefined);
    setNative(false);
    setNeedsBinding(false);
    pending.current = undefined;
    setCode("");
    resolver.current?.reject(new Error(t("操作已取消")));
    resolver.current = undefined;
  };
  async function submit() {
    if (busy) return;
    if (native) {
      resolver.current?.resolve(code);
      resolver.current = undefined;
      setNative(false);
      setCode("");
      return;
    }
    if (!target || !preview) return;
    setBusy(true);
    setError("");
    try {
      await api.archiveMutation(
        target.kind,
        target.id,
        target.action,
        {
          code,
          name,
          version: preview.version,
          requestId: requestId.current,
        },
      );
      setTarget(undefined);
      setCode("");
      await onChanged();
    } catch (reason) {
      setError(errorText(reason));
      setCode("");
      if (
        reason instanceof ApiError &&
        reason.code === "TOTP_REQUIRED"
      ) {
        setPreview(undefined);
        setNeedsBinding(true);
      }
    } finally {
      setBusy(false);
    }
  }
  function bind() {
    pending.current = target;
    setTarget(undefined);
    setNative(false);
    setNeedsBinding(false);
    resolver.current?.reject(new Error(t("请先绑定验证器")));
    resolver.current = undefined;
    goBind();
  }
  return (
    <Context.Provider
      value={{
        open,
        bound: () => {
          if (pending.current) {
            const value = pending.current;
            pending.current = undefined;
            open(value);
          }
        },
      }}
    >
      {children}
      {(target || native) && <RouteLoadBoundary><Suspense fallback={null}>
        <ArchiveDialog {...{ target, native, preview, error, code, name, busy, needsBinding, setCode, setName, close }}
          onBind={bind} onSubmit={submit} />
      </Suspense></RouteLoadBoundary>}
    </Context.Provider>
  );
}
