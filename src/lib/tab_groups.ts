import {
    activeWindowId,
    browserBg,
    inContentScript,
} from "./webext"
import { message } from "./messaging"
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

export function hasNativeTabGroups(): boolean {
    // The content-script proxy supplies a function for every API name.
    return !inContentScript() && browserBg.tabs?.group !== undefined && browserBg.tabGroups !== undefined
}

export function normalizeColor(
    color: string | undefined,
): TabGroupColor | undefined {
    if (!color) return undefined
    const normalized = color.toLowerCase().trim()
    if (normalized === "gray") return "grey"
    return NATIVE_TAB_GROUP_COLORS.find(candidate => candidate === normalized)
}

export function nativeGroupNamed(groups: browser.tabGroups.TabGroup[], name: string) {
    const matches = groups.filter(group => group.title === name)
    if (matches.length > 1) {
        throw new Error(`Ambiguous tab group "${name}". Rename one of the groups first.`)
    }
    return matches[0]
}

export async function nativeGroupState(id?: number) {
    if (!hasNativeTabGroups()) throw new Error("Native tab groups API not available")
    const windowId = id ?? (await activeWindowId())
    const [groups, tabs] = await Promise.all([
        browserBg.tabGroups.query({ windowId }),
        browserBg.tabs.query({ windowId }),
    ])
    const active = tabs.find(tab => tab.active)
    const byId = new Map(groups.map(group => [group.id, group]))
    const current = byId.get(active?.groupId)
    let alternate: browser.tabGroups.TabGroup | undefined
    let lastAccessed = -1
    for (const tab of tabs) {
        const group = byId.get(tab.groupId)
        if (group && group !== current && (tab.lastAccessed ?? 0) > lastAccessed) {
            alternate = group
            lastAccessed = tab.lastAccessed ?? 0
        }
    }
    return { windowId, groups, tabs, active, current, alternate }
}

/** Activate a native group: expand it and focus its most recently used tab. */
export async function activateNativeGroup(
    groupId: number,
    windowId: number,
): Promise<void> {
    await browserBg.tabGroups.update(groupId, { collapsed: false })
    const tabs = await browserBg.tabs.query({ windowId, groupId })
    if (!tabs.length) throw new Error("Tab group no longer exists")
    tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))
    await browserBg.tabs.update(tabs[0].id, { active: true })
}

/** Cycle in tab-strip order, starting at either end from an ungrouped tab. */
export async function cycleNativeGroup(direction: 1 | -1): Promise<string> {
    const { windowId, groups, tabs, current } = await nativeGroupState()
    const firstIndex = new Map<number, number>()
    for (const tab of tabs) {
        const previous = firstIndex.get(tab.groupId) ?? Infinity
        firstIndex.set(tab.groupId, Math.min(previous, tab.index))
    }
    const ordered = groups
        .filter(group => firstIndex.has(group.id))
        .sort((a, b) => firstIndex.get(a.id) - firstIndex.get(b.id))
    if (!ordered.length) throw new Error("No tab groups exist")

    const index = current ? ordered.indexOf(current) : direction === 1 ? -1 : 0
    const next = ordered[(index + direction + ordered.length) % ordered.length]
    await activateNativeGroup(next.id, windowId)
    return next.title ?? ""
}

async function nativeGroupForTab(tab: browser.tabs.Tab | undefined) {
    if (tab?.groupId === undefined || tab.groupId === -1) return undefined
    return browserBg.tabGroups.get(tab.groupId)
}

