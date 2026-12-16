import {
    _resetNativeTabGroupsCache,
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
        activeWindowId: jest.fn().mockResolvedValue(1),
        activeTabId: jest.fn().mockResolvedValue(10),
        removeActiveWindowValue: jest.fn(),
    }
})

const bg = webext.browserBg as any

describe("native tab groups", () => {
    beforeEach(() => {
        jest.clearAllMocks()
        ;(webext.activeWindowId as jest.Mock).mockResolvedValue(1)
        ;(webext.activeTabId as jest.Mock).mockResolvedValue(10)
        _resetNativeTabGroupsCache()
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

    test("migrateToNativeGroups unhides tabs and preserves legacy data on partial failure", async () => {
        bg.windows.getAll.mockResolvedValue([{ id: 1 }])
        bg.sessions.getWindowValue.mockResolvedValue(["ok", "bad"])
        bg.tabs.query.mockResolvedValue([
            { id: 10, windowId: 1 },
            { id: 11, windowId: 1 },
        ])
        bg.sessions.getTabValue.mockImplementation((tabId: number) =>
            Promise.resolve(tabId === 10 ? "ok" : "bad"),
        )
        bg.tabs.group
            .mockResolvedValueOnce(50)
            .mockRejectedValueOnce(new Error("boom"))
        bg.tabGroups.update.mockResolvedValue({})
        bg.tabs.show.mockResolvedValue(undefined)
        bg.sessions.removeTabValue.mockResolvedValue(undefined)

        await migrateToNativeGroups()

        expect(bg.tabs.create).not.toHaveBeenCalled()
        expect(bg.tabs.show).toHaveBeenCalledWith([10])
        expect(bg.sessions.removeTabValue).toHaveBeenCalledWith(
            10,
            "tridactyl-tgroup",
        )
        expect(bg.sessions.removeTabValue).not.toHaveBeenCalledWith(
            11,
            "tridactyl-tgroup",
        )
        expect(bg.sessions.removeWindowValue).not.toHaveBeenCalled()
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
        await tgroupHandleTabActivated({ windowId: 1, tab: 1 })

        expect(bg.tabs.query).not.toHaveBeenCalled()
        expect(bg.tabs.group).not.toHaveBeenCalled()
        expect(bg.tabs.ungroup).not.toHaveBeenCalled()
        expect(bg.sessions.setTabValue).not.toHaveBeenCalled()
    })
})
