const el = (id) => document.getElementById(id);
const logBox = el("logBox");

function appendLog(line) {
  logBox.textContent += (logBox.textContent ? "\n" : "") + line;
  logBox.scrollTop = logBox.scrollHeight;
}

function buildDefaultTimes(count) {
  const n = Math.max(1, Math.min(24, Number(count) || 1));
  if (n === 1) return "12:00";
  if (n === 2) return "10:00, 19:00";
  if (n === 3) return "10:00, 15:00, 20:00";
  const step = Math.floor((21 * 60 - 9 * 60) / (n - 1));
  return Array.from({ length: n }, (_, i) => {
    const mins = 9 * 60 + i * step;
    return `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;
  }).join(", ");
}

function setRunning(running) {
  el("startBtn").disabled = running;
  el("stopBtn").disabled = !running;
}

function renderProfiles(profiles, selectedPath) {
  const sel = el("profileDir");
  sel.innerHTML = '<option value="">+ Create New Chrome Profile</option>';
  for (const p of profiles || []) {
    const opt = document.createElement("option");
    opt.value = p.path;
    opt.textContent = p.name;
    sel.appendChild(opt);
  }
  sel.value = selectedPath || "";
}

async function init() {
  const d = await window.metaUploader.getDefaults();
  el("appBadge").textContent = `App: v${d.appVersion}`;
  renderProfiles(d.profiles, d.profileDir);
  el("videosDir").value = d.videosDir;
  el("setupProfile").checked = d.setupProfile;
  el("profilePhoto").value = d.profilePhoto;
  el("bio").value = d.bio;
  el("description").value = d.description;
  el("csvPath").value = d.csvPath;
  el("postsPerDay").value = d.postsPerDay;
  el("dailyTimes").value = d.dailyTimes;
  el("manifestUrl").value = d.manifestUrl;
  el("autoSave").checked = d.autoSave;

  window.metaUploader.onLog((line) => appendLog(line));
  window.metaUploader.onStatus((st) => {
    if (st.scriptVersion) {
      el("scriptBadge").textContent = `Script: v${st.scriptVersion}`;
      el("scriptBadge").title = st.scriptNote || "";
    }
    if (st.state === "running") setRunning(true);
    else if (st.state) {
      setRunning(false);
      window.metaUploader.listProfiles().then((list) => renderProfiles(list, el("profileDir").value));
    }
  });
  window.metaUploader.onAppUpdate((u) => {
    el("appBadge").textContent = u.message || u.state;
    if (u.state === "downloaded") el("installUpdateBtn").classList.remove("hidden");
  });
}

el("postsPerDay").addEventListener("change", () => {
  el("dailyTimes").value = buildDefaultTimes(el("postsPerDay").value);
});

el("pickVideosBtn").addEventListener("click", async () => {
  const dir = await window.metaUploader.pickFolder();
  if (dir) el("videosDir").value = dir;
});

el("pickPhotoBtn").addEventListener("click", async () => {
  const f = await window.metaUploader.pickFile([{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }]);
  if (f) el("profilePhoto").value = f;
});

el("pickCsvBtn").addEventListener("click", async () => {
  const f = await window.metaUploader.pickFile([{ name: "CSV", extensions: ["csv"] }]);
  if (f) el("csvPath").value = f;
});

el("checkUpdateBtn").addEventListener("click", async () => {
  el("scriptBadge").textContent = "Script: checking...";
  const res = await window.metaUploader.checkUpdates(el("manifestUrl").value.trim());
  el("scriptBadge").textContent = `Script: v${res.version}`;
  appendLog(`Update check: ${res.reason} (v${res.version})`);
});

el("installUpdateBtn").addEventListener("click", () => {
  window.metaUploader.installAppUpdate();
});

el("stopBtn").addEventListener("click", () => {
  window.metaUploader.stopRun();
});

el("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  logBox.textContent = "";
  const config = {
    profileDir: el("profileDir").value,
    videosDir: el("videosDir").value.trim(),
    setupProfile: el("setupProfile").checked,
    profilePhoto: el("profilePhoto").value.trim(),
    bio: el("bio").value.trim(),
    description: el("description").value.trim(),
    csvPath: el("csvPath").value.trim(),
    postsPerDay: Number(el("postsPerDay").value),
    dailyTimes: el("dailyTimes").value.trim(),
    manifestUrl: el("manifestUrl").value.trim(),
    autoSave: el("autoSave").checked,
  };
  await window.metaUploader.startRun(config);
});

init();