/** Collapse, expand or toggle a native group (default: current group). */
export async function setNativeGroupCollapsed(
    name: string | undefined,
    collapsed: boolean | "toggle",
): Promise<string> {
    if (!hasNativeTabGroups()) {
        throw new Error("Changing group visibility requires native tab groups (Firefox 139+).")
    }
    const windowId = await activeWindowId()
    let group: browser.tabGroups.TabGroup
    if (name === "#") {
        group = (await nativeGroupState(windowId)).alternate
        if (!group) throw new Error("No alternate tab group")
    } else if (name) {
        group = nativeGroupNamed(await browserBg.tabGroups.query({ windowId }), name)
        if (!group) throw new Error(`No tab group named "${name}"`)
    } else {
        const [active] = await browserBg.tabs.query({ windowId, active: true })
        group = await nativeGroupForTab(active)
        if (!group) {
            throw new Error("No tab group specified and current tab is not in a group")
        }
    }
    await browserBg.tabGroups.update(group.id, {
        collapsed: collapsed === "toggle" ? !group.collapsed : collapsed,
    })
    return group.title ?? ""
}

/** Move the current native group immediately before the target group in the tab strip. */
export async function moveNativeGroup(targetName: string): Promise<string> {
    const { windowId, groups, tabs, alternate, current: currentGroup } = await nativeGroupState()
    if (!currentGroup) {
        throw new Error("Current tab is not in a tab group")
    }
    const targetGroup = targetName === "#" ? alternate : nativeGroupNamed(groups, targetName)
    if (!targetGroup) {
        if (targetName === "#") throw new Error("No alternate tab group")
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

/** Return the group title for the active tab in the specified window. */
export async function windowTgroup(windowId: number) {
    if (!hasNativeTabGroups()) return undefined
    try {
        const [active] = await browserBg.tabs.query({ windowId, active: true })
        return (await nativeGroupForTab(active))?.title
    } catch (e) {
        logger.warning(`Failed to get active tab group: ${e}`)
        return undefined
    }
}

export async function tabTgroup(id: number): Promise<string | undefined> {
    if (inContentScript()) {
        return message("tab_groups_background", "tabTgroup", id)
    }
    if (!hasNativeTabGroups()) return undefined
    try {
        return (await nativeGroupForTab(await browserBg.tabs.get(id)))?.title
    } catch (e) {
        logger.warning(`Failed to get tab group: ${e}`)
        return undefined
    }
}

export async function groupNativeTabs(
    windowId: number,
    tabIds: number[],
    target: number | { title: string; color?: TabGroupColor },
    sourceGroupId?: number,
) {
    if (typeof target === "number") {
        return browserBg.tabs.group({ tabIds, groupId: target })
    }
    const groupId = await browserBg.tabs.group({ tabIds, createProperties: { windowId } })
    try {
        await browserBg.tabGroups.update(groupId, target)
        return groupId
    } catch (error) {
        // Only undo our own move. The user may have moved a tab in the meantime.
        const members = await browserBg.tabs.query({ windowId, groupId })
        const moved = members.filter(tab => tabIds.includes(tab.id)).map(tab => tab.id)
        if (moved.length) {
            if (sourceGroupId !== undefined &&
                (await browserBg.tabs.query({ windowId, groupId: sourceGroupId })).length) {
                await browserBg.tabs.group({ tabIds: moved, groupId: sourceGroupId })
            } else {
                await browserBg.tabs.ungroup(moved)
            }
        }
        throw error
    }
}

/**
 * Migrate legacy tab groups to native tab groups.
 * Only available when native tab groups API is present.
 */
export async function migrateToNativeGroups() {
    if (!hasNativeTabGroups()) {
        throw new Error("Native tab groups API not available, cannot migrate")
    }

    logger.info("Starting migration of legacy tab groups to native groups...")

    const windows = await browserBg.windows.getAll()
    let totalMigrated = 0
    const failures: string[] = []

    for (const win of windows) {
        const windowId = win.id
        const legacyGroups = await browserBg.sessions.getWindowValue(
            windowId,
            "tridactyl-tgroups",
        )
        if (
            !legacyGroups ||
            !Array.isArray(legacyGroups) ||
            legacyGroups.length === 0
        ) {
            continue
        }

        const { tabs, groups } = await nativeGroupState(windowId)
        const entries = await Promise.all(
            tabs
                .filter(tab => tab.id !== undefined)
                .map(async tab => {
                    const value = await browserBg.sessions.getTabValue(
                        tab.id,
                        "tridactyl-tgroup",
                    )
                    const name =
                        typeof value === "string" &&
                        legacyGroups.includes(value)
                            ? value
                            : undefined
                    return { tab, name }
                }),
        )
        const byName = new Map<string, browser.tabs.Tab[]>()
        const splitViews = new Map<number, Set<string | undefined>>()
        for (const { tab, name } of entries) {
            if (name) {
                if (!byName.has(name)) byName.set(name, [])
                byName.get(name).push(tab)
            }
            if (
                "splitViewId" in tab &&
                typeof tab.splitViewId === "number" &&
                tab.splitViewId >= 0
            ) {
                if (!splitViews.has(tab.splitViewId))
                    splitViews.set(tab.splitViewId, new Set())
                splitViews.get(tab.splitViewId).add(name)
            }
        }

        // Firefox moves an entire split view even if only one tab is requested.
        const conflicts = new Set<string>()
        for (const names of splitViews.values()) {
            if (names.size < 2) continue
            for (const name of names) if (name) conflicts.add(name)
        }

        const migrated = new Map<string, number>()
        for (const [name, members] of byName) {
            try {
                if (conflicts.has(name))
                    throw new Error("Conflicting split-view assignments")
                if (members.some(tab => tab.pinned))
                    throw new Error("Unpin the tabs before migrating this group")
                const ids = members.map(tab => tab.id)
                const existing = members.find(
                    tab => tab.groupId !== undefined && tab.groupId !== -1,
                )
                let groupId: number
                if (existing) {
                    groupId = existing.groupId
                    if (
                        members.some(tab => tab.groupId !== groupId) ||
                        groups.find(group => group.id === groupId)?.title !==
                            name
                    ) {
                        throw new Error("Conflicting native group membership")
                    }
                } else {
                    if (groups.some(group => group.title === name))
                        throw new Error("A native group already has this name")
                    groupId = await groupNativeTabs(windowId, ids, {
                        title: name,
                    })
                }
                // Preserve the visibility of inactive legacy groups without
                // changing the layout of existing native groups on retries.
                if (!existing && members.every(tab => tab.hidden && !tab.active)) {
                    await browserBg.tabGroups.update(groupId, { collapsed: true })
                }
                await browserBg.tabs.show(ids)
                migrated.set(name, groupId)
            } catch (error) {
                failures.push(`"${name}": ${error}`)
            }
        }

        // A later grouping operation can change an earlier group's membership.
        const final = await nativeGroupState(windowId)
        const titles = new Map(
            final.groups.map(group => [group.id, group.title]),
        )
        const finalTabs = new Map(final.tabs.map(tab => [tab.id, tab]))
        let verified = 0
        for (const [name, groupId] of migrated) {
            const members = byName.get(name)
            if (
                titles.get(groupId) !== name ||
                members.some(({ id }) => {
                    const tab = finalTabs.get(id)
                    return !tab || tab.groupId !== groupId || tab.hidden
                })
            ) {
                failures.push(`"${name}": Could not verify migrated tabs`)
                continue
            }
            await Promise.all(
                members.map(tab =>
                    browserBg.sessions.removeTabValue(
                        tab.id,
                        "tridactyl-tgroup",
                    ),
                ),
            )
            verified++
        }
        totalMigrated += verified
        if (verified === byName.size) {
            await browserBg.sessions.removeWindowValue(
                windowId,
                "tridactyl-tgroups",
            )
            await browserBg.sessions.removeWindowValue(
                windowId,
                "tridactyl-active-tgroup",
            )
        }
    }

    logger.info(`Migration complete. Migrated ${totalMigrated} groups.`)
    return failures
}
