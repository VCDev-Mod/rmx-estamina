// Core stamina logic. Units are segments (16 = the width of the large magic meter).
// Os valores ajustaveis ficam em `cfg`; o main.ts os preenche a partir das configuracoes do mod (F1).


export const SEGMENTS_MAX = 16;
const SEGMENTS_BASE = 8;        // capacidade no inicio (sem skulltullas)
const SKULL_MAX = 100;          // skulltullas para chegar a SEGMENTS_MAX

// Tempo de "Charge" sem golpe em seguida para contar como carregamento de verdade.
// O Charge curto que antecede um golpe e apenas a postura; nao e um carregamento real.
const CHARGE_CONFIRM = 0.6;

// Poe em garrafa: por este tempo (segundos) a estamina nao desce.
export const POE_SECONDS = 10;

type Action = "dodge" | "attack" | "jump" | "block" | "jumpAttack" | "charge" | "chargeHold";

// Carregar segurado: gasta chargeHold segmentos a cada 1 s, distribuidos de forma continua (sem saltos).
const HOLD_INTERVAL = 1.0;
// Depois da cobranca do carregar, espera este tempo antes de comecar a cobrar o segurar.
export const HOLD_DELAY = 0.5;
// Esquiva: a mesma esquiva pode ser vista pelo comportamento e pela animacao; so cobra uma vez nesse intervalo.
const DODGE_DEDUPE = 0.3;

interface Config {
  regenDelay: number;                 // segundos sem gasto antes de regenerar
  regenSeconds: number;               // segundos para encher a barra de 0 ate o maximo
  cooldown: number;                   // segundos: a mesma acao nao cobra de novo dentro dele
  cost: Record<Action, number>;       // custo por acao, em segmentos
}

export const cfg: Config = {
  regenDelay: 1.5,
  regenSeconds: 6,
  cooldown: 1.2,
  cost: { dodge: 2, attack: 2, jump: 2, block: 2, jumpAttack: 3, charge: 4, chargeHold: 1 },
};

export interface StaminaState {
  current: number;       // segmentos atuais (fracionario)
  boost: boolean;        // estamina infinita enquanto a Agony Stone estiver equipada
  capacity: number;      // segmentos maximos atuais
  jumpPaid: number;      // quanto do pulo ainda pode ser reembolsado (para o ataque de pulo)
  idle: number;          // segundos desde a ultima acao que gastou estamina
  clock: number;         // tempo acumulado (para o cooldown)
  lastAction: Action | null;   // ultima acao cobrada
  lastChargeAt: number;        // momento (clock) em que a ultima acao foi cobrada
  chargeStart: number | null;  // Charge visto e ainda sem golpe: vira carregamento se durar
  locked: boolean;             // sem estamina: acoes bloqueadas ate a barra encher de novo
  blink: number;               // tempo acumulado para o pisca da barra vermelha
  redness: number;             // 0 = amarela, 1 = vermelha: transicao suave ao zerar e ao encher
  holding: boolean;            // carregamento confirmado e botao ainda segurado
  holdSource: "charge" | "external" | null;
  poe: number;                 // segundos restantes do timer do Poe (0 = desligado)
  holdWait: number;            // segundos restantes antes do segurar comecar a cobrar
  lastDodgeAt: number;         // momento (clock) da ultima esquiva cobrada
}

// Comportamentos que gastam estamina (bloqueados enquanto a barra esta zerada).
const ACTIONS = new Set(["Rolling", "BackFlip", "SideStep", "BasicAttack", "Jump", "JumpAttack", "InterruptGuard", "Charge"]);

// Pulso suave da barra vermelha: 0 a 1 a cada 1 s (cosseno).
const PULSE_PERIOD = 1.0;
export function pulse(st: StaminaState): number {
  return (1 - Math.cos((2 * Math.PI * st.blink) / PULSE_PERIOD)) / 2;
}

// Tempo da transicao de cor (amarela para vermelha e de volta).
const REDNESS_TIME = 0.3;

export function newState(): StaminaState {
  return {
    current: SEGMENTS_BASE, capacity: SEGMENTS_BASE, boost: false, jumpPaid: 0, idle: 0,
    clock: 0, lastAction: null, lastChargeAt: -Infinity, chargeStart: null,
    locked: false, blink: 0, redness: 0, holding: false, holdSource: null, holdWait: 0, poe: 0, lastDodgeAt: -Infinity,
  };
}

// Capacidade cresce linearmente com as skulltullas: 8 em 0, 16 em 100.
function capacityFor(skulltulas: number): number {
  const s = Math.max(0, Math.min(SKULL_MAX, skulltulas));
  return SEGMENTS_BASE + ((SEGMENTS_MAX - SEGMENTS_BASE) * s) / SKULL_MAX;
}

