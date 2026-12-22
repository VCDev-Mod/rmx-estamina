// Import pelo namespace: dpadIconAnchor pode nao existir na versao instalada do Longshot.
// Sem ela, o mod nao falha ao carregar: usa a posicao fixa de antes.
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

// Barra de 16 segmentos com a largura da magia grande (384 unidades: 24 por segmento).
const SEG_W = 24;
const BAR_W = SEG_W * SEGMENTS_MAX;
const BAR_H = 17;   // mesma espessura aproximada da barra de magia

// Posicionamento base da barra no HUD.
const OFFSET_X = -10;
const OFFSET_Y = 41;   // 8 px mais abaixo: dobra a distancia entre as barras

// Posicao acima do D-pad, em pixels virtuais do HUD.
const ICON_HALF = 14;
const BAR_GAP = 4;
let lastPos: Pt | null = null;

function anchorEq(a: Pt | null, b: Pt | null): boolean {
  return a?.x === b?.x && a?.y === b?.y;
}

// Centralizada na coluna do D-pad, logo acima do icone de cima (mascara), e empurrada para dentro da
// tela quando sairia dela (como o HUD faz). vw: largura da tela em pixels virtuais, se souber.
function placeBar(up: Pt, vw: number | null): Pt {
  let x = up.x - BAR_W / 2;
  if (vw !== null) x = Math.max(0, Math.min(vw - BAR_W, x));
  return { x, y: up.y - ICON_HALF - BAR_GAP - BAR_H };
}

// Cores da barra: amarela normal; vermelha pulsando entre o tom escuro e o claro quando zerada.
const COLOR_RED_LIGHT = "#d01f1f";
const COLOR_RED_DARK = "#6a0d0d";

// Alcance do analogico durante a recuperacao da exaustao: 30% com a barra zerada, sobe conforme a
// estamina enche e chega a 100% quando a barra fica cheia (ai o bloqueio acaba). So vale enquanto bloqueada.
const WALK_MIN = 0.30;
const WALK_MAX = 1.0;

// Mistura linear de duas cores "#rrggbb" (t de 0 a 1).
function mixHex(a: string, b: string, t: number): string {
  const ch = (c: string, i: number) => parseInt(c.slice(1 + i * 2, 3 + i * 2), 16);
  const out = [0, 1, 2].map((i) => Math.round(ch(a, i) + (ch(b, i) - ch(a, i)) * t));
  return "#" + out.map((v) => v.toString(16).padStart(2, "0")).join("");
}

// Fadiga: depois deste tempo parado, com a barra subindo, toca a animacao de HP critico.
const FATIGUE_STILL = 2.0;
const FATIGUE_ANIM = "VoiceWaitCritical";
const FATIGUE_REPLAY = 0.5; // segundos entre uma reaplicacao e outra, com o slot de voz vazio

// Botoes de acao bloqueados enquanto a barra estiver zerada: A, B, X, Y, R e ZR.
// (Mapeamento padrao assumido; o analogico continua livre.)
const BLOCKED_BUTTONS = ["a", "b", "x", "y", "r", "zr"] as const;
// Botões de ação bloqueados durante a exaustão; o analógico continua limitado pela estamina.
const prevPressed: Record<string, boolean> = {};
let denyClock = -Infinity;          // momento (clock) da ultima tentativa bloqueada
const DENY_TIME = 0.6;              // segundos de pisca rapido apos uma tentativa bloqueada
const FAST_HALF = 0.1;              // meio ciclo do pisca rapido (5 Hz)
const SLOW_HALF = 0.6;              // meio ciclo do pisca lento (ciclo de 1,2 s)
const WARN_SEGMENTS = 3;            // aviso ao chegar em 3 segmentos (1 acao basica restante)
// Poe em garrafa: animacao do corpo que aparece ao consumir (DemoOutBottleBigPoe).
const POE_ANIM = "DemoOutBottleBigPoe";
let poeWaiting = false;             // consumo visto; o timer so comeca quando o Link tem controle
let poeCtrl = 0;                    // segundos seguidos com controle (modo play, Wait ou Walk)
// O ator da Agony Stone varia conforme a idade do Link.
const AGONY_ACTOR_FILES = ["Armor_Child_AgonyStone", "Armor_Adult_AgonyStone"] as const;
function equippedAgonyActorFile(): string | null {
  // A primeira consulta cobre Link criança; a segunda cobre Link adulto.
  for (const file of AGONY_ACTOR_FILES) {
    if (list({ file }).length > 0) return file;
  }
  return null;
}
const AGONY_POLL_SECONDS = 1.0;
let agonyPollRemaining = 0;
let agonyBoostEnabled = true;
const POE_CONTROL_HOLD = 0.5;      // controle precisa durar isto antes do timer comecar
let poeWas = 0;                     // timer no quadro anterior (para o som do fim)
let boostBlinkPhase = 0;             // fase acumulada: permite acelerar sem saltos quando o Poe se aproxima do fim
let previousBlinkMode = "none";
let warningStartedAt: number | null = null;
let warned3 = false;

