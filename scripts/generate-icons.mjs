import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, "..");
const svgPath = resolve(rootDir, "public/icon.svg");
const iconsDir = resolve(rootDir, "src-tauri/icons");
const masterPngPath = resolve(iconsDir, "icon.png");

mkdirSync(iconsDir, { recursive: true });

const svgData = readFileSync(svgPath, "utf8");
const resvg = new Resvg(svgData, {
  fitTo: {
    mode: "width",
    value: 1024,
  },
});
const pngData = resvg.render();
const pngBuffer = pngData.asPng();
writeFileSync(masterPngPath, pngBuffer);
console.log(`Rendered master 1024x1024 PNG from ${svgPath} -> ${masterPngPath}`);

const tauriBin = resolve(
  rootDir,
  "node_modules/.bin",
  process.platform === "win32" ? "tauri.cmd" : "tauri"
);

execFileSync(tauriBin, ["icon", masterPngPath, "-o", iconsDir], {
  cwd: rootDir,
  stdio: "inherit",
});

// Clean up any macOS/Windows temp files if created, keep all generated platform icons
try {
  rmSync(resolve(iconsDir, ".DS_Store"), { force: true });
} catch {
  // ignore
}

console.log("Generated all desktop, Android, and iOS icons in src-tauri/icons/");
