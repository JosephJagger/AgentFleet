import { memo, useEffect, useState, useSyncExternalStore } from "react";
import { t, useLocale, type Locale } from "../i18n";
import { useTheme } from "../lib/theme";
export const clockCities = [
  {id:"new-york",country:"us",label:"纽约·美东",zone:"America/New_York"},
  {id:"los-angeles",country:"us",label:"洛杉矶·美西",zone:"America/Los_Angeles"},
  {id:"toronto",country:"ca",label:"多伦多",zone:"America/Toronto"},
  {id:"london",country:"gb",label:"伦敦",zone:"Europe/London"},
  {id:"tokyo",country:"jp",label:"东京",zone:"Asia/Tokyo"},
  {id:"beijing",country:"cn",label:"北京",zone:"Asia/Shanghai"},
  {id:"berlin",country:"de",label:"柏林",zone:"Europe/Berlin"},
  {id:"paris",country:"fr",label:"巴黎",zone:"Europe/Paris"},
  {id:"sydney",country:"au",label:"悉尼",zone:"Australia/Sydney"},
];
const clockFormats = new Map<string, Intl.DateTimeFormat[]>();
export function cityTime(date: Date, zone: string, language: Locale = "zh-CN") {
  const key = language + "/" + zone;
  let formats = clockFormats.get(key);
  if (!formats) {
    formats = [new Intl.DateTimeFormat(language,{timeZone:zone,weekday:"short"}),
      new Intl.DateTimeFormat(language,{timeZone:zone,hour:"2-digit",minute:"2-digit",hourCycle:"h23"}),
      new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit"})];
    clockFormats.set(key,formats);
  }
  return {weekday:formats[0].format(date),time:formats[1].format(date),date:formats[2].format(date)};
}
function weatherLabel(code:number) { return code===0?"晴":code<=3?"多云":[45,48].includes(code)?"雾":code>=95?"雷雨":[71,73,75,77,85,86].includes(code)?"雪":[56,57,66,67].includes(code)?"冻雨":code>=51?"雨":"天气"; }
type Forecast={date:string;min:number;max:number;code:number};
type Weather={updatedAt:string|null;cities:Record<string,Forecast[]>};
let cached:Weather={updatedAt:null,cities:{}}, expires=0, pending:Promise<Weather>|undefined;
async function getWeather() {
 if(Date.now()<expires)return cached;
 if(pending)return pending;
 pending=fetch('/api/world-weather',{credentials:'same-origin'}).then(async r=>{if(!r.ok)throw Error();const data=await r.json();if(!data.cities||typeof data.cities!=='object')throw Error();cached=data;expires=Date.now()+(data.updatedAt && Date.now()-Date.parse(data.updatedAt)<30*60_000 ? 30*60_000 : 60_000);return cached;}).catch(()=>{expires=Date.now()+60_000;return cached;});
 try{return await pending;}finally{pending=undefined;}
}
// The compact navigation occupies the second row below 1200px (localization.css).
// Omit the image nodes entirely so hidden clocks don't download flags.
const clockLayout = "(min-width: 1200px)";
function watchLayout(notify: () => void) {
  const media = window.matchMedia?.(clockLayout);
  media?.addEventListener?.("change", notify);
  return () => media?.removeEventListener?.("change", notify);
}
const isWide = () => window.matchMedia?.(clockLayout).matches ?? false;
export const WorldClocks = memo(function WorldClocks({side}:{side:"left"|"right"}) {
  const wide = useSyncExternalStore(watchLayout, isWide, () => false);
  const theme = useTheme();
  return wide && theme !== "buzhoushan" ? <ClockGroup side={side}/> : null;
});

function ClockGroup({side}:{side:"left"|"right"}) {
 const language=useLocale();const [now,setNow]=useState(()=>new Date());const [weather,setWeather]=useState(cached);
 useEffect(()=>{
  let alive=true;
  const update=()=>{if(!alive||document.hidden)return;setNow(new Date());void getWeather().then(data=>{if(alive)setWeather(data);});};
  const timer=setInterval(update,15_000);document.addEventListener('visibilitychange',update);
  const idle=window.requestIdleCallback?.(update,{timeout:2500});
  const fallback=idle===undefined ? window.setTimeout(update,1000) : undefined;
  return()=>{if(idle!==undefined)window.cancelIdleCallback(idle);clearTimeout(fallback);alive=false;clearInterval(timer);document.removeEventListener('visibilitychange',update);};
 },[]);
 return <div className={`world-clocks world-clocks--${side}`} aria-label={t("世界时间")}>
 {(side==='left'?clockCities.slice(0,4):clockCities.slice(4)).map(city=>{
  const local=cityTime(now,city.zone,language);const fresh=weather.updatedAt&&now.getTime()-Date.parse(weather.updatedAt)<2*60*60_000;
  const forecast=fresh?weather.cities[city.id]?.find(day=>day.date===local.date):undefined;
  return <div className="world-clock" key={city.id} title={`${t(city.label)} · ${local.date} · ${city.zone}`}>
   <span className="world-clock__city"><img src={`/flags/${city.country}.svg`} alt="" width="16" height="12"/><span>{t(city.label)}</span></span>
   <time dateTime={now.toISOString()}>{local.weekday} {local.time}</time>
   <a className="world-clock__weather" href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer" title={`${t("当地今日天气")} · Open-Meteo${weather.updatedAt?' · '+weather.updatedAt:''}`}>{forecast?<><span title={t(weatherLabel(forecast.code))}>{t(weatherLabel(forecast.code))}</span> {Math.round(forecast.min)}–{Math.round(forecast.max)}°C</>:"—"}</a>
  </div>;
 })}</div>;
}
