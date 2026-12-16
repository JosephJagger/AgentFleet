export type ArchiveKind = "project" | "session";
export type ArchiveAction = "archive" | "restore" | "delete";
export type ArchiveTarget = {
  kind: ArchiveKind;
  id: string;
  action: ArchiveAction;
};
export type ArchivePreview = {
  id: string;
  name: string;
  kind: ArchiveKind;
  provider: string;
  machine_id: string;
  project_id: string;
  version: string;
  archived: boolean;
  parentArchived: boolean;
  sessionCount: number;
};
export type ArchivePage = {
  items: {
    id: string;
    name: string;
    kind: ArchiveKind;
    provider: string;
    host: string;
    machineId: string;
    archivedAt: string | null;
    deletedAt: string | null;
    cleanupState: string | null;
  }[];
  total: number;
  nextOffset: number | null;
};
let handler: (() => Promise<string>) | undefined;
export function setPanelCodeHandler(value: typeof handler) {
  handler = value;
}
export function requestPanelCode() {
  if (!handler)
    return Promise.reject(new Error("请在面板中完成动态验证码验证"));
  return handler();
}
