/*!
 * Daggerheart: Horde
 * 2026 https://github.com/brunocalado
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3.
 */
import { MODULE_ID } from './constants.js';
import { Config } from './config.js';
import { HordeManager } from './horde-manager.js';
import { notify } from './helpers.js';

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * Dashboard — AppV2-based singleton window for managing horde groups.
 * Shows active horde groups with leader info, member count, and actions
 * for finding, expanding, promoting, removing, and dissolving groups.
 */
export class Dashboard extends HandlebarsApplicationMixin(ApplicationV2) {

    /** @type {Set<string>} Tracks which group panels are currently expanded */
    #expandedGroups = new Set();

    static DEFAULT_OPTIONS = {
        id: `${MODULE_ID}-dashboard-window`,
        classes: [MODULE_ID, `${MODULE_ID}-dashboard-app`],
        window: {
            title: "DH_HORDE.DASHBOARD.title",
            resizable: true
        },
        position: { width: 560, height: 400 },
        actions: {
            findLeader:    Dashboard.#onFindLeader,
            expand:        Dashboard.#onExpand,
            dissolve:      Dashboard.#onDissolve,
            promoteLeader: Dashboard.#onPromoteLeader,
            removeMember:  Dashboard.#onRemoveMember
        }
    };

    static PARTS = {
        main: { template: `modules/${MODULE_ID}/templates/dashboard.hbs` }
    };

    /**
     * Registers the settings menu that opens the Dashboard, and exposes it
     * globally for macros.
     * Called during the Foundry 'setup' hook via main.js.
     */
    static init() {
        window.HordeDashboard = Dashboard;
        game.settings.registerMenu(MODULE_ID, 'hordeDashboard', {
            name: 'DH_HORDE.SETTINGS.dashboardMenu.name',
            label: 'DH_HORDE.SETTINGS.dashboardMenu.label',
            hint: 'DH_HORDE.SETTINGS.dashboardMenu.hint',
            icon: 'fas fa-chess-rook',
            type: Dashboard,
            restricted: true
        });
    }

    /**
     * Opens the Dashboard window as a singleton. GM only.
     */
    static async open() {
        if (!game.user.isGM) {
            notify('warn', 'gmOnly');
            return;
        }
        // The settings menu creates its own instance, so the open one is looked up
        // in Foundry's registry instead of being kept here.
        const app = foundry.applications.instances.get(Dashboard.DEFAULT_OPTIONS.id) ?? new Dashboard();
        app.render(true);
    }

    // -----------------------------------------
    // DATA PREPARATION
    // -----------------------------------------

    async _prepareContext() {
        const groups = Config.getGroups().map((g, i) => {
            const groupIndex = i + 1;
            const leaderName = Config.resolveTokenName(g.sceneId, g.leaderId);
            const sceneName = game.scenes.get(g.sceneId)?.name ?? game.i18n.localize('DH_HORDE.DASHBOARD.unknownScene');
            const members = g.memberIds.map(id => ({
                id,
                name: Config.resolveTokenName(g.sceneId, id),
                isLeader: id === g.leaderId
            }));

            return {
                id: g.id,
                groupIndex,
                leaderName,
                sceneName,
                memberCount: g.memberIds.length,
                members
            };
        });
        return { groups };
    }

    // -----------------------------------------
    // RENDER LIFECYCLE
    // -----------------------------------------

    /**
     * Post-render hook — restores expanded group panels.
     * @param {object} context - prepared template data
     * @param {object} options - render options
     */
    _onRender(context, options) {
        super._onRender(context, options);

        for (const groupId of this.#expandedGroups) {
            const list = this.element.querySelector(`.dh-members-list[data-group-id="${groupId}"]`);
            const btn  = this.element.querySelector(`[data-action="expand"][data-group-id="${groupId}"]`);
            if (list) list.removeAttribute('hidden');
            if (btn)  btn.innerHTML = `<i class="fas fa-users"></i> ${game.i18n.localize('DH_HORDE.DASHBOARD.collapse')}`;
        }
    }

    // -----------------------------------------
    // ACTION HANDLERS
    // -----------------------------------------

    static async #onFindLeader(event, target) {
        const groupId = target.dataset.groupId;
        const group = Config.getGroup(groupId);
        if (!group) return;

        const token = canvas?.tokens?.get(group.leaderId);
        if (!token) {
            notify('warn', 'leaderNotFound');
            return;
        }
        canvas.animatePan({ x: token.x, y: token.y, scale: Math.max(canvas.stage.scale.x, 1) });
        token.control({ releaseOthers: true });
    }

    static async #onExpand(event, target) {
        const groupId = target.dataset.groupId;
        const wrapper = target.closest('.dh-group-wrapper');
        const memberList = wrapper?.querySelector('.dh-members-list');
        if (!memberList) return;

        const isHidden = memberList.hasAttribute('hidden');
        if (isHidden) {
            memberList.removeAttribute('hidden');
            target.innerHTML = `<i class="fas fa-users"></i> ${game.i18n.localize('DH_HORDE.DASHBOARD.collapse')}`;
            this.#expandedGroups.add(groupId);
        } else {
            memberList.setAttribute('hidden', '');
            target.innerHTML = `<i class="fas fa-users"></i> ${game.i18n.localize('DH_HORDE.DASHBOARD.members')}`;
            this.#expandedGroups.delete(groupId);
        }
    }

    /**
     * Dissolves a horde group after confirmation.
     * Deletes all member tokens except the leader, then removes the group.
     */
    static async #onDissolve(event, target) {
        const groupId = target.dataset.groupId;
        const group   = Config.getGroup(groupId);
        if (!group) return;

        const leaderName = Config.resolveTokenName(group.sceneId, group.leaderId);
        const confirmed  = await foundry.applications.api.DialogV2.confirm({
            window:  { title: 'DH_HORDE.DASHBOARD.dissolveTitle' },
            content: `<p>${game.i18n.localize('DH_HORDE.DASHBOARD.dissolveConfirm', { name: foundry.utils.escapeHTML(leaderName) })}</p>`
        });

        if (!confirmed) return;

        await HordeManager.dissolveGroup(groupId);
        this.render(true);
    }

    static async #onPromoteLeader(event, target) {
        await HordeManager.promoteLeader(target.dataset.groupId, target.dataset.memberId);
        this.render(true);
    }

    static async #onRemoveMember(event, target) {
        await HordeManager.removeMember(target.dataset.groupId, target.dataset.memberId);
        this.render(true);
    }
}
