// Core stamina logic. Units are segments (16 = the width of the large magic meter).
// Tunable values live in `cfg`; main.ts fills them from the mod settings (F1).


export const SEGMENTS_MAX = 16;
const SEGMENTS_BASE = 8;        // starting capacity (no Gold Skulltulas)
const SKULL_MAX = 100;          // Gold Skulltulas needed to reach SEGMENTS_MAX

// A "Charge" with no hit following it only counts as a real charge after this time.
// A short Charge right before a hit is just a stance, not a real charge.
const CHARGE_CONFIRM = 0.6;

// Poe in a bottle: stamina does not drop for this long (seconds).
export const POE_SECONDS = 10;

type Action = "dodge" | "attack" | "jump" | "block" | "jumpAttack" | "charge" | "chargeHold";

// Holding a charge: spends chargeHold segments per second, spread continuously (no jumps).
const HOLD_INTERVAL = 1.0;
// After the charge cost, wait this long before the hold starts costing.
export const HOLD_DELAY = 0.5;
// Dodge: the same dodge can be seen through the behaviour and the animation; it is only charged once in this interval.
const DODGE_DEDUPE = 0.3;

interface Config {
  regenDelay: number;                 // seconds without spending before regenerating
  regenSeconds: number;               // seconds to fill the bar from 0 to the maximum
  cooldown: number;                   // seconds: the same action is not charged again within this time
  cost: Record<Action, number>;       // cost per action, in segments
}

export const cfg: Config = {
  regenDelay: 1.5,
  regenSeconds: 6,
  cooldown: 1.2,
  cost: { dodge: 2, attack: 2, jump: 2, block: 2, jumpAttack: 3, charge: 4, chargeHold: 1 },
};

export interface StaminaState {
  current: number;       // current segments (fractional)
  boost: boolean;        // infinite stamina while the Agony Stone is equipped
  capacity: number;      // current maximum segments
  jumpPaid: number;      // how much of the jump can still be refunded (for the jump attack)
  idle: number;          // seconds since the last action that spent stamina
  clock: number;         // accumulated time (for the cooldown)
  lastAction: Action | null;   // last charged action
  lastChargeAt: number;        // clock time when the last action was charged
  chargeStart: number | null;  // Charge seen with no hit yet: becomes a charge if it lasts
  locked: boolean;             // no stamina: actions are blocked until the bar fills again
  blink: number;               // accumulated time for the red bar blink
  redness: number;             // 0 = yellow, 1 = red: smooth transition when emptying and filling
  holding: boolean;            // confirmed charge and button still held
  holdSource: "charge" | "external" | null;
  poe: number;                 // seconds left on the Poe timer (0 = off)
  holdWait: number;            // seconds left before the hold starts costing
  lastDodgeAt: number;         // clock time of the last charged dodge
}

// Behaviours that spend stamina (blocked while the bar is empty).
const ACTIONS = new Set(["Rolling", "BackFlip", "SideStep", "BasicAttack", "Jump", "JumpAttack", "InterruptGuard", "Charge"]);

// Smooth pulse of the red bar: 0 to 1 every 1 s (cosine).
const PULSE_PERIOD = 1.0;
export function pulse(st: StaminaState): number {
  return (1 - Math.cos((2 * Math.PI * st.blink) / PULSE_PERIOD)) / 2;
}

// Colour transition time (yellow to red and back).
const REDNESS_TIME = 0.3;

export function newState(): StaminaState {
  return {
    current: SEGMENTS_BASE, capacity: SEGMENTS_BASE, boost: false, jumpPaid: 0, idle: 0,
    clock: 0, lastAction: null, lastChargeAt: -Infinity, chargeStart: null,
    locked: false, blink: 0, redness: 0, holding: false, holdSource: null, holdWait: 0, poe: 0, lastDodgeAt: -Infinity,
  };
}

// Capacity grows linearly with Gold Skulltulas: 8 at 0, 16 at 100.
function capacityFor(skulltulas: number): number {
  const s = Math.max(0, Math.min(SKULL_MAX, skulltulas));
  return SEGMENTS_BASE + ((SEGMENTS_MAX - SEGMENTS_BASE) * s) / SKULL_MAX;
}

export function setSkulltulas(st: StaminaState, skulltulas: number): void {
  st.capacity = capacityFor(skulltulas);
  if (st.boost) st.current = st.capacity;
  else if (st.current > st.capacity) st.current = st.capacity;
}

// Turns the boost on/off without leaving exhaustion or the Poe timer stuck between states.
export function setBoost(st: StaminaState, enabled: boolean): void {
  if (st.boost === enabled) return;
  st.boost = enabled;
  st.current = enabled ? st.capacity : Math.min(st.current, st.capacity);
  st.locked = false;
  st.redness = 0;
  st.poe = 0;
  st.jumpPaid = 0;
  st.idle = 0;
  st.holding = false;
  st.holdSource = null;
  st.holdWait = 0;
  st.chargeStart = null;
}

function spend(st: StaminaState, amount: number): void {
  if (st.boost || st.poe > 0) return;
  const previous = st.current;
  st.current = Math.max(0, st.current - amount);
  // Only restarts the delay when stamina was really lost. Holding an action while the bar
  // is already empty must not restart the recovery clock every frame.
  if (st.current < previous) st.idle = 0;
  if (st.current <= 0) st.locked = true;   // emptied: locks until full
}

// Direct charge for actions identified by animation (bow, boomerang, Hookshot and Lift).
// Keeps the same boost/Poe, exhaustion and regeneration rules as the internal charge.
export function spendSegments(st: StaminaState, amount: number): void {
  if (!Number.isFinite(amount) || amount <= 0) return;
  spend(st, amount);
}


