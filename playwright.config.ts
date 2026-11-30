import { defineConfig, devices } from "@playwright/test";
import { existsSync } from "node:fs";

const systemChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const chromiumUse = existsSync(systemChrome)
  ? {
      ...devices["Desktop Chrome"],
      launchOptions: { executablePath: systemChrome },
    }
  : { ...devices["Desktop Chrome"] };

export default defineConfig({
  testDir: "./tests/browser",
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    headless: true,
    viewport: { width: 1_100, height: 760 },
  },
  projects: [
    {
      name: "chromium",
      use: chromiumUse,
    },
    {
      name: "firefox",
      use: { ...devices["Desktop Firefox"] },
    },
  ],
});
