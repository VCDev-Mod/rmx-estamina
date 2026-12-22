# Changelog

## 1.7.5
- Limpeza de código sem mudança de lógica: `playerState()` lido uma vez por frame e reaproveitado; removidos os casts `as any` do bloco de associação da bomba; `RangedSets` deixou de ser exportado.

## 1.7.4
- Comentários do código traduzidos para inglês (sem mudança de lógica).

## 1.7.3
- Sons novos (sem copyright): exaustão, alarme crítico, Poe e estamina cheia (WAV, formato exigido pela API de áudio).
- Alarme crítico igualado ao volume do estamina cheio; exaustão +1 dB.

## 1.7.2
- Troca dos sons do jogo pelos sons novos nos eventos de crítico, exaustão, saída da exaustão e início do Poe.

## 1.7.1
- Opções de custo novas (escalada, escudo hylian, giro sem carregamento, sprint) integradas aos presets do F1.

## 1.7.0
- Versão final: código limpo, sem depuração e sem variáveis não usadas. Lógica igual à 1.6.6.

## 1.6.6
- Sprint só cobra com inimigo (Enemy_*) dentro da distância configurável (padrão 8 m).

## 1.6.5
- Sprint continua ao passar por obstáculos (pulo, degrau, queda) com tolerância de 1 s; piscar na cor da barra.

## 1.6.4
- Escalada sem estamina solta a parede após 2 s; sprint não fica preso ligado ao sair do jogo.

## 1.6.3
- Pulos seguidos na parede cobram; escalada sem estamina com velocidade reduzida (sem travar); piscar no sprint.

## 1.6.2
- Mira com movimento não cobra mais (só o corpo de puxar a corda inicia sessão do arco/estilingue).

## 1.6.1
- Sprint depois de rolar; escalada cobra só ao mover; soltura automática da parede com B.

## 1.6.0
- Custos novos: escalada (1/s), escudo hylian (1 por bloqueio), giro sem carregamento (3), sprint (opcional).

## 1.5.9
- Opções de custo no F1 com presets (Violent, Defensive, Balanced).

## 1.5.0
- Martelo: 4 segmentos vertical, 3 horizontal, por golpe (contado pela voz).
