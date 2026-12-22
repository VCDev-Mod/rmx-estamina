# RMX-Stamina — v1.7.1

A configurable stamina system for Longshot, with a segmented HUD bar, action costs, continuous drains, exhaustion handling, Poe Boost, and Agony Stone Reward Boost.

## Requirements

- A working Longshot installation.
- RMX-Stamina uses Longshot script, state, actor, audio, input, storage, and reward-rule APIs. API availability can vary between Longshot releases; keeping Longshot up to date is recommended.

## Installation

1. Close the game.
2. Open the Longshot Launcher and select the profile or mod pack where you want to install the mod.
3. Open **Mods** → **Add mods** → **Add a file**.
4. Select the RMX-Stamina ZIP. Do not extract it first.
5. Enable **RMX-Stamina** and launch the game.

For manual installation, extract the ZIP and copy the `local~rmx-stamina` folder into the launcher's mods folder.

### Sounds

The alert sounds in `sounds/` are free sound effects without copyright, converted to WAV for the Longshot audio API. They are included with the mod, so no extra files are needed.

## Features

- 16-segment stamina bar, scaling from 8 to 16 segments with Gold Skulltulas.
- Normal and simplified HUD styles, color and position adjustments, and idle visibility options.
- Configurable costs for dodging, attacks, jumping, guarding, sword charging, Boomerang, Hookshot, lifting/throwing objects, and vertical/horizontal hammer hits.
- Violent, Defensive, Balanced, and Custom balance presets.
- Bow and slingshot: aiming and shots consume stamina; holding aim drains stamina continuously.
- Boomerang and Hookshot: stamina is charged when launched.
- Hammer: vertical and horizontal hits have separate configurable stamina costs.
- Boomerang, Hookshot, and lifted-object start/throw costs are configurable in the Longshot F1 settings.
- Deku Stick: detected combo hits consume the configured attack cost.
- Lifted objects, bombs, and Bombchus: stamina drains while held and the drain ends when the item is put down, thrown, returned, Link takes damage, or a held bomb explodes.
- Exhaustion limits action buttons and movement until stamina recovers. Link can still throw a carried object while exhausted.
- Poe Boost grants 10 seconds of stamina immunity after Link regains control.
- Agony Stone Reward Boost grants infinite stamina while the stone is equipped. Detection supports child and adult Link.
- Before obtaining the Agony Stone, the 20-Skulltula and 100-Skulltula rewards are temporarily swapped; the temporary rules are removed after the stone is obtained.
- Audio and visual alerts for low stamina and exhaustion.
- Climbing: costs 1 segment per second while moving on a wall; a wall jump costs the same as a normal jump. Without stamina, climbing slows down for 2 seconds and then releases the wall automatically (B).
- Hylian Shield (crouched guard): costs 1 segment per block. The common shield block keeps its own cost.
- Sprint (optional, off by default): after a roll followed by fast running, sprint costs stamina per second only while an enemy is within the configured range. The bar blinks in the bar color while sprint is charging.
- Attacks without a charge (spin and reverse attacks): cost 3 segments when not preceded by a sword charge.
- Bow and slingshot: aiming while moving does not spend stamina unless the bow is drawn.
- All of the above costs are configurable in the Longshot F1 settings and included in the balance presets.

## Settings

The RMX-Stamina settings page in Longshot includes:

- HUD position, visibility, style, and color.
- Boost color and optional custom HEX color.
- Reward Boost activation.
- Balance preset, stamina costs, and regeneration settings.

## License

MIT. See `LICENSE`.

## Updating or uninstalling

To update, close the game and import the new ZIP through the launcher's **Mods** tab. To uninstall, disable or remove RMX-Stamina from that tab. Avoid changing mod files while the game is running.

We recommend backing up save files before installing or updating mods.
