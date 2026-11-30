import { rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

await Promise.all(
  ["dist", "coverage", "playwright-report", "test-results"].map((directory) =>
    rm(resolve(projectRoot, directory), { force: true, recursive: true }),
  ),
);
