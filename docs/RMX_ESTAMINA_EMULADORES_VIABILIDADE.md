# RMX-Stamina em emuladores (Lichii e Fritchii): viabilidade

Data: 2026-12-21. Base analisada: RMX-Stamina v1.7.1.

## Conclusão curta

A v1.7.1 **não pode ser empacotada** para Lichii ou Fritchii. Ela é um mod JavaScript do Longshot, e esse runtime só existe no port nativo de PC. Nos emuladores o jogo roda o código original do Switch 2, e os mods de código são módulos nativos ARM64 (C/C++) ou patches de ExeFS. Uma versão para emulador é uma **reescrita em C/C++**, com endereços do jogo que eu não consigo obter nem testar daqui.

## O que cada plataforma é

| Nome | O que é | Roda mods JS do Longshot? |
|---|---|---|
| Longshot, Hookshot | Ports nativos de PC (recompilação), sem emulador | Longshot sim. Hookshot não |
| Lichii | Emulador experimental de Switch / Switch 2 (fork de Eglantine, Eden, yuzu, Sudachi) | Não |
| Fritchii | Emulador do remake de Ocarina of Time (Switch 2), com releases próprias | Não |

## Como mods de código funcionam nos emuladores (fontes públicas)

- Mods são pastas ExeFS/RomFS na pasta `load` do emulador, com o ID do título `0400486024DEC000`. No Fritchii: `%APPDATA%\fritchii\load\0400486024DEC000\`.
- Código novo entra como patches IPS32 (repositório de endereços do Kabosune) ou como módulos `subsdk` feitos com exlaunch (HSML).
- O HSML (MIT, v2.1.1) é um carregador de mods com menu ImGui (R3 duas vezes). Ele cita testes em Fritchii e Lichii no Windows. Cada mod é um módulo C++ que instala hooks por endereço (`HookGuest(nome, HS_MAIN + offset, detour)`) e guarda suas próprias configurações.
- Os endereços conhecidos valem para a versão 1.1.1 (v131072), com build ID principal `E0F3CCFAF50065AE4EA01EB5AEB13B1A45DA3348`. Outra build exige achar os endereços de novo.
- O ripDZL testou mods de gameplay no Lichii build 150 e no Fritchii v5.8.4.

## O que dá para portar, recurso por recurso

| Recurso do RMX-Stamina | Emulador | Observação |
|---|---|---|
| Regras de estamina (`stamina.ts`, `ranged.ts`): custos, regen, drenos, arco/estilingue, martelo, escalada, sprint | **Portável** | Lógica pura. Dá para reescrever em C++ e testar aqui com os mesmos cenários |
| Menu de opções (F1, presets, Custom) | **Possível** | Menu ImGui do HSML, com arquivo de configuração próprio. Sem o F1 do Longshot |
| Barra de estamina com 16 segmentos, cores, piscar | **Possível, com visual diferente** | Desenhada em ImGui por cima do jogo. A integração com o HUD original (lógica do SHB) exige hooks do HUD |
| Ler o estado do Link (nomes de corpo, comportamento, voz, velocidade) | **Incerto** | Não existe API pronta. Precisa de endereços do grafo de animação e da struct do Link. A documentação pública cobre só parte |
| Limitar o analógico e bloquear botões sem estamina, apertar B para soltar a parede | **Incerto** | Precisa de hook na leitura do controle. Endereços não confirmados |
| Inimigos perto (sprint) | **Incerto** | Precisa da lista de atores e seus tipos |
| Poe e boosts, troca de recompensa da Skulltula, itens | **Incerto** | Dependem de flags e eventos do jogo |
| Sons (.wav) | **Incerto** | O Longshot tem API de áudio. No emulador seria preciso um caminho próprio |

## O que eu não consigo fazer daqui

1. Não tenho o binário do jogo e você não deve me enviá-lo. Sem ele, não dá para achar nem validar endereços de hooks.
2. Não consigo executar nenhum dos emuladores, então não dá para testar nada.
3. Este ambiente tem clang com alvo AArch64, mas não tem o SDK/exlaunch nem acesso à rede para baixá-los.

Por isso, qualquer módulo que eu entregasse seria **não verificado**, e hooks errados em módulos de emulador costumam travar o jogo na inicialização.

## Caminho proposto (por etapas, cada uma testável por você)

1. **Etapa 1 (posso fazer aqui):** portar `stamina.ts` e `ranged.ts` para C++ puro, com testes que repetem os cenários já validados (arco, martelo, escalada, sprint, presets). Resultado: núcleo pronto e verificado, sem depender de endereços.
2. **Etapa 2 (precisa de você):** módulo HSML mínimo que só desenha a barra e mostra o menu, sem ler o jogo. Valida que o seu setup (emulador, build, pasta `load`) carrega o módulo.
3. **Etapa 3 (precisa de endereços):** ligar o estado do Link, os custos e o controle. Isso depende do mapa de endereços para a sua build e de logs seus, como fizemos no Longshot.

## Perguntas que decidem o caminho

- Versão do jogo e build ID da sua cópia (precisa ser 1.1.1 / `E0F3CCFA...`).
- Emulador em que você quer jogar de fato: Lichii (qual build?) ou Fritchii (qual versão?).
- Se aceita o visual de ImGui na etapa 2, ou se quer manter o HUD original (isso só vem na etapa 3).

## Fontes

- [HSML (mod loader com menu, MIT)](https://github.com/ClaudioSchmidt/hsml)
- [oot-remake-modding (mapa de endereços, patches IPS32)](https://github.com/Kabosune/oot-remake-modding)
- [ripDZL OOT-Remake-Mods (testes em Lichii build 150 e Fritchii v5.8.4)](https://github.com/ripDZL/OOT-Remake-Mods)
- [Hookshot (port nativo de PC)](https://github.com/ItsNotRexed/Hookshot)
- [Greenhook (runtime JS para Longshot 3.0.0, só Windows x64)](https://github.com/yushaer/greenhook)
- [Link's Toolbox (mods ExeFS não rodam em Longshot/Triforce)](https://github.com/losava/Links-Toolbox)
- [Lichii (Magica)](https://magica.com/news/zelda-ocarina-of-time-remake-pc-lichii-emulation)
