import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distRoot = resolve(projectRoot, "dist");
const packagesRoot = resolve(distRoot, "packages");

async function collectArchiveEntries(root, directory = root) {
  const entries = await readdir(directory);
  const files = {};

  for (const entry of entries.sort()) {
    const absolutePath = resolve(directory, entry);
    const entryStat = await stat(absolutePath);

    if (entryStat.isDirectory()) {
      Object.assign(files, await collectArchiveEntries(root, absolutePath));
    } else {
      const archivePath = relative(root, absolutePath).split(sep).join("/");
      files[archivePath] = new Uint8Array(await readFile(absolutePath));
    }
  }

  return files;
}

await mkdir(packagesRoot, { recursive: true });

for (const browser of ["chrome", "firefox"]) {
  const browserRoot = resolve(distRoot, browser);
  const entries = await collectArchiveEntries(browserRoot);

  if (Object.keys(entries).length === 0) {
    throw new Error(`Nothing to package in ${browserRoot}`);
  }

  const archive = zipSync(entries, { level: 9 });
  const outputPath = resolve(packagesRoot, `unclip-find-${browser}.zip`);
  await writeFile(outputPath, archive);
  console.log(`Created ${relative(projectRoot, outputPath)}`);
}
