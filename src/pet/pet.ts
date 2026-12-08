import { emit, listen } from "@tauri-apps/api/event";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { LogicalSize, PhysicalPosition, availableMonitors, getCurrentWindow } from "@tauri-apps/api/window";
import { enable as enableAutostart, isEnabled as isAutostartEnabled } from "@tauri-apps/plugin-autostart";
import petImage from "../assets/pet-idle.png";
import eyeAnimation from "../assets/animations/runtime/eye.webp";
import drinkAnimation from "../assets/animations/runtime/drink.webp";
import lunchAnimation from "../assets/animations/runtime/lunch.webp";
import checkinAnimation from "../assets/animations/runtime/daka.webp";
import customAnimation from "../assets/animations/runtime/custom.webp";
import sleepAnimation from "../assets/idle/sleep.webp";
import sleepOffAnimation from "../assets/idle/sleep-off.webp";
import sunglassesAnimation from "../assets/idle/sunglasses.webp";
import sunglassesOnAnimation from "../assets/idle/sunglasses-on.webp";
import sunglassesOffAnimation from "../assets/idle/sunglasses-off.webp";
import musicAnimation from "../assets/idle/music.webp";
import { collectDue, loadSettings, saveSettings, updateFocus } from "../reminders/schedule";
import type { ReminderEvent, ReminderKind } from "../reminders/schedule";
import { reminderDurationMs } from "../reminders/durations";
import { closestEdge, peekX, pushedEdge, revealX } from "./edge";
import type { EdgeSide, Rect } from "./edge";
import { MAX_VISIBLE_REMINDERS, positionBubbleNearPet, positionMenuNearPet, resizeBubbleForReminders } from "../shared/windows";

const ACTIVE_KEY = "shenshi-pet-active-reminder";
const AUTOSTART_ONCE_KEY = "shenshi-pet-autostart-initialized-v1";
const EDGE_IDLE_MS = 15 * 60_000;
const ACTION_IDLE_MS = 5 * 60_000;
const ACTION_REPEAT_MS = 2 * 60_000;
const animations: Record<ReminderKind, string> = {
  eye: eyeAnimation,
  drink: drinkAnimation,
  lunch: lunchAnimation,
  checkin: checkinAnimation,
  custom: customAnimation,
};
const idleActions = [
  { image: sleepAnimation, durationMs: 20_000, outro: sleepOffAnimation, outroMs: 3_237 },
  { image: sunglassesAnimation, durationMs: 16_000, intro: sunglassesOnAnimation, introMs: 1_722, outro: sunglassesOffAnimation, outroMs: 1_722 },
  { image: musicAnimation, durationMs: 7_000 },
];
// Keep decoded images alive after startup so the first reminder can reuse them.
const preloadImages: HTMLImageElement[] = [];
const idleTransitionFiles = new Map<string, Blob>();

async function loadIdleTransition(asset: string): Promise<Blob> {
  const cached = idleTransitionFiles.get(asset);
  if (cached) return cached;
  const response = await fetch(asset);
  if (!response.ok) throw new Error(`Could not load idle transition: ${response.status}`);
  const file = await response.blob();
  idleTransitionFiles.set(asset, file);
  return file;
}

