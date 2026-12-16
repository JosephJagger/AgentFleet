import { ChevronDown, ChevronLeft, ChevronRight, LoaderCircle, Mountain, Box, Check, Radio, Snowflake, SunMoon, Wand2, Orbit, Flower2, Leaf, Gamepad2, Zap, Cloud, Shield, TreePine, Heart } from "lucide-react";
import { t } from "../i18n";
import { setTheme, theme, useTheme, type Theme } from "../lib/theme";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

export function ThemeEmblem() {
  const selected = useTheme();
  const Icon = ({ buzhoushan: Mountain, official: Box, daylight: Cloud, midnight: Shield, forest: TreePine, eyecare: Heart, wukong: SunMoon, nezha: Flower2, whitesnake: Leaf, qingming: Cloud, jiangshan: TreePine, frozen: Snowflake, wizard: Wand2, starwars: Orbit, spirited: Flower2, rivendell: Leaf, mario: Gamepad2, cyber: Zap } as Partial<Record<Theme, typeof Radio>>)[selected] ?? Radio;
  return <Icon size={18} aria-hidden="true" />;
}

// Keep the applied theme checked while its replacement's stylesheet loads.
function useThemeSelection(onChange?: () => void) {
  const selected = useTheme();
  const [pending, setPending] = useState<Theme>();
  const [failed, setFailed] = useState(false);
  const latest = useRef(0);

  async function choose(value: Theme) {
    const request = ++latest.current;
    setFailed(false);
    try {
      const loading = setTheme(value);
      setPending(loading ? value : undefined);
      if (loading) await loading;
    } catch {
      if (request === latest.current) setFailed(true);
      return;
    } finally {
      if (request === latest.current) setPending(undefined);
    }
    if (request === latest.current && theme() === value) onChange?.();
  }

  return { selected, choose, pending, failed };
}

export function ThemeSwitcher({ onChange, nameOnly = false }: { onChange?: () => void; nameOnly?: boolean } = {}) {
  const { selected, choose, pending, failed } = useThemeSelection(onChange);
  return (
    <label className={`theme-switcher${nameOnly ? " theme-switcher--name" : ""}`}>
      {pending ? <LoaderCircle className="spin" size={15} aria-hidden="true" /> : <SunMoon size={15} aria-hidden="true" />}
      {nameOnly && <span className="theme-switcher__value" aria-hidden="true"><span>{t(themeOptions.find(option => option.value === selected)!.label)}</span><ChevronDown size={14} /></span>}
      <select aria-label={t("界面主题")} aria-busy={!!pending} value={selected} onChange={event => void choose(event.target.value as Theme)}>
        {themeOptions.map(({ value, label }) => <option key={value} value={value}>{t(label)}{value === "buzhoushan" && !nameOnly && <> · {t("仅限桌面直播")}</>}</option>)}
      </select>
      {failed && <span className="theme-switcher__error" role="alert">{t("操作未完成，请重试")}</span>}
    </label>
  );
}

const themeOptions: { value: Theme; label: string; description: string }[] = [
  { value: "official", label: "澄蓝", description: "官网同款纯白、石墨文字与经典蓝" },
  { value: "cyber", label: "赛博朋克", description: "夜之城剪影、警示黄与工业切角" },
  { value: "daylight", label: "天空之城", description: "云海浮岛、飞行石与轻盈白蓝" },
  { value: "midnight", label: "黑暗骑士", description: "哥谭夜幕、蝙蝠探照灯与装甲边框" },
  { value: "forest", label: "龙猫森林", description: "森林树洞、叶伞与安静苔绿" },
  { value: "eyecare", label: "彼得兔园", description: "蓝衣兔子、菜园篱笆与暖色信纸" },
  { value: "matrix", label: "骇客帝国", description: "深黑终端，荧光绿信号与微光边界" },
  { value: "frozen", label: "冰雪奇缘", description: "冰晶宫殿、雪花纹饰与通透冰蓝" },
  { value: "wizard", label: "哈利波特", description: "星夜城堡、羊皮纸与古铜魔法书" },
  { value: "starwars", label: "星球大战", description: "深空舰桥、舷窗与光剑蓝信号" },
  { value: "spirited", label: "千与千寻", description: "汤屋夜灯、朱红木牌与温润信纸" },
  { value: "rivendell", label: "指环王", description: "瑞文戴尔山谷、精灵拱门与金色叶纹" },
  { value: "mario", label: "超级马里奥", description: "蘑菇王国、像素丘陵与关卡卡片" },
  { value: "wukong", label: "大闹天宫", description: "天宫云阙、金箍纹饰与朱红鎏金" },
  { value: "nezha", label: "哪吒闹海", description: "莲花水纹、混天绫与朱砂暖白" },
  { value: "whitesnake", label: "白蛇传说", description: "断桥烟雨、青白瓷色与水波细线" },
  { value: "qingming", label: "清明上河", description: "汴京舟桥、绢本淡墨与宋画暖褐" },
  { value: "jiangshan", label: "千里江山", description: "青绿山水、石青石绿与绢本金边" },
  { value: "buzhoushan", label: "不周山", description: "仅限桌面直播" },
];
const illustrated = (value: Theme) => value !== "matrix" && value !== "official" && value !== "buzhoushan";
const sceneAsset = (value: Theme) => value === "eyecare" ? "rabbit" : value;

