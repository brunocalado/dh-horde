# Unreleased

- [Breaking][Changed] Requires Daggerheart 2.14.1 or later. Earlier system versions are not supported.
- [Changed] The tokens of a horde larger than Medium become Medium (one square) when it is multiplied, so they no longer overlap. Dissolving the horde gives the remaining token its original size back. To use another size, set the token to Custom in its own configuration before multiplying.
- [Fixed] An area heal that hits several tokens of the same horde posts its chat summary again on Daggerheart 2.14. It failed with an error, and no target of the roll got a summary or an Undo button.
- [Fixed] Tokens that come back when a horde is healed no longer land on top of members that are still on the map.
- [Fixed] Move All no longer sends two tokens to the same cell when something blocks the way, or when it is pressed again.
- [Fixed] New horde tokens start from the leader's cell instead of half a cell away from it.
- [Fixed] Move Close and Move Far walk around walls. The tokens went in a straight line, stopped at the first wall and could end up on top of each other.
- [Fixed] Multiplying a horde next to a wall keeps the copies on the leader's side. They go past the wall only when there is no room left on that side.

# 0.0.8

- [Fixed] An area attack whose action comes from a compendium again counts once per horde on Daggerheart 2.12, instead of once per token hit.

# 0.0.7

### Added
- **Localization.** Every user-visible string now comes from `lang/en.json`: the settings menu, window titles, HUD and dashboard labels, tooltips, the dissolve dialog and notifications. Translations can be added as new language files.

### Changed
- Notifications keep the module name as a fixed prefix.

### Fixed
- **Horde members no longer end up with different HP, and tokens no longer fall out of their group.** Every group change (stat sync, kills, regeneration, member loss, multiply, dissolve, and promote/remove in the dashboard) now runs in one serial queue, and the group record stores the horde's HP and Stress as its single source of truth. Only the active GM reacts to document events, so two connected GMs no longer both act. Groups saved by earlier versions are not migrated: dissolve and multiply them again.
- **Healed hordes regenerate with the right HP.** Regenerated copies used to be cloned from a snapshot of the leader and join the group only after their animation ended, so damage landing in that window left some members with different HP. They are now created with the horde's current HP and Stress and join the group at once.
- **An area attack that hits several tokens of the same horde now marks the horde's HP once**, instead of once per token. Separate attacks still add up.
- The leader's name in the dissolve dialog is now HTML-escaped.

# 0.0.6

- https://github.com/brunocalado/dh-horde/issues/3
- Requires Daggerheart 2.10.5 or later. Earlier system versions are not supported.

### Fixed
- **Multiply** no longer fails with *"Token actor is missing hordeHp or hitPoints.max values"*. Daggerheart 2.10 moved the Horde HP field from `system.hordeHp` to the per-type submodel `system.typeData.hordeHP`, so the module was reading a value that no longer exists. Damage and healing were silently broken by the same change: marking HP no longer removed tokens and clearing HP no longer regenerated them. All three now read `system.typeData.hordeHP`.
- **Multiply** now creates exactly `hordeHP × remaining HP` tokens, counting the origin token. Previously it created that many *copies* and then added the origin, so every horde started one token above its maximum size and its first heal was cut short by the regeneration cap. A horde worth a single token now forms a one-member group instead of warning *"Could not place any horde copies"*.

# 0.0.5

- https://github.com/brunocalado/dh-horde/issues/2

### Added
- **Gridless scenes are now supported.** Multiply, Move Close, Move Far and Move All all work on scenes whose Grid Type is set to *Gridless*. Foundry's `GridlessGrid` treats a grid offset as a raw pixel coordinate — `getTopLeftPoint({i, j})` returns `{x: j, y: i}` — and its `getSnappedPoint()` is a no-op, so the module's cell math used to collapse the whole horde into the top-left corner of the map. Placement now runs on an internal lattice of one `grid.size` square per cell, aligned to the leader (or target) token so the horde forms flush around it. Square grid behaviour is unchanged. Hexagonal grids are still not supported.

### Changed
- **Move Close** and **Move Far** distances are now derived from the scene's own distance units (30 and 60) instead of a hardcoded 6 and 12 cells. Scenes using the standard 5 ft grid behave exactly as before; scenes configured with a different grid scale now advance the horde by the intended distance.

# 0.0.4

### Fixed
- **Multiply** now uses the actor's current remaining HP (`hitPoints.max - hitPoints.value`) instead of always using `hitPoints.max`. A damaged horde token is expanded into the correct number of copies rather than the full horde size.
- **Multiply** tokens are now placed perfectly on the grid around the leader, regardless of the scene's grid offset. Previously, cell-to-pixel conversion used `cellIndex × gridSize`, which is only correct when the grid starts at pixel (0, 0). Scenes with a non-zero grid offset caused positions to be snapped to the wrong cell (off by one in unpredictable directions). All cell-to-pixel conversions now use `canvas.grid.getTopLeftPoint()`, which correctly accounts for the offset. The same fix applies to Move All and Close/Far movement.

# 0.0.3

- v14 only

### Fixed
- **Multiply** no longer crashes with `Cannot read properties of undefined (reading 'TOP_LEFT_VERTEX')`. `foundry.CONST.GRID_SNAPPING_MODE` was relocated in Foundry V14.364; the snap helper now falls back through `foundry.grid.BaseGrid.SNAPPING_MODES` and then the raw bitmask value (`1`) so token placement works regardless of build.
