import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const FALLBACK_PW_PATH = "file:///C:/Users/rudra/flow-mcp/node_modules/playwright-core/index.mjs";

async function resolveChromium(passedChromium) {
  if (passedChromium) return passedChromium;
  try {
    const mod = await import("playwright-core");
    return mod.chromium;
  } catch {
    const mod = await import(FALLBACK_PW_PATH);
    return mod.chromium;
  }
}

export function generateDailyTimes(postsPerDay) {
  const n = Math.max(1, Math.min(24, Math.floor(Number(postsPerDay) || 1)));
  if (n === 1) return ["12:00"];
  if (n === 2) return ["10:00", "19:00"];
  if (n === 3) return ["10:00", "15:00", "20:00"];
  const startMin = 9 * 60;
  const endMin = 21 * 60;
  const step = Math.floor((endMin - startMin) / (n - 1));
  return Array.from({ length: n }, (_, idx) => {
    const mins = startMin + idx * step;
    const hh = String(Math.floor(mins / 60)).padStart(2, "0");
    const mm = String(mins % 60).padStart(2, "0");
    return `${hh}:${mm}`;
  });
}

export function normalizeScheduleConfig(postsPerDayRaw, dailyTimesRaw) {
  const postsPerDay = Math.max(1, Math.min(24, Math.floor(Number(postsPerDayRaw) || 3)));
  const parsedTimes = (Array.isArray(dailyTimesRaw) ? dailyTimesRaw : String(dailyTimesRaw || "").split(","))
    .map((t) => String(t).trim())
    .filter((t) => /^\d{1,2}:\d{2}$/.test(t))
    .map((t) => {
      const [h, m] = t.split(":").map(Number);
      if (h < 0 || h > 23 || m < 0 || m > 59) return null;
      return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    })
    .filter(Boolean);
  const dailyTimes = parsedTimes.length >= postsPerDay ? parsedTimes.slice(0, postsPerDay) : generateDailyTimes(postsPerDay);
  return { postsPerDay, dailyTimes };
}

function buildConfig(overrides = {}) {
  const { postsPerDay, dailyTimes } = normalizeScheduleConfig(
    overrides.postsPerDay ?? process.env.FB_POSTS_PER_DAY ?? 3,
    overrides.dailyTimes ?? process.env.FB_DAILY_TIMES
  );
  return {
    cdpUrl: overrides.cdpUrl || process.env.FB_CDP_URL || "http://127.0.0.1:9340",
    videosDir: overrides.videosDir || process.env.FB_VIDEOS_DIR || "",
    csvPath: overrides.csvPath ?? process.env.FB_CSV_PATH ?? "",
    description: overrides.description ?? process.env.FB_DESCRIPTION ?? "Wafa world🥀",
    promptDbScript: overrides.promptDbScript ?? process.env.FB_PROMPT_DB_SCRIPT ?? "",
    limit: Number(overrides.limit ?? process.env.FB_LIMIT ?? 50),
    waitAfterDescMs: Number(overrides.waitAfterDescMs ?? process.env.FB_WAIT_MS ?? 120_000),
    postsPerDay,
    dailyTimes,
    autoSave: overrides.autoSave ?? (process.env.FB_AUTO_SAVE === "1"),
    skipUpload: overrides.skipUpload ?? (process.env.FB_SKIP_UPLOAD === "1"),
    skipNav: overrides.skipNav ?? (process.env.FB_SKIP_NAV === "1"),
    skipProfileSetup: overrides.skipProfileSetup ?? (process.env.FB_SKIP_PROFILE_SETUP === "1"),
    forceReschedule: overrides.forceReschedule ?? (process.env.FORCE_RESCHEDULE === "1"),
    allowReuse: overrides.allowReuse ?? (process.env.FB_ALLOW_REUSE === "1"),
    profilePhotosDir: overrides.profilePhotosDir ?? process.env.FB_PROFILE_PHOTOS_DIR ?? "",
    profilePhoto: overrides.profilePhoto ?? process.env.FB_PROFILE_PHOTO ?? "",
    bio: overrides.bio ?? process.env.FB_BIO ?? "",
    pageUrl: overrides.pageUrl ?? process.env.FB_PAGE_URL ?? "",
    profilePath: overrides.profilePath ?? process.env.FB_PROFILE_PATH ?? "",
    shortIoApiKey: overrides.shortIoApiKey ?? process.env.SHORTIO_API_KEY ?? "",
    shortIoTargetUrl: overrides.shortIoTargetUrl ?? process.env.SHORTIO_TARGET_URL ?? "",
    shortIoDomain: overrides.shortIoDomain ?? process.env.SHORTIO_DOMAIN ?? "whatsppp.s.gy",
    shortIoDescTemplate:
      overrides.shortIoDescTemplate ??
      process.env.SHORTIO_DESC_TEMPLATE ??
      `Whatsapp link- {url}      #FacebookReels\n#Reels\n#TrendingReels\n#ReelsVideo\n#ShortVideo\n#ViralVideo\n#Explore\n#ForYou\n#Dosti #Friendship #OnlineDosti #DesiVibes #FollowForMore`,
  };
}

async function createShortIoLink(targetUrl, apiKey, domain = "whatsppp.s.gy") {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const resp = await fetch("https://api.short.io/links", {
        method: "POST",
        headers: {
          Authorization: apiKey,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          domain,
          originalURL: targetUrl,
          allowDuplicates: true,
        }),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        throw new Error(`Short.io HTTP ${resp.status}: ${body.slice(0, 150)}`);
      }
      const data = await resp.json();
      if (!data?.shortURL) throw new Error("Short.io response missing shortURL");
      return data.shortURL;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 500 * attempt));
    }
  }
  throw lastErr;
}

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

