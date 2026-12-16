// @vitest-environment jsdom
import boot from "../public/theme-init.js?raw";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ThemeSettings, ThemeSwitcher } from "./components/ThemeSwitcher";
import { registerThemeStyles, setTheme, type Theme } from "./lib/theme";

afterEach(() => {
  cleanup();
  registerThemeStyles(undefined);
  setTheme("cyber");
  localStorage.clear();
});

describe("theme switching", () => {
  it("keeps one tab stop and follows keyboard selection across pages", () => {
    setTheme("eyecare");
    render(<ThemeSettings paginated />);
    const rabbit = screen.getByRole("radio", { checked: true });
    expect(screen.getAllByRole("radio").filter(item => item.tabIndex === 0)).toEqual([rabbit]);
    rabbit.focus();
    fireEvent.keyDown(rabbit, { key: "ArrowRight" });
    const matrix = screen.getByRole("radio", { name: /骇客帝国/, checked: true });
    expect(document.activeElement).toBe(matrix);
    fireEvent.keyDown(matrix, { key: "End" });
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: /不周山/, checked: true }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: /澄蓝/, checked: true }));
  });
  it("keeps the applied palette selected on a stylesheet failure and supports retry", async () => {
    setTheme("eyecare");
    registerThemeStyles(() => Promise.reject(new Error("STYLESHEET_UNAVAILABLE")));
    render(<ThemeSettings paginated />);
    const next = screen.getByRole("radio", { name: /澄蓝/ });
    fireEvent.click(next);
    expect(next.getAttribute("aria-busy")).toBe("true");
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("radio", { name: /彼得兔园/, checked: true })).toBeTruthy();
    registerThemeStyles(undefined);
    fireEvent.click(next);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(next.getAttribute("aria-checked")).toBe("true");
  });
  it("paginates settings themes and starts on the saved theme page", () => {
    setTheme("jiangshan");
    render(<ThemeSettings paginated />);
    expect(screen.getAllByRole("radio")).toHaveLength(6);
    expect(screen.getByRole("radio", { name: /千里江山/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "上一页" }));
    expect(screen.getAllByRole("radio")).toHaveLength(6);
    fireEvent.click(screen.getByRole("radio", { name: /哈利波特/ }));
    expect(localStorage.getItem("agentfleet.theme")).toBe("wizard");
    fireEvent.click(screen.getByRole("button", { name: "上一页" }));
    expect(screen.getByRole("radio", { name: /天空之城/ })).toBeTruthy();
  });
  it.each([
    ["starwars", "星球大战", "#0c1420"],
    ["spirited", "千与千寻", "#f4eddf"],
    ["rivendell", "指环王", "#edf0e6"],
    ["mario", "超级马里奥", "#edf6fc"],
    ["cyber", "赛博朋克", "#14171c"],
    ["wukong", "大闹天宫", "#241b20"],
    ["nezha", "哪吒闹海", "#fbefe7"],
    ["whitesnake", "白蛇传说", "#edf4f0"],
    ["qingming", "清明上河", "#f0e8d6"],
    ["jiangshan", "千里江山", "#102d32"],
    ["daylight", "天空之城", "#edf5fa"],
    ["midnight", "黑暗骑士", "#14171c"],
    ["forest", "龙猫森林", "#14251e"],
    ["eyecare", "彼得兔园", "#f4ecd6"],
  ])("persists %s and displays its scene", (value, label, color) => {
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.append(meta);
    setTheme("matrix");
    const view = render(<ThemeSettings />);
    fireEvent.click(screen.getByRole("radio", { name: new RegExp(label) }));
    expect(localStorage.getItem("agentfleet.theme")).toBe(value);
    expect(meta.content).toBe(color);
    expect(view.container.querySelector(".theme-scene img")?.getAttribute("src")).toBe(`/themes/${value === "eyecare" ? "rabbit" : value}.svg`);
    expect(document.documentElement.dataset.theme).toBe(value as Theme);
    meta.remove();
  });
  it("persists a selected theme and updates the browser chrome", () => {
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.append(meta);
    setTheme("cyber");
    render(<ThemeSwitcher />);
    fireEvent.change(screen.getByRole("combobox", { name: "界面主题" }), { target: { value: "eyecare" } });
    expect(document.documentElement.dataset.theme).toBe("eyecare");
    expect(localStorage.getItem("agentfleet.theme")).toBe("eyecare");
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute("content")).toBe("#f4ecd6");
    meta.remove();
  });

  it("offers a complete theme picker for settings", () => {
    setTheme("cyber");
    render(<ThemeSettings />);
    const eyecare = screen.getByRole("radio", { name: /彼得兔园/ });
    expect(screen.getAllByRole("radio")).toHaveLength(19);
    fireEvent.click(eyecare);
    expect(eyecare.getAttribute("aria-checked")).toBe("true");
    expect(document.documentElement.dataset.theme).toBe("eyecare");
    fireEvent.click(screen.getByRole("radio", { name: /骇客帝国/ }));
    expect(document.documentElement.dataset.theme).toBe("matrix");
    expect(localStorage.getItem("agentfleet.theme")).toBe("matrix");
  });
});

 it("selects Clear Blue without illustrated scenery and persists its browser palette",()=>{
   const meta=document.createElement("meta");meta.name="theme-color";document.head.append(meta);
   render(<ThemeSettings/>);fireEvent.click(screen.getByRole("radio",{name:/澄蓝/}));
   expect(localStorage.getItem("agentfleet.theme")).toBe("official");
   expect(meta.content).toBe("#ffffff");
   expect(document.querySelector(".theme-scene")).toBeNull();meta.remove();
 });

it("initial paint restores every selectable theme before React loads",()=>{
 render(<ThemeSwitcher/>);
 const values=Array.from(screen.getByRole("combobox").querySelectorAll("option")).map(o=>o.value);
 for(const value of values){
   localStorage.setItem("agentfleet.theme",value);
   new Function("document","localStorage",boot)(document,localStorage);
   expect(document.documentElement.dataset.theme).toBe(value);
 }
});

it('broadcast launch initializes the theme and capture preferences before first paint',()=>{
 const path=location.href;
 try{
  history.replaceState(null,'','/workbench?broadcast=1');
  new Function(boot)();
  expect(document.documentElement.dataset.theme).toBe('buzhoushan');
  expect(localStorage.getItem('agentfleet.buzhoushan.broadcast-canvas')).toBe('true');
  expect(localStorage.getItem('agentfleet.buzhoushan.focus')).toBe('true');
 }finally{history.replaceState(null,'',path);}
});
