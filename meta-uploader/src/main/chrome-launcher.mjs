import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";

export function findChromeExecutable() {
  const candidates = [
    process.env.META_CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Google\\Chrome\\Application\\chrome.exe") : "",
  ].filter(Boolean);

  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  throw new Error("Google Chrome not found. Install Chrome or set META_CHROME_PATH.");
}

export function applyProfileBlockSettings(profileDir) {
  const defaultDir = join(profileDir, "Default");
  mkdirSync(defaultDir, { recursive: true });
  const prefsPath = join(defaultDir, "Preferences");
  let prefs = {};
  try {
    if (existsSync(prefsPath)) prefs = JSON.parse(readFileSync(prefsPath, "utf8"));
  } catch {}
  prefs.credentials_enable_service = false;
  prefs.profile = {
    ...(prefs.profile || {}),
    password_manager_enabled: false,
    default_content_setting_values: {
      ...(prefs.profile?.default_content_setting_values || {}),
      notifications: 2,
      popups: 2,
    },
  };
  writeFileSync(prefsPath, JSON.stringify(prefs));
}

export function getProfilesRoot(baseRoot) {
  return baseRoot || join(process.env.LOCALAPPDATA || process.cwd(), "MetaUploader", "profiles");
}

export function listSavedProfiles(baseRoot) {
  const root = getProfilesRoot(baseRoot);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => ({ name: d.name, path: join(root, d.name) }))
    .sort((a, b) => b.name.localeCompare(a.name));
}

export function createFreshProfileDir(baseRoot) {
  const root = getProfilesRoot(baseRoot);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = join(root, `profile_${stamp}`);
  mkdirSync(dir, { recursive: true });
  applyProfileBlockSettings(dir);
  return dir;
}

export function getFreePort(startPort = 9440) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", () => {
      const fallback = net.createServer();
      fallback.unref();
      fallback.on("error", reject);
      fallback.listen(0, "127.0.0.1", () => {
        const { port } = fallback.address();
        fallback.close(() => resolve(port));
      });
    });
    srv.listen(startPort, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForCdpReady(cdpUrl, timeoutMs = 20_000, signal) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error("Run cancelled by user");
    try {
      const res = await fetch(`${cdpUrl}/json/version`, { signal: AbortSignal.timeout(1200) });
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 350));
  }
  throw new Error(`Timed out waiting for Chrome DevTools on ${cdpUrl}`);
}

/**
 * Spawns Chrome with a fresh profile, opens facebook.com, and waits until c_user cookie appears.
 * Returns { cdpUrl, profileDir, child } while leaving Chrome open for automation/review.
 */
export async function launchFreshChromeAndWaitLogin(chromium, opts = {}) {
  const log = typeof opts.onLog === "function" ? opts.onLog : () => {};
  const signal = opts.signal;
  const chromeExe = findChromeExecutable();
  const useExisting = Boolean(opts.profileDir && opts.profileDir.trim());
  const profileDir = useExisting ? opts.profileDir.trim() : createFreshProfileDir(opts.profilesRoot);
  if (useExisting) {
    mkdirSync(profileDir, { recursive: true });
    applyProfileBlockSettings(profileDir);
  }
  const port = await getFreePort(opts.port || 9440);
  const cdpUrl = `http://127.0.0.1:${port}`;

  log(`${useExisting ? "Reusing" : "Launching fresh"} Chrome profile: ${profileDir}`);
  const child = spawn(
    chromeExe,
    [
      `--user-data-dir=${profileDir}`,
      `--remote-debugging-port=${port}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-notifications",
      "--start-maximized",
      "https://www.facebook.com/",
    ],
    { detached: true, stdio: "ignore" }
  );
  child.unref();

  await waitForCdpReady(cdpUrl, 25_000, signal);
  log(`Chrome ready on ${cdpUrl}. Waiting for Facebook login...`);

  const browser = await chromium.connectOverCDP(cdpUrl);
  try {
    const context = browser.contexts()[0];
    const loginDeadline = Date.now() + (opts.loginTimeoutMs || 600_000);
    while (Date.now() < loginDeadline) {
      if (signal?.aborted) throw new Error("Run cancelled by user");
      const cookies = await context.cookies("https://www.facebook.com").catch(() => []);
      const hasUserCookie = cookies.some((c) => c.name === "c_user" && c.value && c.value !== "0");
      const page = context.pages().find((p) => p.url().includes("facebook.com")) || context.pages()[0];
      const curUrl = page ? page.url() : "";
      if (hasUserCookie && !/\/(login|checkpoint|recover|two_step_verification)/i.test(curUrl)) {
        log("Facebook login detected! Starting automated setup and scheduling...");
        return { cdpUrl, profileDir, port, child };
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    throw new Error("Timed out waiting for Facebook login.");
  } finally {
    await browser.close().catch(() => {});
  }
}