function parseCsv(text) {
  const rows = [];
  let row = [], cur = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQ = false;
      else cur += ch;
    } else {
      if (ch === '"') inQ = true;
      else if (ch === ",") { row.push(cur); cur = ""; }
      else if (ch === "\r") continue;
      else if (ch === "\n") { row.push(cur); rows.push(row); row = []; cur = ""; }
      else cur += ch;
    }
  }
  if (cur.length || row.length) { row.push(cur); rows.push(row); }
  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1).filter((r) => r.length >= headers.length).map((r) => {
    const obj = {};
    headers.forEach((h, idx) => (obj[h] = r[idx] ?? ""));
    return obj;
  });
}

function detectProfilePath(cfg) {
  if (cfg.profilePath) return cfg.profilePath;
  try {
    const portMatch = cfg.cdpUrl.match(/:(\d+)/);
    if (!portMatch) return "unknown";
    const port = portMatch[1];
    const out = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        `(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -match '--remote-debugging-port=${port}' -and $_.CommandLine -notmatch '--type=' } | Select-Object -First 1).CommandLine`,
      ],
      { encoding: "utf8" }
    );
    const m = out.match(/--user-data-dir=(?:"([^"]+)"|([^\s]+))/i);
    if (m) return (m[1] || m[2]).trim();
  } catch {}
  return "unknown";
}

function hasPromptDb(cfg) {
  return Boolean(cfg.promptDbScript && existsSync(cfg.promptDbScript));
}

function loadAcceptedVideoSet(cfg) {
  if (cfg.allowReuse || !hasPromptDb(cfg)) return new Set();
  try {
    const out = execFileSync("python", [cfg.promptDbScript, "fb-accepted"], { encoding: "utf8" }).trim();
    const list = JSON.parse(out || "[]");
    return new Set(Array.isArray(list) ? list : []);
  } catch {
    return new Set();
  }
}

function pickNextProfilePhoto(cfg, log) {
  if (cfg.profilePhoto) return existsSync(cfg.profilePhoto) ? cfg.profilePhoto : "";
  if (!cfg.profilePhotosDir || !existsSync(cfg.profilePhotosDir)) return "";
  let usedSet = new Set();
  if (hasPromptDb(cfg)) {
    try {
      const out = execFileSync("python", [cfg.promptDbScript, "fb-used-photos"], { encoding: "utf8" }).trim();
      const list = JSON.parse(out || "[]");
      if (Array.isArray(list)) usedSet = new Set(list);
    } catch {}
  }
  const photos = readdirSync(cfg.profilePhotosDir)
    .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
    .sort();
  if (photos.length === 0) return "";
  const unused = photos.find((f) => !usedSet.has(f));
  if (!unused) {
    log(`All ${photos.length} profile photos already used; wrapping around to ${photos[0]}`);
    return join(cfg.profilePhotosDir, photos[0]);
  }
  return join(cfg.profilePhotosDir, unused);
}

async function maybeSwitchIntoPage(page, log) {
  const switchBtn = page.getByRole("button", { name: /^Switch(?:\s+now|\s+into\s+page)?$/i }).first();
  if (await switchBtn.isVisible({ timeout: 2500 }).catch(() => false)) {
    log("Switching from official profile into Facebook Page...");
    await switchBtn.click();
    await page.waitForTimeout(2000);
    const confirmSwitch = page.locator('[role="dialog"]').getByRole("button", { name: /^Switch$/i }).last();
    if (await confirmSwitch.isVisible({ timeout: 3000 }).catch(() => false)) {
      await confirmSwitch.click();
      await page.waitForTimeout(3500);
    }
    return true;
  }
  return false;
}

