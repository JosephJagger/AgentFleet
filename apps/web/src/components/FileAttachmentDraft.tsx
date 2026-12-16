import { Paperclip, X } from 'lucide-react';
import { t, systemText } from '../i18n';
import type { FileAttachment } from '../lib/file-drafts';

export function FileAttachmentDraft({file,busy,onRemove,onRetry}:{file:FileAttachment;busy:boolean;onRemove:()=>void;onRetry:()=>void}) {
  const size=file.size>=1024*1024?`${(file.size/1024/1024).toFixed(1)} MiB`:`${Math.max(1,Math.ceil(file.size/1024))} KiB`;
  return <div className="attachment-chip attachment-chip--file">
    <div className="attachment-file-row"><Paperclip size={14}/><span title={file.relativePath}>{file.relativePath}</span><small>{size}</small><button type="button" aria-label={t('移除 {0}',file.relativePath)} onClick={onRemove}><X size={13}/></button></div>
    {file.state==='uploading' && <div className="attachment-file-row" role="status"><progress max={100} value={file.progress} aria-label={t('上传进度')}/><small>{file.progress===100?t('正在校验…'):`${file.progress}%`}</small></div>}
    {file.state==='ready' && <small>{t('已上传')}</small>}
    {file.state==='error' && <><small className="attachment-file-error" role="alert">{systemText(file.error??t('附件上传失败，请重试'))}</small><button className="attachment-file-retry" type="button" disabled={busy} onClick={onRetry}>{t('重试上传')}</button></>}
  </div>;
}
