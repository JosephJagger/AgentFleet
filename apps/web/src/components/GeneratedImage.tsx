import { useImageLoading } from "./ProjectImagePolicy";
import { useRef, useState } from "react";
import { Download, X } from "lucide-react";
import { t } from "../i18n";
import { isGeneratedImage, isStreamedGeneratedImage, isStoredEventImage } from "../lib/generated-images";
import type { TimelineEvent } from "../lib/types";
import "./generated-image.css";

export function GeneratedImage({ event }: { event: TimelineEvent }) {
  const hidden = event.payloadState === "deleted" || event.payloadState === "suppressed";
  const url = hidden ? undefined : event.images?.find(isGeneratedImage);
  const policy = useImageLoading(!!url);
  const dialog = useRef<HTMLDialogElement>(null);
  const [preview, setPreview] = useState<string>();
  const [failedSource, setFailedSource] = useState<string>();
  if (hidden) return null;
  const available = url && failedSource !== url;
  const extension = url?.startsWith("data:image/jpeg;") ? "jpg" : url?.startsWith("data:image/webp;") ? "webp" : "png";
  if (!available) return <p className="generated-image__status" role="status">{
    event.status === "in_progress" ? t("正在生成图片…")
      : event.status === "failed" ? t("图片生成失败")
      : event.body || (isStreamedGeneratedImage(url) ? t("原图暂不可用，请确认主机在线且原图仍在。") : t("图片暂不可用，原图可能已移动或清理。"))
  }</p>;
  return <figure className="generated-image">
    <button className="generated-image__open" type="button" aria-label={t("放大生成的图片")} onClick={() => { setPreview(url); dialog.current?.showModal(); }}>
      {policy === "automatic" ? <img src={url} alt={t("生成的图片")} loading="lazy" onError={() => setFailedSource(url)} /> : <span className="button">{t("查看图片")}</span>}
    </button>
    <figcaption><span>{t("生成的图片")}</span><a href={isStreamedGeneratedImage(url) ? `${url}&download=1` : url} download={isStoredEventImage(url) ? "" : `generated-image.${extension}`}><Download size={14} aria-hidden="true" />{t("下载图片")}</a></figcaption>
    <dialog ref={dialog} className="image-lightbox" aria-label={t("图片预览")} onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
      <button type="button" className="button" aria-label={t("关闭图片预览")} onClick={() => dialog.current?.close()}><X size={18} /></button>
      {preview === url && <img src={preview} alt={t("图片放大预览")} onError={() => setFailedSource(url)} />}
    </dialog>
  </figure>;
}
