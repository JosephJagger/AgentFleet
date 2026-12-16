import {t} from '../i18n';
import type {CursorOption} from './cursor-settings';

// Translate only known controls. Native identifiers and model names stay intact.
function kind(option:CursorOption){return option.id.toLowerCase();}
export function cursorOptionLabel(option:CursorOption):string {
  const labels:Record<string,string>={model:'模型',mode:'任务模式',effort:'思考强度',reasoning_effort:'思考强度',thinking_level:'思考强度',thought_level:'思考强度',fast:'快速模式'};
  return labels[kind(option)]?t(labels[kind(option)]):option.name;
}
export function cursorValueLabel(option:CursorOption,value:string):string {
  return option.values.find(v=>v.value===value)?.name??value;
}
