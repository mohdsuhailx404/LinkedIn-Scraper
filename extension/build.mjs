import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, "dist");

await fs.rm(distDir, { recursive: true, force: true });
await fs.mkdir(distDir, { recursive: true });

await esbuild.build({
  entryPoints: {
    background: path.join(__dirname, "src", "background.ts"),
    content: path.join(__dirname, "src", "content.ts"),
    popup: path.join(__dirname, "src", "popup.ts"),
  },
  outdir: distDir,
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["chrome120"],
  sourcemap: true,
});

for (const file of ["manifest.json", "src/popup.html", "src/popup.css"]) {
  const srcPath = path.join(__dirname, file);
  const destPath = path.join(distDir, path.basename(file));
  await fs.copyFile(srcPath, destPath);
}

console.log("[extension] Built Chrome extension into extension/dist/");