const st: StaminaState = newState();

const canvas = createCanvas();
let lastKey = "";
let lastBehaviour: string | null = null;
let prevBodyName = "";
let prevVoiceName = "";
// Arco e estilingue: mira ligada ao estado do corpo do Link (ver src/ranged.ts). Um tracker so.
const rangedBow = new RangedTracker(BOW_SETS);

// Aplica os custos decididos pelo tracker de mira.
function applyRangedEvent(st: StaminaState, ev: RangedEvent): void {
  switch (ev.type) {
    case "hold-start":
      spendSegments(st, 1);
      // Mesma sequencia da espada: 1 aos 0,6 s e depois 0,5 s de espera antes da drenagem.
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
// Item do inventario segurado na mao (bomba ou Bombchu). Comeca quando o contador cai;
// termina ao guardar (WeaponEquipOff + contador), jogar/colocar, receber dano ou explodir (bomba).
// Nao depende de LiftUp: segurar direto tambem drena 1/s apos o atraso de 0,5 s.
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

// A explosao pode remover o ator da bomba sem que Link receba dano. A identidade e
// acompanhada pela chave do ator proximo ao Link durante a sessao, evitando encerrar
// por uma bomba distante que explodiu em outra parte da sala.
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
  // Os listeners sao opcionais nesta versao da API.
}

// Contagem atual dos itens explosivos para detectar retirada e retorno.
let bombInventoryCount: number | null = null;
// Deku Stick e martelo cobram por golpe, separados do BasicAttack da espada.
// Martelo: golpes identificados pelas animacoes de voz.
let inventoryPollRemaining = 0;
// Custos configuraveis dos sub-itens (segmentos).
let boomerangCost = 2;
let hookshotCost = 2;
// Custos de escalada, escudo hylian, sprint e golpe de giro (configuraveis no F1).
let climbCostPerSecond = 1;
let sprintCostEnabled = false;
let sprintCostPerSecond = 1;
let hylianGuardCost = 1;
let attackNoChargeCost = 3;
// Velocidade horizontal (m/s) a partir da qual Link andando conta como sprint.
const SPRINT_SPEED = 4.9;
// Comportamento Charge visto ate este tempo antes do golpe conta como carregamento.
const CHARGE_RECENT = 1.0;
let lastChargeBehaviourAt = -Infinity;
// Sprint, escalada e soltura automatica da parede.
const SPRINT_ROLL_WINDOW = 2.5;   // segundos depois do rolar em que o andar rapido vira sprint
const SPRINT_STOP = 1.5;          // abaixo disso Link parou: o sprint termina na hora
const SPRINT_GRACE = 1.0;         // s sem velocidade de sprint antes de a sessao terminar (obstaculos)
let sprintFastAt = -Infinity;
// O sprint so cobra com inimigo (Enemy_*) dentro de sprintEnemyRange metros de Link.
const SPRINT_ENEMY_POLL = 0.15;   // s entre consultas aos atores
let sprintEnemyRange = 8;
let enemyNear = false;
let enemyPollRemaining = 0;
let sprintCharging = false;       // sprint ativo E inimigo perto: cobra e pisca
const SPRINT_KEEP = 4.7;          // velocidade que mantem a sessao viva: andar normal no analogico chega a ~4,5 m/s
const CLIMB_MOVE_MIN = 0.05;      // m/s: parado na parede nao gasta
let rollStartedAt = -Infinity;
let sprintActive = false;
let wallLockedNow = false;        // na parede com a barra zerada: solta com B e trava o analogico
let wallReleaseSent = false;
const WALL_RELEASE_DELAY = 2.0;   // s na parede com a barra zerada antes de soltar sozinho
let wallLockedTime = 0;
let lastClimbJumpAt = -Infinity;
let liftStartCost = 1;
let liftThrowCost = 1;
let hammerVerticalCost = 4;
let hammerHorizontalCost = 3;
// Contagem atual de Bombchus.
let bombchuInventoryCount: number | null = null;
// Animacoes de esquiva reconhecidas pelo sistema de estamina.
const DODGE_ANIMS = new Set(["SideStep", "BackFlip"]);
let inPlay = false;
let wasLocked = false;
let standIdle = 0;
let fatigueWait = 0;

// Sons do jogo: alerta crítico, entrada/saída da exaustão e início do Poe.
function loadOrNull(path: string): ReturnType<typeof load> | null {
  try { return load(path); } catch (_e) { return null; }
}
const heartSound = loadOrNull("sounds/SE_Sys_HeartReduce00.wav");                 // critico (entrada) e fim do Poe
const exhaustSound = loadOrNull("sounds/SE_Pl_CursedEnd00.wav");                  // entrada na exaustao
const recoverSound = loadOrNull("sounds/SE_Sys_Heart_Durability_Up_00.wav");       // saida da exaustao
const poeStartSound = loadOrNull("sounds/magic_recover.wav");                     // inicio do Poe (SE_Pl_MagicRecoverEffect00)

// Le as configuracoes do F1 (aba do mod no Mods tab). Valor ausente mantem o padrao de stamina.ts.
function num(id: string, fallback: number): number {
  const v = Number(settings.get(id as never));
  return Number.isFinite(v) ? v : fallback;
}
function flag(id: string): boolean {
  return settings.get(id as never) === true;
}

// Aparencia lida das opcoes: estilo, cores, ocultar por inatividade e ajuste fino de posicao.
const BAR_H_SIMPLE = 9;   // barra unica do estilo Simplificado (mais fina que os 17 px dos segmentos)
const PRESET_COLORS = ["#ffd45e", "#91d7ff", "#f07d82"];   // Amarelo (padrao), Azul, Vermelho; o indice 3 e o Custom
const DEFAULT_NORMAL = "#ffd45e";   // amarelo: padrao e fallback de HEX invalido na cor da estamina
const DEFAULT_BOOST = "#8838ff";
function validHex(v: unknown, fallback: string): string {
  // so #RRGGBB: 7 caracteres exatos; qualquer outra coisa cai no padrao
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
  version: 0,   // muda a cada leitura: o desenho refaz a imagem quando as cores mudam
};

// Velocidade de Link (m/s): horizontal e total. null se a API nao der a velocidade.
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
  // aparencia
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

// Troca condicional das recompensas de skulltulas:
// sem a Agony Stone, a recompensa que entrega a gema e substituida por uma rupia roxa,
// e a recompensa de rupia dourada (100 skulltulas) passa a entregar a Agony Stone.
// Assim que a gema entra no inventario, as regras sao removidas e o jogo volta ao normal.
type RewardSwapRule = ReturnType<typeof rewards.add>;
let rewardSwapTwenty: RewardSwapRule | null = null;
let rewardSwapHundred: RewardSwapRule | null = null;
let rewardSwapState: "unknown" | "without_agony" | "with_agony" = "unknown";

function enableRewardSwap(): void {
  // Guarda cada regra separadamente para que uma falha parcial possa ser corrigida
  // na proxima verificacao sem duplicar a regra que ja foi criada.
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
    // Tenta novamente na proxima verificacao.
  }
});

