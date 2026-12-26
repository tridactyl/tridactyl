import {
    hasNativeTabGroups,
    tabTgroup,
    migrateToNativeGroups,
    moveNativeGroup,
    setNativeGroupCollapsed,
    activateNativeGroup,
    groupNativeTabs,
    nativeGroupState,
    windowTgroup,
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
    }
})

const bg = webext.browserBg as any

describe("native tab groups", () => {
    beforeEach(() => {
        jest.resetAllMocks()
        ;(webext.activeWindowId as jest.Mock).mockResolvedValue(1)
    })

    test("content scripts ask the background for the owning tab's group", async () => {
        jest.mocked(webext.inContentScript).mockReturnValue(true)
        jest.mocked(message).mockResolvedValue("Work")

        expect(hasNativeTabGroups()).toBe(false)
        await expect(tabTgroup(42)).resolves.toBe("Work")
        expect(message).toHaveBeenCalledWith("tab_groups_background", "tabTgroup", 42)
        expect(bg.tabs.get).not.toHaveBeenCalled()
    })

    test("an unavailable API never exposes saved groups as active", async () => {
        const groups = bg.tabGroups
        bg.tabGroups = undefined
        try {
            await expect(tabTgroup(42)).resolves.toBeUndefined()
            await expect(windowTgroup(1)).resolves.toBeUndefined()
            await expect(migrateToNativeGroups()).rejects.toThrow(/not available/)
            expect(bg.sessions.getTabValue).not.toHaveBeenCalled()
            expect(bg.sessions.getWindowValue).not.toHaveBeenCalled()
        } finally {
            bg.tabGroups = groups
        }
    })

    test("a closed native group cannot resurrect a saved title", async () => {
        bg.tabs.get.mockResolvedValue({ id: 42, groupId: 7 })
        bg.tabGroups.get.mockRejectedValue(new Error("Missing group"))
        bg.sessions.getTabValue.mockResolvedValue("Old title")
        await expect(tabTgroup(42)).resolves.toBeUndefined()
        expect(bg.sessions.getTabValue).not.toHaveBeenCalled()
    })

    test("creates a native group directly with the selected tabs", async () => {
        bg.tabs.group.mockResolvedValue(42)
        await expect(groupNativeTabs(1, [10, 11], { title: "work" })).resolves.toBe(42)
        expect(bg.tabs.group).toHaveBeenCalledWith({
            tabIds: [10, 11],
            createProperties: { windowId: 1 },
        })
        expect(bg.tabGroups.update).toHaveBeenCalledWith(42, { title: "work" })
    })

    test("adding a tab to an existing group preserves its title", async () => {
        await groupNativeTabs(1, [10], 7)
        expect(bg.tabs.group).toHaveBeenCalledWith({ tabIds: [10], groupId: 7 })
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

    test.each(["group", "update"])(
        "native %s failure cannot fall through to a session write",
        async step => {
            bg.tabs.group.mockResolvedValue(42)
            bg.tabs.query.mockResolvedValue([{ id: 10, groupId: 42 }])
            const api = step === "group" ? bg.tabs : bg.tabGroups
            api[step].mockRejectedValueOnce(new Error(step))
            await expect(groupNativeTabs(1, [10], { title: "work" })).rejects.toThrow(step)
            expect(bg.sessions.setTabValue).not.toHaveBeenCalled()
            if (step === "update") expect(bg.tabs.ungroup).toHaveBeenCalledWith([10])
            else expect(bg.tabs.ungroup).not.toHaveBeenCalled()
        },
    )

    test("a failed rename restores only the moved tab to a surviving source", async () => {
        bg.tabs.group.mockResolvedValue(42)
        bg.tabGroups.update.mockRejectedValue(new Error("title failed"))
        bg.tabs.query.mockResolvedValueOnce([{ id: 10 }, { id: 12 }])
            .mockResolvedValueOnce([{ id: 11 }])
        await expect(groupNativeTabs(1, [10], { title: "work" }, 7))
            .rejects.toThrow("title failed")
        expect(bg.tabs.group).toHaveBeenLastCalledWith({ tabIds: [10], groupId: 7 })
    })

    test("moving before # resolves the alternate by ID despite duplicate titles", async () => {
        bg.tabGroups.query.mockResolvedValue([{ id: 1, title: "A" }, { id: 2, title: "A" }])
        bg.tabs.query.mockResolvedValue([
            { index: 0, groupId: 2 }, { index: 1, groupId: 1, active: true },
        ])
        await moveNativeGroup("#")
        expect(bg.tabGroups.move).toHaveBeenCalledWith(1, { index: 0, windowId: 1 })
    })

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

        test("pinned tabs and unrelated same-name groups block migration without losing assignments", async () => {
            bg.tabs.query.mockResolvedValue([{ id: 10, pinned: true }, { id: 11 }])
            bg.tabGroups.query.mockResolvedValue([{ id: 7, title: "home" }])
            const failures = await migrateToNativeGroups()
            expect(failures.join(" ")).toMatch(/work.*Unpin/)
            expect(failures.join(" ")).toMatch(/home.*already/)
            expect(bg.tabs.group).not.toHaveBeenCalled()
            expect(bg.sessions.removeTabValue).not.toHaveBeenCalled()
            expect(bg.sessions.removeWindowValue).not.toHaveBeenCalled()
        })

        test("previously hidden tabs become visible inside a collapsed group", async () => {
            bg.tabs.query.mockResolvedValueOnce([{ id: 10, hidden: true }])
                .mockResolvedValue([{ id: 10, groupId: 50, hidden: false }])
            bg.tabGroups.query.mockResolvedValueOnce([]).mockResolvedValue([{ id: 50, title: "work" }])
            await expect(migrateToNativeGroups()).resolves.toEqual([])
            expect(bg.tabGroups.update).toHaveBeenCalledWith(50, { collapsed: true })
            expect(bg.tabs.show).toHaveBeenCalledWith([10])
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

    test("nativeGroupState returns MRU non-active group in two queries", async () => {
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

        const { alternate } = await nativeGroupState(1)
        expect(alternate.id).toBe(3)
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

    test("activateNativeGroup expands collapsed native group and activates MRU tab", async () => {
        bg.tabGroups.update.mockResolvedValue({})
        bg.tabs.query.mockResolvedValue([
            { id: 21, groupId: 8, lastAccessed: 100 },
            { id: 22, groupId: 8, lastAccessed: 500 },
        ])
        bg.tabs.update.mockResolvedValue({})

        await activateNativeGroup(8, 1)

        expect(bg.tabGroups.update).toHaveBeenCalledWith(8, { collapsed: false })
        expect(bg.tabs.update).toHaveBeenCalledWith(22, { active: true })
    })
})