export function startPet(root: HTMLElement): void {
  const pet = getCurrentWindow();
  let settings = loadSettings();
  const visible: ReminderEvent[] = [];
  const pending: ReminderEvent[] = [];
  const closeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let bubbleSync: Promise<void> = Promise.resolve();
  let displayedAsset = petImage;
  let idleAction: string | null = null;
  let idleGeneration = 0;
  let idleTransitionUrl: string | null = null;
  let lastIdleAction = -1;
  let lastMenuCloseAt = 0;
  let pointerStart: { x: number; y: number } | null = null;
  let dragged = false;
  let isPeeking = false;
  let autoMoving = false;
  let peekSide: EdgeSide = "left";
  let peekScreen: Rect | null = null;
  let motionToken = 0;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let actionTimer: ReturnType<typeof setTimeout> | null = null;
  let actionEndTimer: ReturnType<typeof setTimeout> | null = null;
  let edgeDropTimer: ReturnType<typeof setTimeout> | null = null;
  let manualDragging = false;

  root.innerHTML = `
    <main class="pet-stage">
      <button class="pet-character" aria-label="申时桌宠：点击打开菜单，拖动可移动" title="点击打开菜单 · 拖动可移动">
        <img src="${petImage}" alt="蓝色闹钟桌宠" draggable="false" />
      </button>
      <span class="focus-badge" hidden>专注中</span>
    </main>`;

  const character = root.querySelector<HTMLButtonElement>(".pet-character")!;
  let characterImage = character.querySelector<HTMLImageElement>("img")!;
  const focusBadge = root.querySelector<HTMLElement>(".focus-badge")!;

  function render(): void {
    focusBadge.hidden = !settings.focusMode;
    root.classList.toggle("is-focused", settings.focusMode);
    root.classList.toggle("is-reminding", visible.length > 0);
    root.classList.toggle("is-peeking", isPeeking);
    root.classList.toggle("is-idle-action", !!idleAction && !visible.length);
    root.dataset.peekSide = peekSide;
  }

  function clearIdleAction(): void {
    idleGeneration += 1;
    if (actionTimer) clearTimeout(actionTimer);
    if (actionEndTimer) clearTimeout(actionEndTimer);
    actionTimer = null;
    actionEndTimer = null;
    idleAction = null;
    updateCharacter();
  }

  async function playIdleTransition(asset: string, duration: number, finish: () => void): Promise<void> {
    const generation = idleGeneration;
    let url: string | null = null;
    try {
      const file = await loadIdleTransition(asset);
      if (generation !== idleGeneration) return;
      // A fresh URL gives each one-shot WebP a fresh playback timeline.
      url = URL.createObjectURL(file);
      const nextImage = new Image();
      nextImage.alt = "蓝色闹钟桌宠休闲动作";
      nextImage.draggable = false;
      nextImage.src = url;
      await nextImage.decode();
      if (generation !== idleGeneration) return;
      characterImage.replaceWith(nextImage);
      characterImage = nextImage;
      idleTransitionUrl = url;
      url = null;
      displayedAsset = idleAction = asset;
      render();
      actionEndTimer = setTimeout(finish, duration);
    } catch (error) {
      if (generation === idleGeneration) {
        console.warn("Could not play idle transition", error);
        finish();
      }
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }

  function showIdleAction(): void {
    if (visible.length || isPeeking || manualDragging) return;
    let index = Math.floor(Math.random() * idleActions.length);
    if (index === lastIdleAction) index = (index + 1) % idleActions.length;
    lastIdleAction = index;
    const action = idleActions[index];
    const finish = (): void => {
      idleAction = null;
      updateCharacter();
      actionTimer = setTimeout(showIdleAction, ACTION_REPEAT_MS);
    };
    const playOutro = (): void => {
      if ("outro" in action && action.outro) {
        void playIdleTransition(action.outro, action.outroMs, finish);
      } else finish();
    };
    const showStatic = (): void => {
      idleAction = action.image;
      updateCharacter();
      actionEndTimer = setTimeout(playOutro, action.durationMs);
    };
    if ("intro" in action && action.intro) {
      void playIdleTransition(action.intro, action.introMs, showStatic);
    } else showStatic();
  }

  function schedulePeek(): void {
    if (idleTimer) clearTimeout(idleTimer);
    clearIdleAction();
    if (visible.length) return;
    idleTimer = setTimeout(() => { void enterPeek().catch((error) => {
      console.warn("Could not enter edge standby", error);
      isPeeking = false;
      autoMoving = false;
      root.classList.remove("is-walking");
      render();
    }); }, EDGE_IDLE_MS);
    if (!isPeeking) actionTimer = setTimeout(showIdleAction, ACTION_IDLE_MS);
  }

  async function enterPeek(requestedSide?: EdgeSide): Promise<void> {
    if (isPeeking || visible.length || dragged || manualDragging) return;
    if (!await pet.isVisible()) return;
    const menu = await WebviewWindow.getByLabel("menu");
    if (menu && await menu.isVisible()) { schedulePeek(); return; }
    const [position, size, monitors] = await Promise.all([pet.outerPosition(), pet.outerSize(), availableMonitors()]);
    const screen = monitors.find(({ position: origin, size: bounds }) =>
      position.x + size.width / 2 >= origin.x && position.x + size.width / 2 < origin.x + bounds.width &&
      position.y + size.height / 2 >= origin.y && position.y + size.height / 2 < origin.y + bounds.height
    ) ?? monitors[0];
    if (!screen) return;
    const petRect = { x: position.x, y: position.y, width: size.width, height: size.height };
    const screenRect = { x: screen.position.x, y: screen.position.y, width: screen.size.width, height: screen.size.height };
    peekScreen = screenRect;
    peekSide = requestedSide ?? closestEdge(petRect, screenRect);
    const targetX = peekX(petRect, screenRect, peekSide);
    const token = ++motionToken;
    clearIdleAction();
    isPeeking = true;
    autoMoving = true;
    if (!requestedSide) root.classList.add("is-walking");
    render();
    if (requestedSide) {
      await pet.setPosition(new PhysicalPosition(targetX, position.y));
    } else {
      for (let step = 1; step <= 12 && token === motionToken; step += 1) {
        const x = Math.round(position.x + (targetX - position.x) * step / 12);
        await pet.setPosition(new PhysicalPosition(x, position.y));
        await new Promise((resolve) => setTimeout(resolve, 45));
      }
    }
    root.classList.remove("is-walking");
    if (token === motionToken) setTimeout(() => { if (token === motionToken) autoMoving = false; }, 200);
  }

  async function maybePeekAfterDrag(): Promise<void> {
    manualDragging = false;
    if (isPeeking || visible.length) return;
    const [position, size, monitors] = await Promise.all([pet.outerPosition(), pet.outerSize(), availableMonitors()]);
    const screen = monitors.find(({ position: origin, size: bounds }) =>
      position.x + size.width / 2 >= origin.x && position.x + size.width / 2 < origin.x + bounds.width &&
      position.y + size.height / 2 >= origin.y && position.y + size.height / 2 < origin.y + bounds.height
    ) ?? monitors[0];
    if (!screen) return;
    const side = pushedEdge(
      { x: position.x, y: position.y, width: size.width, height: size.height },
      { x: screen.position.x, y: screen.position.y, width: screen.size.width, height: screen.size.height },
    );
    if (side) await enterPeek(side);
  }

  async function revealFromEdge(): Promise<void> {
    if (!isPeeking) return;
    const token = ++motionToken;
    isPeeking = false;
    autoMoving = true;
    root.classList.remove("is-walking");
    render();
    const [position, size] = await Promise.all([pet.outerPosition(), pet.outerSize()]);
    if (!peekScreen) { autoMoving = false; return; }
    const x = revealX(
      { x: position.x, y: position.y, width: size.width, height: size.height },
      peekScreen,
      peekSide,
    );
    await pet.setPosition(new PhysicalPosition(x, position.y));
    settings = loadSettings();
    settings.petPosition = { x, y: position.y };
    saveSettings(settings);
    if (visible.length) await positionBubbleNearPet();
    setTimeout(() => { if (token === motionToken) autoMoving = false; }, 200);
    schedulePeek();
  }

  function updateCharacter(): void {
    const kind = visible[visible.length - 1]?.kind ?? null;
    const asset = kind ? animations[kind] : idleAction ?? petImage;
    if (asset !== displayedAsset) {
      displayedAsset = asset;
      characterImage.src = asset;
      characterImage.alt = kind ? `${kind} 提醒动作` : idleAction ? "蓝色闹钟桌宠休闲动作" : "蓝色闹钟桌宠";
      if (idleTransitionUrl) {
        URL.revokeObjectURL(idleTransitionUrl);
        idleTransitionUrl = null;
      }
    }
    render();
  }

  function syncBubble(): void {
    const snapshot = [...visible];
    if (snapshot.length) localStorage.setItem(ACTIVE_KEY, JSON.stringify(snapshot));
    else localStorage.removeItem(ACTIVE_KEY);
    bubbleSync = bubbleSync.then(async () => {
      const bubble = await WebviewWindow.getByLabel("bubble");
      if (!bubble) return;
      if (!snapshot.length) {
        await bubble.hide();
        return;
      }
      await resizeBubbleForReminders(snapshot.length);
      await positionBubbleNearPet();
      await bubble.show();
      await emit("reminders-show", snapshot);
    }).catch((error) => { console.error("Could not display reminder bubble", error); });
  }

  function fillVisible(): void {
    while (visible.length < MAX_VISIBLE_REMINDERS && pending.length) {
      const next = pending.shift()!;
      const reminder = { ...next, expiresAt: Date.now() + reminderDurationMs[next.kind] };
      visible.push(reminder);
      closeTimers.set(reminder.id, setTimeout(() => removeReminder(reminder.id), reminderDurationMs[reminder.kind]));
    }
    updateCharacter();
    syncBubble();
    schedulePeek();
  }

  function removeReminder(id: string): void {
    const index = visible.findIndex((reminder) => reminder.id === id);
    if (index < 0) return;
    clearTimeout(closeTimers.get(id));
    closeTimers.delete(id);
    visible.splice(index, 1);
    fillVisible();
  }

  function addReminders(reminders: ReminderEvent[]): void {
    if (!reminders.length) return;
    clearIdleAction();
    pending.push(...reminders);
    if (isPeeking) void revealFromEdge().catch((error) => {
      console.warn("Could not reveal pet for reminder", error);
      autoMoving = false;
    }).then(fillVisible);
    else fillVisible();
  }

  function tick(): void {
    settings = loadSettings();
    const before = settings;
    const result = collectDue(settings);
    settings = result.settings;
    if (
      result.due.length ||
      before.nextEyeAt !== settings.nextEyeAt ||
      before.nextDrinkAt !== settings.nextDrinkAt
    ) saveSettings(settings);
    addReminders(result.due);
  }

  function toggleFocus(): void {
    settings = loadSettings();
    settings = updateFocus(settings, !settings.focusMode);
    saveSettings(settings);
    render();
    void emit("settings-changed");
  }

  async function toggleMenu(forceOpen = false): Promise<void> {
    const menu = await WebviewWindow.getByLabel("menu");
    if (!menu) return;
    if (!forceOpen && await menu.isVisible()) {
      await menu.hide();
      return;
    }
    await menu.setSize(new LogicalSize(188, 330));
    await positionMenuNearPet(188);
    await emit("menu-refresh");
    await menu.show();
    await menu.setFocus();
  }

  async function initializeAutostartOnce(): Promise<void> {
    if (!import.meta.env.PROD || localStorage.getItem(AUTOSTART_ONCE_KEY)) return;
    try {
      if (!(await isAutostartEnabled())) await enableAutostart();
      localStorage.setItem(AUTOSTART_ONCE_KEY, "done");
    } catch (error) {
      console.warn("Could not enable login startup", error);
    }
  }

  function testReminder(kind: ReminderKind): void {
    const titles: Record<ReminderKind, string> = {
      eye: "护眼休息",
      drink: "H₂O Time",
      lunch: "午饭时间到啦",
      checkin: "叮～打卡",
      custom: "自定义提醒",
    };
    addReminders([{
      id: `preview:${crypto.randomUUID()}`,
      kind,
      title: titles[kind],
      body: {
        eye: "给瞳孔放个短假，让世界重回清晰。",
        drink: "吨吨吨！干杯！",
        lunch: "需求可以再改，干饭不能迟到。",
        checkin: "打卡，是对贫穷最起码的尊重。",
        custom: "这是一条提醒预览。",
      }[kind],
      at: Date.now(),
    }]);
  }

  character.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    pointerStart = { x: event.screenX, y: event.screenY };
    dragged = false;
  });
  character.addEventListener("pointermove", (event) => {
    if (!pointerStart || dragged || !(event.buttons & 1)) return;
    const delta = Math.hypot(event.screenX - pointerStart.x, event.screenY - pointerStart.y);
    if (delta > 5) {
      dragged = true;
      manualDragging = true;
      clearIdleAction();
      motionToken += 1;
      isPeeking = false;
      autoMoving = false;
      root.classList.remove("is-walking");
      render();
      if (edgeDropTimer) clearTimeout(edgeDropTimer);
      edgeDropTimer = setTimeout(() => { void maybePeekAfterDrag(); }, 700);
      void pet.startDragging();
    }
  });
  character.addEventListener("pointerup", () => {
    const wasDragged = dragged;
    if (!dragged && Date.now() - lastMenuCloseAt > 250) void revealFromEdge().catch((error) => {
      console.warn("Could not reveal pet for menu", error);
      autoMoving = false;
    }).then(() => toggleMenu());
    pointerStart = null;
    dragged = false;
    schedulePeek();
    if (wasDragged) {
      if (edgeDropTimer) clearTimeout(edgeDropTimer);
      edgeDropTimer = setTimeout(() => { void maybePeekAfterDrag(); }, 450);
    }
  });
  character.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    void toggleMenu(true);
  });

  void listen<string>("reminder-closed", ({ payload }) => removeReminder(payload));
  void listen("settings-changed", () => {
    settings = loadSettings();
    render();
  });
  void listen("tray-toggle-focus", toggleFocus);
  void listen("menu-hide-pet", () => { void pet.hide(); });
  void listen("menu-closed", () => { lastMenuCloseAt = Date.now(); });
  void listen<ReminderKind>("preview-reminder", ({ payload }) => testReminder(payload));
  void pet.onMoved(({ payload }) => {
    if (autoMoving || isPeeking) return;
    settings = loadSettings();
    settings.petPosition = { x: payload.x, y: payload.y };
    saveSettings(settings);
    if (visible.length) void positionBubbleNearPet();
    void positionMenuNearPet(188);
    schedulePeek();
    if (manualDragging) {
      if (edgeDropTimer) clearTimeout(edgeDropTimer);
      edgeDropTimer = setTimeout(() => { void maybePeekAfterDrag(); }, 450);
    }
  });
  void (async () => {
    const saved = settings.petPosition;
    if (!saved) return;
    const monitors = await availableMonitors();
    const visible = monitors.some(({ position, size }) =>
      saved.x >= position.x && saved.x < position.x + size.width &&
      saved.y >= position.y && saved.y < position.y + size.height
    );
    if (visible) await pet.setPosition(new PhysicalPosition(saved.x, saved.y));
  })();

  render();
  schedulePeek();
  setTimeout(() => {
    void (async () => {
      for (const asset of [
        ...Object.values(animations), ...idleActions.map(({ image }) => image),
      ]) {
        const image = new Image();
        image.src = asset;
        preloadImages.push(image);
        try { await image.decode(); } catch { /* A failed preload can be retried by the visible image. */ }
      }
      await Promise.allSettled([sunglassesOnAnimation, sunglassesOffAnimation, sleepOffAnimation].map(loadIdleTransition));
    })();
  }, 1_000);
  void initializeAutostartOnce();
  tick();
  setInterval(tick, 5_000);
  window.addEventListener("focus", tick);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) tick(); });
}
