import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { context } from "esbuild";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distRoot = resolve(projectRoot, "dist");
const shouldWatch = process.argv.includes("--watch");
const targets = [
  {
    name: "chrome",
    esbuildTarget: "chrome109",
    manifest: resolve(projectRoot, "manifests/chrome.json"),
  },
  {
    name: "firefox",
    esbuildTarget: "firefox109",
    manifest: resolve(projectRoot, "manifests/firefox.json"),
  },
];

const entryPoints = {
  background: resolve(projectRoot, "src/background/index.ts"),
  content: resolve(projectRoot, "src/content/index.ts"),
};

for (const entryPoint of Object.values(entryPoints)) {
  if (!existsSync(entryPoint)) {
    throw new Error(`Missing build entry point: ${entryPoint}`);
  }
}

if (!shouldWatch) {
  await rm(distRoot, { force: true, recursive: true });
}
await mkdir(distRoot, { recursive: true });

const contexts = [];

for (const target of targets) {
  const outputDirectory = resolve(distRoot, target.name);
  await mkdir(outputDirectory, { recursive: true });

  const manifest = await readFile(target.manifest, "utf8");
  const { icons } = JSON.parse(manifest);
  if (icons) {
    await cp(resolve(projectRoot, "assets/icons"), resolve(outputDirectory, "icons"), {
      recursive: true,
    });
  }
  await writeFile(resolve(outputDirectory, "manifest.json"), `${manifest.trim()}\n`);
  await cp(
    resolve(projectRoot, "node_modules/re2js/LICENSE"),
    resolve(outputDirectory, "re2js-LICENSE.txt"),
  );

  const buildContext = await context({
    entryPoints,
    outdir: outputDirectory,
    entryNames: "[name]",
    bundle: true,
    format: "iife",
    platform: "browser",
    target: target.esbuildTarget,
    minify: !shouldWatch,
    sourcemap: shouldWatch ? "inline" : false,
    legalComments: "none",
    define: {
      __UNCLIP_TARGET__: JSON.stringify(target.name),
    },
    logLevel: "info",
  });

  contexts.push(buildContext);

  if (shouldWatch) {
    await buildContext.watch();
  } else {
    await buildContext.rebuild();
    await buildContext.dispose();
  }
}

const demoSource = resolve(projectRoot, "demo");
if (existsSync(demoSource)) {
  await cp(demoSource, resolve(distRoot, "demo"), { recursive: true });
}

if (shouldWatch) {
  console.log(`Watching ${Object.values(entryPoints).map(basename).join(", ")} for changes…`);

  const stop = async () => {
    await Promise.all(contexts.map((buildContext) => buildContext.dispose()));
    process.exit(0);
  };

  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
