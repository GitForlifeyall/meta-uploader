import { app, BrowserWindow, dialog, ipcMain } from "electron";
import electronUpdater from "electron-updater";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { launchFreshChromeAndWaitLogin, listSavedProfiles } from "./chrome-launcher.mjs";
import { checkAndUpdateScriptBundle, getAppScriptDir } from "./script-updater.mjs";

const { autoUpdater } = electronUpdater;
const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_ROOT = resolve(__dirname, "..", "..");
const DEFAULT_MANIFEST_URL =
  process.env.META_UPLOADER_MANIFEST_URL ||
  "https://raw.githubusercontent.com/GitForlifeyall/meta-uploader/main/meta-uploader/scripts-manifest.json";

let mainWindow = null;
let activeAbortController = null;
let currentScriptInfo = null;

function getUserConfigPath() {
  return join(process.env.LOCALAPPDATA || app.getPath("userData"), "MetaUploader", "config.json");
}

function loadUserConfig() {
  try {
    const p = getUserConfigPath();
    if (existsSync(p)) return JSON.parse(readFileSync(p, "utf8"));
  } catch {}
  return {};
}

function saveUserConfig(cfg) {
  const p = getUserConfigPath();
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(cfg, null, 2));
}

function getBundledPaths() {
  if (app.isPackaged) {
    return {
      bundledScriptPath: join(process.resourcesPath, "scripts", "fb_bulk_upload_reels.mjs"),
      bundledManifestPath: join(process.resourcesPath, "scripts-manifest.json"),
    };
  }
  return {
    bundledScriptPath: resolve(APP_ROOT, "..", "scripts", "fb_bulk_upload_reels.mjs"),
    bundledManifestPath: join(APP_ROOT, "scripts-manifest.json"),
  };
}

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function emitLog(msg) {
  const line = `[${new Date().toLocaleTimeString()}] ${msg}`;
  console.log(line);
  send("run-log", line);
}

async function runScriptUpdateCheck(customManifestUrl) {
  const saved = loadUserConfig();
  const manifestUrl = customManifestUrl || saved.manifestUrl || DEFAULT_MANIFEST_URL;
  const { bundledScriptPath, bundledManifestPath } = getBundledPaths();
  currentScriptInfo = await checkAndUpdateScriptBundle({
    manifestUrl,
    bundledScriptPath,
    bundledManifestPath,
    appDir: getAppScriptDir(),
  });
  return currentScriptInfo;
}

