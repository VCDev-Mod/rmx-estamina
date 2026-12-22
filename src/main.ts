// Namespace import: dpadIconAnchor may not exist in the installed Longshot version.
// Without it, the mod does not fail to load: it uses the fixed position from before.
import * as ui from "longshot/ui";
import type { Draw } from "longshot/ui";
const { h, mount, Box, Canvas, createCanvas, useFrame, useGame } = ui;
type Pt = { x: number; y: number };
const dpadIconAnchor: ((element: string) => Pt | null) | undefined =
  typeof (ui as { dpadIconAnchor?: unknown }).dpadIconAnchor === "function"
    ? ((ui as unknown) as { dpadIconAnchor: (element: string) => Pt | null }).dpadIconAnchor
    : undefined;
const HAS_DPAD = dpadIconAnchor !== undefined;
type Screen = { width: number; height: number; scale: number };
const screenFn: (() => Screen | null) | undefined =
  typeof (ui as { screen?: unknown }).screen === "function"
    ? ((ui as unknown) as { screen: () => Screen | null }).screen
    : undefined;

import { state as gameState } from "longshot/game";
import { state as playerState } from "longshot/player";
import { list, info, animation, animSlots, removed as actorRemoved, died as actorDied, setAnimationRules, play as playAnim } from "longshot/actors";
import { profile } from "longshot/storage";
import { load, play } from "longshot/audio";
import { pad, press } from "longshot/input";
import items from "longshot/items";
import { every } from "longshot/time";
import { rewards, remove } from "longshot/rules";
import settings, { changed } from "longshot/settings";
import { newState, onEnter, dodgeAgain, setSkulltulas, setBoost, tick, cfg, pulse, startPoe, POE_SECONDS, SEGMENTS_MAX, type StaminaState, spendSegments, startExternalHold, stopExternalHold, HOLD_DELAY, setPerHitWeapon } from "./stamina";
import { RangedTracker, BOW_SETS, type RangedEvent } from "./ranged";

// 16-segment bar with the width of the large magic meter (384 units: 24 per segment).
const SEG_W = 24;
const BAR_W = SEG_W * SEGMENTS_MAX;
const BAR_H = 17;   // roughly the same thickness as the magic bar

// Base position of the bar on the HUD.
const OFFSET_X = -10;
const OFFSET_Y = 41;   // 8 px lower: doubles the distance between the bars

// Position above the D-pad, in HUD virtual pixels.
const ICON_HALF = 14;
const BAR_GAP = 4;
let lastPos: Pt | null = null;

function anchorEq(a: Pt | null, b: Pt | null): boolean {
  return a?.x === b?.x && a?.y === b?.y;
}

// Centred on the D-pad column, just above the top icon (mask), and pushed inside the
// screen when it would leave it (as the HUD does). vw: screen width in virtual pixels, if known.
function placeBar(up: Pt, vw: number | null): Pt {
  let x = up.x - BAR_W / 2;
  if (vw !== null) x = Math.max(0, Math.min(vw - BAR_W, x));
  return { x, y: up.y - ICON_HALF - BAR_GAP - BAR_H };
}

// Bar colours: normal yellow; red pulsing between the dark and light shade when empty.
const COLOR_RED_LIGHT = "#d01f1f";
const COLOR_RED_DARK = "#6a0d0d";

// Analog stick range during exhaustion recovery: 30% with the bar empty, rising as
// stamina fills and reaching 100% when the bar is full (the lock ends). Only applies while locked.
const WALK_MIN = 0.30;
const WALK_MAX = 1.0;

// Linear mix of two "#rrggbb" colours (t from 0 to 1).
function mixHex(a: string, b: string, t: number): string {
  const ch = (c: string, i: number) => parseInt(c.slice(1 + i * 2, 3 + i * 2), 16);
  const out = [0, 1, 2].map((i) => Math.round(ch(a, i) + (ch(b, i) - ch(a, i)) * t));
  return "#" + out.map((v) => v.toString(16).padStart(2, "0")).join("");
}

// Fatigue: after this long standing still with the bar rising, the critical HP animation plays.
const FATIGUE_STILL = 2.0;
const FATIGUE_ANIM = "VoiceWaitCritical";
const FATIGUE_REPLAY = 0.5; // seconds between reapplications, while the voice slot is empty

// Action buttons blocked while the bar is empty: A, B, X, Y, R and ZR.
// (Assumed default mapping; the analog stick stays free.)
const BLOCKED_BUTTONS = ["a", "b", "x", "y", "r", "zr"] as const;
// Action buttons blocked during exhaustion; the analog stick stays limited by stamina.
const prevPressed: Record<string, boolean> = {};
let denyClock = -Infinity;          // clock time of the last blocked attempt
const DENY_TIME = 0.6;              // seconds of fast blinking after a blocked attempt
const FAST_HALF = 0.1;              // half cycle of the fast blink (5 Hz)
const SLOW_HALF = 0.6;              // half cycle of the slow blink (1.2 s cycle)
const WARN_SEGMENTS = 3;            // warning when reaching 3 segments (1 basic action left)
// Poe in a bottle: body animation shown when consuming it (DemoOutBottleBigPoe).
const POE_ANIM = "DemoOutBottleBigPoe";
let poeWaiting = false;             // consumption seen; the timer only starts once Link has control
let poeCtrl = 0;                    // consecutive seconds with control (play, Wait or Walk mode)
// The Agony Stone actor varies with Link's age.
const AGONY_ACTOR_FILES = ["Armor_Child_AgonyStone", "Armor_Adult_AgonyStone"] as const;
function equippedAgonyActorFile(): string | null {
  // The first lookup covers child Link; the second covers adult Link.
  for (const file of AGONY_ACTOR_FILES) {
    if (list({ file }).length > 0) return file;
  }
  return null;
}
const AGONY_POLL_SECONDS = 1.0;
let agonyPollRemaining = 0;
let agonyBoostEnabled = true;
const POE_CONTROL_HOLD = 0.5;      // control must last this long before the timer starts
let poeWas = 0;                     // timer in the previous frame (for the end sound)
let boostBlinkPhase = 0;             // accumulated phase: allows speeding up without jumps as Poe nears its end
let previousBlinkMode = "none";
let warningStartedAt: number | null = null;
let warned3 = false;

const st: StaminaState = newState();

const canvas = createCanvas();
let lastKey = "";
let lastBehaviour: string | null = null;
let prevBodyName = "";
let prevVoiceName = "";
// Bow and slingshot: aiming tied to Link's body state (see src/ranged.ts). One tracker only.
const rangedBow = new RangedTracker(BOW_SETS);

