import { createAudioController, PRESET_HZ } from "./audio/audio-engine.js";
import "./styles.css";

const LOCAL_RECIPES_KEY = "resonance.local-recipes.v1";
const FREQUENCY_DESCRIPTIONS = new Map([
  [432, "Popularly described as calming or grounding. These wellness associations are not established effects; there is no reliable evidence this pitch heals or synchronizes brainwaves."],
  [528, "Often marketed as a “love” or “DNA repair” frequency. DNA-repair and healing claims are unsupported, and 528 Hz is an audio pitch, not a brainwave rate."],
  [639, "In Solfeggio lore, associated with harmony and relationships; no established health effect or evidence of brainwave synchronization."],
  [741, "In Solfeggio lore, associated with cleansing or intuition; no established healing effect or evidence of brainwave synchronization."],
]);
const audio = createAudioController();
const launcherEnvironment = window.__HC_LAUNCHER_ENV__;
const elements = {
  audioStatus: document.querySelector("#audio-status"),
  binauralOffset: document.querySelector("#binaural-offset"),
  binauralToggle: document.querySelector("#binaural-toggle"),
  clearDrafts: document.querySelector("#clear-drafts"),
  clearTrack: document.querySelector("#clear-track"),
  connectToggle: document.querySelector("#connect-toggle"),
  connectionIndicator: document.querySelector("#connection-indicator"),
  connectionStatus: document.querySelector("#connection-status"),
  dimToggle: document.querySelector("#dim-toggle"),
  frequencyReadout: document.querySelector("#frequency-readout"),
  playToggle: document.querySelector("#play-toggle"),
  recipeForm: document.querySelector("#recipe-form"),
  recipeList: document.querySelector("#recipe-list"),
  recipeStatus: document.querySelector("#recipe-status"),
  refreshRecipes: document.querySelector("#refresh-recipes"),
  sleepTimer: document.querySelector("#sleep-timer"),
  timerReadout: document.querySelector("#timer-readout"),
  trackFile: document.querySelector("#track-file"),
  trackFrequency: document.querySelector("#track-frequency"),
  trackFrequencyDescription: document.querySelector("#track-frequency-description"),
  trackFrequencyMode: document.querySelector("#track-frequency-mode"),
  trackFrequencyToggle: document.querySelector("#track-frequency-toggle"),
  trackPlayer: document.querySelector("#track-player"),
  volume: document.querySelector("#volume"),
};

let selectedHz = PRESET_HZ[0];
let isPlaying = false;
let appClient;
let cellId;
let mediaUrl;
let activeTrackEffect;
let pendingParentHash;
let timerEndsAt;

function showStatus(element, message, isError = false) {
  element.textContent = message;
  element.classList.toggle("error", isError);
}

function clearSleepTimerUI() {
  timerEndsAt = undefined;
  elements.sleepTimer.value = "0";
  elements.timerReadout.textContent = "--:--";
}

function updateFrequencyDescription() {
  const hz = Number(elements.trackFrequency.value);
  elements.trackFrequencyDescription.textContent = FREQUENCY_DESCRIPTIONS.get(hz);
}

function clearTrackEffect() {
  activeTrackEffect?.restore();
  activeTrackEffect = undefined;
  elements.trackFrequencyToggle.textContent = "Apply selected frequency";
}

function setFrequency(hz) {
  selectedHz = Number(hz);
  elements.frequencyReadout.textContent = `${selectedHz} Hz`;
  for (const button of document.querySelectorAll(".preset")) {
    const active = Number(button.dataset.hz) === selectedHz;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  }
}

async function startSelectedTone() {
  try {
    await audio.playTone({
      hz: selectedHz,
      binauralOffsetHz: elements.binauralToggle.checked ? Number(elements.binauralOffset.value) : 0,
      gain: 0.3,
      fadeInSec: 1.5,
    });
    isPlaying = true;
    elements.playToggle.textContent = "Stop sound";
    showStatus(elements.audioStatus, `Synthesizing ${selectedHz} Hz locally.`);
  } catch (error) {
    showStatus(elements.audioStatus, error.message, true);
  }
}

function readLocalRecipes() {
  const stored = localStorage.getItem(LOCAL_RECIPES_KEY);
  if (!stored) return [];
  const parsed = JSON.parse(stored);
  if (!Array.isArray(parsed)) throw new TypeError("Local recipe storage is not a list");
  return parsed;
}

function writeLocalRecipe(recipe) {
  const drafts = readLocalRecipes();
  const record = {
    id: `local-${Date.now()}`,
    action_hash: null,
    recipe,
  };
  drafts.unshift(record);
  localStorage.setItem(LOCAL_RECIPES_KEY, JSON.stringify(drafts.slice(0, 50)));
  return record;
}

