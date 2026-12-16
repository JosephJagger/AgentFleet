import {parseCursorSettings} from './cursor-settings.js';
export {parseCursorOptions as parseDevinOptions} from './cursor-settings.js';
export type {CursorOption as DevinOption,CursorSettings as DevinSettings} from './cursor-settings.js';
/** Standard ACP options, with permissions exclusively controlled by native rules. */
export function parseDevinSettings(value:unknown){
  const settings=parseCursorSettings(value);
  if(!settings||settings.permissionMode!==undefined)return undefined;
  return settings;
}
export function supportsDevinSettings(version:string){
  const m=/^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return !!m&&(Number(m[1])>0||Number(m[2])>30||Number(m[2])===30&&Number(m[3])>=183);
}
