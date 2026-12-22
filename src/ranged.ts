// Bow and slingshot aiming is tied to LINK'S STATE (the body name in the animation),
// never to the pressed button. This way it works with any control profile.
//
// Rules (set by the project owner):
// - Each shot costs 1 segment.
// - Holding the aim with the string drawn: after RANGED_HOLD_DELAY seconds in the
//   aim state, charge 1 and drain 1 segment/s until leaving the aim state.
// - If the shot happens before that, the shot charge is the only one (1).
// - An aim that ends without a shot before the delay charges nothing.
// - A shot is charged only once: if the session already paid (long aim), the shot does not charge again.
//
// This module imports nothing from Longshot: it only decides and returns events. main.ts applies the costs.

const RANGED_HOLD_DELAY = 0.6;

export type RangedEvent =
  | { type: "hold-start" }                          // 0.6 s of aim: charge 1 and start draining
  | { type: "shot"; charged: boolean }               // shot; charged=true when 1 must be charged now
  | { type: "drain-stop" };

export interface RangedSets {
  readonly charge: readonly string[];   // body names that represent "aiming with the string drawn"
  readonly shoot: readonly string[];    // body names of the shot
  // v1.4.0: bodies that keep the aim alive while Link walks while aiming (LockOnMove).
  // Without them, walking while aiming cancelled the session and the charge started again.
  readonly aimMove?: readonly string[];
  // v1.4.2: dodge and jump bodies performed while aiming (SideStep, Jump...). Keeps the session and the drain
  // alive, but never starts a session: the dodge/jump cost is charged by the stamina engine.
  readonly sustain?: readonly string[];
}

export class RangedTracker {
  private lastBody = "";
  private sessionStart: number | null = null;
  private paid = false;
  private draining = false;

  constructor(private readonly sets: RangedSets) {}

  isDraining(): boolean {
    return this.draining;
  }

  // Resets the state (e.g. out of play, Poe or boost). Emits no events.
  reset(): void {
    this.lastBody = "";
    this.sessionStart = null;
    this.paid = false;
    this.draining = false;
  }

  // Receives the current body every frame with the game time. Returns this update's events.
  update(t: number, body: string): RangedEvent[] {
    const out: RangedEvent[] = [];
    const aimMove = this.sets.aimMove ?? [];
    const sustain = this.sets.sustain ?? [];
    const inAimFamily = (name: string) => this.sets.charge.includes(name) || aimMove.includes(name) || sustain.includes(name);
    const wasCharge = inAimFamily(this.lastBody);
    const entered = body !== this.lastBody;
    const isCharge = this.sets.charge.includes(body);
    const isAimMove = aimMove.includes(body);
    const isSustain = sustain.includes(body);
    const isShoot = this.sets.shoot.includes(body);
    this.lastBody = body;

    // A session only starts with the charge body (BowCharge/SlingshotCharge). LockOnMove alone
    // (sword aim while walking, or just locking on) never starts a session: v1.5.9 charged here.
    if (entered && isCharge && this.sessionStart === null) {
      this.sessionStart = t;
      this.paid = false;
    }

    // Held aim: when the delay completes, charge 1 once and start the drain.
    if ((isCharge || isAimMove || isSustain) && this.sessionStart !== null && !this.paid && t - this.sessionStart >= RANGED_HOLD_DELAY) {
      this.paid = true;
      this.draining = true;
      out.push({ type: "hold-start" });
    }

    // Shot: entering the shot state.
    if (entered && isShoot) {
      if (this.sessionStart !== null) {
        // Shot from an aim session.
        out.push({ type: "shot", charged: !this.paid });
        if (this.draining) {
          this.draining = false;
          out.push({ type: "drain-stop" });
        }
        this.sessionStart = null;
        this.paid = false;
      } else {
        // Shot with no recorded aim session: charge 1 (once, on the shot).
        out.push({ type: "shot", charged: true });
      }
    }

    // Left the aim without shooting: cancel. Charges nothing beyond what was already paid.
    if (entered && wasCharge && !isCharge && !isAimMove && !isSustain && !isShoot) {
      if (this.draining) {
        this.draining = false;
        out.push({ type: "drain-stop" });
      }
      this.sessionStart = null;
      this.paid = false;
    }

    return out;
  }
}

// Body name sets used by the mod.
// Bow and slingshot share one tracker. The slingshot shows the same
// bodies as the bow (BowCharge, BowShoot, LockOnMove); slingshot-specific names never appeared.
// Two trackers on the same bodies charged twice. The rules are the same for both.
export const BOW_SETS: RangedSets = {
  charge: ["BowCharge", "SlingshotCharge", "SlingShotCharge"],
  shoot: ["BowShoot", "SlingshotShoot", "SlingShotShoot"],
  aimMove: ["LockOnMove"],
  sustain: ["SideStep", "SideStepLand", "BackFlip", "Jump", "Land"],
};
