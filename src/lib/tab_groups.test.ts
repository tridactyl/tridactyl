import {
    hasNativeTabGroups,
    tabTgroup,
    migrateToNativeGroups,
    moveNativeGroup,
    setNativeGroupCollapsed,
    setTabTgroup,
    tgroupActivate,
    tgroupHandleTabActivated,
    tgroupHandleTabAttached,
    tgroupHandleTabCreated,
    tgroupHandleTabDetached,
    tgroupHandleTabRemoved,
    tgroupHandleTabUpdated,
    tgroupTabs,
    windowLastTgroup,
} from "./tab_groups"
import * as webext from "./webext"
import { message } from "./messaging"

jest.mock("./messaging", () => ({ message: jest.fn() }))

jest.mock("./webext", () => {
    const mockBrowserBg = {
        tabs: {
            query: jest.fn(),
            get: jest.fn(),
            group: jest.fn(),
            ungroup: jest.fn(),
            update: jest.fn(),
            show: jest.fn(),
            create: jest.fn(),
            remove: jest.fn(),
        },
        tabGroups: {
            query: jest.fn(),
            get: jest.fn(),
            update: jest.fn(),
            move: jest.fn(),
        },
        windows: {
            getAll: jest.fn(),
        },
        sessions: {
            getWindowValue: jest.fn(),
            setWindowValue: jest.fn(),
            removeWindowValue: jest.fn(),
            getTabValue: jest.fn(),
            setTabValue: jest.fn(),
            removeTabValue: jest.fn(),
        },
    }
    return {
        browserBg: mockBrowserBg,
        inContentScript: jest.fn(),
        activeWindowId: jest.fn().mockResolvedValue(1),
        activeTabId: jest.fn().mockResolvedValue(10),
        removeActiveWindowValue: jest.fn(),
    }
})

const bg = webext.browserBg as any