const pageSize = 6;
const pages = Math.ceil(themeOptions.length / pageSize);

export function ThemeSettings({ paginated = false }: { paginated?: boolean }) {
  const { selected, choose, pending, failed } = useThemeSelection();
  const selectedIndex = themeOptions.findIndex(option => option.value === selected);
  const selectedPage = Math.floor(selectedIndex / pageSize);
  const [page, setPage] = useState(selectedPage);
  const group = useRef<HTMLDivElement>(null);
  const nextFocus = useRef<number | undefined>(undefined);
  useEffect(() => setPage(selectedPage), [selectedPage]);
  const start = paginated ? page * pageSize : 0;
  const options = paginated ? themeOptions.slice(start, start + pageSize) : themeOptions;
  const tabStop = Math.max(0, options.findIndex(option => option.value === (pending ?? selected)));

  // A single tab stop for the entire group, including themes on other pages.
  useLayoutEffect(() => {
    if (nextFocus.current === undefined) return;
    group.current?.querySelectorAll("button")[nextFocus.current]?.focus();
    nextFocus.current = undefined;
  }, [page]);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    const count = themeOptions.length;
    let target: number;
    switch (event.key) {
      case "Home": target = 0; break;
      case "End": target = count - 1; break;
      case "ArrowLeft":
      case "ArrowUp": target = (index + count - 1) % count; break;
      case "ArrowRight":
      case "ArrowDown": target = (index + 1) % count; break;
      default: return;
    }
    event.preventDefault();
    const targetPage = Math.floor(target / pageSize);
    if (paginated && targetPage !== page) {
      nextFocus.current = target % pageSize;
      setPage(targetPage);
    } else {
      group.current?.querySelectorAll("button")[target - start]?.focus();
    }
    void choose(themeOptions[target].value);
  }

  return (
    <>
      {paginated && <div className="theme-picker-bar">
        <div className="theme-current" role="status">
          {illustrated(selected)
            ? <span className={`theme-scene theme-scene--${selected}`} aria-hidden="true"><img src={`/themes/${sceneAsset(selected)}.svg`} alt="" /></span>
            : <ThemeEmblem />}
          <span><small>{t("已选择")}</small><strong>{t(themeOptions[selectedIndex].label)}</strong></span>
        </div>
        <nav className="theme-pages" aria-label={t("主题分页")}>
          <button type="button" disabled={page === 0} aria-label={t("上一页")} onClick={() => setPage(page - 1)}><ChevronLeft size={18} /></button>
          <span aria-live="polite" aria-label={t("第 {0} / {1} 页", page + 1, pages)}>{page + 1} / {pages}</span>
          <button type="button" disabled={page === pages - 1} aria-label={t("下一页")} onClick={() => setPage(page + 1)}><ChevronRight size={18} /></button>
        </nav>
      </div>}
      {failed && <p className="form-error" role="alert">{t("操作未完成，请重试")}</p>}
      <div className="theme-options" ref={group} role="radiogroup" aria-label={t("界面主题")}>
        {options.map((option, index) => (
          <button
            className={`theme-option theme-option--${option.value}`}
            type="button"
            role="radio"
            aria-checked={selected === option.value}
            aria-busy={pending === option.value}
            aria-posinset={start + index + 1}
            aria-setsize={themeOptions.length}
            key={option.value}
            tabIndex={index === tabStop ? 0 : -1}
            onKeyDown={event => navigate(event, start + index)}
            onClick={() => void choose(option.value)}
          >
            <span className="theme-option__preview" aria-hidden="true">
              {illustrated(option.value) ? <img src={`/themes/${sceneAsset(option.value)}.svg`} alt="" /> : <><i /><i /><i /></>}
            </span>
            <span className="theme-option__copy"><strong>{t(option.label)}</strong><small>{t(option.description)}</small></span>
            <span className="theme-option__check" aria-hidden="true">
              {pending === option.value ? <LoaderCircle className="spin" size={14} /> : selected === option.value && <Check size={14} />}
            </span>
          </button>
        ))}
      </div>
      {!paginated && illustrated(selected) && <div className={`theme-scene theme-scene--${selected}`} aria-hidden="true"><img src={`/themes/${sceneAsset(selected)}.svg`} alt="" /></div>}
    </>
  );
}
