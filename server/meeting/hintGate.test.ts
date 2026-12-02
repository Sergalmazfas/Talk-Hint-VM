import {afterEach,expect,it,vi} from "vitest";
afterEach(()=>{vi.unstubAllEnvs();vi.resetModules();});
it.each([["production","0"],["development","1"],["test","0"]])("never enables meeting Hint in %s/%s",async(env,deployed)=>{
  vi.stubEnv("NODE_ENV",env);vi.stubEnv("REPLIT_DEPLOYMENT",deployed);vi.stubEnv("MEETING_HINT_ENABLED","true");
  vi.resetModules();expect((await import("./config")).MEETING_HINT_ENABLED).toBe(false);
});
it("enables only explicitly opted-in Dev without switching the Hint model",async()=>{
  vi.stubEnv("NODE_ENV","development");vi.stubEnv("REPLIT_DEPLOYMENT","0");vi.stubEnv("MEETING_HINT_ENABLED","true");
  vi.resetModules();const config=await import("./config");
  expect(config.MEETING_HINT_ENABLED).toBe(true);
  expect(config.HINT_MODEL).toBe("gpt-5.6-terra");expect(config.PAID_LAUNCH_APPROVED).toBe(false);
});