async function switchToPageOnFirstLogin(page, log) {
  try {
    log("Checking if account needs to switch from official profile to Page...");
    await page.goto("https://www.facebook.com/pages/?category=your_pages", { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForTimeout(2500);

    if (await maybeSwitchIntoPage(page, log)) return true;

    const alreadyPageText = page.getByText(/Switch (?:to|into) (?:your )?(?:personal )?profile to (?:view|manage)/i).first();
    if (await alreadyPageText.isVisible({ timeout: 1500 }).catch(() => false)) {
      log("Already acting as a Facebook Page.");
      return false;
    }

    // Fallback: open the first managed Page card inside main and click Switch there
    const pageLink = page.locator('[role="main"] a[href*="/pages/"], [role="main"] a[href*="facebook.com/"][role="link"]').filter({ hasNotText: /^(Create|Discover|Liked|Invites)/i }).first();
    if (await pageLink.isVisible({ timeout: 2000 }).catch(() => false)) {
      await pageLink.click();
      await page.waitForTimeout(2500);
      return await maybeSwitchIntoPage(page, log);
    }
    log("No Page switch button found; continuing with active profile.");
  } catch (err) {
    log(`Page switch check warning (continuing): ${err.message}`);
  }
  return false;
}

async function setupProfilePhotoAndBio(page, cfg, profilePath, log) {
  const photoPath = pickNextProfilePhoto(cfg, log);
  const bioText = (cfg.bio || "").trim();
  const targetUrl = (cfg.pageUrl || "").trim() || "https://www.facebook.com/me";
  if (!photoPath && !bioText && !cfg.pageUrl) {
    log("No profile photo, bio, or custom Page URL provided; skipping profile setup.");
    return;
  }

  log(`Navigating to ${targetUrl} for Page/Profile setup...`);
  await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.waitForTimeout(3000);
  if (cfg.pageUrl) await maybeSwitchIntoPage(page, log);

  if (hasPromptDb(cfg)) {
    try {
      const profUrl = page.url();
      const acctName = await page.evaluate(() => {
        const ignoreRe = /^(Manage\b|Notifications|Menu|Facebook|We've removed|Reels|Photos|Intro|Posts|About)/i;
        const h1s = [...document.querySelectorAll('[role="main"] h1, h1')].map((e) => (e.innerText || "").replace(/\s+/g, " ").trim()).filter((t) => t && !ignoreRe.test(t));
        return h1s[0] || "";
      });
      if (profUrl && !/login|checkpoint/i.test(profUrl)) {
        execFileSync("python", [cfg.promptDbScript, "fb-profile-save", "--profile-path", basename(profilePath), "--profile-url", profUrl, "--account-name", acctName], { encoding: "utf8" });
      }
    } catch {}
  }

  // 1. Change profile photo
  let photoUpdated = false;
  if (photoPath) {
    try {
      const addPicCard = page.locator('[role="button"]').filter({ hasText: /Add profile picture/i }).first();
      if (await addPicCard.isVisible({ timeout: 2500 }).catch(() => false)) {
        await addPicCard.scrollIntoViewIfNeeded().catch(() => {});
        await addPicCard.click();
        await page.waitForTimeout(1000);
      } else {
        const picBtn = page.locator('[role="button"][aria-label="Profile picture actions"]').first();
        await picBtn.waitFor({ state: "visible", timeout: 15_000 });
        await picBtn.evaluate((e) => e.scrollIntoView({ block: "center" })).catch(() => {});
        await page.waitForTimeout(300);
        await mouseClickCenter(page, picBtn);
        await page.waitForTimeout(800);

        const chooseItem = page.getByRole("menuitem", { name: /Choose profile picture|Update profile picture|Add profile picture/i }).first();
        if (await chooseItem.isVisible({ timeout: 2500 }).catch(() => false)) {
          await chooseItem.click();
        }
      }

      const picDlg = page.locator('[role="dialog"]').filter({ hasText: /Choose profile picture|Update profile picture|Upload photo/i }).last();
      await picDlg.waitFor({ state: "visible", timeout: 15_000 });
      const imgInput = picDlg.locator('input[type="file"][accept*="image"]').first();
      await imgInput.waitFor({ state: "attached", timeout: 15_000 });
      await imgInput.setInputFiles(photoPath);
      log(`Selected profile photo: ${basename(photoPath)}`);

      const saveDlg = page.locator('[role="dialog"]').filter({ hasText: /Update profile picture|Choose profile picture|Crop|Save/i }).last();
      const savePhotoBtn = saveDlg.getByRole("button", { name: /^Save$/i }).last();
      await savePhotoBtn.waitFor({ state: "visible", timeout: 20_000 });
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        const disabled = await savePhotoBtn.getAttribute("aria-disabled").catch(() => null);
        if (disabled !== "true") break;
        await page.waitForTimeout(400);
      }
      await savePhotoBtn.click();
      photoUpdated = true;
      log("Saved profile photo.");
      await page.waitForTimeout(4500);
    } catch (picErr) {
      log(`Profile photo warning (continuing): ${picErr.message}`);
      await page.locator('[role="dialog"] [aria-label="Close"]').last().click().catch(() => {});
    }
  }

  // 2. Update Bio
  let bioUpdated = false;
  if (bioText) {
    try {
      await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.waitForTimeout(3000);
      const addBioLink = page.locator("a").filter({ hasText: /Add a bio/i }).first();
      if (await addBioLink.isVisible({ timeout: 2500 }).catch(() => false)) {
        await addBioLink.click();
        await page.waitForTimeout(2500);
      } else {
        const editProfileBtn = page.locator('[aria-label="Edit profile"], [aria-label="Edit page"]').first();
        if (await editProfileBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
          await editProfileBtn.click();
          await page.waitForTimeout(2500);
        }
      }

      let bioTrigger = null;
      const candidates = [
        page.getByRole("button", { name: /^(Edit|Add)\s+bio$/i }).first(),
        page.getByRole("button", { name: /^About you$/i }).first(),
        page.locator('[role="dialog"]').locator('xpath=.//*[normalize-space(.)="Bio"]/following::*[@role="button" and (normalize-space(.)="Add" or normalize-space(.)="Edit")][1]').first(),
      ];
      const trigDeadline = Date.now() + 12_000;
      while (Date.now() < trigDeadline && !bioTrigger) {
        for (const c of candidates) {
          if (await c.isVisible().catch(() => false)) {
            bioTrigger = c;
            break;
          }
        }
        if (!bioTrigger) await page.waitForTimeout(400);
      }
      if (!bioTrigger) throw new Error("Bio edit button not found on profile/page");
      await bioTrigger.scrollIntoViewIfNeeded().catch(() => {});
      await bioTrigger.click();
      await page.waitForTimeout(1000);

      const bioTextarea = page.locator("textarea").last();
      await bioTextarea.waitFor({ state: "visible", timeout: 10_000 });
      await bioTextarea.click();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Delete");
      await page.keyboard.insertText(bioText);
      await page.waitForTimeout(400);

      const dlgSave = page.locator('[role="dialog"]').last().getByRole("button", { name: /^Save$/i }).last();
      const saveBioBtn = (await dlgSave.isVisible({ timeout: 1500 }).catch(() => false))
        ? dlgSave
        : page.getByRole("button", { name: /^Save$/i }).last();
      await saveBioBtn.waitFor({ state: "visible", timeout: 8000 });
      await saveBioBtn.click();
      bioUpdated = true;
      log(`Saved bio: ${bioText}`);
      await page.waitForTimeout(2500);

      const closeEditDlg = page.locator('[role="dialog"] [aria-label="Close"]').last();
      if (await closeEditDlg.isVisible({ timeout: 1000 }).catch(() => false)) {
        await closeEditDlg.click();
        await page.waitForTimeout(500);
      }
    } catch (bioErr) {
      log(`Bio update warning (continuing): ${bioErr.message}`);
    }
  }

  if (photoUpdated && hasPromptDb(cfg)) {
    try {
      const dbOut = execFileSync(
        "python",
        [
          cfg.promptDbScript,
          "fb-photo-log",
          "--profile-path", profilePath,
          "--photo-path", photoPath,
          "--bio", bioUpdated ? bioText : "",
        ],
        { encoding: "utf8" }
      );
      log(dbOut.trim());
    } catch (logErr) {
      log(`Failed to record fb_profile_setup in prompts.db: ${logErr.message}`);
    }
  }
}

function loadDescriptions(cfg) {
  if (cfg.csvPath && existsSync(cfg.csvPath)) {
    const rows = parseCsv(readFileSync(cfg.csvPath, "utf8"));
    const list = rows.map((r) => {
      const raw = r.Text ?? r.Description ?? r.description ?? r.Caption ?? r.caption ?? "";
      return raw.replace(/\s*See less\s*$/i, "").trim();
    }).filter(Boolean);
    if (list.length > 0) return list;
  }
  return [String(cfg.description ?? "").trim()];
}

async function mouseClickCenter(page, loc) {
  const r = await loc.boundingBox();
  if (!r) throw new Error("Element has no boundingBox");
  await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2);
}

// Finds index of an element matching CSS selector (and optional regex on innerText) whose rect is currently inside the viewport.
// Avoids stale off-screen FloatingUI popovers kept in Facebook's DOM.
async function findVisibleIdx(page, selector, textRegexStr = null, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const idx = await page.evaluate(({ selector, textRegexStr }) => {
      const re = textRegexStr ? new RegExp(textRegexStr, "i") : null;
      const els = [...document.querySelectorAll(selector)];
      for (let i = els.length - 1; i >= 0; i--) {
        const e = els[i];
        if (re && !re.test(e.innerText || "")) continue;
        const r = e.getBoundingClientRect();
        const st = getComputedStyle(e);
        if (
          r.width > 0 &&
          r.height > 0 &&
          r.top >= -40 &&
          r.top < window.innerHeight + 120 &&
          st.visibility !== "hidden" &&
          st.opacity !== "0"
        ) {
          return i;
        }
      }
      return -1;
    }, { selector, textRegexStr });
    if (idx >= 0) return idx;
    await page.waitForTimeout(150);
  }
  return -1;
}