describe("native tab groups", () => {
    beforeEach(() => {
        jest.resetAllMocks()
        ;(webext.activeWindowId as jest.Mock).mockResolvedValue(1)
        ;(webext.activeTabId as jest.Mock).mockResolvedValue(10)
    })

    test("content scripts ask the background for the owning tab's group", async () => {
        jest.mocked(webext.inContentScript).mockReturnValue(true)
        jest.mocked(message).mockResolvedValue("Work")

        expect(hasNativeTabGroups()).toBe(false)
        await expect(tabTgroup(42)).resolves.toBe("Work")
        expect(message).toHaveBeenCalledWith("tab_groups_background", "tabTgroup", 42)
        expect(bg.tabs.get).not.toHaveBeenCalled()
    })

    test("tabs.group alone still uses the saved group for the requested tab", async () => {
        const groups = bg.tabGroups
        bg.tabGroups = undefined
        try {
            bg.sessions.getTabValue.mockResolvedValue("Legacy")
            await expect(tabTgroup(42)).resolves.toBe("Legacy")
            expect(bg.sessions.getTabValue).toHaveBeenCalledWith(42, "tridactyl-tgroup")
        } finally {
            bg.tabGroups = groups
        }
    })

    test("setTabTgroup creates new native group directly without temp tab", async () => {
        bg.tabs.get.mockResolvedValue({ id: 10, windowId: 1 })
        bg.tabGroups.query.mockResolvedValue([])
        bg.tabs.group.mockResolvedValue(42)
        bg.tabGroups.update.mockResolvedValue({})

        const gid = await setTabTgroup("work", [10, 11])

        expect(gid).toBe(42)
        expect(bg.tabs.create).not.toHaveBeenCalled()
        expect(bg.tabs.remove).not.toHaveBeenCalled()
        expect(bg.tabs.group).toHaveBeenCalledWith({
            tabIds: [10, 11],
            createProperties: { windowId: 1 },
        })
        expect(bg.tabGroups.update).toHaveBeenCalledWith(42, { title: "work" })
    })

    test("setTabTgroup reuses existing native group", async () => {
        bg.tabs.get.mockResolvedValue({ id: 10, windowId: 1 })
        bg.tabGroups.query.mockResolvedValue([{ id: 7, title: "work" }])
        bg.tabs.group.mockResolvedValue(7)

        await setTabTgroup("work", 10)

        expect(bg.tabs.group).toHaveBeenCalledWith({
            tabIds: [10],
            groupId: 7,
        })
        expect(bg.tabGroups.update).not.toHaveBeenCalled()
    })

    test("moveNativeGroup moves right using tab-strip index adjusted for group size", async () => {
        // Pinned tab at 0; group A at indices 1,2; ungrouped at 3; group B at 4,5
        bg.tabGroups.query.mockResolvedValue([
            { id: 100, title: "A" },
            { id: 200, title: "B" },
        ])
        bg.tabs.query.mockResolvedValue([
            { id: 1, index: 0, pinned: true, groupId: -1, active: false },
            { id: 2, index: 1, pinned: false, groupId: 100, active: true },
            { id: 3, index: 2, pinned: false, groupId: 100, active: false },
            { id: 4, index: 3, pinned: false, groupId: -1, active: false },
            { id: 5, index: 4, pinned: false, groupId: 200, active: false },
            { id: 6, index: 5, pinned: false, groupId: 200, active: false },
        ])
        bg.tabGroups.move.mockResolvedValue({})

        await moveNativeGroup("B")

        // targetFirstIdx (4) - currentTabs.length (2) = 2
        expect(bg.tabGroups.move).toHaveBeenCalledWith(100, {
            index: 2,
            windowId: 1,
        })
    })

    test("moveNativeGroup moves left to target group first tab index", async () => {
        bg.tabGroups.query.mockResolvedValue([
            { id: 100, title: "A" },
            { id: 200, title: "B" },
        ])
        bg.tabs.query.mockResolvedValue([
            { id: 1, index: 0, pinned: true, groupId: -1, active: false },
            { id: 2, index: 1, pinned: false, groupId: 100, active: false },
            { id: 3, index: 2, pinned: false, groupId: 200, active: true },
        ])
        bg.tabGroups.move.mockResolvedValue({})

        await moveNativeGroup("A")

        expect(bg.tabGroups.move).toHaveBeenCalledWith(200, {
            index: 1,
            windowId: 1,
        })
    })

    test.each(["query", "group", "update"])(
        "native %s failure cannot fall through to a session write",
        async step => {
            bg.tabs.get.mockResolvedValue({ id: 10, windowId: 1 })
            bg.tabGroups.query.mockResolvedValue([])
            bg.tabs.group.mockResolvedValue(42)
            const api = step === "group" ? bg.tabs : bg.tabGroups
            api[step].mockRejectedValueOnce(new Error(step))
            await expect(setTabTgroup("work", 10)).rejects.toThrow(step)
            expect(bg.sessions.setTabValue).not.toHaveBeenCalled()
        },
    )

    describe("migration", () => {
        beforeEach(() => {
            bg.windows.getAll.mockResolvedValue([{ id: 1 }])
            bg.sessions.getWindowValue.mockResolvedValue(["work", "home"])
            bg.sessions.getTabValue.mockImplementation(async id =>
                id === 10 ? "work" : "home",
            )
            bg.tabs.group.mockResolvedValue(50)
            bg.tabGroups.query.mockResolvedValue([])
            bg.tabGroups.update.mockResolvedValue({})
            bg.tabs.show.mockResolvedValue(undefined)
        })

        test("clears only successfully named, shown and verified groups", async () => {
            bg.tabs.query
                .mockResolvedValueOnce([{ id: 10 }, { id: 11 }])
                .mockResolvedValue([
                    { id: 10, groupId: 50 },
                    { id: 11, groupId: -1 },
                ])
            bg.tabGroups.query
                .mockResolvedValueOnce([])
                .mockResolvedValue([{ id: 50, title: "work" }])
            bg.tabs.group
                .mockResolvedValueOnce(50)
                .mockRejectedValueOnce(new Error("boom"))
            await migrateToNativeGroups()
            expect(bg.tabs.group).toHaveBeenCalledWith({
                tabIds: [10],
                createProperties: { windowId: 1 },
            })
            expect(bg.tabGroups.update).toHaveBeenCalledWith(50, {
                title: "work",
            })
            expect(bg.tabs.show).toHaveBeenCalledWith([10])
            expect(bg.sessions.removeTabValue.mock.calls).toEqual([
                [10, "tridactyl-tgroup"],
            ])
            expect(bg.sessions.removeWindowValue).not.toHaveBeenCalled()
        })

        test("conflicting split views and existing groups retain their assignments", async () => {
            bg.tabs.query.mockResolvedValue([
                { id: 10, splitViewId: 0 },
                { id: 11, splitViewId: 0 },
            ])
            const splitFailures = await migrateToNativeGroups()
            expect(splitFailures).toHaveLength(2)
            expect(splitFailures.join(" ")).toMatch(/split-view/)
            bg.tabs.query.mockResolvedValue([{ id: 10, groupId: 7 }])
            bg.tabGroups.query.mockResolvedValue([{ id: 7, title: "other" }])
            await migrateToNativeGroups()
            expect(bg.tabs.group).not.toHaveBeenCalled()
            expect(bg.sessions.removeTabValue).not.toHaveBeenCalled()
            expect(bg.sessions.removeWindowValue).not.toHaveBeenCalled()
        })

        test.each(["update", "show", "membership", "title", "hidden"])(
            "retains metadata on %s failure after grouping",
            async step => {
                bg.tabs.query
                    .mockResolvedValueOnce([{ id: 10 }])
                    .mockResolvedValue([
                        {
                            id: 10,
                            groupId: step === "membership" ? 51 : 50,
                            hidden: step === "hidden",
                        },
                    ])
                bg.tabGroups.query
                    .mockResolvedValueOnce([])
                    .mockResolvedValue([
                        { id: 50, title: step === "title" ? "other" : "work" },
                    ])
                if (step === "update")
                    bg.tabGroups.update.mockRejectedValueOnce(new Error(step))
                if (step === "show")
                    bg.tabs.show.mockRejectedValueOnce(new Error(step))
                await migrateToNativeGroups()
                expect(bg.tabs.group).toHaveBeenCalledTimes(1)
                expect(bg.sessions.removeTabValue).not.toHaveBeenCalled()
                expect(bg.sessions.removeWindowValue).not.toHaveBeenCalled()
            },
        )

        test("retry finishes an already grouped split view without regrouping", async () => {
            bg.sessions.getTabValue.mockResolvedValue("work")
            bg.tabs.query.mockResolvedValue([
                { id: 10, groupId: 50, splitViewId: 1 },
                { id: 11, groupId: 50, splitViewId: 1 },
            ])
            bg.tabGroups.query.mockResolvedValue([{ id: 50, title: "work" }])
            await migrateToNativeGroups()
            expect(bg.tabs.group).not.toHaveBeenCalled()
            expect(bg.tabs.show).toHaveBeenCalledWith([10, 11])
            expect(bg.sessions.removeTabValue).toHaveBeenCalledTimes(2)
            expect(bg.sessions.removeWindowValue.mock.calls).toEqual([
                [1, "tridactyl-tgroups"],
                [1, "tridactyl-active-tgroup"],
            ])
        })
    })

    test("tgroupTabs filters in a single tabs.query call", async () => {
        bg.tabGroups.query.mockResolvedValue([{ id: 5, title: "dev" }])
        bg.tabs.query.mockResolvedValue([
            { id: 1, groupId: 5 },
            { id: 2, groupId: -1 },
            { id: 3, groupId: 6 },
        ])

        const same = await tgroupTabs("dev", false, 1)
        const other = await tgroupTabs("dev", true, 1)

        expect(same.map(t => t.id)).toEqual([1])
        expect(other.map(t => t.id)).toEqual([2, 3])
        expect(bg.tabs.query).toHaveBeenCalledTimes(2)
    })

    test("windowLastTgroup returns MRU non-active group in two queries", async () => {
        bg.tabGroups.query.mockResolvedValue([
            { id: 1, title: "cur" },
            { id: 2, title: "old" },
            { id: 3, title: "recent" },
        ])
        bg.tabs.query.mockResolvedValue([
            { id: 10, groupId: 1, active: true, lastAccessed: 9999 },
            { id: 11, groupId: 2, active: false, lastAccessed: 100 },
            { id: 12, groupId: 3, active: false, lastAccessed: 500 },
        ])

        const last = await windowLastTgroup(1)
        expect(last).toBe("recent")
        expect(bg.tabGroups.query).toHaveBeenCalledTimes(1)
        expect(bg.tabs.query).toHaveBeenCalledTimes(1)
    })

    test("setNativeGroupCollapsed toggles current untitled group by groupId", async () => {
        bg.tabs.query.mockResolvedValue([{ id: 10, groupId: 99, active: true }])
        bg.tabGroups.get.mockResolvedValue({
            id: 99,
            title: "",
            collapsed: false,
        })
        bg.tabGroups.update.mockResolvedValue({})

        const title = await setNativeGroupCollapsed(undefined, "toggle")

        expect(title).toBe("")
        expect(bg.tabGroups.update).toHaveBeenCalledWith(99, { collapsed: true })
    })

    test("tgroupActivate expands collapsed native group and activates MRU tab", async () => {
        bg.tabGroups.query.mockResolvedValue([{ id: 8, title: "docs" }])
        bg.tabGroups.update.mockResolvedValue({})
        bg.tabs.query.mockResolvedValue([
            { id: 21, groupId: 8, lastAccessed: 100 },
            { id: 22, groupId: 8, lastAccessed: 500 },
        ])
        bg.tabs.update.mockResolvedValue({})

        await tgroupActivate("docs")

        expect(bg.tabGroups.update).toHaveBeenCalledWith(8, { collapsed: false })
        expect(bg.tabs.update).toHaveBeenCalledWith(22, { active: true })
    })

    test("legacy tab event handlers are no-ops in native mode", async () => {
        await tgroupHandleTabCreated({ id: 1, windowId: 1 } as any)
        await tgroupHandleTabAttached(1, { newWindowId: 1 })
        await tgroupHandleTabUpdated(1, { pinned: true }, { windowId: 1 } as any)
        await tgroupHandleTabRemoved(1, { windowId: 1, isWindowClosing: false })
        await tgroupHandleTabDetached(1, { oldWindowId: 1 })
        await tgroupHandleTabActivated({ windowId: 1, tabId: 1 })

        expect(bg.tabs.query).not.toHaveBeenCalled()
        expect(bg.tabs.group).not.toHaveBeenCalled()
        expect(bg.tabs.ungroup).not.toHaveBeenCalled()
        expect(bg.sessions.setTabValue).not.toHaveBeenCalled()
    })
})