function recipeHashText(record) {
  if (!record.action_hash) return "Saved on this device";
  return Array.from(record.action_hash)
    .slice(0, 6)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function renderRecipes(records) {
  elements.recipeList.replaceChildren();
  for (const record of records) {
    const card = document.createElement("article");
    card.className = "recipe-card";
    const info = document.createElement("div");
    const title = document.createElement("h3");
    title.textContent = record.recipe.title;
    const meta = document.createElement("p");
    const segment = record.recipe.segments[0];
    const tags = record.recipe.tags.length ? ` · ${record.recipe.tags.join(", ")}` : "";
    meta.className = "recipe-meta";
    meta.textContent = `${segment.hz} Hz · ${segment.duration_sec}s · ${recipeHashText(record)}${tags}`;
    info.append(title, meta);

    const actions = document.createElement("div");
    actions.className = "recipe-actions";
    const playButton = document.createElement("button");
    playButton.type = "button";
    playButton.textContent = "Play";
    playButton.addEventListener("click", async () => {
      try {
        await audio.playRecipe(record.recipe);
        isPlaying = true;
        elements.playToggle.textContent = "Stop sound";
        showStatus(elements.audioStatus, `Playing recipe: ${record.recipe.title}`);
      } catch (error) {
        showStatus(elements.audioStatus, error.message, true);
      }
    });
    const remixButton = document.createElement("button");
    remixButton.type = "button";
    remixButton.textContent = "Remix";
    remixButton.disabled = !record.action_hash;
    remixButton.addEventListener("click", () => {
      pendingParentHash = record.action_hash;
      elements.recipeForm.elements.title.value = `${record.recipe.title} (remix)`;
      elements.recipeForm.elements.language.value = record.recipe.language;
      elements.recipeForm.elements.tags.value = record.recipe.tags.join(", ");
      elements.recipeForm.elements.duration.value = record.recipe.segments[0].duration_sec;
      setFrequency(record.recipe.segments[0].hz);
      showStatus(elements.recipeStatus, "Remix parent selected. Save to publish the linked recipe.");
      elements.recipeForm.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    actions.append(playButton, remixButton);
    card.append(info, actions);
    elements.recipeList.append(card);
  }
  if (records.length === 0) {
    const empty = document.createElement("p");
    empty.className = "status-line";
    empty.textContent = "No recipes found yet.";
    elements.recipeList.append(empty);
  }
}

async function callZome(fnName, payload) {
  if (!appClient || !cellId) throw new Error("Connect to your Resonance hApp first");
  return appClient.callZome({
    cell_id: cellId,
    zome_name: "frequency_coordinator",
    fn_name: fnName,
    provenance: cellId[1],
    payload,
  });
}

async function refreshRecipes() {
  try {
    const local = readLocalRecipes();
    if (!appClient) {
      renderRecipes(local);
      showStatus(elements.recipeStatus, "Showing local drafts. Connect to browse shared recipes.");
      return;
    }
    const shared = await callZome("list_recipes", null);
    renderRecipes([...local, ...shared]);
    showStatus(elements.recipeStatus, `${shared.length} shared recipe(s) from the DHT; ${local.length} local draft(s).`);
  } catch (error) {
    showStatus(elements.recipeStatus, error.message, true);
  }
}

function decodeToken(value) {
  if (!value) return undefined;
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function connectToApp() {
  const { AppWebsocket, CellType } = await import("@holochain/client");
  const options = {};
  if (!launcherEnvironment) {
    const url = new URL(document.querySelector("#app-ws-url").value);
    if (!["ws:", "wss:"].includes(url.protocol)) {
      throw new TypeError("App interface URL must use ws:// or wss://");
    }
    const token = decodeToken(document.querySelector("#app-ws-token").value.trim());
    Object.assign(options, { url }, token ? { token } : {});
  }
  const connected = await AppWebsocket.connect(options);
  const info = await connected.appInfo();
  const provisionedCell = info.cell_info.resonance?.find(
    (cell) => cell.type === CellType.Provisioned,
  );
  if (!provisionedCell) {
    await connected.client.close();
    throw new Error("Connected app has no provisioned 'resonance' cell");
  }
  appClient = connected;
  cellId = provisionedCell.value.cell_id;
  elements.connectionIndicator.textContent = "Holochain connected";
  elements.connectionIndicator.classList.add("connected");
  elements.connectToggle.textContent = "Disconnect";
  elements.refreshRecipes.disabled = false;
  showStatus(elements.connectionStatus, "Connected. Recipes are shared through the Holochain DHT.");
  await refreshRecipes();
}

function makeRecipe(form) {
  const formData = new FormData(form);
  const duration = Number(formData.get("duration"));
  if (!Number.isInteger(duration) || duration < 1 || duration > 86400) {
    throw new RangeError("Segment duration must be from 1 to 86400 seconds");
  }
  const offset = Number(elements.binauralOffset.value);
  if (elements.binauralToggle.checked && (!Number.isFinite(offset) || offset < 0 || offset > 40)) {
    throw new RangeError("Binaural offset must be between 0 and 40 Hz");
  }
  return {
    title: String(formData.get("title")).trim(),
    language: String(formData.get("language")).trim(),
    tags: String(formData.get("tags"))
      .split(",")
      .map((tag) => tag.trim())
      .filter(Boolean)
      .slice(0, 16),
    parent_hash: null,
    binaural_offset_hz: elements.binauralToggle.checked ? offset : null,
    segments: [
      {
        hz: selectedHz,
        duration_sec: duration,
        fade_in_sec: 5,
        fade_out_sec: Math.min(20, duration),
        gain_db: -12,
      },
    ],
  };
}

document.querySelectorAll(".preset").forEach((button) => {
  button.addEventListener("click", () => {
    setFrequency(button.dataset.hz);
    if (isPlaying) {
      const remaining = timerEndsAt
        ? Math.ceil((timerEndsAt - Date.now()) / 1000)
        : 0;
      audio.stop({ fadeOutSec: 0.2 });
      isPlaying = false;
      if (remaining > 0) {
        audio.setSleepTimer(remaining, { fadeOutSec: Math.min(30, remaining) });
      } else {
        clearSleepTimerUI();
      }
      void startSelectedTone();
    }
  });
});

elements.playToggle.addEventListener("click", async () => {
  try {
    if (isPlaying) {
      audio.stop({ fadeOutSec: 0.5 });
      isPlaying = false;
      elements.playToggle.textContent = "Start sound";
      clearSleepTimerUI();
      showStatus(elements.audioStatus, "Fading to silence.");
      return;
    }
    await startSelectedTone();
  } catch (error) {
    showStatus(elements.audioStatus, error.message, true);
  }
});

elements.volume.addEventListener("input", () => {
  try {
    audio.setMasterGain(Number(elements.volume.value));
  } catch (error) {
    showStatus(elements.audioStatus, error.message, true);
  }
});

elements.sleepTimer.addEventListener("change", () => {
  const seconds = Number(elements.sleepTimer.value);
  timerEndsAt = seconds > 0 ? Date.now() + seconds * 1000 : undefined;
  if (seconds > 0) {
    audio.setSleepTimer(seconds, { fadeOutSec: Math.min(30, seconds) });
    showStatus(elements.audioStatus, `Sleep timer set for ${Math.round(seconds / 60)} minutes.`);
  } else {
    audio.clearSleepTimer();
    showStatus(elements.audioStatus, "Sleep timer cleared; playback continues.");
  }
});

setInterval(() => {
  if (!timerEndsAt) {
    elements.timerReadout.textContent = "--:--";
    return;
  }
  const remaining = Math.max(0, Math.ceil((timerEndsAt - Date.now()) / 1000));
  elements.timerReadout.textContent =
    `${String(Math.floor(remaining / 60)).padStart(2, "0")}:${String(remaining % 60).padStart(2, "0")}`;
  if (remaining === 0) {
    timerEndsAt = undefined;
    isPlaying = false;
    elements.playToggle.textContent = "Start sound";
    showStatus(elements.audioStatus, "Sleep timer finished; sound faded to silence.");
  }
}, 1000);

elements.trackFile.addEventListener("change", () => {
  clearTrackEffect();
  elements.trackPlayer.pause();
  if (mediaUrl) URL.revokeObjectURL(mediaUrl);
  mediaUrl = undefined;
  const file = elements.trackFile.files?.[0];
  if (!file) {
    elements.trackPlayer.removeAttribute("src");
    elements.trackPlayer.load();
    elements.trackFrequency.disabled = true;
    elements.trackFrequencyMode.disabled = true;
    elements.trackFrequencyToggle.disabled = true;
    elements.clearTrack.disabled = true;
    return;
  }
  mediaUrl = URL.createObjectURL(file);
  elements.trackPlayer.src = mediaUrl;
  elements.trackPlayer.load();
  elements.trackFrequency.disabled = false;
  elements.trackFrequencyMode.disabled = false;
  elements.trackFrequencyToggle.disabled = false;
  elements.clearTrack.disabled = false;
  elements.trackFrequencyToggle.textContent = "Apply selected frequency";
  showStatus(elements.audioStatus, "Track selected locally. It is not uploaded or added to a recipe.");
});

elements.clearTrack.addEventListener("click", () => {
  elements.trackFile.value = "";
  elements.trackFile.dispatchEvent(new Event("change"));
  showStatus(elements.audioStatus, "Track removed from the player. The original file on disk is unchanged.");
});

for (const control of [elements.trackFrequency, elements.trackFrequencyMode]) {
  control.addEventListener("change", () => {
    if (activeTrackEffect) {
      clearTrackEffect();
      showStatus(elements.audioStatus, "Frequency selection changed. Apply it to update the local track.");
    }
    updateFrequencyDescription();
  });
}

elements.trackFrequencyToggle.addEventListener("click", async () => {
  if (activeTrackEffect) {
    clearTrackEffect();
    showStatus(elements.audioStatus, "Frequency effect removed from the local track.");
    return;
  }
  elements.trackFrequencyToggle.disabled = true;
  try {
    const hz = Number(elements.trackFrequency.value);
    if (elements.trackFrequencyMode.value === "overlay") {
      activeTrackEffect = await audio.addToneLayer(elements.trackPlayer, hz);
      showStatus(elements.audioStatus, `Adding a quiet ${hz} Hz tone while the local track plays.`);
    } else {
      activeTrackEffect = await audio.pitchShiftTrack(elements.trackPlayer, hz);
      showStatus(elements.audioStatus, `Pitch-shifted locally to an A4 reference of ${hz} Hz; track duration is preserved.`);
    }
    elements.trackFrequencyToggle.textContent = "Remove frequency effect";
  } catch (error) {
    showStatus(elements.audioStatus, error.message, true);
  } finally {
    elements.trackFrequencyToggle.disabled = !elements.trackFile.files?.length;
  }
});

elements.recipeForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const recipe = makeRecipe(elements.recipeForm);
    if (!recipe.title || !recipe.language) throw new TypeError("Title and language are required");
    if (!appClient) {
      writeLocalRecipe(recipe);
      pendingParentHash = undefined;
      showStatus(elements.recipeStatus, "Saved as a local draft. Connect to publish it to the DHT.");
      await refreshRecipes();
      return;
    }
    if (pendingParentHash) {
      await callZome("remix_recipe", { parent_hash: pendingParentHash, recipe });
      pendingParentHash = undefined;
      showStatus(elements.recipeStatus, "Remix published with its parent link.");
    } else {
      await callZome("create_recipe", recipe);
      showStatus(elements.recipeStatus, "Recipe published to the Holochain DHT.");
    }
    await refreshRecipes();
  } catch (error) {
    showStatus(elements.recipeStatus, error.message, true);
  }
});

elements.refreshRecipes.addEventListener("click", refreshRecipes);

elements.clearDrafts.addEventListener("click", async () => {
  if (!window.confirm("Clear locally saved recipe drafts? Shared DHT recipes are not affected.")) return;
  localStorage.removeItem(LOCAL_RECIPES_KEY);
  await refreshRecipes();
  showStatus(elements.recipeStatus, "Local recipe drafts cleared. Shared DHT recipes were not changed.");
});

elements.connectToggle.addEventListener("click", async () => {
  if (appClient) {
    await appClient.client.close();
    appClient = undefined;
    cellId = undefined;
    elements.connectionIndicator.textContent = "Local audio ready";
    elements.connectionIndicator.classList.remove("connected");
    elements.connectToggle.textContent = "Connect";
    elements.refreshRecipes.disabled = true;
    showStatus(elements.connectionStatus, "Disconnected.");
    await refreshRecipes();
    return;
  }
  try {
    showStatus(elements.connectionStatus, "Connecting to the app interface…");
    await connectToApp();
  } catch (error) {
    showStatus(elements.connectionStatus, error.message, true);
  }
});

if (launcherEnvironment) {
  elements.connectToggle.disabled = true;
  showStatus(elements.connectionStatus, "Connecting to the bundled Holochain runtime…");
  void connectToApp()
    .catch((error) => showStatus(elements.connectionStatus, error.message, true))
    .finally(() => {
      elements.connectToggle.disabled = false;
    });
}

elements.dimToggle.addEventListener("click", () => {
  const dimmed = document.body.classList.toggle("dim-to-black");
  elements.dimToggle.setAttribute("aria-pressed", String(dimmed));
  elements.dimToggle.textContent = dimmed ? "Restore brightness" : "Dim to black";
  localStorage.setItem("resonance.dim-to-black", String(dimmed));
});

if (localStorage.getItem("resonance.dim-to-black") === "true") {
  document.body.classList.add("dim-to-black");
  elements.dimToggle.setAttribute("aria-pressed", "true");
  elements.dimToggle.textContent = "Restore brightness";
}

window.addEventListener("beforeunload", () => {
  if (mediaUrl) URL.revokeObjectURL(mediaUrl);
  activeTrackEffect?.restore();
  if (appClient) appClient.client.close();
  void audio.dispose();
});

setFrequency(selectedHz);
updateFrequencyDescription();
void refreshRecipes();
