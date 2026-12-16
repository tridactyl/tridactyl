import {
    activeTabId,
    activeWindowId,
    browserBg,
    removeActiveWindowValue,
} from "./webext"
import { Logger } from "./logging"

const logger = new Logger("tab_groups")

export const NATIVE_TAB_GROUP_COLORS = [
    "blue",
    "red",
    "yellow",
    "green",
    "pink",
    "purple",
    "cyan",
    "orange",
    "grey",
] as const

export type TabGroupColor = (typeof NATIVE_TAB_GROUP_COLORS)[number]

let nativeTabGroupsAvailable: boolean | undefined

export function hasNativeTabGroups(): boolean {
    if (nativeTabGroupsAvailable === undefined) {
        nativeTabGroupsAvailable =
            browserBg.tabs?.group !== undefined &&
            browserBg.tabGroups !== undefined
    }
    return nativeTabGroupsAvailable
}

export function normalizeColor(
    color: string | undefined,
): TabGroupColor | undefined {
    if (!color) return undefined
    const normalized = color.toLowerCase().trim()
    if (NATIVE_TAB_GROUP_COLORS.includes(normalized as TabGroupColor)) {
        return normalized as TabGroupColor
    }
    const aliases: Record<string, TabGroupColor> = {
        grey: "grey",
        gray: "grey",
    }
    return aliases[normalized]
}

async function getGroupIdFromName(
    name: string,
    windowId?: number,
): Promise<number | undefined> {
    if (!hasNativeTabGroups()) {
        return undefined
    }
    if (windowId === undefined) {
        windowId = await activeWindowId()
    }
    try {
        const groups = await browserBg.tabGroups.query({ windowId })
        const group = groups.find(g => g.title === name)
        return group?.id
    } catch (e) {
        logger.warning(`Failed to query tab groups: ${e}`)
        return undefined
    }
}

/** Activate a native group: expand it and focus its most recently used tab. */
export async function activateNativeGroup(
    groupId: number,
    windowId: number,
): Promise<void> {
    await browserBg.tabGroups.update(groupId, { collapsed: false })
    const tabs = await browserBg.tabs.query({ windowId, groupId })
    if (tabs.length > 0) {
        tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))
        await browserBg.tabs.update(tabs[0].id, { active: true })
    }
}

