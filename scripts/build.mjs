import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");

const MAX_MAIN_JS_BYTES = 5 * 1024 * 1024;
const MAX_STYLES_CSS_BYTES = 1 * 1024 * 1024;

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function validateManifest(manifest) {
  if (
    manifest.type !== "plugin" ||
    manifest.apiVersion !== "2" ||
    manifest.settingsUi !== "host" ||
    manifest.entry !== "./main.js"
  ) {
    throw new Error("manifest.json does not satisfy EdgeEver Plugin API v2 contract.");
  }
  if (!Array.isArray(manifest.platforms) || manifest.platforms.length === 0) {
    throw new Error("manifest.json must declare at least one platform.");
  }
  if (Array.isArray(manifest.networkHosts)) {
    for (const host of manifest.networkHosts) {
      if (typeof host !== "string" || !host || host.includes("://") || host.includes("/")) {
        throw new Error(`Invalid networkHosts entry (must be hostname only): ${String(host)}`);
      }
    }
  }
  const allowedTypes = new Set(["text", "secret", "number", "boolean", "select"]);
  const fields = manifest.settings?.fields ?? [];
  if (fields.length > 50) {
    throw new Error(`manifest.json defines ${fields.length} settings fields (max 50).`);
  }
  for (const field of fields) {
    if (!allowedTypes.has(field.type)) {
      throw new Error(`Plugin setting ${field.key} has an unsupported type: ${field.type}`);
    }
    if (field.type === "secret" && "default" in field) {
      throw new Error(`Secret setting ${field.key} must not specify a default value.`);
    }
  }
}

async function run() {
  await mkdir(distDir, { recursive: true });

  const manifestRaw = await readFile(path.join(rootDir, "manifest.json"), "utf8");
  const manifest = JSON.parse(manifestRaw);
  validateManifest(manifest);

  const stylesCssSource = await readFile(path.join(rootDir, "src", "styles.css"), "utf8");

  await build({
    entryPoints: [path.join(rootDir, "src", "index.ts")],
    outfile: path.join(distDir, "main.js"),
    bundle: true,
    format: "esm",
    platform: "browser",
    target: ["es2022"],
    minify: false,
    legalComments: "inline",
    define: {
      __EE_WE_INLINE_CSS__: JSON.stringify(stylesCssSource),
    },
    banner: {
      js: "/* EdgeEver Wallpaper Engine Background Plugin (MIT License) */",
    },
  });

  await copyFile(path.join(rootDir, "manifest.json"), path.join(distDir, "manifest.json"));
  await copyFile(path.join(rootDir, "src", "styles.css"), path.join(distDir, "styles.css"));
  // Mirror built artifacts next to root manifest.json for both GitHub Releases and raw manifest URL installs.
  await copyFile(path.join(distDir, "main.js"), path.join(rootDir, "main.js"));
  await copyFile(path.join(distDir, "styles.css"), path.join(rootDir, "styles.css"));

  const [manifestBuf, mainBuf, stylesBuf] = await Promise.all([
    readFile(path.join(distDir, "manifest.json")),
    readFile(path.join(distDir, "main.js")),
    readFile(path.join(distDir, "styles.css")),
  ]);

  if (mainBuf.byteLength > MAX_MAIN_JS_BYTES) {
    throw new Error(`dist/main.js exceeds EdgeEver 5 MB limit (${mainBuf.byteLength} bytes).`);
  }
  if (stylesBuf.byteLength > MAX_STYLES_CSS_BYTES) {
    throw new Error(`dist/styles.css exceeds EdgeEver 1 MB limit (${stylesBuf.byteLength} bytes).`);
  }

  const checksums = {
    version: manifest.version,
    manifestJson: sha256(manifestBuf),
    mainJs: sha256(mainBuf),
    stylesCss: sha256(stylesBuf),
  };
  await writeFile(
    path.join(distDir, "checksums.json"),
    `${JSON.stringify(checksums, null, 2)}\n`,
    "utf8",
  );

  const [mStat, jsStat, cssStat] = await Promise.all([
    stat(path.join(distDir, "manifest.json")),
    stat(path.join(distDir, "main.js")),
    stat(path.join(distDir, "styles.css")),
  ]);

  console.log("Built EdgeEver Wallpaper Engine plugin artifacts:");
  console.log(`  dist/manifest.json  ${mStat.size} B   sha256:${checksums.manifestJson.slice(0, 12)}...`);
  console.log(`  dist/main.js        ${jsStat.size} B   sha256:${checksums.mainJs.slice(0, 12)}...`);
  console.log(`  dist/styles.css     ${cssStat.size} B   sha256:${checksums.stylesCss.slice(0, 12)}...`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