function setupAppAutoUpdater() {
  if (!app.isPackaged) {
    send("app-update", { state: "dev", message: `App: v${app.getVersion()} (dev)` });
    return;
  }
  try {
    const appUpdateYml = join(process.resourcesPath, "app-update.yml");
    if (existsSync(appUpdateYml) && /YOUR_GITHUB_USER|YOUR_REPO/i.test(readFileSync(appUpdateYml, "utf8"))) {
      send("app-update", { state: "unconfigured", message: `App: v${app.getVersion()} (GitHub not configured)` });
      return;
    }
  } catch {}
  autoUpdater.autoDownload = true;
  autoUpdater.on("checking-for-update", () => send("app-update", { state: "checking", message: "Checking GitHub Releases..." }));
  autoUpdater.on("update-available", (info) => send("app-update", { state: "available", message: `Downloading app v${info.version}...` }));
  autoUpdater.on("update-not-available", () => send("app-update", { state: "latest", message: `App v${app.getVersion()} up to date` }));
  autoUpdater.on("download-progress", (p) => send("app-update", { state: "downloading", message: `Downloading app update: ${Math.round(p.percent)}%` }));
  autoUpdater.on("update-downloaded", (info) => send("app-update", { state: "downloaded", message: `App v${info.version} ready — click Restart to install` }));
  autoUpdater.on("error", (err) => {
    const shortMsg = String(err?.message || err).split(/\r?\n/)[0].slice(0, 80);
    emitLog(`App update error: ${err?.message || err}`);
    send("app-update", { state: "error", message: `App update skipped: ${shortMsg}` });
  });
  autoUpdater.checkForUpdatesAndNotify().catch(() => {});
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 900,
    height: 820,
    minWidth: 740,
    minHeight: 680,
    title: `Meta Uploader v${app.getVersion()}`,
    backgroundColor: "#0f1419",
    webPreferences: {
      preload: join(__dirname, "..", "preload", "index.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(join(__dirname, "..", "renderer", "index.html"));
  mainWindow.webContents.once("did-finish-load", async () => {
    const info = await runScriptUpdateCheck();
    send("run-status", { state: "idle", scriptVersion: info.version, scriptNote: info.reason });
    setupAppAutoUpdater();
  });
}

ipcMain.handle("get-defaults", async () => {
  const saved = loadUserConfig();
  return {
    appVersion: app.getVersion(),
    manifestUrl: saved.manifestUrl || DEFAULT_MANIFEST_URL,
    profileDir: saved.profileDir || "",
    profiles: listSavedProfiles(),
    videosDir: saved.videosDir || "",
    profilePhoto: saved.profilePhoto || "",
    bio: saved.bio || "",
    setupProfile: saved.setupProfile !== undefined ? Boolean(saved.setupProfile) : true,
    description: saved.description || "Wafa world🥀",
    csvPath: saved.csvPath || "",
    postsPerDay: saved.postsPerDay || 3,
    dailyTimes: saved.dailyTimes || "10:00, 15:00, 20:00",
    autoSave: Boolean(saved.autoSave),
  };
});

ipcMain.handle("list-profiles", () => listSavedProfiles());

ipcMain.handle("pick-folder", async () => {
  const res = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory"] });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle("pick-file", async (_event, filters) => {
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ["openFile"],
    filters: Array.isArray(filters) ? filters : undefined,
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle("check-updates", async (_event, manifestUrl) => {
  const saved = loadUserConfig();
  if (manifestUrl) saveUserConfig({ ...saved, manifestUrl });
  const scriptRes = await runScriptUpdateCheck(manifestUrl);
  if (app.isPackaged) autoUpdater.checkForUpdatesAndNotify().catch(() => {});
  return scriptRes;
});

ipcMain.handle("install-app-update", () => {
  autoUpdater.quitAndInstall();
});

ipcMain.handle("stop-run", () => {
  if (activeAbortController) {
    activeAbortController.abort();
    emitLog("Cancellation requested...");
    return { ok: true };
  }
  return { ok: false };
});

ipcMain.handle("start-run", async (_event, rawConfig) => {
  if (activeAbortController) return { success: false, error: "A run is already in progress." };

  saveUserConfig(rawConfig);
  activeAbortController = new AbortController();
  const { signal } = activeAbortController;
  send("run-status", { state: "running" });

  try {
    emitLog("Checking GitHub for latest automation script...");
    const scriptInfo = await runScriptUpdateCheck(rawConfig.manifestUrl);
    emitLog(`Using script v${scriptInfo.version} (${scriptInfo.reason})`);

    const { cdpUrl, profileDir } = await launchFreshChromeAndWaitLogin(chromium, {
      profileDir: rawConfig.profileDir,
      onLog: emitLog,
      signal,
    });

    const scriptMod = await import(`${pathToFileURL(scriptInfo.scriptPath).href}?t=${Date.now()}`);
    if (typeof scriptMod.runMetaUploader !== "function") {
      throw new Error("Loaded script does not export runMetaUploader()");
    }

    const result = await scriptMod.runMetaUploader(
      {
        cdpUrl,
        profilePath: profileDir,
        videosDir: rawConfig.videosDir,
        profilePhoto: rawConfig.profilePhoto,
        bio: rawConfig.bio,
        description: rawConfig.description,
        csvPath: rawConfig.csvPath,
        postsPerDay: Number(rawConfig.postsPerDay),
        dailyTimes: rawConfig.dailyTimes,
        autoSave: Boolean(rawConfig.autoSave),
        skipProfileSetup: !rawConfig.setupProfile,
      },
      { chromium, onLog: emitLog, signal }
    );

    emitLog(`Completed! Scheduled ${result.scheduledOk}/${result.remainingCount} posts (deleted failed: ${result.deletedCount}).`);
    send("run-status", { state: "done", scriptVersion: scriptInfo.version });
    return { success: true, data: result };
  } catch (err) {
    emitLog(`Error: ${err.message}`);
    send("run-status", { state: "error" });
    return { success: false, error: err.message };
  } finally {
    activeAbortController = null;
  }
});

app.whenReady().then(createWindow);
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
