import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function compareVersions(a, b) {
  const pa = String(a || "0.0.0").replace(/^v/i, "").split(".").map((x) => Number(x) || 0);
  const pb = String(b || "0.0.0").replace(/^v/i, "").split(".").map((x) => Number(x) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export function sha256Hex(content) {
  return createHash("sha256").update(content).digest("hex");
}

function readJsonSafe(filePath) {
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export function getAppScriptDir() {
  return join(process.env.LOCALAPPDATA || process.cwd(), "MetaUploader", "app");
}

/**
 * Ensures %LOCALAPPDATA%\MetaUploader\app\fb_bulk_upload_reels.mjs exists from the bundled copy
 * if no cached copy exists or if the bundled manifest is newer.
 */
export function ensureSeedScript({ bundledScriptPath, bundledManifestPath, appDir = getAppScriptDir() }) {
  mkdirSync(appDir, { recursive: true });
  const localScriptPath = join(appDir, "fb_bulk_upload_reels.mjs");
  const localManifestPath = join(appDir, "scripts-manifest.json");

  const bundledManifest = readJsonSafe(bundledManifestPath) || { version: "1.0.0" };
  const localManifest = readJsonSafe(localManifestPath);

  if (!existsSync(localScriptPath) || !localManifest || compareVersions(bundledManifest.version, localManifest.version) > 0) {
    if (existsSync(bundledScriptPath)) {
      copyFileSync(bundledScriptPath, localScriptPath);
      writeFileSync(localManifestPath, JSON.stringify(bundledManifest, null, 2));
    }
  }
  return {
    scriptPath: existsSync(localScriptPath) ? localScriptPath : bundledScriptPath,
    manifest: readJsonSafe(localManifestPath) || bundledManifest,
  };
}

/**
 * Option A: Checks GitHub raw manifest and updates %LOCALAPPDATA%\MetaUploader\app\fb_bulk_upload_reels.mjs.
 */
export async function checkAndUpdateScriptBundle({
  manifestUrl,
  bundledScriptPath,
  bundledManifestPath,
  appDir = getAppScriptDir(),
  fetchImpl = fetch,
}) {
  const seed = ensureSeedScript({ bundledScriptPath, bundledManifestPath, appDir });
  if (!manifestUrl || /YOUR_GITHUB_USER|YOUR_REPO/i.test(manifestUrl)) {
    return { updated: false, version: seed.manifest.version, scriptPath: seed.scriptPath, reason: "GitHub repo not configured" };
  }

  try {
    const res = await fetchImpl(manifestUrl, { cache: "no-store", signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`Manifest HTTP ${res.status}`);
    const remote = await res.json();
    if (!remote?.version || !remote?.scriptUrl) {
      throw new Error("Invalid scripts-manifest.json (requires version and scriptUrl)");
    }

    if (compareVersions(remote.version, seed.manifest.version) <= 0) {
      return { updated: false, version: seed.manifest.version, scriptPath: seed.scriptPath, reason: "Already up to date" };
    }

    const scriptRes = await fetchImpl(remote.scriptUrl, { cache: "no-store", signal: AbortSignal.timeout(12_000) });
    if (!scriptRes.ok) throw new Error(`Script download HTTP ${scriptRes.status}`);
    const scriptText = await scriptRes.text();

    if (remote.sha256 && sha256Hex(scriptText).toLowerCase() !== String(remote.sha256).toLowerCase()) {
      throw new Error("Downloaded script SHA-256 mismatch");
    }

    const localScriptPath = join(appDir, "fb_bulk_upload_reels.mjs");
    const tmpScriptPath = `${localScriptPath}.tmp`;
    mkdirSync(dirname(localScriptPath), { recursive: true });
    writeFileSync(tmpScriptPath, scriptText, "utf8");
    renameSync(tmpScriptPath, localScriptPath);
    writeFileSync(join(appDir, "scripts-manifest.json"), JSON.stringify(remote, null, 2));

    return { updated: true, version: remote.version, scriptPath: localScriptPath, reason: `Updated to ${remote.version}` };
  } catch (err) {
    return { updated: false, version: seed.manifest.version, scriptPath: seed.scriptPath, reason: err.message };
  }
}