// Applies the costs decided by the aim tracker.
function applyRangedEvent(st: StaminaState, ev: RangedEvent): void {
  switch (ev.type) {
    case "hold-start":
      spendSegments(st, 1);
      // Same sequence as the sword: 1 at 0.6 s, then 0.5 s of waiting before the drain.
      startExternalHold(st, 0, HOLD_DELAY);
      return;
    case "shot":
      if (ev.charged) spendSegments(st, 1);
      return;
    case "drain-stop":
      stopExternalHold(st);
      return;
  }
}
// Inventory item held in hand (bomb or Bombchu). Starts when the counter drops;
// ends when it is put away (WeaponEquipOff + counter), thrown/placed, damage taken, or the bomb explodes.
// Does not depend on LiftUp: holding it directly also drains 1/s after the 0.5 s delay.
type HeldInventoryItem = "bomb" | "bombchu";
let heldItemActive = false;
let heldItemKind: HeldInventoryItem | null = null;
let lastWeaponEquipOffAt = -Infinity;
const WEAPON_EQUIP_OFF_MEMORY = 0.9;
function recentWeaponEquipOff(now: number): boolean {
  return now - lastWeaponEquipOffAt <= WEAPON_EQUIP_OFF_MEMORY;
}
function beginItemHold(st: StaminaState, item: HeldInventoryItem): void {
  if (!inPlay || st.boost || st.poe > 0 || liftDrainActive || heldItemActive) return;
  heldItemActive = true;
  heldItemKind = item;
  heldLifeLast = null;
  if (item === "bomb") {
    heldBombActorKey = null;
  }
  startExternalHold(st, 0, HOLD_DELAY);
}
function endItemHold(st: StaminaState, item: HeldInventoryItem): void {
  if (!heldItemActive || heldItemKind !== item) return;
  stopExternalHold(st);
  heldItemActive = false;
  heldItemKind = null;
  heldLifeLast = null;
  heldBombActorKey = null;
}
let liftDrainActive = false;
let heldLifeLast: number | null = null;
let heldBombActorKey: string | null = null;
let bombActorPollRemaining = 0;
let carryingObject = false;

// The explosion may remove the bomb actor without Link taking damage. Identity is
// tracked by the key of the actor nearest to Link during the session, avoiding ending
// because of a distant bomb that exploded in another part of the room.
function onHeldBombActorEnded(event: unknown): void {
  const e = event as { key?: unknown; file?: unknown };
  const key = typeof e.key === "string" ? e.key : null;
  if (e.file !== "En_Bom") return;
  const matches = heldItemActive && heldItemKind === "bomb" && key !== null && key === heldBombActorKey;
  if (matches) endItemHold(st, "bomb");
}
try {
  actorRemoved.on((event) => onHeldBombActorEnded(event), { file: "En_Bom" });
  actorDied.on((event) => onHeldBombActorEnded(event), { file: "En_Bom" });
} catch (_e) {
  // The listeners are optional in this API version.
}

// Current count of explosive items, to detect removal and return.
let bombInventoryCount: number | null = null;
// Deku Stick and hammer are charged per hit, separate from the sword's BasicAttack.
// Hammer: hits identified by the voice animations.
let inventoryPollRemaining = 0;
// Configurable costs for the sub-items (segments).
let boomerangCost = 2;
let hookshotCost = 2;
// Costs for climbing, the Hylian Shield, sprint and spin attacks (configurable in F1).
let climbCostPerSecond = 1;
let sprintCostEnabled = false;
let sprintCostPerSecond = 1;
let hylianGuardCost = 1;
let attackNoChargeCost = 3;
// Horizontal speed (m/s) above which Link walking counts as sprint.
const SPRINT_SPEED = 4.9;
// A Charge behaviour seen up to this time before the hit counts as a charge.
const CHARGE_RECENT = 1.0;
let lastChargeBehaviourAt = -Infinity;
// Sprint, climbing and automatic wall release.
const SPRINT_ROLL_WINDOW = 2.5;   // seconds after rolling in which fast walking becomes sprint
const SPRINT_STOP = 1.5;          // below this Link has stopped: sprint ends immediately
const SPRINT_GRACE = 1.0;         // s without sprint speed before the session ends (obstacles)
let sprintFastAt = -Infinity;
// Sprint only costs stamina with an enemy (Enemy_*) within sprintEnemyRange metres of Link.
const SPRINT_ENEMY_POLL = 0.15;   // s between actor lookups
let sprintEnemyRange = 8;
let enemyNear = false;
let enemyPollRemaining = 0;
let sprintCharging = false;       // sprint active AND enemy nearby: charges and blinks
const SPRINT_KEEP = 4.7;          // speed that keeps the session alive: normal walking on the stick reaches ~4.5 m/s
const CLIMB_MOVE_MIN = 0.05;      // m/s: standing still on the wall costs nothing
let rollStartedAt = -Infinity;
let sprintActive = false;
let wallLockedNow = false;        // on the wall with the bar empty: releases with B and locks the analog stick
let wallReleaseSent = false;
const WALL_RELEASE_DELAY = 2.0;   // s on the wall with the bar empty before releasing automatically
let wallLockedTime = 0;
let lastClimbJumpAt = -Infinity;
let liftStartCost = 1;
let liftThrowCost = 1;
let hammerVerticalCost = 4;
let hammerHorizontalCost = 3;
// Current Bombchu count.
let bombchuInventoryCount: number | null = null;
// Dodge animations recognised by the stamina system.
const DODGE_ANIMS = new Set(["SideStep", "BackFlip"]);
let inPlay = false;
let wasLocked = false;
let standIdle = 0;
let fatigueWait = 0;

// Sounds: critical alert, entering/leaving exhaustion, and Poe start.
function loadOrNull(path: string): ReturnType<typeof load> | null {
  try { return load(path); } catch (_e) { return null; }
}
const heartSound = loadOrNull("sounds/critical_alarm.wav");                 // critical (entry) and Poe end
const exhaustSound = loadOrNull("sounds/exhaust.wav");                  // entering exhaustion
const recoverSound = loadOrNull("sounds/full_stamina.wav");       // leaving exhaustion (stamina full)
const poeStartSound = loadOrNull("sounds/poe_boost.wav");                     // Poe start

// Reads the F1 settings (the mod's tab in the Mods tab). A missing value keeps the default in stamina.ts.
function num(id: string, fallback: number): number {
  const v = Number(settings.get(id as never));
  return Number.isFinite(v) ? v : fallback;
}
function flag(id: string): boolean {
  return settings.get(id as never) === true;
}