/** Groups in the window ordered by position in the tab strip. */
export async function orderedNativeGroups(
    windowId?: number,
): Promise<browser.tabGroups.TabGroup[]> {
    if (windowId === undefined) {
        windowId = await activeWindowId()
    }
    const [groups, tabs] = await Promise.all([
        browserBg.tabGroups.query({ windowId }),
        browserBg.tabs.query({ windowId }),
    ])
    const firstIndex = new Map<number, number>()
    for (const tab of tabs) {
        if (tab.groupId !== undefined && tab.groupId !== -1) {
            const prev = firstIndex.get(tab.groupId)
            if (prev === undefined || tab.index < prev) {
                firstIndex.set(tab.groupId, tab.index)
            }
        }
    }
    return groups.sort(
        (a, b) =>
            (firstIndex.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
            (firstIndex.get(b.id) ?? Number.MAX_SAFE_INTEGER),
    )
}

/** @hidden Reset cached native feature detection (for unit tests). */
export function _resetNativeTabGroupsCache(): void {
    nativeTabGroupsAvailable = undefined
}

/** Cycle to the next/previous native group with wraparound. */
export async function cycleNativeGroup(
    direction: 1 | -1,
): Promise<string | undefined> {
    const windowId = await activeWindowId()
    const [ordered, activeTabs] = await Promise.all([
        orderedNativeGroups(windowId),
        browserBg.tabs.query({ windowId, active: true }),
    ])
    if (ordered.length === 0) return undefined
    const activeGroupId = activeTabs[0]?.groupId
    let idx =
        activeGroupId !== undefined && activeGroupId !== -1
            ? ordered.findIndex(g => g.id === activeGroupId)
            : -1
    if (idx === -1) {
        idx = direction === 1 ? -1 : 0
    }
    const next =
        ordered[(idx + direction + ordered.length) % ordered.length]
    await activateNativeGroup(next.id, windowId)
    return next.title
}

/** Collapse, expand or toggle a native group (default: current group). */
export async function setNativeGroupCollapsed(
    name: string | undefined,
    collapsed: boolean | "toggle",
): Promise<string> {
    const windowId = await activeWindowId()
    let groupId: number | undefined
    let targetTitle: string
    if (name !== undefined && name !== "") {
        groupId = await getGroupIdFromName(name, windowId)
        if (groupId === undefined) {
            throw new Error(`No tab group named "${name}"`)
        }
        targetTitle = name
    } else {
        const activeTabs = await browserBg.tabs.query({ windowId, active: true })
        const activeGroupId = activeTabs[0]?.groupId
        if (activeGroupId === undefined || activeGroupId === -1) {
            throw new Error(
                "No tab group specified and current tab is not in a group",
            )
        }
        groupId = activeGroupId
        const group = await browserBg.tabGroups.get(groupId)
        targetTitle = group.title ?? ""
        if (collapsed === "toggle") {
            collapsed = !group.collapsed
        }
        await browserBg.tabGroups.update(groupId, { collapsed })
        return targetTitle
    }
    if (collapsed === "toggle") {
        const group = await browserBg.tabGroups.get(groupId)
        collapsed = !group.collapsed
    }
    await browserBg.tabGroups.update(groupId, { collapsed })
    return targetTitle
}

/** Move the current native group immediately before the target group in the tab strip. */
export async function moveNativeGroup(
    targetName: string,
): Promise<string> {
    const windowId = await activeWindowId()
    const [groups, tabs] = await Promise.all([
        browserBg.tabGroups.query({ windowId }),
        browserBg.tabs.query({ windowId }),
    ])
    const active = tabs.find(t => t.active)
    if (!active || active.groupId === undefined || active.groupId === -1) {
        throw new Error("Current tab is not in a tab group")
    }
    const currentGroup = groups.find(g => g.id === active.groupId)
    if (!currentGroup) {
        throw new Error("Current tab is not in a tab group")
    }
    const targetGroup = groups.find(g => g.title === targetName)
    if (!targetGroup) {
        throw new Error(`No tab group named "${targetName}"`)
    }
    if (currentGroup.id === targetGroup.id) {
        throw new Error(
            `Group "${currentGroup.title}" is already at "${targetName}"`,
        )
    }
    const currentTabs = tabs.filter(t => t.groupId === currentGroup.id)
    const targetTabs = tabs.filter(t => t.groupId === targetGroup.id)
    if (currentTabs.length === 0 || targetTabs.length === 0) {
        throw new Error(`Cannot move empty tab group`)
    }
    const currentFirstIdx = Math.min(...currentTabs.map(t => t.index))
    const targetFirstIdx = Math.min(...targetTabs.map(t => t.index))
    const pinnedCount = tabs.filter(t => t.pinned).length
    // tabGroups.move expects a tab strip index, not a group ordinal.
    // Moving right shifts earlier tabs left once the group detaches.
    const rawIndex =
        currentFirstIdx < targetFirstIdx
            ? targetFirstIdx - currentTabs.length
            : targetFirstIdx
    const moveIndex = Math.max(pinnedCount, rawIndex)
    await browserBg.tabGroups.move(currentGroup.id, {
        index: moveIndex,
        windowId,
    })
    return currentGroup.title
}

/**
 * Return a set of the current window's tab groups (empty if there are none).
 *
 * For native tab groups, returns the titles of all groups.
 *
 */
export async function tgroups() {
    if (hasNativeTabGroups()) {
        const windowId = await activeWindowId()
        try {
            const groups = await browserBg.tabGroups.query({ windowId })
            return new Set<string>(groups.map(g => g.title).filter(t => t))
        } catch (e) {
            logger.warning(`Failed to query tab groups: ${e}`)
        }
    }

    const groups = await browserBg.sessions.getWindowValue(
        await activeWindowId(),
        "tridactyl-tgroups",
    )
    return new Set<string>(groups as string[])
}

/**
 * Set the current window's tab groups.
 *
 * Note: For native tab groups, this is no-op since groups are managed by Firefox.
 *
 * @param groups The set of groups.
 *
 */
export async function setTgroups(groups: Set<string>) {
    if (hasNativeTabGroups()) {
        return
    }
    return browserBg.sessions.setWindowValue(
        await activeWindowId(),
        "tridactyl-tgroups",
        [...groups],
    )
}

/**
 * Clear the current window's tab groups.
 *
 */
export function clearTgroups() {
    return removeActiveWindowValue("tridactyl-tgroups")
}

/**
 * Return the active tab group for the a window or undefined.
 *
 * For native tab groups, returns the title of the group containing the active tab.
 *
 * @param id The id of the window. Use the current window if not specified.
 *
 */
export async function windowTgroup(id?: number) {
    if (hasNativeTabGroups()) {
        const windowId = id ?? (await activeWindowId())
        try {
            const activeTab = await browserBg.tabs.query({
                windowId,
                active: true,
            })
            if (!activeTab.length) return undefined
            const tab = activeTab[0]
            if (tab.groupId === -1) return undefined
            const groups = await browserBg.tabGroups.query({
                windowId,
            })
            const group = groups.find(g => g.id === tab.groupId)
            return group?.title
        } catch (e) {
            logger.warning(`Failed to get active tab group: ${e}`)
        }
    }

    if (id === undefined) {
        id = await activeWindowId()
    }
    return browserBg.sessions.getWindowValue(
        id,
        "tridactyl-active-tgroup",
    ) as unknown as string
}

/**
 * Set the active tab group for a window.
 *
 * For native tab groups, this switches to the first tab in the specified group.
 *
 * @param name The name of the new active tab group.
 * @param id The id of the window. Use the current window if not specified.
 *
 */
export async function setWindowTgroup(name: string, id?: number) {
    if (hasNativeTabGroups()) {
        const windowId = id ?? (await activeWindowId())
        const groupId = await getGroupIdFromName(name, windowId)
        if (groupId !== undefined) {
            try {
                const tabs = await browserBg.tabs.query({
                    windowId,
                    groupId,
                })
                if (tabs.length > 0) {
                    await browserBg.tabs.update(tabs[0].id, { active: true })
                }
            } catch (e) {
                logger.warning(`Failed to activate tab group "${name}": ${e}`)
            }
        }
        return
    }

    if (id === undefined) {
        id = await activeWindowId()
    }
    return browserBg.sessions.setWindowValue(
        id,
        "tridactyl-active-tgroup",
        name,
    )
}

/*
 * Return the last active tab group for a window or undefined.
 *
 * @param id The id of the window. Use the current window if not specified.
 *
 */
export async function windowLastTgroup(id?: number) {
    if (hasNativeTabGroups()) {
        try {
            const windowId = id ?? (await activeWindowId())
            const [groups, tabs] = await Promise.all([
                browserBg.tabGroups.query({ windowId }),
                browserBg.tabs.query({ windowId }),
            ])
            const activeTab = tabs.find(t => t.active)
            const activeGroupId = activeTab?.groupId
            const titleById = new Map<number, string>()
            for (const g of groups) {
                if (g.title && g.id !== activeGroupId) {
                    titleById.set(g.id, g.title)
                }
            }
            let lastGroup: string | undefined
            let maxLastAccessed = -1
            for (const tab of tabs) {
                const title = titleById.get(tab.groupId)
                if (title === undefined) continue
                const accessed = tab.lastAccessed || 0
                if (accessed > maxLastAccessed) {
                    maxLastAccessed = accessed
                    lastGroup = title
                }
            }
            return lastGroup
        } catch (e) {
            logger.warning(`Failed to get last active tab group: ${e}`)
        }
    }

    const otherGroupsTabs = await tgroupTabs(await windowTgroup(id), true)
    if (otherGroupsTabs.length === 0) {
        return undefined
    }
    otherGroupsTabs.sort((a, b) => b.lastAccessed - a.lastAccessed)
    const lastTabId = otherGroupsTabs[0].id
    return tabTgroup(lastTabId)
}

/**
 * Clear the active tab group for the current window.
 *
 */
export function clearWindowTgroup() {
    return removeActiveWindowValue("tridactyl-active-tgroup")
}

/**
 * Return a tab's tab group.
 *
 * For native tab groups, returns the title of the group the tab belongs to.
 *
 * @param id The id of the tab. Use the current tab if not specified.
 *
 */
export async function tabTgroup(id?: number) {
    if (hasNativeTabGroups()) {
        const tabId = id ?? (await activeTabId())
        try {
            const tab = await browserBg.tabs.get(tabId)
            if (tab.groupId === -1) return undefined
            const groups = await browserBg.tabGroups.query({
                windowId: tab.windowId,
            })
            const group = groups.find(g => g.id === tab.groupId)
            return group?.title
        } catch (e) {
            logger.warning(`Failed to get tab group: ${e}`)
        }
    }

    if (id === undefined) {
        id = await activeTabId()
    }
    return browserBg.sessions.getTabValue(
        id,
        "tridactyl-tgroup",
    ) as unknown as string
}

/**
 * Return a list of tab ids.
 *
 * @param id An id, a list of ids, or undefined.
 *
 * If id is undefined, return a list of the current tab id.
 *
 */
async function tabIdsOrCurrent(ids?: number | number[]): Promise<number[]> {
    if (!ids) {
        ids = [await activeTabId()]
    } else if (!Array.isArray(ids)) {
        ids = [ids]
    }
    return ids
}

/**
 * Set the a tab's tab group.
 *
 * For native tab groups, adds the tab to the specified group.
 *
 * @param name The name of the tab group.
 * @param id The id(s) of the tab(s). Use the current tab if not specified.
 *
 */
export async function setTabTgroup(name: string, id?: number | number[]) {
    const ids = await tabIdsOrCurrent(id)

    if (hasNativeTabGroups()) {
        if (ids.length === 0) return
        try {
            const tab = await browserBg.tabs.get(ids[0])
            const windowId = tab.windowId
            const existingGroupId = await getGroupIdFromName(name, windowId)
            if (existingGroupId !== undefined) {
                return await browserBg.tabs.group({
                    tabIds: ids,
                    groupId: existingGroupId,
                })
            }
            const groupId = await browserBg.tabs.group({
                tabIds: ids,
                createProperties: { windowId },
            })
            await browserBg.tabGroups.update(groupId, { title: name })
            return groupId
        } catch (e) {
            logger.warning(`Failed to group tabs: ${e}`)
        }
    }

    return Promise.all(
        ids.map(id =>
            browserBg.sessions.setTabValue(id, "tridactyl-tgroup", name),
        ),
    )
}

/**
 * Clear all the tab groups.
 *
 * @param id The id(s) of the tab(s). Use the current tab if not specified.
 *
 */
export async function clearTabTgroup(id?: number | number[]) {
    const ids = await tabIdsOrCurrent(id)

    if (hasNativeTabGroups()) {
        try {
            return await browserBg.tabs.ungroup(ids)
        } catch (e) {
            logger.warning(`Failed to ungroup tabs: ${e}`)
        }
    }

    return Promise.all(
        ids.map(id =>
            browserBg.sessions.removeTabValue(id, "tridactyl-tgroup"),
        ),
    )
}

/**
 * Return a list of all tabs in a tab group.
 *
 * @param name The name of the tab group.
 * @param other Whether to return the tabs not in the tab group instead.
 * @param id The id of the window. Use the current window if not specified.
 *
 */
export async function tgroupTabs(
    name: string,
    other = false,
    id?: number,
): Promise<browser.tabs.Tab[]> {
    if (id === undefined) {
        id = await activeWindowId()
    }

    if (hasNativeTabGroups()) {
        const groupId = await getGroupIdFromName(name, id)
        if (groupId === undefined) {
            return other ? await browserBg.tabs.query({ windowId: id }) : []
        }
        try {
            const allTabs = await browserBg.tabs.query({ windowId: id })
            return allTabs.filter(tab =>
                other ? tab.groupId !== groupId : tab.groupId === groupId,
            )
        } catch (e) {
            logger.warning(`Failed to query tabs for group "${name}": ${e}`)
            return []
        }
    }

    return browserBg.tabs.query({ windowId: id }).then(async tabs => {
        const sameGroupIndices = await Promise.all(
            tabs.map(async ({ id }) => {
                const groupMatched = (await tabTgroup(id)) == name
                return other ? !groupMatched : groupMatched
            }),
        )
        tabs = tabs.filter((_, index) => sameGroupIndices[index])
        return tabs
    })
}

/**
 * Return the id of the last selected tab in a tab group.
 *
 * @param name The name of the tab group.
 * @param previous Whether to return the tab selected before the last tab.
 *
 */
export async function tgroupLastTabId(name: string, previous = false) {
    const tabs = await tgroupTabs(name)
    tabs.sort((a, b) => b.lastAccessed - a.lastAccessed)
    if (previous) {
        return tabs[1].id
    } else {
        return tabs[0].id
    }
}

/**
 * Clear stored information for a tab group.
 *
 * @param oldName The name of the tab group.
 * @param newName A name to rename the group to.
 * @param id The id of the window. Use the current window if not specified.
 *
 * If newName is specified, add it as a stored group (if it doesn't already
 * exist), set the current window group to it, and set the group for all tabs in
 * the old group to it.
 *
 */
export async function tgroupClearOldInfo(
    oldName: string,
    newName?: string,
    id?: number,
) {
    const promises = []
    const groups = await tgroups()
    groups.delete(oldName)
    if (newName) {
        groups.add(newName)
    }
    promises.push(setTgroups(groups))

    if (id === undefined) {
        id = await activeWindowId()
    }

    if (newName) {
        promises.push(setWindowTgroup(newName, id))
        if (hasNativeTabGroups()) {
            const oldGroupId = await getGroupIdFromName(oldName, id)
            if (oldGroupId !== undefined) {
                promises.push(
                    browserBg.tabGroups.update(oldGroupId, { title: newName })
                        .catch(e => logger.warning(`Failed to rename tab group: ${e}`)),
                )
            }
        } else {
            promises.push(
                tgroupTabs(oldName, false, id).then(tabs => {
                    setTabTgroup(
                        newName,
                        tabs.map(tab => tab.id),
                    )
                }),
            )
        }
    }
    return Promise.all(promises)
}

/**
 * Activate the previously active tab in a tab group.
 *
 * @param name The name of the tab group to switch to.
 *
 */
export async function tgroupActivate(name: string) {
    if (hasNativeTabGroups()) {
        const windowId = await activeWindowId()
        const groupId = await getGroupIdFromName(name, windowId)
        if (groupId !== undefined) {
            await activateNativeGroup(groupId, windowId)
            return
        }
    }
    const lastActiveTabId = await tgroupLastTabId(name)
    // this will trigger tgroupHandleTabActivated
    return browserBg.tabs.update(lastActiveTabId, { active: true })
}

/**
 * Activate the last active tab in the last active tab group.
 *
 * Return the name of activated tab group.
 *
 */
export async function tgroupActivateLast() {
    const lastTabGroup = await windowLastTgroup()
    return tgroupActivate(lastTabGroup).then(() => lastTabGroup)
}

/**
 * Clear all stored tab group information.
 *
 */
export async function clearAllTgroupInfo() {
    if (hasNativeTabGroups()) {
        try {
            const windowId = await activeWindowId()
            const tabs = await browserBg.tabs.query({ windowId })
            const tabIds = tabs
                .map(t => t.id)
                .filter((id): id is number => id !== undefined)
            await browserBg.tabs.ungroup(tabIds)
            return
        } catch (e) {
            logger.warning(`Failed to ungroup all tabs: ${e}`)
        }
    }

    return Promise.all([
        clearTgroups(),
        clearWindowTgroup(),
        browser.tabs.query({ currentWindow: true }).then(async tabs => {
            const ids = tabs.map(tab => tab.id)
            await browser.tabs.show(ids)
            return clearTabTgroup(ids)
        }),
    ])
}

/**
 * Set the tab's tab group to its window's active tab group if there is one.
 *
 * Do nothing if the tab is already associated with a tab group.
 *
 * @param tab The tab that was just created.
 *
 */
export async function tgroupHandleTabCreated(tab: browser.tabs.Tab) {
    if (hasNativeTabGroups()) {
        return
    }
    const windowGroup = await windowTgroup(tab.windowId)

    if (windowGroup) {
        const tabGroup = await tabTgroup(tab.id)
        if (!tabGroup) {
            return setTabTgroup(windowGroup, tab.id)
        }
    }
}

/**
 * Set the tab's tab group to its window's active tab group if there is one.
 *
 * @param tabId The id of the tab that was just attached to this window.
 *
 */
export async function tgroupHandleTabAttached(tabId: number, attachInfo) {
    if (hasNativeTabGroups()) {
        return
    }
    // NOTE this doesn't need to worry about a tab on another window previously
    // being pinned because tabs become unpinned when you move them between
    // windows
    const windowGroup = await windowTgroup(attachInfo.newWindowId)
    if (windowGroup) {
        return setTabTgroup(windowGroup, tabId)
    }
}

/**
 * Handle tab activation, possibly switching tab groups.
 *
 * If the new tab is from a different tab group, set it as the new tab group,
 * show all its tabs, and hide all tabs from the old tab group.
 */
export async function tgroupHandleTabActivated(activeInfo) {
    if (hasNativeTabGroups()) {
        return
    }

    const windowGroup = await windowTgroup(activeInfo.windowId)
    const tabGroup = await tabTgroup(activeInfo.tab)
    const promises = []
    if (windowGroup && tabGroup && windowGroup != tabGroup) {
        await setWindowTgroup(tabGroup, activeInfo.windowId)

        promises.push(
            tgroupTabs(tabGroup, false, activeInfo.windowId).then(tabs =>
                browserBg.tabs.show(tabs.map(tab => tab.id)),
            ),
        )
        promises.push(
            tgroupTabs(tabGroup, true, activeInfo.windowId).then(tabs =>
                browserBg.tabs.hide(tabs.map(tab => tab.id)),
            ),
        )
    }
    return Promise.all(promises)
}

/**
 * Set or clear a tab's group if it was pinned or unpinned respectively.
 *
 * @param tabId The id of the tab that was just updated.
 *
 */
export async function tgroupHandleTabUpdated(
    tabId: number,
    changeInfo,
    tab: browser.tabs.Tab,
) {
    if (hasNativeTabGroups()) {
        return
    }
    if (changeInfo.pinned !== undefined) {
        const windowGroup = await windowTgroup(tab.windowId)
        if (windowGroup) {
            if (changeInfo.pinned) {
                return clearTabTgroup(tabId)
            } else {
                return setTabTgroup(windowGroup, tabId)
            }
        }
    }
}

/**
 * Handle the last tab in a tab group being closed.
 *
 * Clear its information.
 *
 */
export async function tgroupHandleTabRemoved(_tabId: number, removeInfo) {
    if (hasNativeTabGroups()) {
        return
    }
    if (!removeInfo.isWindowClosing) {
        const windowGroup = await windowTgroup(removeInfo.windowId)
        const tabCount = await tgroupTabs(
            windowGroup,
            false,
            removeInfo.windowId,
        ).then(tabs => tabs.length)
        if (tabCount == 0) {
            return tgroupClearOldInfo(
                windowGroup,
                undefined,
                removeInfo.windowId,
            )
        }
    }
}

/**
 * Handle the last tab in a tab group being moved to another window.
 *
 * Clear its information.
 *
 */
export async function tgroupHandleTabDetached(tabId: number, detachInfo) {
    if (hasNativeTabGroups()) {
        return
    }
    // clear tab's stored group; will automatically be changed if there are
    // groups on the other window but otherwise it will still show up in the
    // mode indicator
    clearTabTgroup(tabId)

    const windowGroup = await windowTgroup(detachInfo.oldWindowId)
    const tabCount = await tgroupTabs(
        windowGroup,
        false,
        detachInfo.oldWindowId,
    ).then(tabs => tabs.length)
    if (tabCount == 0) {
        return tgroupClearOldInfo(
            windowGroup,
            undefined,
            detachInfo.oldWindowId,
        )
    }
}

/**
 * Migrate legacy tab groups to native tab groups.
 * Only available when native tab groups API is present.
 */
export async function migrateToNativeGroups() {
    if (!hasNativeTabGroups()) {
        logger.warning("Native tab groups API not available, cannot migrate")
        return
    }

    logger.info("Starting migration of legacy tab groups to native groups...")

    const windows = await browserBg.windows.getAll()
    let totalMigrated = 0

    for (const win of windows) {
        const windowId = win.id
        const legacyGroups = await browserBg.sessions.getWindowValue(
            windowId,
            "tridactyl-tgroups",
        )
        if (!legacyGroups || !Array.isArray(legacyGroups) || legacyGroups.length === 0) {
            continue
        }

        const tabs = await browserBg.tabs.query({ windowId })
        const tabGroupMap: Map<string, number[]> = new Map()
        const tabEntries = await Promise.all(
            tabs
                .filter(tab => tab.id !== undefined)
                .map(async tab => ({
                    id: tab.id,
                    groupName: (await browserBg.sessions.getTabValue(
                        tab.id,
                        "tridactyl-tgroup",
                    )) as string | undefined,
                })),
        )

        for (const { id: tabId, groupName } of tabEntries) {
            if (groupName && legacyGroups.includes(groupName)) {
                if (!tabGroupMap.has(groupName)) {
                    tabGroupMap.set(groupName, [])
                }
                tabGroupMap.get(groupName).push(tabId)
            }
        }

        let windowHadFailure = false
        const migratedTabIds: number[] = []
        for (const [groupName, tabIds] of tabGroupMap) {
            if (tabIds.length === 0) continue
            try {
                const groupId = await browserBg.tabs.group({
                    tabIds,
                    createProperties: { windowId },
                })
                await browserBg.tabGroups.update(groupId, { title: groupName })
                // Legacy groups hide inactive tabs via browser.tabs.hide();
                // unhide them so Firefox native group expand/collapse works.
                await browserBg.tabs.show(tabIds)
                migratedTabIds.push(...tabIds)
                totalMigrated++
                logger.info(`Migrated group "${groupName}" with ${tabIds.length} tabs`)
            } catch (e) {
                windowHadFailure = true
                logger.warning(`Failed to migrate group "${groupName}": ${e}`)
            }
        }

        await Promise.all(
            migratedTabIds.map(tabId =>
                browserBg.sessions.removeTabValue(tabId, "tridactyl-tgroup"),
            ),
        )
        if (!windowHadFailure) {
            await browserBg.sessions.removeWindowValue(windowId, "tridactyl-tgroups")
            await browserBg.sessions.removeWindowValue(windowId, "tridactyl-active-tgroup")
        }
    }

    logger.info(`Migration complete. Migrated ${totalMigrated} groups.`)
}
