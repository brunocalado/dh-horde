/*!
 * Daggerheart: Horde
 * 2026 https://github.com/brunocalado
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3.
 */
import { MODULE_ID } from './constants.js';

// ─────────────────────────────────────────────────────────────────────────────
// Horde Executor — Token creation (multiply) and movement animation engine
// ─────────────────────────────────────────────────────────────────────────────

// Delay between spawning each successive copy during multiply animation (ms).
// Each token starts moving immediately after spawn; they travel concurrently.
const SPAWN_INTERVAL = 150;

// Animation duration per cell for the spawn-crawl (ms).
const SPAWN_ANIM_PER_CELL = 180;
// Maximum total animation time for the spawn-crawl (ms).
const SPAWN_ANIM_MAX = 2000;

// Animation duration per cell for Move All (ms).
const GATHER_ANIM_PER_CELL = 150;
// Maximum total animation time for Move All (ms).
const GATHER_ANIM_MAX = 3000;
// How many cells around its slot a member tries before it stays where it is.
const GATHER_MAX_SEARCH = 48;

// Fixed movement distances, expressed in the scene's own distance units (Close /
// Far). They are converted to cells at call time via unitsToCells() so a scene with
// a non-default grid distance still advances the horde the right amount — on the
// usual 5 ft scene this yields the historical 6 and 12 cells.
const CLOSE_MOVE_UNITS = 30;
const FAR_MOVE_UNITS   = 60;

// ─────────────────────────────────────────────────────────────────────────────
// Horde-specific operations
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Creates `count` copies of originToken. Each copy spawns at the origin
 * position and immediately begins animating toward its assigned spiral slot,
 * creating a visual "horde expanding outward" effect. Copies are spawned
 * one at a time with a short SPAWN_INTERVAL stagger so the expansion is
 * clearly visible rather than appearing all at once.
 *
 * Resolves as soon as every token document exists; the crawl animations are
 * returned separately so a caller holding the horde queue never waits on them.
 * Copies are created one at a time (not in one batch) to keep the staggered
 * "horde expanding" spawn; the queue is held only for the creation itself.
 *
 * @param {Token} originToken
 * @param {number} count
 * @param {object} [options]
 * @param {Set<string>} [options.excludeIds] - Token IDs to ignore during
 *        occupation checks (e.g. existing horde members during regeneration)
 * @param {object} [options.overrides] - Merged into each copy's token data,
 *        e.g. the horde's current HP as a delta
 * @returns {Promise<{ ids: string[], animations: Promise<void> }>}
 */