// Appearance read from the options: style, colours, hide when idle and fine position adjustment.
const BAR_H_SIMPLE = 9;   // single bar of the Simplified style (thinner than the 17 px segments)
const PRESET_COLORS = ["#ffd45e", "#91d7ff", "#f07d82"];   // Yellow (default), Blue, Red; index 3 is Custom
const DEFAULT_NORMAL = "#ffd45e";   // yellow: default and fallback for an invalid HEX stamina colour
const DEFAULT_BOOST = "#8838ff";
function validHex(v: unknown, fallback: string): string {
  // only #RRGGBB: exactly 7 characters; anything else falls back to the default
  return typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : fallback;
}
const view = {
  simple: false,
  hideIdle: false,
  hideAlways: false,
  showSeconds: 3,
  adjX: 0,
  adjY: 0,
  normal: DEFAULT_NORMAL,
  normalDark: mixHex(DEFAULT_NORMAL, "#000000", 0.55),
  boostLight: DEFAULT_BOOST,
  boostDark: mixHex(DEFAULT_BOOST, "#000000", 0.6),
  version: 0,   // changes on every read: the drawing rebuilds the image when the colours change
};

// Link's speed (m/s): horizontal and total. null if the API does not provide velocity.
function linkSpeed(): { horiz: number; total: number } | null {
  const v = playerState()?.velocity;
  if (!v) return null;
  return { horiz: Math.hypot(v.x, v.z), total: Math.hypot(v.x, v.y, v.z) };
}

function loadConfig(): void {
  agonyBoostEnabled = flag("agony_boost_enabled");
  cfg.regenDelay = num("regen_delay", cfg.regenDelay);
  cfg.regenSeconds = num("regen_seconds", cfg.regenSeconds);
  cfg.cooldown = num("cooldown", cfg.cooldown);
  cfg.cost.dodge = num("cost_dodge", cfg.cost.dodge);
  cfg.cost.attack = num("cost_attack", cfg.cost.attack);
  cfg.cost.jump = num("cost_jump", cfg.cost.jump);
  cfg.cost.block = num("cost_block", cfg.cost.block);
  cfg.cost.jumpAttack = num("cost_jump_attack", cfg.cost.jumpAttack);
  cfg.cost.charge = num("cost_charge", cfg.cost.charge);
  cfg.cost.chargeHold = num("cost_charge_hold", cfg.cost.chargeHold);
  boomerangCost = num("cost_boomerang", 2);
  hookshotCost = num("cost_hookshot", 2);
  liftStartCost = num("cost_lift_start", 1);
  liftThrowCost = num("cost_lift_throw", 1);
  hammerVerticalCost = num("cost_hammer_vertical", 4);
  hammerHorizontalCost = num("cost_hammer_horizontal", 3);
  climbCostPerSecond = num("cost_climb", 1);
  sprintCostEnabled = flag("sprint_cost_enabled");
  sprintCostPerSecond = num("cost_sprint", 1);
  sprintEnemyRange = num("sprint_enemy_range", 8);
  hylianGuardCost = num("cost_hylian_guard", 1);
  attackNoChargeCost = num("cost_attack_no_charge", 3);
  // appearance
  view.simple = num("display_mode", 0) === 1;
  view.hideIdle = flag("hide_idle");
  view.hideAlways = flag("hide_always");
  view.showSeconds = num("show_seconds", 3);
  view.adjX = num("pos_adjust_x", 0);
  view.adjY = num("pos_adjust_y", 0);
  const preset = Math.max(0, Math.min(3, Math.round(num("color_preset", 0))));
  view.normal = preset === 3 ? validHex(settings.get("color_hex" as never), DEFAULT_NORMAL) : PRESET_COLORS[preset];
  view.normalDark = mixHex(view.normal, "#000000", 0.55);
  view.boostLight = flag("boost_color_custom") ? validHex(settings.get("boost_hex" as never), DEFAULT_BOOST) : DEFAULT_BOOST;
  view.boostDark = mixHex(view.boostLight, "#000000", 0.6);
  view.version += 1;
}

loadConfig();
changed.on(() => loadConfig());

// Conditional swap of the Gold Skulltula rewards:
// without the Agony Stone, the reward that gives the gem is replaced by a purple rupee,
// and the gold rupee reward (100 skulltulas) now gives the Agony Stone.
// Once the gem enters the inventory, the rules are removed and the game returns to normal.
type RewardSwapRule = ReturnType<typeof rewards.add>;
let rewardSwapTwenty: RewardSwapRule | null = null;
let rewardSwapHundred: RewardSwapRule | null = null;
let rewardSwapState: "unknown" | "without_agony" | "with_agony" = "unknown";

function enableRewardSwap(): void {
  // Stores each rule separately so a partial failure can be fixed
  // on the next check without duplicating the rule that was already created.
  if (!rewardSwapTwenty) {
    rewardSwapTwenty = rewards.add({
      where: { gives: "Item_AgonyStone" },
      give: { item: "Obj_Rupee_Purple" },
    });
  }
  if (!rewardSwapHundred) {
    rewardSwapHundred = rewards.add({
      where: { gives: "Obj_Rupee_Gold" },
      give: { item: "Item_AgonyStone" },
    });
  }
}

function disableRewardSwap(): void {
  if (rewardSwapTwenty) {
    remove(rewardSwapTwenty);
    rewardSwapTwenty = null;
  }
  if (rewardSwapHundred) {
    remove(rewardSwapHundred);
    rewardSwapHundred = null;
  }
}

every(0.5, () => {
  try {
    const held = items.held("Item_AgonyStone") ?? 0;
    const hasAgonyStone = held > 0;
    const nextState = hasAgonyStone ? "with_agony" : "without_agony";
    const swapActive = rewardSwapTwenty !== null && rewardSwapHundred !== null;
    const swapInactive = rewardSwapTwenty === null && rewardSwapHundred === null;

    if (!hasAgonyStone && (rewardSwapState !== nextState || !swapActive)) {
      enableRewardSwap();
      rewardSwapState = nextState;
    } else if (hasAgonyStone && (rewardSwapState !== nextState || !swapInactive)) {
      disableRewardSwap();
      rewardSwapState = nextState;
    }
  } catch (_e) {
    // Retries on the next check.
  }
});