export function setSkulltulas(st: StaminaState, skulltulas: number): void {
  st.capacity = capacityFor(skulltulas);
  if (st.boost) st.current = st.capacity;
  else if (st.current > st.capacity) st.current = st.capacity;
}

// Liga/desliga o boost sem deixar exaustao ou timer do Poe presos entre estados.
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
  // So reinicia o atraso quando houve perda real. Segurar uma acao com a barra
  // ja zerada nao deve reiniciar o relogio de recuperacao a cada frame.
  if (st.current < previous) st.idle = 0;
  if (st.current <= 0) st.locked = true;   // zerou: bloqueia ate encher
}

// Cobranca direta para acoes identificadas por animacao (arco, bumerangue, Hookshot e Lift).
// Mantem as mesmas regras de boost/Poe, exaustao e regeneracao da cobranca interna.
export function spendSegments(st: StaminaState, amount: number): void {
  if (!Number.isFinite(amount) || amount <= 0) return;
  spend(st, amount);
}


// Inicia uma drenagem contínua usando exatamente o mesmo tick do charge da espada.
// initialCost é cobrado uma vez; holdWait controla eventual atraso antes do custo por segundo.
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

// Chamado a cada frame com o tempo decorrido. Regenera apos o atraso.
// Tambem confirma um carregamento que durou o bastante sem virar golpe.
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
  // Enquanto qualquer botão/ação mantiver um hold ativo, não inicia regeneração,
  // inclusive durante o atraso inicial do arco/estilingue ou da espada.
  if (!st.holding && st.idle >= cfg.regenDelay && st.current < st.capacity) {
    const perSecond = SEGMENTS_MAX / Math.max(0.1, cfg.regenSeconds);
    st.current = Math.min(st.capacity, st.current + perSecond * dt);
  }
  if (st.locked && st.current >= st.capacity) st.locked = false;   // cheia de novo: libera

}

// Cobra uma acao. Regra: a mesma acao so e cobrada de novo depois do cooldown;
// uma acao diferente da ultima cobrada ignora o cooldown e e cobrada na hora.
// Retorna false quando a cobranca foi ignorada (repeticao dentro do cooldown).
// Ataque basico nao usa o cooldown: cada golpe (cada entrada em BasicAttack) e cobrado.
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

// Esquiva: ignora a segunda visao da mesma esquiva (comportamento e animacao).
function dodgeCharge(st: StaminaState): void {
  if (st.clock - st.lastDodgeAt < DODGE_DEDUPE) return;
  charge(st, "dodge");
}

// Nova esquiva vista pela animacao (SideStep repetido sem mudar o comportamento).
export function dodgeAgain(st: StaminaState): void {
  if (st.boost || (st.locked && st.poe <= 0)) return;
  dodgeCharge(st);
}

// v1.2.0: Deku Stick e martelo cobram por golpe (main.ts), nao na entrada de BasicAttack.
// Com esta flag ligada, a entrada em BasicAttack nao cobra nada; a espada segue igual.
let perHitWeapon = false;
export function setPerHitWeapon(value: boolean): void {
  perHitWeapon = value;
}

// Chamado quando o Link entra num comportamento.
// Comportamentos que nao sao acoes (esperar, andar, etc.) nao mudam a ultima acao cobrada.
export function onEnter(st: StaminaState, behaviour: string): void {
  if (st.boost) { st.current = st.capacity; return; }
  if (behaviour !== "Charge" && st.holdSource === "charge") {
    st.holding = false; st.holdSource = null; st.holdWait = 0;
  }   // encerra somente o charge da espada; cargas externas têm ciclo próprio
  if (st.locked && st.poe <= 0 && ACTIONS.has(behaviour)) {
    return;
  }
  switch (behaviour) {
    case "Charge":
      // Postura de golpe ou carregamento de verdade: so cobra se nao virar golpe (tick).
      if (st.chargeStart === null) st.chargeStart = st.clock;
      break;
    case "Rolling":
    case "BackFlip":
    case "SideStep":
      st.chargeStart = null;
      dodgeCharge(st);
      break;
    case "BasicAttack":
      // Um golpe que veio logo depois de Charge e um so golpe: cobra apenas o ataque.
      st.chargeStart = null;
      if (perHitWeapon) break;   // Deku/martelo: a cobranca e por golpe (main.ts)
      charge(st, "attack");
      break;
    case "Jump":
      st.chargeStart = null;
      if (charge(st, "jump")) st.jumpPaid = cfg.cost.jump;
      break;
    case "JumpAttack":
      // o pulo ja foi pago: devolve e cobra o ataque de pulo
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

// Inicia o timer do Poe (reinicia se ja estiver rodando).
export function startPoe(st: StaminaState): void {
  if (st.boost) return;
  st.poe = POE_SECONDS;
}