export async function createHordeCopies(originToken, count, { excludeIds = new Set(), overrides = {} } = {}) {
    const none = { ids: [], animations: Promise.resolve() };
    if (!canvas.ready || count <= 0) return none;

    const scene   = canvas.scene;
    const lattice = createLattice(originToken);

    const baseData = foundry.utils.mergeObject(originToken.document.toObject(), overrides, { inplace: false });
    delete baseData._id;

    const { w: lw, h: lh } = getTokenSizeInCells(originToken);
    const leaderStartRing   = Math.ceil(Math.max(lw, lh) / 2);

    const origin      = getFinalBounds(originToken);
    const leaderCell  = lattice.toCell(origin.x, origin.y);
    const leaderCellX = leaderCell.x + Math.floor(lw / 2);
    const leaderCellY = leaderCell.y + Math.floor(lh / 2);

    // ── Phase 1: Pre-compute all destination cells ──
    const spiralOffsets = generateSpiralPositions((count + excludeIds.size) * 3, leaderStartRing);
    const reservedCells = new Set([cellKey(leaderCell)]);
    const destCells     = [];

    // Reserve cells already occupied by existing horde members so new tokens
    // never stack on top of them, but still allow spiral slots past them.
    for (const id of excludeIds) {
        const tok = canvas.tokens.get(id);
        if (!tok || tok.id === originToken.id) continue;
        const { x, y } = getFinalBounds(tok);
        reservedCells.add(cellKey(lattice.toCell(x, y)));
    }

    const maxRing   = Math.max(...spiralOffsets.map(o => Math.max(Math.abs(o.x), Math.abs(o.y))));
    const reachable = getReachableCells(leaderCell, maxRing + Math.max(lw, lh), lattice);

    // Cells the copies can walk to come first. A closed room can be too small for the
    // horde, and only then do the rest go to the nearest free cells past its walls.
    for (const walkable of [true, false]) {
        for (const offset of spiralOffsets) {
            if (destCells.length >= count) break;
            const cell = { x: leaderCellX + offset.x, y: leaderCellY + offset.y };

            if (reachable.has(cellKey(cell)) !== walkable) continue;
            if (reservedCells.has(cellKey(cell))) continue;
            if (isCellOccupied(originToken, lattice.place(originToken, cell), excludeIds)) continue;

            reservedCells.add(cellKey(cell));
            destCells.push(cell);
        }
    }

    if (destCells.length === 0) return none;

    // ── Phase 2: Spawn + animate each copy sequentially with SPAWN_INTERVAL stagger ──
    const createdIds   = [];
    const movePromises = [];
    const spawnPoint   = lattice.place(originToken, leaderCell);

    for (const destCell of destCells) {
        // Create the copy at the origin position
        const [doc] = await scene.createEmbeddedDocuments('Token', [
            { ...baseData, ...spawnPoint }
        ]);

        if (!doc) continue;
        createdIds.push(doc.id);

        // Resolve the live Token object so we can call tokenDoc.move()
        const liveToken = canvas.tokens.get(doc.id);

        if (liveToken) {
            // Fire-and-forget: store the promise so we can await all at the end
            movePromises.push(spawnCrawl(liveToken, leaderCell, destCell, lattice));
        }

        // Stagger: wait before spawning the next copy
        if (destCells.indexOf(destCell) < destCells.length - 1) {
            await new Promise(r => setTimeout(r, SPAWN_INTERVAL));
        }
    }

    return { ids: createdIds, animations: Promise.all(movePromises).then(() => {}) };
}

/**
 * Animates a freshly spawned token from originCell to destCell using
 * the A* path. Uses a single move() call for a smooth slide.
 *
 * @param {Token}  token
 * @param {{x,y}}  originCell  grid-cell coords
 * @param {{x,y}}  destCell    grid-cell coords
 * @param {object} lattice     cell lattice for this operation (see createLattice)
 */
async function spawnCrawl(token, originCell, destCell, lattice) {
    const tokenDoc = token.document;
    if (!tokenDoc) return;

    const path = findPath(originCell, destCell, lattice);

    if (!path || path.length < 2) {
        // No way to walk there. A plain update would be stopped by the wall in between.
        await tokenDoc.move([lattice.place(token, destCell)], {
            method: 'api',
            showRuler: false,
            constrainOptions: { ignoreWalls: true },
            animate: false
        });
        return;
    }

    const simplified = simplifyPath(path);
    const waypoints  = simplified.slice(1).map(cell => lattice.place(token, cell));

    const duration = Math.min(SPAWN_ANIM_PER_CELL * path.length, SPAWN_ANIM_MAX);

    await tokenDoc.move(waypoints, {
        method: 'api',
        showRuler: false,
        constrainOptions: { ignoreWalls: true },
        animation: { duration }
    });
}

/**
 * Distributes memberTokens evenly across targetTokens using round-robin
 * assignment. Members are sorted by their distance to their nearest target
 * before distributing, so each target receives a roughly equal share.
 * @param {Token[]} memberTokens
 * @param {Token[]} targetTokens
 * @returns {Token[][]}
 */
function assignMembersToTargets(memberTokens, targetTokens) {
    const groups = targetTokens.map(() => []);
    const sorted = [...memberTokens].sort((a, b) => {
        const distA = Math.min(...targetTokens.map(t => Math.hypot(a.center.x - t.center.x, a.center.y - t.center.y)));
        const distB = Math.min(...targetTokens.map(t => Math.hypot(b.center.x - t.center.x, b.center.y - t.center.y)));
        return distA - distB;
    });
    sorted.forEach((member, i) => groups[i % targetTokens.length].push(member));
    return groups;
}

/**
 * Moves all horde member tokens toward one or more target tokens.
 *
 * All modes distribute the horde across multiple targets (Kill them All logic):
 * each member is assigned to its nearest target and given a unique spiral slot
 * around that target so the horde surrounds rather than stacks.
 *
 * 'all'         — Walk the full path to the spiral slot (A* + gatherToken).
 * 'close'/'far' — Walk at most maxStep cells along the A* path toward the
 *                 spiral slot, then stop. Repeated presses advance the horde.
 *
 * @param {Token[]} memberTokens  - Horde member tokens to move
 * @param {Token|Token[]} targets - Single target or array of targets
 * @param {'close'|'far'|'all'} mode
 */