async function clickInViewport(page, selector, textRegexStr = null, timeoutMs = 6000) {
  const idx = await findVisibleIdx(page, selector, textRegexStr, timeoutMs);
  if (idx < 0) throw new Error(`In-viewport element not found: ${selector} (${textRegexStr || ""})`);
  const loc = page.locator(selector).nth(idx);
  await loc.evaluate((e) => e.scrollIntoView({ block: "nearest" })).catch(() => {});
  await page.waitForTimeout(80);
  await mouseClickCenter(page, loc);
}

async function getCalendarMonthYear(page) {
  return await page.evaluate((months) => {
    const prevs = [...document.querySelectorAll('[aria-label="Previous Month"]')];
    const visPrev = prevs.reverse().find((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.top >= -10 && r.bottom <= window.innerHeight + 30;
    });
    if (!visPrev) return null;
    const hdrText = visPrev.parentElement?.innerText || "";
    const hm = hdrText.match(/\b([A-Za-z]+)\s+(\d{4})\b/);
    if (hm && months.includes(hm[1])) {
      return { month: months.indexOf(hm[1]), year: Number(hm[2]) };
    }
    return null;
  }, MONTHS);
}

function to12HourTime(time24) {
  const [hRaw, mRaw] = time24.split(":").map(Number);
  const ampm = hRaw >= 12 ? "PM" : "AM";
  const h12 = hRaw % 12 === 0 ? 12 : hRaw % 12;
  return `${h12}:${String(mRaw).padStart(2, "0")} ${ampm}`;
}

async function selectCalendarDate(page, targetDate) {
  const prevIdx = await findVisibleIdx(page, '[aria-label="Previous Month"]', null, 8000);
  if (prevIdx < 0) throw new Error("Calendar did not open in viewport");

  const tgtYear = targetDate.getFullYear();
  const tgtMonth = targetDate.getMonth();
  const tgtIdx = tgtYear * 12 + tgtMonth;
  const d = targetDate.getDate();
  const m = MONTHS[tgtMonth];
  const dateRegexStr = `(\\b${d}\\s+${m}\\s+${tgtYear}\\b|\\b${m}\\s+${d},?\\s+${tgtYear}\\b)`;

  for (let step = 0; step < 24; step++) {
    const cur = await getCalendarMonthYear(page);
    if (cur) {
      const curIdx = cur.year * 12 + cur.month;
      if (curIdx === tgtIdx) {
        await clickInViewport(page, '[role="gridcell"]', dateRegexStr, 5000);
        return;
      }
      const navSel = curIdx > tgtIdx ? '[aria-label="Previous Month"]' : '[aria-label="Next Month"]';
      await clickInViewport(page, navSel, null, 3000);
      await page.waitForTimeout(280);
      continue;
    }
    await page.waitForTimeout(200);
  }
  throw new Error(`Could not find calendar date ${targetDate.toDateString()}`);
}

