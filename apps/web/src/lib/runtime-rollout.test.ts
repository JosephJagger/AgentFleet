import {expect,it} from "vitest";
import {runtimeRollout} from "./runtime-rollout";
import type {Machine} from "./types";

it("shows runtime download progress only for the current target on a live host",()=>{
  const host:Machine={hostname:"desktop",os:"win32",arch:"x64",identity:"paired",compatibility:"compatible",capacity:"idle",credentialProtectionLevel:"os_protected",projects:[],id:"home",name:"Home",agentVersion:"0.30.175",reachability:"live",codexVersion:"0.164.0",codexProfile:{source:"managed",runtimeUpdateState:"downloading_runtime:42",runtimeUpdateTarget:"0.167.2"}};
  expect(runtimeRollout(host,"0.167.2").label).toContain("42%");
  expect(runtimeRollout({...host,codexProfile:{...host.codexProfile,runtimeUpdateState:"downloading_tools:17"}},"0.167.2").label).toContain("Code Mode · 17%");
  expect(runtimeRollout({...host,reachability:"unreachable"},"0.167.2").label).not.toContain("42%");
  expect(runtimeRollout(host,"0.168.0").label).not.toContain("42%");
});