export async function moveHordeTowardTarget(memberTokens, targets, mode) {
    if (!canvas.ready || memberTokens.length === 0) return;

    const targetArray = (Array.isArray(targets) ? targets : [targets]).filter(Boolean);
    if (targetArray.length === 0) return;

    // Anchored on the primary target so its surrounding ring is exact. Secondary
    // targets end up under one cell off the lattice, which is cosmetic only —
    // isCellOccupied() is a true bounding-box test, not a cell lookup.
    const lattice = createLattice(targetArray[0]);

    // Distribute members across targets by proximity
    const memberGroups = assignMembersToTargets(memberTokens, targetArray);

    // ── 'all' mode: full walk to spiral slot (mirrors gatherToTargets exactly) ──
    if (mode === 'all') {
        const allMovers    = memberGroups.flat();
        const reservedIds  = new Set(allMovers.map(t => t.id));
        const takenCells   = new Set();
        const movePromises = [];

        for (let gi = 0; gi < targetArray.length; gi++) {
            const targetToken = targetArray[gi];
            const members     = memberGroups[gi];
            if (!members || members.length === 0) continue;

            const { w: tw, h: th } = getTokenSizeInCells(targetToken);
            const startRing   = Math.ceil(Math.max(tw, th) / 2);
            const targetBounds = getFinalBounds(targetToken);
            const targetCell0 = lattice.toCell(targetBounds.x, targetBounds.y);
            const targetCellX = targetCell0.x + Math.floor(tw / 2);
            const targetCellY = targetCell0.y + Math.floor(th / 2);
            const spiralPositions = generateSpiralPositions(members.length, startRing);

            for (let i = 0; i < members.length; i++) {
                const memberToken = members[i];
                reservedIds.delete(memberToken.id);
                const targetCell = {
                    x: targetCellX + spiralPositions[i].x,
                    y: targetCellY + spiralPositions[i].y
                };
                movePromises.push(gatherToken(memberToken, targetCell, lattice, takenCells, new Set(reservedIds)));
            }
        }

        await Promise.all(movePromises);
        return;
    }

    // ── 'close' / 'far' modes: step toward spiral slot, stop after maxStep cells ──
    const maxStep = unitsToCells((mode === 'far') ? FAR_MOVE_UNITS : CLOSE_MOVE_UNITS);

    const hordeIds      = new Set(memberTokens.map(t => t.id));
    const reservedCells = new Set();

    const assignments = [];

    for (let gi = 0; gi < targetArray.length; gi++) {
        const targetToken = targetArray[gi];
        const members     = memberGroups[gi];
        if (!members || members.length === 0) continue;

        const { w: tw, h: th } = getTokenSizeInCells(targetToken);
        const startRing   = Math.ceil(Math.max(tw, th) / 2);
        const targetBounds = getFinalBounds(targetToken);
        const targetCell0 = lattice.toCell(targetBounds.x, targetBounds.y);
        const targetCellX = targetCell0.x + Math.floor(tw / 2);
        const targetCellY = targetCell0.y + Math.floor(th / 2);

        const spiralPositions = generateSpiralPositions(members.length * 4, startRing);
        const usedSlotIndices = new Set();

        for (const memberToken of members) {
            const start     = getFinalBounds(memberToken);
            const startCell = lattice.toCell(start.x, start.y);

            let bestRoute   = null;
            let bestSlotIdx = -1;

            for (let si = 0; si < spiralPositions.length; si++) {
                if (usedSlotIndices.has(si)) continue;

                const slotCell = {
                    x: targetCellX + spiralPositions[si].x,
                    y: targetCellY + spiralPositions[si].y
                };

                const path = findPath(startCell, slotCell, lattice);
                if (!path) continue;

                const stopCell = path[Math.min(path.length - 1, maxStep)];

                for (const offset of generateSpiralPositions(32, 0)) {
                    const cell = { x: stopCell.x + offset.x, y: stopCell.y + offset.y };

                    if (reservedCells.has(cellKey(cell))) continue;
                    if (isCellOccupied(memberToken, lattice.place(memberToken, cell), hordeIds)) continue;

                    // The free cell may be off the path, even on the other side of a wall.
                    const route = findPath(startCell, cell, lattice);
                    if (!route || route.length - 1 > maxStep) continue;

                    bestRoute = route;
                    break;
                }

                if (!bestRoute) continue;

                bestSlotIdx = si;
                break;
            }

            if (!bestRoute) {
                console.warn(`${MODULE_ID} | (moveHordeTowardTarget) [${memberToken.name}]: no free destination found.`);
                continue;
            }

            usedSlotIndices.add(bestSlotIdx);
            reservedCells.add(cellKey(bestRoute.at(-1)));
            assignments.push({ memberToken, route: bestRoute });
        }
    }

    // Each member follows its own path. A plain position update goes in a straight line
    // and stops at the first wall, off the grid and on top of the others that hit it.
    const instructions = {};
    for (const { memberToken, route } of assignments) {
        if (route.length < 2) continue;
        instructions[memberToken.id] = {
            waypoints: simplifyPath(route).slice(1).map(cell => lattice.place(memberToken, cell)),
            method: 'api',
            showRuler: false,
            constrainOptions: { ignoreWalls: true }
        };
    }

    if (!foundry.utils.isEmpty(instructions)) await canvas.scene.moveTokens(instructions);
}

