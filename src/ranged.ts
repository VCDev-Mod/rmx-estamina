// Mira de arco e estilingue ligada ao ESTADO DO LINK (nome do corpo na animacao),
// nunca ao botao pressionado. Assim funciona com qualquer perfil de controle.
//
// Regras (definidas pelo Elias):
// - Cada tiro custa 1 segmento.
// - Segurar a mira com a corda puxada: ao completar RANGED_HOLD_DELAY segundos no
//   estado de mira, cobra 1 e drena 1 segmento/s ate sair do estado de mira.
// - Se o tiro acontece antes disso, a cobranca do tiro e a unica (1).
// - Uma mira que termina sem tiro e antes do atraso nao cobra nada.
// - Um tiro so e cobrado uma vez: se a sessao ja pagou (mira longa), o tiro nao cobra de novo.
//
// Este modulo nao importa nada do Longshot: so decide e devolve eventos. O main.ts aplica os custos.

const RANGED_HOLD_DELAY = 0.6;

export type RangedEvent =
  | { type: "hold-start" }                          // 0,6 s de mira: cobra 1 e comeca a drenar
  | { type: "shot"; charged: boolean }               // tiro; charged=true quando precisa cobrar 1 agora
  | { type: "drain-stop" };

export interface RangedSets {
  readonly charge: readonly string[];   // nomes de corpo que representam "mirando com a corda puxada"
  readonly shoot: readonly string[];    // nomes de corpo do disparo
  // v1.4.0: corpos que mantem a mira viva enquanto o Link anda mirando (LockOnMove).
  // Sem eles, andar com a mira cancelava a sessao e a cobranca comecava de novo.
  readonly aimMove?: readonly string[];
  // v1.4.2: corpos de desvio e pulo feitos mirando (SideStep, Jump...). Mantem a sessao e a drenagem
  // viva, mas nunca inicia uma sessao: o custo do desvio/pulo e cobrado pelo motor de estamina.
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

  // Zera o estado (ex.: fora de jogo, Poe ou boost). Nao gera eventos.
  reset(): void {
    this.lastBody = "";
    this.sessionStart = null;
    this.paid = false;
    this.draining = false;
  }

  // Recebe o corpo atual a cada frame com o tempo do jogo. Devolve os eventos desta atualizacao.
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

    // Sessao so comeca com o corpo de carregar (BowCharge/SlingshotCharge). LockOnMove sozinho
    // (mira da espada andando, ou so travar o alvo) nunca inicia sessao: v1.5.9 cobrava aqui.
    if (entered && isCharge && this.sessionStart === null) {
      this.sessionStart = t;
      this.paid = false;
    }

    // Mira segurada: ao completar o atraso, cobra 1 uma vez e comeca a drenagem.
    if ((isCharge || isAimMove || isSustain) && this.sessionStart !== null && !this.paid && t - this.sessionStart >= RANGED_HOLD_DELAY) {
      this.paid = true;
      this.draining = true;
      out.push({ type: "hold-start" });
    }

    // Tiro: entrada no estado de disparo.
    if (entered && isShoot) {
      if (this.sessionStart !== null) {
        // Tiro de uma sessao de mira.
        out.push({ type: "shot", charged: !this.paid });
        if (this.draining) {
          this.draining = false;
          out.push({ type: "drain-stop" });
        }
        this.sessionStart = null;
        this.paid = false;
      } else {
        // Tiro sem sessao de mira registrada: cobra 1 (uma vez, no tiro).
        out.push({ type: "shot", charged: true });
      }
    }

    // Saiu da mira sem atirar: cancela. Nao cobra nada alem do que ja foi pago.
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

// Conjuntos de nomes de corpo usados pelo mod.
// Arco e estilingue usam um tracker compartilhado. O estilingue apresenta os mesmos
// corpos do arco (BowCharge, BowShoot, LockOnMove); nomes proprios do estilingue nunca apareceram.
// Dois trackers sobre os mesmos corpos cobravam duas vezes. As regras sao iguais para os dois.
export const BOW_SETS: RangedSets = {
  charge: ["BowCharge", "SlingshotCharge", "SlingShotCharge"],
  shoot: ["BowShoot", "SlingshotShoot", "SlingShotShoot"],
  aimMove: ["LockOnMove"],
  sustain: ["SideStep", "SideStepLand", "BackFlip", "Jump", "Land"],
};
