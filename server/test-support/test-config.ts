import { loadConfig } from "../src/config/env.js";

export function createTestConfig(overrides: NodeJS.ProcessEnv = {}) {
  return loadConfig({ NODE_ENV: "test", ...overrides });
}