// ─────────────────────────────────────────────────────────────────────────────
// Movement utilities
// ─────────────────────────────────────────────────────────────────────────────

async function gatherToken(memberToken, targetCellPos, lattice, takenCells, reservedIds) {
    const tokenDoc = memberToken.document;
    if (!tokenDoc) return;

    const start     = getFinalBounds(memberToken);
    const startCell = lattice.toCell(start.x, start.y);

    const candidates = generateSpiralPositions(GATHER_MAX_SEARCH, 0);

    for (const offset of candidates) {
        const goalCell = {
            x: targetCellPos.x + offset.x,
            y: targetCellPos.y + offset.y
        };

        // The other members have not moved yet when this runs, so the cells they were
        // given are only known from here.
        if (takenCells.has(cellKey(goalCell))) continue;
        if (isCellOccupied(memberToken, lattice.place(memberToken, goalCell), reservedIds)) continue;

        const path = findPath(startCell, goalCell, lattice);
        if (!path) continue;

        takenCells.add(cellKey(goalCell));
        if (path.length < 2) return; // already there

        const waypoints = simplifyPath(path).slice(1).map(cell => lattice.place(memberToken, cell));
        await tokenDoc.move(waypoints, {
            method: 'api',
            showRuler: false,
            constrainOptions: { ignoreWalls: true },
            animation: { duration: Math.min(GATHER_ANIM_PER_CELL * path.length, GATHER_ANIM_MAX) }
        });
        return;
    }

    console.warn(`${MODULE_ID} | (gatherToken) [${memberToken.name}]: no reachable free cell found within ${GATHER_MAX_SEARCH} attempts, leaving in place.`);
}

const NEIGHBOURS = [
    { x: 0, y: -1 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 },
    { x: 1, y: -1 }, { x: 1, y: 1 }, { x: -1, y: 1 }, { x: -1, y: -1 }
];

/** Whether a wall stands between the centres of two neighbouring cells. */
function isStepBlocked(from, to, lattice) {
    const half   = lattice.size / 2;
    const fromPt = lattice.toPoint(from.x, from.y);
    const toPt   = lattice.toPoint(to.x, to.y);
    return CONFIG.Canvas.polygonBackends.move.testCollision(
        { x: fromPt.x + half, y: fromPt.y + half },
        { x: toPt.x + half, y: toPt.y + half },
        { type: 'move', mode: 'any' }
    );
}

/**
 * Keys of every cell that can be walked to from startCell without going further than
 * maxRing cells away from it. One search for all of them, because asking findPath about
 * each cell behind a wall would exhaust its iterations every time.
 */