// Balance presets: 0 Violent, 1 Defensive, 2 Balanced (default), 3 Custom.
// Custom stores the player's values in the profile storage and reloads them when chosen.
const BALANCE_PRESETS: Record<number, Record<string, number>> = {
  0: { regen_seconds: 8, regen_delay: 1.8, cooldown: 1.2, cost_dodge: 2, cost_attack: 1, cost_jump: 2, cost_block: 3, cost_jump_attack: 4, cost_charge: 3, cost_charge_hold: 1, cost_boomerang: 1, cost_hookshot: 1, cost_lift_start: 1, cost_lift_throw: 1, cost_hammer_vertical: 3, cost_hammer_horizontal: 2, cost_climb: 1, cost_hylian_guard: 1, cost_attack_no_charge: 3, cost_sprint: 1 },
  1: { regen_seconds: 5, regen_delay: 0.8, cooldown: 1.2, cost_dodge: 1, cost_attack: 3, cost_jump: 2, cost_block: 1, cost_jump_attack: 5, cost_charge: 4, cost_charge_hold: 2, cost_boomerang: 2, cost_hookshot: 2, cost_lift_start: 1, cost_lift_throw: 1, cost_hammer_vertical: 4, cost_hammer_horizontal: 3, cost_climb: 1, cost_hylian_guard: 1, cost_attack_no_charge: 3, cost_sprint: 1 },
  2: { regen_seconds: 6, regen_delay: 1.5, cooldown: 1.2, cost_dodge: 2, cost_attack: 2, cost_jump: 2, cost_block: 2, cost_jump_attack: 3, cost_charge: 4, cost_charge_hold: 1, cost_boomerang: 2, cost_hookshot: 2, cost_lift_start: 1, cost_lift_throw: 1, cost_hammer_vertical: 4, cost_hammer_horizontal: 3, cost_climb: 1, cost_hylian_guard: 1, cost_attack_no_charge: 3, cost_sprint: 1 },
};
const BALANCE_IDS = Object.keys(BALANCE_PRESETS[2]);
const CUSTOM_KEY = "custom_balance";
let applyingPreset = false;

function balancedValues(): Record<string, number> {
  return { ...BALANCE_PRESETS[2] };
}
function loadCustom(): Record<string, number> {
  const out = balancedValues();
  try {
    const raw = profile.get(CUSTOM_KEY);
    if (typeof raw === "string") {
      const saved = JSON.parse(raw) as Record<string, unknown>;
      for (const k of BALANCE_IDS) if (typeof saved[k] === "number") out[k] = saved[k] as number;
    }
  } catch (_e) {
    // stored value unreadable: falls back to Balanced
  }
  return out;
}
function saveCustom(vals: Record<string, number>): void {
  try {
    profile.set(CUSTOM_KEY, JSON.stringify(vals));
  } catch (_e) {
    // Storage can fail without stopping the mod.
  }
}
function liveBalance(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of BALANCE_IDS) out[k] = num(k, BALANCE_PRESETS[2][k]);
  return out;
}
function setLive(vals: Record<string, number>): void {
  applyingPreset = true;
  try {
    for (const [id, v] of Object.entries(vals)) settings.set(id as never, v as never);
  } finally {
    applyingPreset = false;
  }
}
function isBalanced(vals: Record<string, number>): boolean {
  return BALANCE_IDS.every((k) => vals[k] === BALANCE_PRESETS[2][k]);
}

changed.on((e) => {
  if (e.by !== "player" || applyingPreset) return;   // only what the player changes
  if (e.id === "balance_preset") {
    const p = Math.round(num("balance_preset", 2));
    if (p === 3) {
      setLive(loadCustom());
    } else if (BALANCE_PRESETS[p]) {
      setLive(BALANCE_PRESETS[p]);
    }
    return;
  }
  if (!BALANCE_IDS.includes(e.id)) return;
  const preset = Math.round(num("balance_preset", 2));
  const live = liveBalance();   // already includes the value the player just changed
  if (preset === 3) {
    saveCustom(live);
    return;
  }
  // A value was changed with a preset selected: Custom starts from the preset's values if it is still Balanced,
  // otherwise from the values the player already had; only the changed field gets the new value.
  const saved = loadCustom();
  const base = isBalanced(saved) ? BALANCE_PRESETS[preset] : saved;
  const newCustom = { ...base, [e.id]: live[e.id] };
  saveCustom(newCustom);
  setLive(newCustom);
  applyingPreset = true;
  try {
    settings.set("balance_preset" as never, 3 as never);
  } finally {
    applyingPreset = false;
  }
});

// Blocking: while the bar is empty, the action buttons do not reach the game.
const poeOn = (): boolean => st.poe > 0;

pad.intercept((draft) => {
  if (!inPlay) {
    return;
  }
  const lockedNow = st.locked && !poeOn();
  for (const b of BLOCKED_BUTTONS) {
    const pressed = draft.buttons[b] === true;
    const edge = pressed && !prevPressed[b];
    prevPressed[b] = pressed;
    if (!pressed) continue;
    // With the bar empty, A is released only if Link is carrying something: he must be able to throw.
    const allowForcedLiftThrow = carryingObject && b === "a";
    // On the wall without stamina, only B passes (release the wall).
    const allowWallRelease = wallLockedNow && b === "b";
    const denied = lockedNow && !allowForcedLiftThrow && !allowWallRelease;
    if (edge) {
      if (denied) denyClock = st.clock;
    }
    if (denied) draft.buttons[b] = false;
  }
  // Bow/slingshot aiming depends on the real button, not only on the transient animation.
  if (!lockedNow) return;
  const ratio = Math.max(0, Math.min(1, st.current / st.capacity));
  const cap = WALK_MIN + (WALK_MAX - WALK_MIN) * ratio;
  const mag = Math.hypot(draft.left.x, draft.left.y);
  if (mag > cap) {
    const k = cap / mag;
    draft.left.x *= k;
    draft.left.y *= k;
  }
});

