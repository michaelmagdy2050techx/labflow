import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { NextConfig } from "next";

// Local development reads the monorepo's single .env (PLATFORM_HOST, API_ORIGIN...). Deployments set real env vars.
const rootEnv = resolve(process.cwd(), "../../.env");
if (process.env.NODE_ENV !== "production" && existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
};

export default config;