function getReachableCells(startCell, maxRing, lattice) {
    const reachable = new Set([cellKey(startCell)]);
    const queue     = [startCell];

    for (const cell of queue) {
        for (const dir of NEIGHBOURS) {
            const next = { x: cell.x + dir.x, y: cell.y + dir.y };
            if (Math.max(Math.abs(next.x - startCell.x), Math.abs(next.y - startCell.y)) > maxRing) continue;
            if (reachable.has(cellKey(next)) || isStepBlocked(cell, next, lattice)) continue;
            reachable.add(cellKey(next));
            queue.push(next);
        }
    }

    return reachable;
}

function findPath(startCell, goalCell, lattice, maxIterations = 800) {
    const key = (x, y) => `${x},${y}`;

    const heuristic = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

    const startKey = key(startCell.x, startCell.y);
    const goalKey  = key(goalCell.x,  goalCell.y);

    const openSet = new Map();
    openSet.set(startKey, { x: startCell.x, y: startCell.y, g: 0, f: heuristic(startCell, goalCell) });

    const closedSet = new Set();
    const cameFrom  = new Map();
    let   iterations = 0;

    while (openSet.size > 0 && iterations < maxIterations) {
        iterations++;

        let current = null, currentKey = null;
        for (const [k, node] of openSet) {
            if (!current || node.f < current.f) { current = node; currentKey = k; }
        }

        if (currentKey === goalKey) {
            const path = [];
            let ck = currentKey;
            while (ck) {
                const [cx, cy] = ck.split(',').map(Number);
                path.unshift({ x: cx, y: cy });
                ck = cameFrom.get(ck);
            }
            return path;
        }

        openSet.delete(currentKey);
        closedSet.add(currentKey);

        for (const dir of NEIGHBOURS) {
            const nx = current.x + dir.x;
            const ny = current.y + dir.y;
            const nk = key(nx, ny);

            if (closedSet.has(nk)) continue;

            if (isStepBlocked(current, { x: nx, y: ny }, lattice)) continue;

            const moveCost   = (dir.x !== 0 && dir.y !== 0) ? 1.414 : 1;
            const tentativeG = current.g + moveCost;
            const existing   = openSet.get(nk);
            if (existing && tentativeG >= existing.g) continue;

            cameFrom.set(nk, currentKey);
            openSet.set(nk, { x: nx, y: ny, g: tentativeG, f: tentativeG + heuristic({ x: nx, y: ny }, goalCell) });
        }
    }

    return null;
}

function simplifyPath(path) {
    if (path.length <= 2) return path;
    const simplified = [path[0]];
    for (let i = 1; i < path.length - 1; i++) {
        const prev = path[i - 1], curr = path[i], next = path[i + 1];
        if ((curr.x - prev.x) !== (next.x - curr.x) || (curr.y - prev.y) !== (next.y - curr.y)) {
            simplified.push(curr);
        }
    }
    simplified.push(path[path.length - 1]);
    return simplified;
}

/**
 * Builds the cell lattice that all placement math runs on, for the duration of a
 * single horde operation. Created once per entry point and passed down rather than
 * kept in module state, because operations await animations and can overlap.
 *
 * On a square scene the lattice IS the scene grid: SquareGrid#getTopLeftPoint({i, j})
 * returns {x: j * size, y: i * size} with no scene offset, so the core API is used
 * directly and behaviour is unchanged.
 *
 * On a GRIDLESS scene the core grid API cannot be used at all: GridlessGrid treats
 * offsets as raw pixels — getTopLeftPoint({i, j}) returns {x: j, y: i} — and
 * getSnappedPoint is the identity function. Cell coordinates would therefore collapse
 * into the top-left corner of the scene. The lattice is computed here instead, one
 * grid.size square per cell, aligned to the token the horde forms around so its rings
 * sit flush against that token rather than against the scene origin.
 *
 * @param {Token} anchorToken - Token the operation revolves around (leader or target)
 * @returns {{size: number, toPoint: Function, toCell: Function, place: Function}}
 */
