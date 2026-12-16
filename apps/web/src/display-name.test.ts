// @vitest-environment jsdom
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {displayName, maskPrivateName} from "./lib/display-name";
import {setTheme,type Theme} from "./lib/theme";
beforeEach(()=>vi.stubEnv("VITE_MASK_DISPLAY_TERMS","cloudexample,gardenmoon,cobaltmenu"));
afterEach(()=>{vi.unstubAllEnvs(); setTheme("daylight");});
it("leaves public names alone by default and treats configured terms literally",()=>{
 vi.stubEnv("VITE_MASK_DISPLAY_TERMS", "");
 expect(displayName("CloudExample")).toBe("CloudExample");
 vi.stubEnv("VITE_MASK_DISPLAY_TERMS", " a.b ,");
 expect(displayName("a.b axb")).toBe("a****b axb");
});
it("masks case-insensitive substrings with exactly four stars",()=>{
 expect(maskPrivateName("CLOUDEXAMPLE / GardenMoon / CobaltMenu project")).toBe("c****e / g****n / c****u project");
 expect(maskPrivateName("/Users/gardenmoon/CloudExample-seo")).toBe("/Users/g****n/c****e-seo");
});
it.each<Theme>(["official","cyber","daylight","midnight","forest","eyecare","matrix","frozen","wizard","starwars","spirited","rivendell","mario","wukong","nezha","whitesnake","qingming","jiangshan","buzhoushan"])("masks display names in %s without changing canonical data",theme=>{
 const source={name:"CLOUDEXAMPLE project / GardenMoon / CobaltMenu"};
 setTheme(theme);
 expect(displayName(source.name)).toBe("c****e project / g****n / c****u");
 expect(source.name).toBe("CLOUDEXAMPLE project / GardenMoon / CobaltMenu");
 expect(displayName(undefined)).toBe("");
 expect(displayName("ordinary host")).toBe("ordinary host");
});