// Starts a continuous drain using exactly the same tick as the sword charge.
// initialCost is charged once; holdWait controls any delay before the per-second cost.
export function startExternalHold(st: StaminaState, initialCost: number, holdWait = 0): void {
  if (st.boost || st.poe > 0) return;
  if (initialCost > 0) spend(st, initialCost);
  st.holding = true;
  st.holdSource = "external";
  st.holdWait = Math.max(0, holdWait);
}

export function stopExternalHold(st: StaminaState): void {
  if (st.holdSource !== "external") return;
  st.holding = false;
  st.holdSource = null;
  st.holdWait = 0;
}

// Called every frame with the elapsed time. Regenerates after the delay.
// Also confirms a charge that lasted long enough without becoming a hit.
export function tick(st: StaminaState, dt: number): void {
  st.clock += dt;
  if (st.boost) {
    st.current = st.capacity;
    st.locked = false;
    st.redness = 0;
    st.poe = 0;
    st.holding = false;
    st.holdSource = null;
    st.chargeStart = null;
    return;
  }
  st.idle += dt;
  st.blink += dt;
  if (st.poe > 0) st.poe = Math.max(0, st.poe - dt);
  const target = st.locked ? 1 : 0;
  const maxMove = dt / REDNESS_TIME;
  st.redness += Math.max(-maxMove, Math.min(maxMove, target - st.redness));
  if (st.chargeStart !== null && st.clock - st.chargeStart >= CHARGE_CONFIRM) {
    st.chargeStart = null;
    st.holding = true;
    st.holdSource = "charge";
    st.holdWait = HOLD_DELAY;
    charge(st, "charge");
  }
  if (st.holding) {
    if (st.holdWait > 0) st.holdWait = Math.max(0, st.holdWait - dt);
    else spend(st, (cfg.cost.chargeHold * dt) / HOLD_INTERVAL);
  }
  // While any button/action keeps a hold active, regeneration does not start,
  // including during the initial delay of the bow/slingshot or the sword.
  if (!st.holding && st.idle >= cfg.regenDelay && st.current < st.capacity) {
    const perSecond = SEGMENTS_MAX / Math.max(0.1, cfg.regenSeconds);
    st.current = Math.min(st.capacity, st.current + perSecond * dt);
  }
  if (st.locked && st.current >= st.capacity) st.locked = false;   // full again: unlocks

}

// Charges an action. Rule: the same action is only charged again after the cooldown;
// a different action from the last charged one ignores the cooldown and is charged right away.
// Returns false when the charge was ignored (repeat within the cooldown).
// The basic attack does not use the cooldown: each hit (each entry into BasicAttack) is charged.
function charge(st: StaminaState, action: Action): boolean {
  const repeat = action === st.lastAction && action !== "attack" && action !== "dodge";
  if (repeat && st.clock - st.lastChargeAt < cfg.cooldown) {
    return false;
  }
  spend(st, cfg.cost[action]);
  st.lastAction = action;
  st.lastChargeAt = st.clock;
  if (action === "dodge") st.lastDodgeAt = st.clock;
  return true;
}

// Dodge: ignores the second view of the same dodge (behaviour and animation).
function dodgeCharge(st: StaminaState): void {
  if (st.clock - st.lastDodgeAt < DODGE_DEDUPE) return;
  charge(st, "dodge");
}

// New dodge seen through the animation (SideStep repeated without a behaviour change).
export function dodgeAgain(st: StaminaState): void {
  if (st.boost || (st.locked && st.poe <= 0)) return;
  dodgeCharge(st);
}

// Deku Stick and hammer are charged per hit (main.ts), not on entry into BasicAttack.
// With this flag on, entering BasicAttack charges nothing; the sword stays the same.
let perHitWeapon = false;
export function setPerHitWeapon(value: boolean): void {
  perHitWeapon = value;
}

// Called when Link enters a behaviour.
// Behaviours that are not actions (waiting, walking, etc.) do not change the last charged action.
export function onEnter(st: StaminaState, behaviour: string): void {
  if (st.boost) { st.current = st.capacity; return; }
  if (behaviour !== "Charge" && st.holdSource === "charge") {
    st.holding = false; st.holdSource = null; st.holdWait = 0;
  }   // ends only the sword charge; external charges have their own cycle
  if (st.locked && st.poe <= 0 && ACTIONS.has(behaviour)) {
    return;
  }
  switch (behaviour) {
    case "Charge":
      // Hit stance or real charge: only charged if it does not turn into a hit (tick).
      if (st.chargeStart === null) st.chargeStart = st.clock;
      break;
    case "Rolling":
    case "BackFlip":
    case "SideStep":
      st.chargeStart = null;
      dodgeCharge(st);
      break;
    case "BasicAttack":
      // A hit that comes right after Charge is a single hit: only the attack is charged.
      st.chargeStart = null;
      if (perHitWeapon) break;   // Deku/hammer: the charge is per hit (main.ts)
      charge(st, "attack");
      break;
    case "Jump":
      st.chargeStart = null;
      if (charge(st, "jump")) st.jumpPaid = cfg.cost.jump;
      break;
    case "JumpAttack":
      // the jump was already paid: refund it and charge the jump attack
      st.chargeStart = null;
      if (charge(st, "jumpAttack")) {
        st.current = Math.min(st.capacity, st.current + st.jumpPaid);
        st.jumpPaid = 0;
      }
      break;
    case "InterruptGuard":
      st.chargeStart = null;
      charge(st, "block");
      break;
    default:
      break;
  }
}

// Starts the Poe timer (restarts it if already running).
export function startPoe(st: StaminaState): void {
  if (st.boost) return;
  st.poe = POE_SECONDS;
}