function createLattice(anchorToken) {
    const size     = canvas.grid.size;
    const gridless = canvas.grid.isGridless;

    // Pixel offset of cell (0,0). Zero on a real grid; on gridless the anchor token's
    // position modulo one cell, so the anchor lands exactly on a cell boundary while
    // cell indices stay small. Double modulo keeps a negative coordinate positive.
    // TokenDocument x/y and Scene grid.size are integer fields, so every lattice point
    // is an integer too — TokenDocument would reject a fractional coordinate.
    const anchor = getCenteredPosition(anchorToken.document, 1);
    const ox = gridless ? (((anchor.x % size) + size) % size) : 0;
    const oy = gridless ? (((anchor.y % size) + size) % size) : 0;

    return {
        size,

        /** Cell {j=column, i=row} → top-left pixel coordinates. */
        toPoint(j, i) {
            if (gridless) return { x: ox + (j * size), y: oy + (i * size) };
            return canvas.grid.getTopLeftPoint({ i, j });
        },

        /** Pixel coordinates → cell {x=column, y=row}. */
        toCell(x, y) {
            return {
                x: Math.floor((x - ox) / size),
                y: Math.floor((y - oy) / size)
            };
        },

        /** Cell {x=column, y=row} → where `token` stands in it. */
        place(token, cell) {
            const { width, height } = getFinalBounds(token);
            const corner = this.toPoint(cell.x, cell.y);
            return { x: corner.x + getInset(width), y: corner.y + getInset(height) };
        }
    };
}

/**
 * Converts a distance in the scene's own units into whole lattice cells.
 * @param {number} units
 * @returns {number}
 */
function unitsToCells(units) {
    return Math.max(1, Math.round(units / (canvas.grid.distance || 5)));
}

function generateSpiralPositions(count, startRing = 1) {
    const positions = [];
    let ring = startRing;
    while (positions.length < count) {
        const r        = ring;
        const perimeter = [];
        for (let x = -r; x <= r; x++)          perimeter.push({ x, y: -r });
        for (let y = -r + 1; y <= r; y++)      perimeter.push({ x: r, y });
        for (let x = r - 1; x >= -r; x--)     perimeter.push({ x, y: r });
        for (let y = r - 1; y >= -r + 1; y--) perimeter.push({ x: -r, y });
        for (const p of perimeter) {
            positions.push(p);
            if (positions.length >= count) break;
        }
        ring++;
    }
    return positions;
}

/**
 * A token's final position and size. While a token animates, Foundry merges the
 * in-between values into its document, so document.x or width would place other
 * tokens against a moving target.
 * @param {Token} token
 * @returns {{x: number, y: number, width: number, height: number}}
 */
function getFinalBounds(token) {
    const { x, y, width, height } = token.document._source;
    return { x, y, width, height };
}

/** Key of a cell in the sets of cells already given out. */
function cellKey({ x, y }) {
    return `${x},${y}`;
}

/**
 * Distance from a cell's corner to a token centred in it. The system centres tokens
 * smaller than a cell; bigger ones start at the corner. Whole pixels only, because
 * a token's x and y are integers.
 * @param {number} cells - Token width or height
 * @returns {number}
 */
function getInset(cells) {
    return Math.round(Math.max(0, 1 - cells) * canvas.grid.size / 2);
}

/**
 * Where a token goes when it becomes `cells` wide and high, so that it stays in the same cell.
 * @param {TokenDocument} tokenDoc
 * @param {number} cells
 * @returns {{x: number, y: number}}
 */
export function getCenteredPosition(tokenDoc, cells) {
    const { x, y, width, height } = tokenDoc._source;
    const inset = getInset(cells);
    return { x: x + inset - getInset(width), y: y + inset - getInset(height) };
}

function getTokenSizeInCells(token) {
    const { width, height } = getFinalBounds(token);
    return { w: Math.max(1, Math.round(width)), h: Math.max(1, Math.round(height)) };
}

// Bounding-box overlap test in raw pixels, so it holds on gridless scenes where
// token positions do not line up with any cell boundary.
function isCellOccupied(movingToken, { x: px, y: py }, excludeIds) {
    const gs = canvas.grid.size;
    const { width: mw, height: mh } = getFinalBounds(movingToken);
    const mx2 = px + (mw * gs), my2 = py + (mh * gs);

    for (const other of canvas.tokens.placeables) {
        if (other.id === movingToken.id)  continue;
        if (excludeIds.has(other.id))     continue;
        if (other.document.hidden)        continue;

        const { x: ox1, y: oy1, width: ow, height: oh } = getFinalBounds(other);
        const ox2 = ox1 + (ow * gs), oy2 = oy1 + (oh * gs);

        if (px < ox2 && mx2 > ox1 && py < oy2 && my2 > oy1) return true;
    }
    return false;
}
