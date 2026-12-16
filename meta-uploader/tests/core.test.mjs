import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { generateDailyTimes, normalizeScheduleConfig } from "../../scripts/fb_bulk_upload_reels.mjs";
import { createFreshProfileDir, getFreePort, listSavedProfiles } from "../src/main/chrome-launcher.mjs";
import { checkAndUpdateScriptBundle, compareVersions, sha256Hex } from "../src/main/script-updater.mjs";

test("generateDailyTimes handles 1, 2, 3, and N posts/day", () => {
  assert.deepEqual(generateDailyTimes(1), ["12:00"]);
  assert.deepEqual(generateDailyTimes(2), ["10:00", "19:00"]);
  assert.deepEqual(generateDailyTimes(3), ["10:00", "15:00", "20:00"]);
  const four = generateDailyTimes(4);
  assert.equal(four.length, 4);
  assert.ok(four.every((t) => /^\d{2}:\d{2}$/.test(t)));
});

test("normalizeScheduleConfig auto-fills when postsPerDay exceeds provided times", () => {
  const res = normalizeScheduleConfig(4, "09:00, 14:00");
  assert.equal(res.postsPerDay, 4);
  assert.equal(res.dailyTimes.length, 4);
});

test("script-updater downloads newer verified script from GitHub manifest and rejects bad sha256", async () => {
  const work = mkdtempSync(join(tmpdir(), "meta-upd-test-"));
  try {
    const bundledScript = join(work, "bundled.mjs");
    const bundledManifest = join(work, "bundled-manifest.json");
    const appDir = join(work, "app");
    writeFileSync(bundledScript, "// v1.0.0\nexport async function runMetaUploader() {}", "utf8");
    writeFileSync(bundledManifest, JSON.stringify({ version: "1.0.0" }), "utf8");

    const newCode = "// v1.1.0\nexport async function runMetaUploader() { return { ok: true }; }";
    const goodSha = sha256Hex(newCode);

    const okRes = await checkAndUpdateScriptBundle({
      manifestUrl: "https://raw.githubusercontent.com/acme/meta/main/meta-uploader/scripts-manifest.json",
      bundledScriptPath: bundledScript,
      bundledManifestPath: bundledManifest,
      appDir,
      fetchImpl: async (url) => {
        if (url.endsWith("scripts-manifest.json")) {
          return new Response(JSON.stringify({ version: "1.1.0", scriptUrl: "https://raw.githubusercontent.com/acme/meta/main/scripts/fb_bulk_upload_reels.mjs", sha256: goodSha }), { status: 200 });
        }
        return new Response(newCode, { status: 200 });
      },
    });
    assert.equal(okRes.updated, true);
    assert.equal(okRes.version, "1.1.0");
    assert.equal(readFileSync(okRes.scriptPath, "utf8"), newCode);

    const badRes = await checkAndUpdateScriptBundle({
      manifestUrl: "https://raw.githubusercontent.com/acme/meta/main/meta-uploader/scripts-manifest.json",
      bundledScriptPath: bundledScript,
      bundledManifestPath: bundledManifest,
      appDir,
      fetchImpl: async (url) => {
        if (url.endsWith("scripts-manifest.json")) {
          return new Response(JSON.stringify({ version: "1.2.0", scriptUrl: "https://raw.githubusercontent.com/acme/meta/main/scripts/fb_bulk_upload_reels.mjs", sha256: "0".repeat(64) }), { status: 200 });
        }
        return new Response("// tampered", { status: 200 });
      },
    });
    assert.equal(badRes.updated, false);
    assert.match(badRes.reason, /SHA-256 mismatch/);
    assert.equal(compareVersions("1.10.0", "1.2.0"), 1);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("chrome-launcher creates isolated profile dir with notifications & popups blocked and finds free port", async () => {
  const work = mkdtempSync(join(tmpdir(), "meta-prof-test-"));
  try {
    const dir = createFreshProfileDir(work);
    assert.ok(existsSync(dir));
    const list = listSavedProfiles(work);
    assert.equal(list.length, 1);
    assert.equal(list[0].path, dir);
    const prefs = JSON.parse(readFileSync(join(dir, "Default", "Preferences"), "utf8"));
    assert.equal(prefs.profile.default_content_setting_values.notifications, 2);
    assert.equal(prefs.profile.default_content_setting_values.popups, 2);
    const port = await getFreePort(0);
    assert.ok(Number.isInteger(port) && port > 0);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
