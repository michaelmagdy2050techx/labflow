import "server-only";

/** Server-side settings for the web app. Never imported by client components. */
export const serverEnv = {
  /** Where the LabFlow API listens. The browser never talks to it directly. */
  apiOrigin: process.env.API_ORIGIN ?? `http://127.0.0.1:${process.env.API_PORT ?? "4000"}`,
  platformHost: (process.env.PLATFORM_HOST ?? "console.localhost").toLowerCase(),
};