async function deleteFailedPosts(page, expectedBasenames = []) {
  const summary = await page.evaluate((expected) => {
    const dels = [...document.querySelectorAll('[aria-label="Delete video"]')];
    return dels.map((d, idx) => {
      let row = d;
      while (row.parentElement && row.parentElement.querySelectorAll('[aria-label="Delete video"]').length === 1) {
        row = row.parentElement;
      }
      const txt = (row?.innerText || "").replace(/\s+/g, " ");
      const prevTxt = (row?.previousElementSibling?.innerText || "").replace(/\s+/g, " ");
      const mp4Match = txt.match(/\b[\w.-]+\.mp4\b/i) || prevTxt.match(/\b[\w.-]+\.mp4\b/i);
      const parsedFromDom = !!mp4Match;
      const videoName = mp4Match
        ? mp4Match[0]
        : (dels.length === expected.length && idx < expected.length ? expected[idx] : `row_${idx + 1}`);
      const combo = row?.querySelector('label[role="combobox"]');
      const comboDisabled = combo ? (combo.getAttribute("aria-disabled") === "true" || combo.hasAttribute("disabled")) : false;
      const unable = /Unable to upload|couldn't be uploaded|upload failed/i.test(txt);
      const ready = !unable && !comboDisabled && (/good to go|no copyright/i.test(txt) || !!combo);
      let reason = null;
      if (unable) reason = txt.match(/(Unable to upload[^.]*|Copyright check couldn't be completed[^.]*|upload failed[^.]*)/i)?.[0] || "Unable to upload";
      else if (comboDisabled) reason = "Still uploading / combobox disabled after wait";
      return { idx, videoName, parsedFromDom, hasCombo: !!combo, comboDisabled, unable, ready, reason };
    });
  }, expectedBasenames);

  const acceptedNames = [];
  const rejected = [];
  const seenNames = new Set();
  for (const r of summary) {
    seenNames.add(r.videoName);
    if (r.unable || r.comboDisabled) {
      rejected.push({ name: r.videoName, status: "rejected", reason: r.reason });
    } else {
      acceptedNames.push(r.videoName);
    }
  }
  // Catch any selected files that Facebook dropped before rendering a row
  const allDomNamesParsed = summary.length > 0 && summary.every((r) => r.parsedFromDom);
  if (allDomNamesParsed || summary.length >= expectedBasenames.length) {
    for (const fname of expectedBasenames) {
      if (!seenNames.has(fname)) {
        rejected.push({ name: fname, status: "rejected", reason: "Not loaded / dropped by Facebook before row creation" });
      }
    }
  }

  console.log(`Pre-cleanup scan: total=${summary.length}, accepted=${acceptedNames.length}, rejected=${rejected.length}`);
  if (rejected.length > 0) {
    console.log("Rejected videos:", rejected.map((r) => `${r.name} (${r.reason})`).join(", "));
  }
  if (acceptedNames.length > 0) {
    console.log("Accepted videos:", acceptedNames.join(", "));
  }

  let deleted = 0;
  while (true) {
    const failIdx = await page.evaluate(() => {
      const dels = [...document.querySelectorAll('[aria-label="Delete video"]')];
      for (let idx = 0; idx < dels.length; idx++) {
        let row = dels[idx];
        while (row.parentElement && row.parentElement.querySelectorAll('[aria-label="Delete video"]').length === 1) {
          row = row.parentElement;
        }
        const txt = (row?.innerText || "").replace(/\s+/g, " ");
        const combo = row?.querySelector('label[role="combobox"]');
        const comboDisabled = combo ? (combo.getAttribute("aria-disabled") === "true" || combo.hasAttribute("disabled")) : false;
        if (/Unable to upload|couldn't be uploaded|upload failed/i.test(txt) || comboDisabled) {
          return idx;
        }
      }
      return -1;
    });
    if (failIdx < 0) break;

    const delBtn = page.locator('[aria-label="Delete video"]').nth(failIdx);
    await delBtn.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(200);
    await delBtn.click({ force: true });
    await page.waitForTimeout(450);

    const confirmBtn = page.getByRole("button", { name: /^(Delete|Remove|Confirm|Yes)$/i }).last();
    if (await confirmBtn.isVisible({ timeout: 1200 }).catch(() => false)) {
      await confirmBtn.click();
      await page.waitForTimeout(450);
    }
    deleted++;
    console.log(`Deleted unuploaded/failed post #${deleted}`);
  }
  return { deleted, acceptedNames, rejected };
}

async function dismissLeaveModal(page) {
  const contBtn = page.getByRole("button", { name: /Continue editing/i }).first();
  if (await contBtn.isVisible().catch(() => false)) {
    await contBtn.click();
    await page.waitForTimeout(400);
    console.log("Dismissed 'Are you sure?' modal via Continue editing");
    return true;
  }
  return false;
}

async function closeAnyOpenPopover(page) {
  await dismissLeaveModal(page);
  const openMenuOrCal = (await findVisibleIdx(page, '[role="menuitem"], [aria-label="Previous Month"]', null, 200)) >= 0;
  if (openMenuOrCal) {
    // Click neutral header text inside the modal instead of pressing Escape (Escape triggers 'Leave without saving')
    const hdr = page.getByText(/Bulk[- ]upload items/i).first();
    if (await hdr.isVisible().catch(() => false)) {
      await mouseClickCenter(page, hdr).catch(() => {});
      await page.waitForTimeout(250);
    }
  }
}

function checkAborted(signal) {
  if (signal?.aborted) throw new Error("Run cancelled by user");
}

async function waitForUploadsToSettle(page, maxWaitMs, log, signal) {
  if (maxWaitMs <= 0) return;
  log(`Waiting up to ${Math.round(maxWaitMs / 1000)}s for uploads to settle...`);
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    checkAborted(signal);
    const pending = await page.evaluate(() => {
      const combos = [...document.querySelectorAll('label[role="combobox"]')];
      if (combos.length === 0) return true;
      const disabledCount = combos.filter((c) => c.getAttribute("aria-disabled") === "true" || c.hasAttribute("disabled")).length;
      return disabledCount > 0;
    }).catch(() => true);
    if (!pending) {
      log("All upload rows enabled and ready.");
      return;
    }
    await page.waitForTimeout(2000);
  }
  log("Upload wait timeout reached; scanning for any failed rows.");
}

export async function runMetaUploader(overrides = {}, hooks = {}) {
  const log = typeof hooks.onLog === "function" ? hooks.onLog : (msg) => console.log(msg);
  const signal = hooks.signal;
  const cfg = buildConfig(overrides);

  if (!cfg.videosDir || !existsSync(cfg.videosDir)) {
    throw new Error(`Videos directory not found: ${cfg.videosDir || "(empty)"}`);
  }

  const descriptions = loadDescriptions(cfg);
  const acceptedSet = loadAcceptedVideoSet(cfg);
  const allMp4s = readdirSync(cfg.videosDir)
    .filter((f) => /\.mp4$/i.test(f))
    .sort();
  const eligibleMp4s = allMp4s.filter((f) => !acceptedSet.has(f));
  const files = eligibleMp4s
    .slice(0, cfg.limit)
    .map((f) => join(cfg.videosDir, f));
  log(`Video pool: total=${allMp4s.length}, already_accepted_skipped=${allMp4s.length - eligibleMp4s.length}, selected_for_upload=${files.length}`);
  if (files.length === 0) throw new Error(`No eligible un-accepted .mp4 files left in ${cfg.videosDir}`);

  const chromium = await resolveChromium(hooks.chromium);
  const browser = await chromium.connectOverCDP(cfg.cdpUrl);
  const context = browser.contexts()[0];
  let page = context.pages().find((p) => p.url().includes("facebook.com")) || context.pages()[0];
  if (!page) page = await context.newPage();
  page.setDefaultTimeout(60_000);
  page.on("dialog", (d) => d.accept().catch(() => {}));
  await page.bringToFront();

  const profilePath = detectProfilePath(cfg);

  try {
    if (!cfg.skipUpload && !cfg.skipNav) {
      checkAborted(signal);
      if (!cfg.skipProfileSetup) {
        await switchToPageOnFirstLogin(page, log);
        await setupProfilePhotoAndBio(page, cfg, profilePath, log);
      } else {
        log("Navigate & Page setup unchecked; proceeding directly to upload without visiting profile page.");
      }
      checkAborted(signal);
      if (!/\/professional_dashboard\b/i.test(page.url())) {
        await page.goto("https://www.facebook.com/professional_dashboard/", { waitUntil: "domcontentloaded" });
        await page.waitForTimeout(2000);
      }

      const uploadLink = page.getByText(/Upload from your computer/i).first();
      if (!(await uploadLink.isVisible().catch(() => false))) {
        const turnOnProBtn = page.getByRole("button", { name: /^Turn on professional mode$/i }).first();
        if (await turnOnProBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
          log("Professional mode off; turning on professional mode...");
          await turnOnProBtn.click();
          await page.waitForTimeout(2000);
          const confirmTurnOn = page.getByRole("button", { name: /^Turn on$/i }).first();
          if (await confirmTurnOn.isVisible({ timeout: 4000 }).catch(() => false)) {
            await confirmTurnOn.click();
            await page.waitForTimeout(3500);
          }
          const donePro = page.getByRole("button", { name: /^(Done|Skip|Continue|Close|Go to dashboard)$/i }).first();
          if (await donePro.isVisible({ timeout: 4000 }).catch(() => false)) {
            await donePro.click();
            await page.waitForTimeout(2000);
          }
          await page.goto("https://www.facebook.com/professional_dashboard/", { waitUntil: "domcontentloaded" });
          await page.waitForTimeout(2000);
        }
        const exploreBtn = page.getByRole("button", { name: /Explore on your own/i }).first();
        if (await exploreBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
          await exploreBtn.click();
          await page.waitForTimeout(800);
        }
        const createBtn = page.getByRole("button", { name: /Create a post/i })
          .or(page.getByText(/Create a post/i))
          .first();
        await createBtn.waitFor({ state: "visible", timeout: 25_000 });
        await createBtn.click();
        await page.waitForTimeout(800);

        const bulkOption = page.getByRole("menuitem", { name: /Bulk upload reels/i })
          .or(page.getByRole("button", { name: /Bulk upload reels/i }))
          .or(page.getByText(/Bulk upload reels/i))
          .first();
        await bulkOption.waitFor({ state: "visible", timeout: 15_000 });
        await bulkOption.click();
        await page.waitForTimeout(1000);
        await uploadLink.waitFor({ state: "visible", timeout: 15_000 });
      }

      const fileInput = page.locator('input[type="file"][multiple]').first();
      await fileInput.waitFor({ state: "attached", timeout: 15_000 });
      const cdp = await page.context().newCDPSession(page);
      const { root } = await cdp.send("DOM.getDocument", { depth: -1 });
      const { nodeIds } = await cdp.send("DOM.querySelectorAll", {
        nodeId: root.nodeId,
        selector: 'input[type="file"][multiple]',
      });
      if (!nodeIds || nodeIds.length === 0) throw new Error("No multiple file input found");
      await cdp.send("DOM.setFileInputFiles", { nodeId: nodeIds[0], files });
      log(`Selected ${files.length} videos via CDP DOM.setFileInputFiles. Waiting for bulk_upload page...`);
      await page.waitForURL(/\/professional_dashboard\/bulk_upload/, { timeout: 60_000 });
    }

    const boxes = page.locator('[role="textbox"]');
    await boxes.first().waitFor({ state: "visible", timeout: 45_000 });
    if (!cfg.skipUpload && !cfg.skipNav) {
      const deadline = Date.now() + 60_000;
      while ((await boxes.count()) < files.length && Date.now() < deadline) {
        checkAborted(signal);
        await page.waitForTimeout(1000);
      }
    }
    await page.waitForTimeout(800);
    const initialCount = await boxes.count();
    log(`Loaded ${initialCount} rows on bulk_upload page.`);

    let loggedDescription = descriptions[0] || "";
    if (cfg.shortIoApiKey && cfg.shortIoTargetUrl) {
      loggedDescription = cfg.shortIoDescTemplate.replace("{url}", `${cfg.shortIoTargetUrl} [shortened per post via ${cfg.shortIoDomain}]`);
    }

    if (!cfg.skipUpload) {
      for (let i = 0; i < initialCount; i++) {
        checkAborted(signal);
        const tb = boxes.nth(i);
        const curDesc = (await tb.innerText().catch(() => "")).trim();
        if (curDesc.length > 0 && cfg.skipNav) continue;
        let desc = descriptions[i % descriptions.length] || "";
        let shortUrlNote = "";
        if (cfg.shortIoApiKey && cfg.shortIoTargetUrl) {
          const shortUrl = await createShortIoLink(cfg.shortIoTargetUrl, cfg.shortIoApiKey, cfg.shortIoDomain);
          desc = cfg.shortIoDescTemplate.replace(/\{url\}/g, shortUrl);
          shortUrlNote = ` (${shortUrl})`;
        }
        if (desc) {
          await tb.evaluate((e) => { e.scrollIntoView({ block: "center" }); e.focus(); });
          await page.waitForTimeout(60);
          await tb.click({ force: true });
          await page.keyboard.press("ControlOrMeta+a");
          await page.keyboard.press("Delete");
          await page.keyboard.insertText(desc);
          await page.waitForTimeout(100);
        }
        log(`Filled description [${i + 1}/${initialCount}]${shortUrlNote}`);
      }
    }

    if (!cfg.skipUpload) {
      await waitForUploadsToSettle(page, cfg.waitAfterDescMs, log, signal);
    }

    const expectedBasenames = !cfg.skipUpload ? files.map((f) => basename(f)) : [];
    const preClean = await deleteFailedPosts(page, expectedBasenames);
    let deletedCount = preClean.deleted;
    const acceptedNames = preClean.acceptedNames;
    const rejected = [...preClean.rejected];
    const remainingCount = await page.locator('label[role="combobox"]').count();
    log(`Pre-schedule cleanup: deleted=${deletedCount}, remaining=${remainingCount}`);

    // Schedule remaining uploaded posts using cfg.postsPerDay & cfg.dailyTimes starting tomorrow
    const startBase = new Date();
    startBase.setHours(0, 0, 0, 0);
    startBase.setDate(startBase.getDate() + 1);

    let lastScheduledDateIso = "";
    const acceptedRecords = [];
    let i = 0;
    let slotIdx = 0;
    while (true) {
      checkAborted(signal);
      const curCount = await page.locator('label[role="combobox"]').count();
      if (i >= curCount) break;

      const rowStatus = await page.locator('label[role="combobox"]').nth(i).evaluate((el) => {
        let row = el;
        while (row.parentElement && row.parentElement.querySelectorAll('label[role="combobox"]').length === 1) {
          row = row.parentElement;
        }
        const txt = (row?.innerText || "").replace(/\s+/g, " ");
        const mp4Match = txt.match(/\b[\w.-]+\.mp4\b/i);
        const disabled = el.getAttribute("aria-disabled") === "true" || el.hasAttribute("disabled");
        const unable = /Unable to upload|couldn't be uploaded|upload failed/i.test(txt);
        return {
          failed: disabled || unable,
          reason: unable ? (txt.match(/(Unable to upload[^.]*|upload failed[^.]*)/i)?.[0] || "Unable to upload") : (disabled ? "Combobox disabled / not uploaded" : ""),
          name: mp4Match ? mp4Match[0] : "",
        };
      }).catch(() => ({ failed: false, reason: "", name: "" }));

      const vidName = rowStatus.name || acceptedNames[i] || `row_${slotIdx + 1}`;
      if (rowStatus.failed) {
        log(`Row ${i + 1} (${vidName}) not uploaded (${rowStatus.reason}); deleting before moving to next post...`);
        await closeAnyOpenPopover(page);
        const delBtn = page.locator('[aria-label="Delete video"]').nth(i);
        await delBtn.evaluate((e) => e.scrollIntoView({ block: "center" })).catch(() => {});
        await page.waitForTimeout(200);
        await delBtn.click({ force: true });
        await page.waitForTimeout(450);
        const confirmBtn = page.getByRole("button", { name: /^(Delete|Remove|Confirm|Yes)$/i }).last();
        if (await confirmBtn.isVisible({ timeout: 1200 }).catch(() => false)) {
          await confirmBtn.click();
          await page.waitForTimeout(450);
        }
        deletedCount++;
        rejected.push({ name: vidName, status: "rejected", reason: rowStatus.reason });
        continue;
      }

      const dayOffset = Math.floor(slotIdx / cfg.postsPerDay);
      const timeStr = cfg.dailyTimes[slotIdx % cfg.postsPerDay];
      const targetDate = new Date(startBase);
      targetDate.setDate(startBase.getDate() + dayOffset);
      const iso = `${targetDate.getFullYear()}-${String(targetDate.getMonth() + 1).padStart(2, "0")}-${String(targetDate.getDate()).padStart(2, "0")}`;

      // Retry up to 3 times per row without ever pressing Escape (Escape opens 'Leave without saving')
      let rowDone = false;
      for (let attempt = 1; attempt <= 3 && !rowDone; attempt++) {
        try {
          await closeAnyOpenPopover(page);

          const combo = page.locator('label[role="combobox"]').nth(i);
          const curLabel = (await combo.innerText().catch(() => "")).trim();
          if (/^Scheduled\b/i.test(curLabel) && !cfg.forceReschedule) {
            log(`Already scheduled [${i + 1}/${curCount}]: ${curLabel}`);
            if (!lastScheduledDateIso || iso > lastScheduledDateIso) lastScheduledDateIso = iso;
            acceptedRecords.push({ name: vidName, status: "accepted", scheduledSlot: `${iso} ${timeStr}` });
            rowDone = true;
            break;
          }

          await combo.evaluate((e) => e.scrollIntoView({ block: "center" }));
          await page.waitForTimeout(220);
          await mouseClickCenter(page, combo);
          await page.waitForTimeout(450);

          if ((await findVisibleIdx(page, '[role="menuitem"]', "Schedule for later", 1500)) < 0) {
            await mouseClickCenter(page, combo).catch(() => {});
            await page.waitForTimeout(450);
          }

          await clickInViewport(page, '[role="menuitem"]', "Schedule for later", 5000);
          await page.waitForTimeout(550);

          await selectCalendarDate(page, targetDate);
          await page.waitForTimeout(250);

          const timeIdx = await findVisibleIdx(page, 'input[role="combobox"][type="text"]', null, 5000);
          if (timeIdx < 0) throw new Error("In-viewport time input not found");
          const timeLoc = page.locator('input[role="combobox"][type="text"]').nth(timeIdx);
          const curTimeVal = await timeLoc.inputValue().catch(() => "");
          const formattedTime = /\b(AM|PM)\b/i.test(curTimeVal) ? to12HourTime(timeStr) : timeStr;
          await timeLoc.evaluate((e) => e.scrollIntoView({ block: "nearest" })).catch(() => {});
          await page.waitForTimeout(80);
          await mouseClickCenter(page, timeLoc);
          await page.keyboard.press("ControlOrMeta+a");
          await page.keyboard.type(formattedTime);
          await page.keyboard.press("Enter").catch(() => {});
          await page.waitForTimeout(200);

          await clickInViewport(page, '[aria-label="Apply"]', null, 5000);
          await page.waitForTimeout(450);
          const afterLabel = (await combo.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
          if (!/^Scheduled\b/i.test(afterLabel)) {
            throw new Error(`Label did not update after Apply (still "${afterLabel}")`);
          }
          if (!lastScheduledDateIso || iso > lastScheduledDateIso) lastScheduledDateIso = iso;
          acceptedRecords.push({ name: vidName, status: "accepted", scheduledSlot: `${iso} ${timeStr}` });
          log(`Scheduled [${i + 1}/${curCount}] (${vidName}): ${afterLabel}`);
          rowDone = true;
        } catch (rowErr) {
          log(`Row ${i + 1} attempt ${attempt} error: ${rowErr.message}`);
          await closeAnyOpenPopover(page);
          await page.waitForTimeout(300);
        }
      }
      i++;
      slotIdx++;
    }

    // Post-schedule cleanup: delete any posts that became unable to upload during/after scheduling
    const postClean = await deleteFailedPosts(page, []);
    if (postClean.deleted > 0 || postClean.rejected.length > 0) {
      deletedCount += postClean.deleted;
      const postRejectedNames = new Set(postClean.rejected.map((r) => r.name));
      for (let idx = acceptedRecords.length - 1; idx >= 0; idx--) {
        if (postRejectedNames.has(acceptedRecords[idx].name)) acceptedRecords.splice(idx, 1);
      }
      rejected.push(...postClean.rejected);
      log(`Post-schedule cleanup: deleted=${postClean.deleted} newly failed post(s).`);
    }

    const finalCombos = await page.evaluate(() =>
      [...document.querySelectorAll('label[role="combobox"]')].map((e) => (e.innerText || "").replace(/\s+/g, " ").trim())
    );
    const scheduledOk = finalCombos.filter((t) => /^Scheduled\b/i.test(t)).length;
    log(`SCHEDULING_SUMMARY: scheduled=${scheduledOk}/${finalCombos.length}, deleted=${deletedCount}`);

    if ((scheduledOk > 0 || rejected.length > 0) && lastScheduledDateIso) {
      const allResults = [...acceptedRecords, ...rejected];
      const resultsJsonPath = join(cfg.videosDir, `fb_upload_results_${Date.now()}.json`);
      writeFileSync(resultsJsonPath, JSON.stringify(allResults, null, 2));
      if (hasPromptDb(cfg)) {
        try {
          const dbOut = execFileSync(
            "python",
            [
              cfg.promptDbScript,
              "fb-log",
              "--profile-path", profilePath,
              "--scheduled-until", lastScheduledDateIso,
              "--scheduled-count", String(scheduledOk),
              "--deleted-count", String(deletedCount),
              "--cdp-url", cfg.cdpUrl,
              "--description", loggedDescription,
              "--results-json", resultsJsonPath,
            ],
            { encoding: "utf8" }
          );
          log(dbOut.trim());
        } catch (dbErr) {
          log(`Failed to record fb_schedule in prompts.db: ${dbErr.message}`);
        }
      }
    }

    if (cfg.autoSave) {
      const saveBtn = page.getByRole("button", { name: "Save", exact: true }).first();
      await saveBtn.click();
      log("Clicked Save");
    } else {
      log("Ready for Save (enable Auto Save to auto-click Save).");
    }
    return { scheduledOk, remainingCount, deletedCount, lastScheduledDateIso };
  } finally {
    await browser.close().catch(() => {});
  }
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isCli) {
  runMetaUploader({
    videosDir: process.env.FB_VIDEOS_DIR || "c:\\Users\\rudra\\PycharmProjects\\unidownloader\\today_videos_2026_12_13",
    promptDbScript: process.env.FB_PROMPT_DB_SCRIPT || "c:\\Users\\rudra\\PycharmProjects\\unidownloader\\prompt_db.py",
    profilePhotosDir: process.env.FB_PROFILE_PHOTOS_DIR || "c:\\Users\\rudra\\PycharmProjects\\unidownloader\\generated_images_all_pak_and_short",
    bio: process.env.FB_BIO || "https://whatsppp.s.gy/mynumber :- Lets talk on whatsapp",
  })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