// Cosine oscillation between 0 and 1: smooth transitions, no abrupt switching.
// The phase covers two half-cycles to go from the dark colour to the light one and back.
function smoothWave(phase: number): number {
  const p = ((phase % 2) + 2) % 2;
  return (1 - Math.cos(Math.PI * p)) / 2;
}
function smoothStep(value: number): number {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

// All bar pulses use colour mixing. Poe speeds up near the end of its timer;
// Reward Boost keeps the slow cycle. Warnings and exhaustion also crossfade.
function currentBarFill(): string {
  if (st.boost || st.poe > 0) {
    // Starts at the main colour (as before), eases to the shadow and returns without jumps.
    return mixHex(view.boostDark, view.boostLight, 1 - smoothWave(boostBlinkPhase));
  }

  const holdTint = st.holding ? mixHex(view.normalDark, view.normal, pulse(st)) : view.normal;
  const normalFill = mixHex(holdTint, mixHex(COLOR_RED_DARK, COLOR_RED_LIGHT, pulse(st)), st.redness);

  const deniedFor = st.clock - denyClock;
  if (deniedFor >= 0 && deniedFor < DENY_TIME) {
    // Starts and ends with a fade to avoid a jump when the warning appears/disappears.
    const fadeIn = smoothStep(deniedFor / 0.07);
    const fadeOut = smoothStep((DENY_TIME - deniedFor) / 0.14);
    const amount = smoothWave(deniedFor / FAST_HALF) * fadeIn * fadeOut;
    return mixHex(normalFill, COLOR_RED_LIGHT, amount);
  }

  // Sprint charging (enemy nearby): blinks between the dark colour and the bar colour, at the slow rhythm.
  if (sprintCharging && st.redness < 0.01) {
    return mixHex(view.normalDark, view.normal, smoothWave(st.clock / SLOW_HALF));
  }

  if (warningStartedAt !== null) {
    const amount = smoothWave((st.clock - warningStartedAt) / SLOW_HALF);
    return mixHex(normalFill, COLOR_RED_LIGHT, amount);
  }

  return normalFill;
}

function drawBar(d: Draw, fill: string): void {
  const capW = st.capacity * SEG_W;
  const H = view.simple ? BAR_H_SIMPLE : BAR_H;
  const oy = (BAR_H - H) / 2;   // the canvas always has full height; the simplified style is centred in it
  if (view.simple) {
    // Simplified style: a single bar, with the same highlight and shadow as a large segment.
    const fillW = Math.max(0, st.current * SEG_W - 2);
    const lightS = mixHex(fill, "#ffffff", 0.45);
    const darkS = mixHex(fill, "#000000", 0.4);
    d.rect({ x: 0, y: oy, w: capW, h: H, fill: "#1a1a1a" });
    if (fillW > 0) {
      d.rect({ x: 1, y: oy + 1, w: fillW, h: H - 2, fill });              // bar body
      d.rect({ x: 1, y: oy + 1, w: fillW, h: 2, fill: lightS });          // light top
      d.rect({ x: 1, y: oy + 1, w: 1, h: H - 2, fill: lightS });          // light left
      d.rect({ x: 1, y: oy + H - 3, w: fillW, h: 2, fill: darkS });       // dark bottom
      d.rect({ x: fillW, y: oy + 1, w: 1, h: H - 2, fill: darkS });       // dark right
    }
    d.rect({ x: 0, y: oy, w: capW, h: H, stroke: "#000000", lineWidth: 1 });
    return;
  }
  d.rect({ x: 0, y: 0, w: capW, h: H, fill: "#1a1a1a" });
  d.rect({ x: 1, y: 1, w: Math.max(0, st.current * SEG_W - 2), h: H - 2, fill });
  // Per-segment bevel: light highlight on top and left, dark shadow at the bottom and right.
  const light = mixHex(fill, "#ffffff", 0.45);
  const dark = mixHex(fill, "#000000", 0.4);
  const fillEnd = st.current * SEG_W - 1;
  for (let i = 0; i < st.capacity; i++) {
    const x0 = i * SEG_W + 1;
    const sw = Math.min(SEG_W - 2, fillEnd - x0);
    if (sw <= 0) break;
    d.rect({ x: x0, y: 1, w: sw, h: 2, fill: light });                  // light top
    d.rect({ x: x0, y: 1, w: 1, h: H - 2, fill: light });           // light left
    d.rect({ x: x0, y: H - 3, w: sw, h: 2, fill: dark });           // dark bottom
    d.rect({ x: x0 + sw - 1, y: 1, w: 1, h: H - 2, fill: dark });   // dark right
  }
  // segment separators
  for (let i = 1; i < st.capacity; i++) {
    d.rect({ x: i * SEG_W - 1, y: 0, w: 1, h: H, fill: "#000000" });
  }
  d.rect({ x: 0, y: 0, w: capW, h: H, stroke: "#000000", lineWidth: 1 });
}

function paint(playing: boolean, fill: string): void {
  canvas.redraw((d: Draw) => {
    if (playing) drawBar(d, fill);
  });
}

// HUD positions for known resolutions, in virtual pixels from the top-left corner.
type Profile = { w: number; h: number; x: number; y: number };
const PROFILES: Profile[] = [
  { w: 2560, h: 1080, x: 86, y: 137 },
  { w: 1920, h: 1080, x: 86, y: 137 },
  { w: 2048, h: 1152, x: 86, y: 137 },
];

// Selects the configured position for the screen resolution or aspect ratio.
function profileFor(sc: Screen): { x: number; y: number } | null {
  const exact = PROFILES.find((p) => p.w === sc.width && p.h === sc.height);
  if (exact) return { x: exact.x, y: exact.y };
  const aspect = sc.width / sc.height;
  if (aspect >= 2.2) return { x: PROFILES[0].x, y: PROFILES[0].y };
  if (Math.abs(aspect - 16 / 9) < 0.05) return { x: PROFILES[1].x, y: PROFILES[1].y };
  return null;
}

// Calculates the bar position from the detected resolution.
function screenPos(sc: Screen): Pt {
  const vw = sc.width / sc.scale;
  const vh = sc.height / sc.scale;
  const prof = profileFor(sc);
  const x0 = prof ? prof.x : 96 + OFFSET_X;
  const y0 = prof ? prof.y : 96 + OFFSET_Y;
  const x = Math.max(0, Math.min(vw - BAR_W, x0));
  const y = Math.max(0, Math.min(vh - BAR_H, y0));
  return { x, y };
}

let lastScreenKey = "";
let lastCurrent = -1;
let lastActiveClock = 0;
let lastSkull: number | null | undefined = undefined;
const PLAYER_POLL_SECONDS = 0.5;
let playerPollRemaining = 0;
let cachedPlayer: any = null;

let pos: Pt | null = null;   // bar position for the current resolution (calculated once)

function Stamina() {
  const up = useGame(() => (dpadIconAnchor ? dpadIconAnchor("dpadUp") : null), anchorEq);
  // Position to draw: above the D-pad when it exists; otherwise the last known one; otherwise the screen one.
  const sc = screenFn ? screenFn() : null;
  const vw = sc ? sc.width / sc.scale : null;
  if (HAS_DPAD && up) {
    lastPos = placeBar(up, vw);
  }
  // Position calculated once per resolution: recalculated only when the resolution (or scale) changes.
  if (!HAS_DPAD || !up) {
    if (sc) {
      const rkey = `${sc.width}x${sc.height}@${sc.scale}`;
      if (rkey !== lastScreenKey) {
        lastScreenKey = rkey;
        pos = screenPos(sc);
      }
    }
  }
  const adj = useGame(() => ({ x: view.adjX, y: view.adjY }), anchorEq);   // fine adjustment shows immediately
  const base: Pt = (HAS_DPAD && up ? lastPos : pos) ?? { x: OFFSET_X, y: OFFSET_Y };
  const at: Pt = { x: base.x + adj.x, y: base.y + adj.y };

  useFrame((frame) => {
    try {
      agonyPollRemaining -= frame.dt;
      if (agonyPollRemaining <= 0) {
        agonyPollRemaining = AGONY_POLL_SECONDS;
        try {
          const equippedFile = equippedAgonyActorFile();
          const equipped = equippedFile !== null;
          setBoost(st, agonyBoostEnabled && equipped);
        } catch (_e) {
          setBoost(st, false); // lookup failure: normal behaviour, never grants boost by mistake
        }
      }
      const mode = gameState().mode;
      inPlay = mode === "play";
      playerPollRemaining -= frame.dt;
      if (playerPollRemaining <= 0) {
        playerPollRemaining = PLAYER_POLL_SECONDS;
        const ps = playerState();
        const sk = ps?.skulltulas ?? null;
        if (sk !== lastSkull) {
          lastSkull = sk;
          setSkulltulas(st, sk ?? 0);
        }
        cachedPlayer = list({ type: "Player" })[0] ?? null;
      }
      if (inPlay) tick(st, frame.dt);
      const blinkMode = st.boost ? "reward" : st.poe > 0 ? "poe" : "none";
      if (blinkMode !== previousBlinkMode) {
        previousBlinkMode = blinkMode;
        boostBlinkPhase = 0;
      }
      if (st.boost) {
        boostBlinkPhase += frame.dt / SLOW_HALF;
      } else if (st.poe > 0) {
        const remaining = Math.max(0, Math.min(1, st.poe / POE_SECONDS));
        const halfCycle = 0.15 + 0.45 * remaining; // 0.60 s at the start -> 0.15 s at the end
        boostBlinkPhase += frame.dt / halfCycle;
      } else {
        boostBlinkPhase = 0;
      }
      if (!st.boost && poeWas > 0 && st.poe <= 0) {
        if (heartSound) play(heartSound);
      }
      poeWas = st.poe;
      const warningActive = !st.boost && st.poe <= 0 && !st.locked && st.current <= WARN_SEGMENTS;
      if (warningActive) {
        if (warningStartedAt === null) warningStartedAt = st.clock;
      } else {
        warningStartedAt = null;
      }
      if (inPlay) {
        if (st.current <= WARN_SEGMENTS) {
          if (!warned3) {
            warned3 = true;
            if (heartSound) play(heartSound);
          }
        } else if (warned3) {
          warned3 = false;
        }
      }

      const linkRow = cachedPlayer;
      const li = linkRow ? info(linkRow.actor) : null;
      const behaviour = li?.behaviour ?? null;
      const slots = linkRow ? (animation(linkRow.actor) ?? []) : [];
      // Repeated dodge: the animation returns to SideStep after SideStepLand without a behaviour change.
      let bodyName = "";
      let voiceEmpty = true;
      for (const slot of slots) {
        if (slot.slot === animSlots.body) bodyName = slot.name ?? "";
        else if (slot.slot === animSlots.voice) voiceEmpty = !slot.name;
      }
      // Costs for actions identified by Link's animations.
      const entered = bodyName !== prevBodyName;
      const voiceName = slots.find((slot) => slot.slot === animSlots.voice)?.name ?? "";
      // WeaponEquipOff lasts a few frames; remembers the evidence before the inventory polls.
      if (bodyName === "WeaponEquipOff" || slots.some((slot) => slot.name === "WeaponEquipOff" || slot.name === "WeaponEquipOffUpper")) {
        lastWeaponEquipOffAt = st.clock;
      }
      // Bomb and Bombchu inventory: a drop starts the hold; a return with WeaponEquipOff ends it.
      inventoryPollRemaining -= frame.dt;
      if (inventoryPollRemaining <= 0) {
        inventoryPollRemaining = 0.15;
        try {
          const chu = items.held("Item_Bombchu");
          if (typeof chu === "number" && chu !== bombchuInventoryCount) {
            const previousChu = bombchuInventoryCount;
            bombchuInventoryCount = chu;
            if (previousChu !== null) {
              if (chu < previousChu) beginItemHold(st, "bombchu");
              else if (chu > previousChu && recentWeaponEquipOff(st.clock)) endItemHold(st, "bombchu");
            }
          }
        } catch (_e) {
          // A temporary failure will be retried on the next poll.
        }
        try {
          const count = items.held("Item_Bomb");
          if (typeof count === "number" && count !== bombInventoryCount) {
            const previous = bombInventoryCount;
            bombInventoryCount = count;
            if (previous !== null) {
              if (count < previous) beginItemHold(st, "bomb");
              else if (count > previous && recentWeaponEquipOff(st.clock)) endItemHold(st, "bomb");
            }
          }
        } catch (_e) {
          // A temporary failure will be retried on the next poll.
        }
      }
      const hammerActive = voiceName.startsWith("VoiceHammerAttack");
      setPerHitWeapon(hammerActive);

      const liftInfo = li as (typeof li & { lift?: unknown }) | null;
      const carryingNow = Boolean(liftInfo?.lift);

      wallLockedNow = false;
      if (inPlay && !st.boost && st.poe <= 0) {
        // Bow and slingshot: cost tied to Link's STATE (body name), not to the button.
        // Rules in src/ranged.ts: 1 per shot; held aim: 1 at 0.6 s, then 1/s.
        for (const ev of rangedBow.update(st.clock, bodyName)) applyRangedEvent(st, ev);

        // Spin attack (ChargeAttack / ChargeAttackReverse) with no charge seen before: charges 3.
        // With a charge seen, the charge rule applies (4 + 1/s) and the hit does not charge again.
        if (behaviour === "Charge") lastChargeBehaviourAt = st.clock;
        if (entered && (bodyName === "ChargeAttack" || bodyName === "ChargeAttackReverse")) {
          const charged = behaviour === "Charge" || st.clock - lastChargeBehaviourAt <= CHARGE_RECENT;
          if (!charged) spendSegments(st, attackNoChargeCost);
        }

        // Climbing: 1 segment per second ONLY while Link moves on the wall (ClimbMove).
        // Standing still on the wall costs nothing; a wall jump costs the same as a normal jump.
        const sp = linkSpeed();
        if (behaviour === "Climb" && bodyName === "ClimbMove" && (sp?.total ?? 0) > CLIMB_MOVE_MIN) {
          spendSegments(st, climbCostPerSecond * frame.dt);
        }
        // Wall jump: same cost as a normal jump. Detected by entry into the body OR by the jump voice,
        // because consecutive jumps may not change the body. The 0.25 s interval merges the body entry
        // and the voice of the same jump (same frame), without blocking consecutive jumps (~0.43 s).
        const climbJumpStart = (entered && bodyName === "ClimbJump") || (voiceName === "VoiceClimbJump" && voiceName !== prevVoiceName);
        if (climbJumpStart && st.clock - lastClimbJumpAt > 0.25) {
          lastClimbJumpAt = st.clock;
          spendSegments(st, cfg.cost.jump);
        }
        // No stamina on the wall: releases automatically (B). Meanwhile the analog stick is locked.
        wallLockedNow = st.locked && behaviour === "Climb" && bodyName.startsWith("Climb");
        wallLockedTime = wallLockedNow ? wallLockedTime + frame.dt : 0;
        if (wallLockedNow && wallLockedTime >= WALL_RELEASE_DELAY && !wallReleaseSent) {
          wallReleaseSent = true;
          try { press("b", { seconds: 0.1 }); } catch (_e) { /* retry on the next change */ }
        }
        if (!wallLockedNow) wallReleaseSent = false;

        // Hylian Shield: each detected block (CrouchGuardFailHit body) charges 1.
        if (entered && bodyName === "CrouchGuardFailHit") spendSegments(st, hylianGuardCost);

        // Sprint (F1 toggle): only after rolling and walking fast (roll button held).
        // Aiming never counts. The session continues while the speed stays high.
        if (entered && bodyName === "Rolling") rollStartedAt = st.clock;
        const aiming = (behaviour ?? "").startsWith("LockOn") || rangedBow.isDraining();
        // Jumping, stepping up and falling during sprint do not end the session.
        const airborne = behaviour === "Jump" || behaviour === "Land" || behaviour === "Fall" || bodyName === "Jump" || bodyName === "Land" || bodyName === "Fall";
        const onFoot = behaviour === "Walk" && bodyName === "Move";
        const walking = !aiming && sp !== null && (onFoot || (sprintActive && airborne));
        const horiz = sp?.horiz ?? 0;
        // Session: starts with rolling + fast walking and continues while the speed stays high.
        // Short speed drops (obstacles) only end the session after SPRINT_GRACE.
        if (!sprintCostEnabled || !walking || horiz < SPRINT_STOP) {
          sprintActive = false;
        } else if (horiz >= SPRINT_SPEED && (sprintActive || st.clock - rollStartedAt <= SPRINT_ROLL_WINDOW)) {
          sprintActive = true;
          sprintFastAt = st.clock;
        } else if (sprintActive && horiz >= SPRINT_KEEP) {
          sprintFastAt = st.clock;
        }
        if (sprintActive && st.clock - sprintFastAt > SPRINT_GRACE) sprintActive = false;
        // Charges only with an enemy nearby (checked every 0.15 s, only while sprint is active).
        if (!sprintActive) {
          enemyNear = false;
          enemyPollRemaining = 0;
        } else {
          enemyPollRemaining -= frame.dt;
          if (enemyPollRemaining <= 0) {
            enemyPollRemaining = SPRINT_ENEMY_POLL;
            enemyNear = false;
            try {
              const pos = playerState()?.position;
              if (pos) enemyNear = list({ typePrefix: "Enemy_", near: { position: pos, within: sprintEnemyRange }, limit: 1 }).length > 0;
            } catch (_e) {
              enemyNear = false;
            }
          }
        }
        sprintCharging = sprintActive && enemyNear;
        if (sprintCharging) spendSegments(st, sprintCostPerSecond * frame.dt);

        // Boomerang: only the throw has a cost. HoldItem was removed because it is not reliable.
        if (entered && bodyName === "BoomerangThrow") spendSegments(st, boomerangCost);

        // Hookshot: charges only at the start of the shot.
        if (entered && bodyName === "HookshotShoot") spendSegments(st, hookshotCost);

        // LiftUp starts a persistent session: drains 1/s even after the
        // animation changes to Wait. The session only ends when LiftThrow is detected.
        if (entered && bodyName === "LiftUp" && !liftDrainActive) {
          startExternalHold(st, liftStartCost, 0);
          liftDrainActive = true;
          heldLifeLast = null;
        }
        // If a boost cleared the internal drain state, it resumes without charging the entry again.
        if (liftDrainActive && !st.holding) {
          startExternalHold(st, 0, 0);
        }

        // Hammer: 1 hit = one rise of the hammer voice (the CutS1 body can stay the same between
        // hits, so we do not use the body change). Vertical 4 segments; horizontal 3.
        if (hammerActive && voiceName !== prevVoiceName) {
          const horizontal = voiceName === "VoiceHammerAttackHorizontal";
          spendSegments(st, horizontal ? hammerHorizontalCost : hammerVerticalCost);
        }
        // Deku Stick: charges when the body advances between CutS1/CutS2/CutS3
        // during BasicAttack. Some hits repeat the same CutS1 body; in those
        // cases the attack voice reappears without a new body transition.
        // With the sword, the attack voice appears during Charge before BasicAttack,
        // so the extra condition below does not double-charge the sword.
        const cutBody = bodyName === "CutS1" || bodyName === "CutS2" || bodyName === "CutS3";
        const attackVoice = voiceName === "VoiceAttackS" || voiceName === "VoiceAttackM" || voiceName === "VoiceAttackL";
        if (behaviour === "BasicAttack" && cutBody) {
          const newBodyHit = entered;
          const repeatedBodyHit = !entered && attackVoice && voiceName !== prevVoiceName;
          if (newBodyHit || repeatedBodyHit) {
            spendSegments(st, cfg.cost.attack);
          }
        }
      } else {
        wallLockedTime = 0;
        sprintActive = false;
        sprintCharging = false;
        enemyNear = false;
        if (rangedBow.isDraining()) stopExternalHold(st);
        rangedBow.reset();
        if (!inPlay) {
          if (liftDrainActive) stopExternalHold(st);
          liftDrainActive = false;
        }
      }
      // The item in hand stays active when switching items/opening the inventory; it ends by LiftPut/LiftThrow,
      // damage, confirmed return to the inventory, bomb explosion or boost.
      if (heldItemActive && st.boost) {
        endItemHold(st, heldItemKind as HeldInventoryItem);
      }
      // LiftThrow ends any held-object session, including during a boost.
      if (bodyName === "LiftThrow") {
        if (heldItemActive) endItemHold(st, heldItemKind as HeldInventoryItem);
        if (liftDrainActive) {
          stopExternalHold(st);
          liftDrainActive = false;
          heldLifeLast = null;
        }
        if (inPlay && entered) spendSegments(st, liftThrowCost);
      }
      // LiftPut ends both inventory items and generic objects (rocks,
      // chickens, etc.) started by LiftUp. Costs no stamina.
      if (bodyName === "LiftPut" && entered && (heldItemActive || liftDrainActive)) {
        if (heldItemActive) endItemHold(st, heldItemKind as HeldInventoryItem);
        if (liftDrainActive) {
          stopExternalHold(st);
          liftDrainActive = false;
          heldLifeLast = null;
        }
      }
      // Damage: actors.damaged does not exist in this API version yet. While Link holds
      // any object, it compares life every frame; a drop ends the session immediately.
      if (heldItemActive || liftDrainActive) {
        try {
          const life = playerState()?.life ?? null;
          if (typeof life === "number") {
            if (heldLifeLast !== null && life < heldLifeLast) {
              if (heldItemActive) endItemHold(st, heldItemKind as HeldInventoryItem);
              if (liftDrainActive) {
                stopExternalHold(st);
                liftDrainActive = false;
                heldLifeLast = null;
              }
            } else {
              heldLifeLast = life;
            }
          }
        } catch (_e) {
          // The life reading will be repeated on the next frame.
        }
      } else {
        heldLifeLast = null;
      }
      // Associates the nearest bomb with Link during the hold.
      // The short limit avoids associating a bomb in another part of the room.
      bombActorPollRemaining -= frame.dt;
      if (heldItemActive && heldItemKind === "bomb" && heldBombActorKey === null && bombActorPollRemaining <= 0) {
        bombActorPollRemaining = 0.15;
        try {
          const player = playerState() as any;
          const playerPos = player?.position;
          const actors = list({ file: "En_Bom" }) as any[];
          let nearestKey: string | null = null;
          let nearestDistance = Infinity;
          if (playerPos && typeof playerPos.x === "number" && typeof playerPos.y === "number" && typeof playerPos.z === "number") {
            for (const actor of actors) {
              const pos = actor.position;
              if (!pos || typeof pos.x !== "number" || typeof pos.y !== "number" || typeof pos.z !== "number") continue;
              const dx = pos.x - playerPos.x;
              const dy = pos.y - playerPos.y;
              const dz = pos.z - playerPos.z;
              const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
              if (distance < nearestDistance) {
                nearestDistance = distance;
                nearestKey = actor.key;
              }
            }
          }
          if (nearestKey && nearestDistance <= 1.0) heldBombActorKey = nearestKey;
        } catch (_e) {
          // The association will be retried while the bomb is in hand.
        }
      }
      // The object stays considered carried until LiftThrow, even if li.lift is null.
      carryingObject = Boolean((carryingNow || bodyName === "LiftUp" || liftDrainActive) && bodyName !== "LiftThrow");

      // Entering a dodge animation from another animation (e.g. SideStepLand -> SideStep, or -> BackFlip).
      if (inPlay && DODGE_ANIMS.has(bodyName) && bodyName !== prevBodyName) {
        dodgeAgain(st);
      }
      if (!st.boost && bodyName === POE_ANIM && bodyName !== prevBodyName) {
        poeWaiting = true;
        poeCtrl = 0;
      }
      if (st.boost) poeWaiting = false;
      if (poeWaiting && !st.boost) {
        const anim = String(bodyName ?? "");
        const control = mode === "play" && (behaviour === "Wait" || behaviour === "Walk") && !anim.startsWith("Demo");
        poeCtrl = control ? poeCtrl + frame.dt : 0;
        if (poeCtrl >= POE_CONTROL_HOLD) {
          poeWaiting = false;
          startPoe(st);
          if (poeStartSound) play(poeStartSound);
        }
      }
      prevBodyName = bodyName;
      prevVoiceName = voiceName;

      // Block transition: turns on/off the rule that cancels the game's voice animations.
      if (st.boost && wasLocked) {
        wasLocked = false;
        setAnimationRules([]);
        standIdle = 0;
      }
      if (st.locked !== wasLocked) {
        wasLocked = st.locked;
        standIdle = 0;
        setAnimationRules(st.locked ? [{ slot: animSlots.voice, cancel: true }] : []);
        if (st.locked) {
          if (exhaustSound) play(exhaustSound);
        } else if (recoverSound) {
          play(recoverSound);
        }
      }

      // Fatigue: standing still for a few seconds while the bar rises from zero.
      // Fatigue is a short voice cue: while Link stays still and exhausted, it is reapplied
      // whenever the voice slot is empty (the game repeats it at critical HP the same way).
      if (!st.boost && inPlay && st.locked && (behaviour === "Wait" || behaviour === "LockOnWait")) {
        standIdle += frame.dt;
        fatigueWait -= frame.dt;
        if (standIdle >= FATIGUE_STILL && voiceEmpty && fatigueWait <= 0 && linkRow) {
          fatigueWait = FATIGUE_REPLAY;
          playAnim(linkRow.actor, animSlots.voice, FATIGUE_ANIM);
        }
      } else {
        standIdle = 0;
      }

      if (inPlay && behaviour && behaviour !== lastBehaviour) onEnter(st, behaviour);
      lastBehaviour = behaviour;



      // Uses the final colour as part of the key: the bar redraws when an RGB channel actually changes,
      // without limiting the fades to a few visible steps.
      const fill = currentBarFill();
      // Hide when idle: appears when stamina changes, and disappears after show_seconds of inactivity.
      if (st.current !== lastCurrent || st.poe > 0 || st.locked || st.holding) lastActiveClock = st.clock;
      lastCurrent = st.current;
      const visible = !view.hideAlways && (!view.hideIdle || st.clock - lastActiveClock < view.showSeconds || st.poe > 0 || st.locked || st.holding);
      const key = `${mode}|${Math.round(st.current * SEG_W)}|${Math.round(st.capacity * SEG_W)}|${fill}|${view.version}|${view.simple}|${visible}`;
      if (key !== lastKey) {
        lastKey = key;
        paint(inPlay && visible, fill);
      }
    } catch (_e) {
      // An isolated error in a frame does not stop the following frames.
    }
  });
  // Fixed root in the top-left corner (stack: false): the position comes from translate, without the HUD stacking.
  if (HAS_DPAD) {
    return h(Box, { style: { translate: { x: at.x, y: at.y } } },
      h(Canvas, { canvas, style: { size: { width: BAR_W, height: BAR_H } } }),
    );
  }
  // Without dpadIconAnchor: the same position per screen, with the HUD margin (96) as origin.
  return h(Canvas, {
    canvas,
    style: { size: { width: BAR_W, height: BAR_H }, margin: { left: at.x - 96, top: at.y - 96 } },
  });
}

if (HAS_DPAD) {
  mount(h(Stamina, {}), { surface: "hud", stack: false } as Parameters<typeof mount>[1]);
} else {
  mount(h(Stamina, {}), { surface: "hud", region: "top-left", id: "stamina", title: "Estamina RMX", margin: 96 });
}