// Presets de balanceamento: 0 Violent, 1 Defensive, 2 Balanced (padrao), 3 Custom.
// Custom guarda os valores do jogador no armazenamento do perfil e os recarrega ao ser escolhido.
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
    // valor guardado ilegivel: volta ao Balanced
  }
  return out;
}
function saveCustom(vals: Record<string, number>): void {
  try {
    profile.set(CUSTOM_KEY, JSON.stringify(vals));
  } catch (_e) {
    // O armazenamento pode falhar sem interromper o mod.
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
  if (e.by !== "player" || applyingPreset) return;   // so o que o jogador muda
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
  const live = liveBalance();   // ja inclui o valor que o jogador acabou de mudar
  if (preset === 3) {
    saveCustom(live);
    return;
  }
  // Mudou um valor com um preset escolhido: o Custom parte dos valores do preset se ainda for o Balanced,
  // senao parte dos valores que o jogador ja tinha; so o campo alterado recebe o valor novo.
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

// Bloqueio: enquanto a barra estiver zerada, os botoes de acao nao chegam ao jogo.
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
    // Com a barra zerada, libera A apenas se Link estiver carregando algo: ele precisa poder arremessar.
    const allowForcedLiftThrow = carryingObject && b === "a";
    // Na parede sem estamina, so B passa (soltar a parede).
    const allowWallRelease = wallLockedNow && b === "b";
    const denied = lockedNow && !allowForcedLiftThrow && !allowWallRelease;
    if (edge) {
      if (denied) denyClock = st.clock;
    }
    if (denied) draft.buttons[b] = false;
  }
  // A mira do arco/estilingue depende do botão real, não apenas da animação transitória.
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

// Oscilacao cossenoidal entre 0 e 1: transicoes suaves, sem alternancia abrupta.
// A fase percorre dois meios-ciclos para ir da cor escura a clara e voltar.
function smoothWave(phase: number): number {
  const p = ((phase % 2) + 2) % 2;
  return (1 - Math.cos(Math.PI * p)) / 2;
}
function smoothStep(value: number): number {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

// Todos os pulsos da barra usam mistura de cores. Poe acelera ao fim do timer;
// Reward Boost mantem o ciclo lento. Avisos e exaustao tambem fazem crossfade.
function currentBarFill(): string {
  if (st.boost || st.poe > 0) {
    // Comeca na cor principal (como antes), suaviza ate a sombra e retorna sem saltos.
    return mixHex(view.boostDark, view.boostLight, 1 - smoothWave(boostBlinkPhase));
  }

  const holdTint = st.holding ? mixHex(view.normalDark, view.normal, pulse(st)) : view.normal;
  const normalFill = mixHex(holdTint, mixHex(COLOR_RED_DARK, COLOR_RED_LIGHT, pulse(st)), st.redness);

  const deniedFor = st.clock - denyClock;
  if (deniedFor >= 0 && deniedFor < DENY_TIME) {
    // Inicia e termina com fade para evitar um salto quando o aviso aparece/desaparece.
    const fadeIn = smoothStep(deniedFor / 0.07);
    const fadeOut = smoothStep((DENY_TIME - deniedFor) / 0.14);
    const amount = smoothWave(deniedFor / FAST_HALF) * fadeIn * fadeOut;
    return mixHex(normalFill, COLOR_RED_LIGHT, amount);
  }

  // Sprint cobrando (inimigo perto): pisca entre a cor escura e a cor da barra, no ritmo lento.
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
  const oy = (BAR_H - H) / 2;   // o canvas tem sempre a altura cheia; o simplificado fica centralizado nele
  if (view.simple) {
    // Estilo simplificado: uma barra so, com o mesmo realce e sombra de um segmento grande.
    const fillW = Math.max(0, st.current * SEG_W - 2);
    const lightS = mixHex(fill, "#ffffff", 0.45);
    const darkS = mixHex(fill, "#000000", 0.4);
    d.rect({ x: 0, y: oy, w: capW, h: H, fill: "#1a1a1a" });
    if (fillW > 0) {
      d.rect({ x: 1, y: oy + 1, w: fillW, h: H - 2, fill });              // corpo da barra
      d.rect({ x: 1, y: oy + 1, w: fillW, h: 2, fill: lightS });          // topo claro
      d.rect({ x: 1, y: oy + 1, w: 1, h: H - 2, fill: lightS });          // esquerda clara
      d.rect({ x: 1, y: oy + H - 3, w: fillW, h: 2, fill: darkS });       // base escura
      d.rect({ x: fillW, y: oy + 1, w: 1, h: H - 2, fill: darkS });       // direita escura
    }
    d.rect({ x: 0, y: oy, w: capW, h: H, stroke: "#000000", lineWidth: 1 });
    return;
  }
  d.rect({ x: 0, y: 0, w: capW, h: H, fill: "#1a1a1a" });
  d.rect({ x: 1, y: 1, w: Math.max(0, st.current * SEG_W - 2), h: H - 2, fill });
  // Biselado por segmento: realce claro em cima e a esquerda, sombra escura embaixo e a direita.
  const light = mixHex(fill, "#ffffff", 0.45);
  const dark = mixHex(fill, "#000000", 0.4);
  const fillEnd = st.current * SEG_W - 1;
  for (let i = 0; i < st.capacity; i++) {
    const x0 = i * SEG_W + 1;
    const sw = Math.min(SEG_W - 2, fillEnd - x0);
    if (sw <= 0) break;
    d.rect({ x: x0, y: 1, w: sw, h: 2, fill: light });                  // topo claro
    d.rect({ x: x0, y: 1, w: 1, h: H - 2, fill: light });           // esquerda clara
    d.rect({ x: x0, y: H - 3, w: sw, h: 2, fill: dark });           // base escura
    d.rect({ x: x0 + sw - 1, y: 1, w: 1, h: H - 2, fill: dark });   // direita escura
  }
  // separadores de segmento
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

// Posicoes de HUD para resolucoes conhecidas, em pixels virtuais a partir do canto superior esquerdo.
type Profile = { w: number; h: number; x: number; y: number };
const PROFILES: Profile[] = [
  { w: 2560, h: 1080, x: 86, y: 137 },
  { w: 1920, h: 1080, x: 86, y: 137 },
  { w: 2048, h: 1152, x: 86, y: 137 },
];

// Seleciona a posicao configurada para a resolucao ou proporcao da tela.
function profileFor(sc: Screen): { x: number; y: number } | null {
  const exact = PROFILES.find((p) => p.w === sc.width && p.h === sc.height);
  if (exact) return { x: exact.x, y: exact.y };
  const aspect = sc.width / sc.height;
  if (aspect >= 2.2) return { x: PROFILES[0].x, y: PROFILES[0].y };
  if (Math.abs(aspect - 16 / 9) < 0.05) return { x: PROFILES[1].x, y: PROFILES[1].y };
  return null;
}

// Calcula a posicao da barra a partir da resolucao detectada.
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

let pos: Pt | null = null;   // posicao da barra para a resolucao atual (calculada uma vez)

function Stamina() {
  const up = useGame(() => (dpadIconAnchor ? dpadIconAnchor("dpadUp") : null), anchorEq);
  // Posicao a desenhar: acima do D-pad quando ele existe; senao, a ultima conhecida; senao, a da tela.
  const sc = screenFn ? screenFn() : null;
  const vw = sc ? sc.width / sc.scale : null;
  if (HAS_DPAD && up) {
    lastPos = placeBar(up, vw);
  }
  // Posicao calculada uma vez por resolucao: recalcula so quando a resolucao (ou a escala) muda.
  if (!HAS_DPAD || !up) {
    if (sc) {
      const rkey = `${sc.width}x${sc.height}@${sc.scale}`;
      if (rkey !== lastScreenKey) {
        lastScreenKey = rkey;
        pos = screenPos(sc);
      }
    }
  }
  const adj = useGame(() => ({ x: view.adjX, y: view.adjY }), anchorEq);   // o ajuste fino aparece na hora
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
          setBoost(st, false); // falha na consulta: comportamento normal, nunca concede boost por engano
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
        const halfCycle = 0.15 + 0.45 * remaining; // 0,60 s no inicio -> 0,15 s no final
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
      // Esquiva repetida: a animacao volta a SideStep depois de SideStepLand sem mudar o comportamento.
      let bodyName = "";
      let voiceEmpty = true;
      for (const slot of slots) {
        if (slot.slot === animSlots.body) bodyName = slot.name ?? "";
        else if (slot.slot === animSlots.voice) voiceEmpty = !slot.name;
      }
      // Custos de ações identificadas pelas animações do Link.
      const entered = bodyName !== prevBodyName;
      const voiceName = slots.find((slot) => slot.slot === animSlots.voice)?.name ?? "";
      // WeaponEquipOff dura poucos frames; memoriza a evidencia antes dos polls de inventario.
      if (bodyName === "WeaponEquipOff" || slots.some((slot) => slot.name === "WeaponEquipOff" || slot.name === "WeaponEquipOffUpper")) {
        lastWeaponEquipOffAt = st.clock;
      }
      // Inventario de bombas e Bombchus: queda inicia o hold; retorno com WeaponEquipOff encerra.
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
          // Uma falha temporaria sera tentada novamente no proximo poll.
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
          // Uma falha temporaria sera tentada novamente no proximo poll.
        }
      }
      const hammerActive = voiceName.startsWith("VoiceHammerAttack");
      setPerHitWeapon(hammerActive);

      const liftInfo = li as (typeof li & { lift?: unknown }) | null;
      const carryingNow = Boolean(liftInfo?.lift);

      wallLockedNow = false;
      if (inPlay && !st.boost && st.poe <= 0) {
        // Arco e estilingue: custo ligado ao ESTADO do Link (nome do corpo), nao ao botao.
        // Regras em src/ranged.ts: 1 por tiro; mira segurada: 1 aos 0,6 s e depois 1/s.
        for (const ev of rangedBow.update(st.clock, bodyName)) applyRangedEvent(st, ev);

        // Golpe de giro (ChargeAttack / ChargeAttackReverse) sem carregamento visto antes: cobra 3.
        // Com carregamento visto, segue a regra do carregar (4 + 1/s) e o golpe nao cobra de novo.
        if (behaviour === "Charge") lastChargeBehaviourAt = st.clock;
        if (entered && (bodyName === "ChargeAttack" || bodyName === "ChargeAttackReverse")) {
          const charged = behaviour === "Charge" || st.clock - lastChargeBehaviourAt <= CHARGE_RECENT;
          if (!charged) spendSegments(st, attackNoChargeCost);
        }

        // Escalada: 1 segmento por segundo SO enquanto Link se move na parede (ClimbMove).
        // Parado na parede nao gasta; o pulo na parede paga o mesmo que um pulo normal.
        const sp = linkSpeed();
        if (behaviour === "Climb" && bodyName === "ClimbMove" && (sp?.total ?? 0) > CLIMB_MOVE_MIN) {
          spendSegments(st, climbCostPerSecond * frame.dt);
        }
        // Pulo na parede: mesmo custo do pulo normal. Detecta pela entrada no corpo OU pela voz do pulo,
        // porque pulos seguidos podem nao trocar o corpo. O intervalo de 0,25 s junta a entrada no corpo
        // e a voz do mesmo pulo (mesmo quadro), sem bloquear pulos seguidos (~0,43 s).
        const climbJumpStart = (entered && bodyName === "ClimbJump") || (voiceName === "VoiceClimbJump" && voiceName !== prevVoiceName);
        if (climbJumpStart && st.clock - lastClimbJumpAt > 0.25) {
          lastClimbJumpAt = st.clock;
          spendSegments(st, cfg.cost.jump);
        }
        // Sem estamina na parede: solta automaticamente (B). Enquanto isso o analogico fica travado.
        wallLockedNow = st.locked && behaviour === "Climb" && bodyName.startsWith("Climb");
        wallLockedTime = wallLockedNow ? wallLockedTime + frame.dt : 0;
        if (wallLockedNow && wallLockedTime >= WALL_RELEASE_DELAY && !wallReleaseSent) {
          wallReleaseSent = true;
          try { press("b", { seconds: 0.1 }); } catch (_e) { /* tenta de novo na proxima troca */ }
        }
        if (!wallLockedNow) wallReleaseSent = false;

        // Escudo hylian: cada bloqueio detectado (corpo CrouchGuardFailHit) cobra 1.
        if (entered && bodyName === "CrouchGuardFailHit") spendSegments(st, hylianGuardCost);

        // Sprint (toggle no F1): so depois de rolar e andar rapido (botao de rolar segurado).
        // Mirar nunca conta. A sessao continua enquanto a velocidade ficar alta.
        if (entered && bodyName === "Rolling") rollStartedAt = st.clock;
        const aiming = (behaviour ?? "").startsWith("LockOn") || rangedBow.isDraining();
        // Pulo, degrau e queda durante o sprint nao encerram a sessao.
        const airborne = behaviour === "Jump" || behaviour === "Land" || behaviour === "Fall" || bodyName === "Jump" || bodyName === "Land" || bodyName === "Fall";
        const onFoot = behaviour === "Walk" && bodyName === "Move";
        const walking = !aiming && sp !== null && (onFoot || (sprintActive && airborne));
        const horiz = sp?.horiz ?? 0;
        // Sessao: comeca com rolar + andar rapido e continua enquanto a velocidade ficar alta.
        // Quedas curtas de velocidade (obstaculos) so encerram a sessao depois de SPRINT_GRACE.
        if (!sprintCostEnabled || !walking || horiz < SPRINT_STOP) {
          sprintActive = false;
        } else if (horiz >= SPRINT_SPEED && (sprintActive || st.clock - rollStartedAt <= SPRINT_ROLL_WINDOW)) {
          sprintActive = true;
          sprintFastAt = st.clock;
        } else if (sprintActive && horiz >= SPRINT_KEEP) {
          sprintFastAt = st.clock;
        }
        if (sprintActive && st.clock - sprintFastAt > SPRINT_GRACE) sprintActive = false;
        // Cobra so com inimigo perto (consulta a cada 0,15 s, so enquanto o sprint esta ativo).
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

        // Bumerangue: apenas o lançamento tem custo. HoldItem foi removido por não ser confiável.
        if (entered && bodyName === "BoomerangThrow") spendSegments(st, boomerangCost);

        // Hookshot: cobra somente no início do disparo.
        if (entered && bodyName === "HookshotShoot") spendSegments(st, hookshotCost);

        // LiftUp inicia uma sessão persistente: drena 1/s mesmo depois que a
        // animação muda para Wait. A sessão só termina ao detectar LiftThrow.
        if (entered && bodyName === "LiftUp" && !liftDrainActive) {
          startExternalHold(st, liftStartCost, 0);
          liftDrainActive = true;
          heldLifeLast = null;
        }
        // Se um boost limpou o estado interno da drenagem, retoma sem cobrar a entrada novamente.
        if (liftDrainActive && !st.holding) {
          startExternalHold(st, 0, 0);
        }

        // Martelo: 1 golpe = uma subida da voz de martelo (o corpo CutS1 pode continuar igual entre
        // golpes, por isso nao usamos a mudanca de corpo). Vertical 4 segmentos; horizontal 3.
        if (hammerActive && voiceName !== prevVoiceName) {
          const horizontal = voiceName === "VoiceHammerAttackHorizontal";
          spendSegments(st, horizontal ? hammerHorizontalCost : hammerVerticalCost);
        }
        // Deku Stick: cobra quando o corpo avanca entre CutS1/CutS2/CutS3
        // durante BasicAttack. Alguns golpes repetem o mesmo corpo CutS1; nesses
        // casos a voz de ataque reaparece sem uma nova transicao de corpo.
        // Na espada, a voz de ataque surge durante Charge antes de BasicAttack,
        // entao a condicao adicional abaixo nao duplica a cobranca da espada.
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
      // Item na mao continua ativo ao trocar de item/abrir inventario; termina por LiftPut/LiftThrow,
      // dano, retorno confirmado ao inventario, explosao da bomba ou boost.
      if (heldItemActive && st.boost) {
        endItemHold(st, heldItemKind as HeldInventoryItem);
      }
      // LiftThrow encerra qualquer sessao de objeto na mao, inclusive durante um boost.
      if (bodyName === "LiftThrow") {
        if (heldItemActive) endItemHold(st, heldItemKind as HeldInventoryItem);
        if (liftDrainActive) {
          stopExternalHold(st);
          liftDrainActive = false;
          heldLifeLast = null;
        }
        if (inPlay && entered) spendSegments(st, liftThrowCost);
      }
      // LiftPut encerra tanto os itens do inventario quanto os objetos genericos (pedras,
      // galinhas etc.) iniciados por LiftUp. Nao custa estamina.
      if (bodyName === "LiftPut" && entered && (heldItemActive || liftDrainActive)) {
        if (heldItemActive) endItemHold(st, heldItemKind as HeldInventoryItem);
        if (liftDrainActive) {
          stopExternalHold(st);
          liftDrainActive = false;
          heldLifeLast = null;
        }
      }
      // Dano: actors.damaged ainda nao existe nesta versao da API. Enquanto Link segura
      // qualquer objeto, compara a vida a cada frame; uma queda encerra a sessao imediatamente.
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
          // A leitura da vida sera repetida no proximo quadro.
        }
      } else {
        heldLifeLast = null;
      }
      // Associa a bomba mais proxima ao Link durante o hold.
      // O limite curto evita associar uma bomba que esteja em outra parte da sala.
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
          // A associacao sera tentada novamente enquanto a bomba estiver na mao.
        }
      }
      // O objeto permanece considerado carregado até LiftThrow, mesmo que li.lift seja null.
      carryingObject = Boolean((carryingNow || bodyName === "LiftUp" || liftDrainActive) && bodyName !== "LiftThrow");

      // Entrada numa animacao de esquiva vinda de outra animacao (ex.: SideStepLand -> SideStep, ou -> BackFlip).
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

      // Transicao de bloqueio: liga/desliga a regra que cancela as animacoes de voz do jogo.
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

      // Fadiga: parado por alguns segundos enquanto a barra sobe a partir de zero.
      // A fadiga e um toque de voz curto: enquanto o Link ficar parado e exausto, ela e reaplicada
      // sempre que o slot de voz estiver vazio (o jogo a repete no HP critico do mesmo jeito).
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



      // Usa a cor final como parte da chave: a barra redesenha quando um canal RGB realmente muda,
      // sem limitar os fades a poucos passos visiveis.
      const fill = currentBarFill();
      // Ocultar por inatividade: aparece quando a estamina muda, e some depois de show_seconds parada.
      if (st.current !== lastCurrent || st.poe > 0 || st.locked || st.holding) lastActiveClock = st.clock;
      lastCurrent = st.current;
      const visible = !view.hideAlways && (!view.hideIdle || st.clock - lastActiveClock < view.showSeconds || st.poe > 0 || st.locked || st.holding);
      const key = `${mode}|${Math.round(st.current * SEG_W)}|${Math.round(st.capacity * SEG_W)}|${fill}|${view.version}|${view.simple}|${visible}`;
      if (key !== lastKey) {
        lastKey = key;
        paint(inPlay && visible, fill);
      }
    } catch (_e) {
      // Um erro isolado no quadro nao interrompe os quadros seguintes.
    }
  });
  // Raiz fixa no canto superior esquerdo (stack: false): a posicao vem por translate, sem o empilhamento do HUD.
  if (HAS_DPAD) {
    return h(Box, { style: { translate: { x: at.x, y: at.y } } },
      h(Canvas, { canvas, style: { size: { width: BAR_W, height: BAR_H } } }),
    );
  }
  // Sem dpadIconAnchor: a mesma posicao por tela, com a margem do HUD (96) como origem.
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



