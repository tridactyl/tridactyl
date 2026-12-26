import { queryAndURLwrangler } from "@src/lib/webext"
import * as webext from "@src/lib/webext"
import * as config from "@src/lib/config"
import * as Native from "@src/lib/native"
import * as Messaging from "@src/lib/messaging"
import * as DOM from "@src/lib/dom"
import state from "@src/state"
import * as rc from "@src/background/config_rc"

jest.mock("@src/lib/webext", () => ({
    ...jest.requireActual("@src/lib/webext"),
    activeTab: jest.fn().mockResolvedValue({ index: 0 }),
    activeTabId: jest.fn().mockResolvedValue(1),
    ownTab: jest.fn().mockResolvedValue({ id: 1 }),
    openInNewTab: jest.fn(),
    activeTabContainerId: jest.fn(),
    notBackground: jest.fn().mockReturnValue(false),
    queryAndURLwrangler: jest.fn(),
}))

jest.mock("@src/lib/messaging")
jest.mock("@src/background/config_rc")

jest.mock("@src/lib/native", () => ({
    ...jest.requireActual("@src/lib/native"),
    ff_cmdline: jest.fn(),
    getrcpath: jest.fn(),
    nativegate: jest.fn(),
    read: jest.fn(),
    run: jest.fn(),
}))

jest.mock("@src/lib/containers", () => ({
    ...jest.requireActual("@src/lib/containers"),
    fuzzyMatch: jest.fn().mockReturnValue("firefox-container-111"),
}))

jest.mock("editor-adapter", () => ({ getEditor: jest.fn() }))
jest.mock("@src/content/commandline_content", () => ({}))

// Missing from jest-webextension-mock.
const tabEvent = { addListener: jest.fn() }
Object.assign(browser.tabs, {
    onDetached: tabEvent,
    onAttached: tabEvent,
    onActivated: { addListener: jest.fn() },
})
Object.assign(browser.runtime, {
    getPlatformInfo: jest.fn(),
    sendNativeMessage: jest.fn(),
})
Object.assign(browser.commands, { update: jest.fn() })
Object.defineProperty(globalThis, "CSS", { value: {} })
Object.defineProperty(browser, "windows", {
    value: {
        create: jest.fn().mockResolvedValue({ tabs: [{ id: 42 }] }),
        getCurrent: jest.fn().mockReturnValue({ incognito: false }),
    },
})
Object.defineProperty(browser, "sessions", {
    value: { getTabValue: jest.fn(), setTabValue: jest.fn() },
})

webext.initLastAudibleTabTracking()
const backgroundExcmds = require("@src/.excmds_background.generated")
const { jsb, nativeopen, quickmarkremove, set, tabopen, unbind, winopen } =
    backgroundExcmds
const { followpage, js, ttscontrol } = require("@src/.excmds_content.generated")
const { focusinput, setmode } = require("@src/.excmds_content.generated")

test.each([
    ["next", ["READ MORE", ">", ">>"], ["^next\\b", ">", "more"], 1],
    ["prev", ["<<", "<", "READ OLDER"], ["^prev\\b", "<", "older"], 1],
    ["next", ["READ MORE", ">", ">>"], ">|more", 2],
] as const)(
    "`followpage %s` selects the expected text match",
    async (rel, texts, patterns, expected) => {
        await config.set("followpagepatterns", rel, patterns)
        document.body.innerHTML = "<a></a><a></a><a></a>"
        const anchors = Array.from(document.querySelectorAll("a"))
        anchors.forEach((anchor, index) => (anchor.innerText = texts[index]))
        const click = jest.fn()
        anchors[expected].addEventListener("click", click)

        followpage(rel)

        expect(click).toHaveBeenCalled()
    },
)

test("`focusinput -l` restores the shared input selector", async () => {
    document.body.innerHTML =
        '<textarea id="fallback"></textarea><textarea id="remembered"></textarea>'
    state.lastInputSelector = '[id="remembered"]'
    const isSubstantial = jest.spyOn(DOM, "isSubstantial").mockReturnValue(true)

    await focusinput("-l")

    expect(document.activeElement.id).toBe("remembered")
    isSubstantial.mockRestore()
})

test("`set` parses string and array followpage patterns", async () => {
    await set("followpagepatterns.next", '["next", ">"]')
    expect(config.get("followpagepatterns", "next")).toEqual(["next", ">"])
    await set("followpagepatterns.next", "[Nn]ext")
    expect(config.get("followpagepatterns", "next")).toBe("[Nn]ext")
    expect(() => set("followpagepatterns.next", "[1]")).toThrow()
})

test("`set` preserves deep custom arrays", async () => {
    await config.set("custom", "deep", "array", [0])
    await set("custom.deep.array", "[1,2]")

    expect(config.getDynamic("custom", "deep", "array")).toEqual([1, 2])
})

test("`set` accepts logging levels", async () => {
    await set("logging.native", "debug")

    expect(config.get("logging", "native")).toBe("debug")
})

test("`colourscheme --url` only refetches with `--update`", async () => {
    const args = ["--module=reader", "--url=x", "issue5490"]
    const fetchMock = jest
        .fn()
        .mockResolvedValueOnce({ text: async () => "" })
        .mockResolvedValueOnce({ text: async () => "updated" })
    const originalFetch = globalThis.fetch
    globalThis.fetch = fetchMock

    try {
        await backgroundExcmds.colourscheme(...args)
        await backgroundExcmds.colourscheme(...args)
        expect(fetchMock).toHaveBeenCalledTimes(1)

        await backgroundExcmds.colourscheme("--update", ...args)
        expect(fetchMock).toHaveBeenCalledTimes(2)
    } finally {
        globalThis.fetch = originalFetch
        await config.unset("customthemes", args[2])
    }
})

test("`autocontaindelete` removes only the matching rule", async () => {
    const pattern = "^https?://([^/]*\\.|)one\\.example/"
    await config.set("autocontain", pattern, "work")
    await config.set("autocontain", "two.example", "personal")
    await backgroundExcmds.autocontaindelete("-s", "one\\.example")
    expect(config.get("autocontain", pattern)).toBeUndefined()
    expect(config.get("autocontain", "two.example")).toBe("personal")
})

test.each(["insert", "input", "ignore"])(
    "`setmode` can enable count awareness in %s mode",
    async mode => {
        await setmode(mode, "countaware", "true")
        expect(config.get("modesubconfigs", mode, "countaware")).toBe("true")
        await config.unset("modesubconfigs", mode, "countaware")
        expect(config.get("modesubconfigs", mode, "countaware")).toBe("false")
    },
)

test.each(["invalid", "{}"])(
    "`set` rejects non-array custom array value %s",
    async value => {
        await config.set("custom", "deep", "array", [0])

        expect(() => set("custom.deep.array", value)).toThrow()
        expect(config.getDynamic("custom", "deep", "array")).toEqual([0])
    },
)

test.each(["none", "somecnt"])(
    '`tabopen("-c", "%s")` strips container arguments before URL handling',
    async container => {
        await tabopen("-c", container)

        expect(queryAndURLwrangler).toHaveBeenLastCalledWith([])
    },
)

test.each([
    ["js", js],
    ["jsb", jsb],
])("`%s -rc` caches RC-relative source", async (name, command) => {
    const filename = `${name}.js`
    jest.mocked(Native.getrcpath).mockResolvedValue("/config/tridactylrc")
    const read = jest.mocked(Native.read)
    read.mockClear().mockResolvedValue({
        cmd: "read",
        version: null,
        content: "null",
        code: 0,
    })

    for (const flag of ["-rc", "-rc", "-r", "-r"]) await command(flag, filename)

    expect(read).toHaveBeenCalledTimes(3)
    expect(read).toHaveBeenCalledWith(`/config/${filename}`)
})

test("`winopen` creates a neutral tab before navigating it", async () => {
    await winopen("https://example.com/")

    expect(browser.windows.create).toHaveBeenCalledWith({ url: "about:blank" })
    expect(browser.tabs.update).toHaveBeenCalledWith(42, {
        loadReplace: true,
        url: "https://example.com/",
    })
})

test("`getLastAudibleTab` prioritises current audio, falls back, and forgets closed tabs", async () => {
    const currentTab = { id: 1, windowId: 10 } as browser.tabs.Tab
    const previousTab = { id: 2, windowId: 20 } as browser.tabs.Tab
    const onUpdated = browser.tabs.onUpdated.addListener as jest.Mock
    const onRemoved = browser.tabs.onRemoved.addListener as jest.Mock
    onUpdated.mock.calls[0][0](previousTab.id, { audible: false }, previousTab)
    jest.mocked(browser.tabs.query).mockResolvedValue([])
    jest.mocked(browser.tabs.query).mockResolvedValueOnce([currentTab])
    await expect(webext.getLastAudibleTab()).resolves.toBe(currentTab)
    jest.mocked(browser.tabs.get).mockResolvedValueOnce(previousTab)
    await expect(webext.getLastAudibleTab()).resolves.toBe(previousTab)
    jest.mocked(browser.tabs.get).mockRejectedValueOnce(new Error())
    await expect(webext.getLastAudibleTab()).resolves.toBeUndefined()
    onRemoved.mock.calls[0][0](previousTab.id)
    jest.mocked(browser.tabs.get).mockClear()
    await webext.getLastAudibleTab()
    expect(browser.tabs.get).not.toHaveBeenCalled()
})

test("`changelistjump` skips closed tabs", async () => {
    state.prevInputs = [
        { inputId: "open", tab: 1 },
        { inputId: "closed", tab: 2 },
    ]
    const update = jest.mocked(browser.tabs.update)
    update.mockClear().mockRejectedValueOnce(new Error("Invalid tab ID"))

    await backgroundExcmds.changelistjump()

    expect(update.mock.calls).toEqual([
        [2, { active: true }],
        [1, { active: true }],
    ])
})

test.each([
    [7, [[2, { active: true }]]],
    [-1, []],
    [undefined, []],
])(
    "`splitnext` handles split view ID %s",
    async (splitViewId, expectedCalls) => {
        const query = jest.mocked(browser.tabs.query)
        const update = jest.mocked(browser.tabs.update)
        update.mockClear()
        query.mockResolvedValueOnce([
            { id: 1, active: true, splitViewId },
            { id: 2, active: false, splitViewId },
        ] as browser.tabs.Tab[])

        await backgroundExcmds.splitnext()
        expect(query).toHaveBeenLastCalledWith({ currentWindow: true })
        expect(update.mock.calls).toEqual(expectedCalls)
    },
)

test("`nativeopen` targets the running macOS Firefox application", async () => {
    jest.mocked(browser.runtime.getPlatformInfo).mockResolvedValue({
        arch: "x86-64",
        os: "mac",
    })
    jest.mocked(Native.nativegate).mockResolvedValue(true)
    jest.mocked(Native.ff_cmdline).mockResolvedValue([
        "/Applications/Firefox",
        "Nightly.app/Contents/MacOS/firefox",
    ])

    await nativeopen("https://example.com/")

    expect(Native.run).toHaveBeenCalledWith(
        `osascript -e 'on run argv' -e 'tell application "Firefox Nightly" to open location item 1 of argv' -e 'end run' 'https://example.com/'`,
    )
})

test("`:native` reports native messaging errors", async () => {
    jest.mocked(browser.runtime.sendNativeMessage).mockRejectedValueOnce(
        new Error("native_main.py does not exist, or is not executable"),
    )

    await backgroundExcmds.native()

    expect(Messaging.messageActiveTab).toHaveBeenCalledWith(
        "excmd_content",
        "fillcmdline",
        [expect.stringMatching(/nativeinstall.*native_main\.py/)],
    )
})

test.each(["mktridactylrc", "source"])(
    "`%s` rejects without native",
    async command => {
        jest.mocked(Native.nativegate).mockResolvedValue(false)

        await expect(backgroundExcmds[command]()).rejects.toThrow(
            new RegExp(`:nativeinstall.*:${command} --clipboard`),
        )
    },
)

test("`mktridactylrc` reports the written path", async () => {
    jest.mocked(Native.nativegate).mockResolvedValue(true)
    jest.mocked(rc.writeRc).mockResolvedValue("/tmp/tridactylrc")

    await backgroundExcmds.mktridactylrc()

    expect(Messaging.messageActiveTab).toHaveBeenCalledWith(
        "excmd_content",
        "fillcmdline_tmp",
        [3000, "# RC written to /tmp/tridactylrc"],
    )
})

test.each([
    [1, /already exists.*-f/],
    [2, /parent directory.*writable/],
])("`writerc` reports native error %i", async (code, error) => {
    jest.mocked(browser.runtime.sendNativeMessage).mockResolvedValueOnce({
        code,
    })

    await expect(
        Native.writerc("/tmp/tridactylrc", false, "secret config"),
    ).rejects.toThrow(error)
})

test.each([
    ["guiset_quiet", ["gui", "none"], "0.1.1"],
    ["exclaim_quiet", [], "0"],
    ["source_quiet", [], "0.1.3"],
])("`%s` suppresses missing-native errors", async (command, args, version) => {
    jest.mocked(Native.nativegate).mockClear().mockResolvedValue(false)

    await backgroundExcmds[command](...args)
    expect(Native.nativegate).toHaveBeenCalledWith(version, false)
})

test.each(["mktridactylrc", "source"])(
    "`%s --clipboard` does not require native",
    async command => {
        jest.mocked(Native.nativegate).mockClear()
        Object.assign(navigator, {
            clipboard: { readText: jest.fn(), writeText: jest.fn() },
        })

        await backgroundExcmds[command]("--clipboard")

        expect(Native.nativegate).not.toHaveBeenCalled()
    },
)

test("`quickmarkremove` unbinds every quickmark mapping", async () => {
    const bindings = ["gnq", "goq", "gwq", "gpq"]
    for (const binding of bindings) await config.set("nmaps", binding, "open")

    await quickmarkremove("q")

    const maps = config.get("nmaps")
    expect(bindings.every(binding => maps[binding] === undefined)).toBe(true)
})

test.each([undefined, "", "qq"])("`quickmarkremove` rejects %p", async key => {
    await expect(quickmarkremove(key)).rejects.toThrow("quickmarkremove syntax")
})

test("`unbind` bulk flags select prefixes, bindings and modes", async () => {
    const getAsync = jest.spyOn(config, "getAsync").mockResolvedValue(undefined)
    await config.set("nmaps", "z", "nop")
    await config.set("nmaps", "zz", "nop")
    await backgroundExcmds.bind("x", "tabdiscard", "--all")
    await config.set("imaps", "z", "nop")
    await unbind("--recursive", "--mode=normal", "z")
    const maps = config.get("nmaps")
    expect([maps.z, maps.zz]).toEqual([undefined, undefined])
    expect(maps.x).toBe("tabdiscard --all")
    expect(config.get("imaps", "z")).toBe("nop")
    jest.mocked(browser.commands.getAll).mockResolvedValue([
        { name: "command_1", shortcut: "Ctrl+6" },
    ])
    await config.set("nmaps", "z", "nop")
    await unbind("--recursive", "--mode=*", "z")
    expect(config.get("nmaps").z).toBeUndefined()
    expect(config.get("imaps").z).toBeUndefined()
    await unbind("--all", "--mode=*")
    expect(Object.keys(config.get("nmaps"))).toHaveLength(0)
    expect(browser.commands.update).toHaveBeenCalled()
    getAsync.mockRestore()
})

test.each([
    ["play", "resume", false],
    ["pause", "pause", false],
    ["playpause", "pause", false],
    ["playpause", "resume", true],
    ["stop", "cancel", false],
])("`ttscontrol %s` calls %s", async (action, method, paused) => {
    const speechSynthesis = {
        cancel: jest.fn(),
        pause: jest.fn(),
        paused,
        resume: jest.fn(),
    }
    Object.assign(window, { speechSynthesis })

    await ttscontrol(action)

    expect(speechSynthesis[method]).toHaveBeenCalled()
})

test("`ttscontrol` rejects unknown actions", async () => {
    await expect(ttscontrol("invalid")).rejects.toThrow(
        "Unknown text-to-speech action: invalid",
    )
})

describe("native tab group commands", () => {
    const commands = backgroundExcmds
    const groups = { query: jest.fn(), update: jest.fn(), get: jest.fn() }
    const group = jest.fn()
    const onActivated = jest.mocked(browser.tabs.onActivated.addListener).mock
        .calls[0][0]
    const originalGroup = browser.tabs.group
    const originalGroups = browser.tabGroups

    function windowTabs(titles: string[], memberships: number[], active = 0) {
        const nativeGroups = titles.map((title, i) => ({
            id: i + 1,
            title,
            windowId: 1,
        }))
        const tabs = memberships.map((groupId, i) => ({
            id: 10 + i,
            index: i,
            windowId: 1,
            groupId,
            active: i === active,
            lastAccessed: i === active ? 100 : 20 - i,
            pinned: false,
            hidden: false,
            title: "Tab " + i,
            url: "https://example.org/" + i,
            mutedInfo: { muted: false },
        }))
        groups.query.mockResolvedValue(nativeGroups)
        groups.get.mockImplementation(async id =>
            nativeGroups.find(g => g.id === id),
        )
        groups.update.mockResolvedValue({})
        jest.mocked(webext.activeTab).mockResolvedValue(
            tabs[active] as browser.tabs.Tab,
        )
        jest.mocked(browser.tabs.query).mockImplementation(
            async query =>
                tabs.filter(t =>
                    Object.entries(query).every(
                        ([key, value]) =>
                            key === "currentWindow" ||
                            value === undefined ||
                            t[key] === value,
                    ),
                ) as browser.tabs.Tab[],
        )
        jest.mocked(browser.tabs.get).mockImplementation(
            async id => tabs.find(t => t.id === id) as browser.tabs.Tab,
        )
        return tabs
    }

    beforeEach(() => {
        jest.clearAllMocks()
        Object.assign(browser, { tabGroups: groups })
        Object.assign(browser.tabs, { group })
        group.mockReset().mockResolvedValue(9)
        jest.mocked(browser.windows.getCurrent).mockResolvedValue({
            id: 1,
        } as browser.windows.Window)
    })

    afterEach(() => {
        Object.assign(browser, { tabGroups: originalGroups })
        Object.assign(browser.tabs, { group: originalGroup })
    })

    test.each([
        [1, [], 11, 10],
        [0, ["#"], 11, undefined],
    ] as const)(
        "close targets the correct duplicate from active index %i",
        async (index, args, closed, activated) => {
            windowTabs(["Work", "Work", "Home"], [1, 2, 3], index)
            await commands.tgroupclose(...args)
            expect(browser.tabs.remove).toHaveBeenCalledWith([closed])
            if (activated)
                expect(browser.tabs.update).toHaveBeenCalledWith(activated, {
                    active: true,
                })
            else expect(browser.tabs.update).not.toHaveBeenCalled()
        },
    )

    test("ambiguous names and duplicate renames fail before modifying any tabs", async () => {
        windowTabs(["Work", "Work", "Home"], [1, 2, 3], 2)
        await expect(commands.tgroupclose("Work")).rejects.toThrow(/ambiguous/i)
        await expect(commands.tgroupswitch("Work")).rejects.toThrow(
            /ambiguous/i,
        )
        await expect(commands.tgroupmove("Work")).rejects.toThrow(/ambiguous/i)
        await expect(commands.tgrouprename("Work")).rejects.toThrow(/exists/i)
        expect(browser.tabs.remove).not.toHaveBeenCalled()
        expect(groups.update).not.toHaveBeenCalled()
        expect(group).not.toHaveBeenCalled()
    })

    test("switch matches a literal wildcard title exactly", async () => {
        windowTabs(["Team X", "Team *", "Home"], [1, 2, 3], 2)
        await commands.tgroupswitch("Team", "*")
        expect(browser.tabs.update).toHaveBeenCalledWith(11, { active: true })
    })

    test("cycling from an ungrouped tab starts at either end of the tab strip", async () => {
        windowTabs(["Last", "First"], [2, 2, -1, 1], 2)
        await expect(commands.tgroupnext()).resolves.toBe("First")
        expect(browser.tabs.update).toHaveBeenLastCalledWith(10, { active: true })
        await expect(commands.tgroupprev()).resolves.toBe("Last")
        expect(browser.tabs.update).toHaveBeenLastCalledWith(13, { active: true })
    })

    test("cycling without any groups leaves the active tab alone", async () => {
        windowTabs([], [-1])
        await expect(commands.tgroupnext()).rejects.toThrow("No tab groups exist")
        expect(browser.tabs.update).not.toHaveBeenCalled()
    })

    test("toggle expands the named group even when a different group is active", async () => {
        windowTabs(["Here", "Team Blue"], [1, 2])
        groups.query.mockResolvedValue([
            { id: 1, title: "Here", collapsed: false },
            { id: 2, title: "Team Blue", collapsed: true },
        ])
        await commands.tgrouptoggle("Team", "Blue")
        expect(groups.update).toHaveBeenCalledWith(2, { collapsed: false })
    })

    test("untitled groups count for cycling, rename and first-group behavior", async () => {
        windowTabs(["", ""], [1, 2, -1, -1])
        await commands.tgroupnext()
        expect(browser.tabs.update).toHaveBeenCalledWith(11, { active: true })
        await commands.tgrouprename("My", "Team")
        expect(groups.update).toHaveBeenCalledWith(1, { title: "My Team" })
        windowTabs([""], [1, -1, -1], 1)
        await commands.tgroupswitch("Work")
        expect(group).toHaveBeenCalledWith({
            tabIds: [11],
            createProperties: { windowId: 1 },
        })
    })

    test.each(["tgroupmove", "tgroupattach"])("%s refuses pinned tabs", async command => {
        const tabs = windowTabs(["Work"], [-1, 1])
        tabs[0].pinned = true
        await expect(commands[command]("Work")).rejects.toThrow(/unpin/i)
        expect(group).not.toHaveBeenCalled()
    })

    test("moving a tab leaves a collapsed destination alone when focus stays behind", async () => {
        const tabs = windowTabs(["A", "B"], [1, 1, 2])
        groups.query.mockResolvedValue([{ id: 1, title: "A" }, { id: 2, title: "B", collapsed: true }])
        group.mockImplementationOnce(async () => (tabs[0].groupId = 2))
        await commands.tgroupattach("B")
        expect(browser.tabs.update).toHaveBeenCalledWith(11, { active: true })
        expect(groups.update).not.toHaveBeenCalledWith(2, { collapsed: false })
    })

    test.each(["tgroupcollapse", "tgroupexpand", "tgrouptoggle"])("%s resolves # by ID", async command => {
        windowTabs(["Work", "Work"], [1, 2])
        await commands[command]("#")
        expect(groups.update).toHaveBeenCalledWith(2, { collapsed: command !== "tgroupexpand" })
    })

    test.each([[false, "2"], [true, "2"], [false, "#"]] as const)(
        "tab lookup (all=%s, key=%s) expands the destination before activation",
        async (all, key) => {
            windowTabs(["Work"], [-1, 1])
            await commands.tab_helper(false, all, key)
            expect(groups.update).toHaveBeenCalledWith(1, { collapsed: false })
            expect(browser.tabs.update).toHaveBeenCalledWith(11, { active: true })
            expect(groups.update.mock.invocationCallOrder[0]).toBeLessThan(
                jest.mocked(browser.tabs.update).mock.invocationCallOrder[0],
            )
        },
    )

    test("ungrouped navigation includes grouped tabs in the window", async () => {
        windowTabs(["Work"], [-1, 1, -1])
        await commands.tabnext()
        expect(browser.tabs.update).toHaveBeenCalledWith(11, { active: true })
    })

    test("switch parses a color on creation but prefers an exact title", async () => {
        windowTabs([], [-1])
        await commands.tgroupswitch("Team", "Blue")
        expect(groups.update).toHaveBeenCalledWith(9, { title: "Team", color: "blue" })
        windowTabs(["Team", "Team Blue"], [1, 2])
        await commands.tgroupswitch("Team", "Blue")
        expect(browser.tabs.update).toHaveBeenCalledWith(11, { active: true })
        windowTabs([], [-1])
        await commands.tgroupcreate("--", "Team", "Blue")
        expect(groups.update).toHaveBeenLastCalledWith(9, { title: "Team Blue" })
    })

    test("abort only ungroups native members and propagates Firefox errors", async () => {
        windowTabs(["Work", "Home"], [1, -1, 2])
        const ungroup = jest.fn().mockRejectedValue(new Error("Ungroup failed"))
        const original = browser.tabs.ungroup
        Object.assign(browser.tabs, { ungroup })
        try {
            await expect(commands.tgroupabort()).rejects.toThrow("Ungroup failed")
            expect(ungroup).toHaveBeenCalledWith([10, 12])
            expect(browser.tabs.remove).not.toHaveBeenCalled()
        } finally {
            Object.assign(browser.tabs, { ungroup: original })
        }
    })

    test("ungrouped tabs have no implicit rename or close target", async () => {
        windowTabs(["A", "B"], [1, 2, -1], 2)
        await expect(commands.tgrouprename("C")).rejects.toThrow(
            /not in a tab group/i,
        )
        await expect(commands.tgroupclose()).rejects.toThrow(
            /not in a tab group/i,
        )
        expect(browser.tabs.update).not.toHaveBeenCalled()
        expect(browser.tabs.remove).not.toHaveBeenCalled()
    })

    test("the only group is a valid alternate from a loose tab", async () => {
        windowTabs(["Work"], [1, -1], 1)
        await commands.tgroupswitch("#")
        expect(browser.tabs.update).toHaveBeenCalledWith(10, { active: true })
    })

    test("attach creates the first group with just the current tab", async () => {
        windowTabs([], [-1, -1])
        await commands.tgroupattach("My", "Team")
        expect(group).toHaveBeenCalledWith({
            tabIds: [10],
            createProperties: { windowId: 1 },
        })
        expect(groups.update).toHaveBeenCalledWith(9, { title: "My Team" })
    })

    test("a rejected move leaves focus and status alone", async () => {
        windowTabs(["A", "B"], [1, 1, 2])
        group.mockRejectedValueOnce(new Error("group failed"))
        await expect(commands.tgroupmove("B")).rejects.toThrow("group failed")
        expect(browser.tabs.update).not.toHaveBeenCalled()
        expect(Messaging.messageActiveTab).not.toHaveBeenCalled()
        expect(Messaging.messageTab).not.toHaveBeenCalled()
    })

    test("moving a split view selects the remaining source tab", async () => {
        const tabs = windowTabs(["A", "B"], [1, 1, 1, 2])
        group.mockImplementationOnce(async () => {
            tabs[0].groupId = tabs[1].groupId = 2
            return 2
        })
        await commands.tgroupmove("B")
        expect(browser.tabs.update).toHaveBeenCalledWith(12, { active: true })
    })

    test("collect preserves non-color suffixes and leaves an unrelated active tab alone", async () => {
        windowTabs(["A"], [1, -1])
        await commands.tgroupcollect("Team", "constructor")
        expect(groups.update).toHaveBeenCalledWith(9, {
            title: "Team constructor",
        })
        expect(Messaging.messageActiveTab).not.toHaveBeenCalled()
        expect(Messaging.messageTab).not.toHaveBeenCalled()
    })

    test("collect normalizes a color and refreshes only the collected active tab", async () => {
        windowTabs(["Other"], [1, -1, -1], 1)
        await commands.tgroupcollect("New", "Team", "Gray")
        expect(group).toHaveBeenCalledWith({
            tabIds: [11, 12],
            createProperties: { windowId: 1 },
        })
        expect(groups.update).toHaveBeenCalledWith(9, {
            title: "New Team",
            color: "grey",
        })
        expect(Messaging.messageTab).toHaveBeenCalledWith(
            11,
            "excmd_content",
            "setContentStateGroup",
            ["New Team"],
        )
    })

    test("move to # keeps the alternate ID even when titles match", async () => {
        const tabs = windowTabs(["Work", "Work"], [1, 2], 1)
        group.mockImplementationOnce(async () => {
            tabs[1].groupId = 1
            return 1
        })
        await commands.tgroupmove("#")
        expect(group).toHaveBeenCalledWith({ tabIds: [11], groupId: 1 })
        expect(browser.tabs.update).not.toHaveBeenCalled()
    })

    test("large backward counts wrap within the active group", async () => {
        windowTabs(["A", "B"], [1, 1, 2, 2, 2])
        await commands.tabprev("3")
        expect(browser.tabs.update).toHaveBeenCalledWith(11, { active: true })
    })

    test("activation targets the event tab even when another window has focus", async () => {
        windowTabs(["A", "B"], [1, 2], 1)
        await onActivated({ tabId: 11, windowId: 1 })
        expect(Messaging.messageTab).toHaveBeenCalledWith(
            11,
            "excmd_content",
            "setContentStateGroup",
            ["B"],
        )
        expect(Messaging.messageActiveTab).not.toHaveBeenCalled()
    })

    test("a late activation cannot overwrite a newer selection", async () => {
        windowTabs(["A", "B"], [1, 2], 1)
        let complete: (tabs: browser.tabs.Tab[]) => void
        jest.mocked(browser.tabs.query).mockReturnValueOnce(
            new Promise(resolve => {
                complete = resolve
            }),
        )
        const pending = onActivated({ tabId: 10, windowId: 1 })
        await onActivated({ tabId: 11, windowId: 1 })
        complete([{ id: 10, groupId: 1 } as browser.tabs.Tab])
        await pending
        expect(jest.mocked(Messaging.messageTab).mock.calls).toEqual([
            [11, "excmd_content", "setContentStateGroup", ["B"]],
        ])
    })

    test("group completions mark ambiguous names and do not offer the reserved # title", async () => {
        require("./lib/DANGEROUS-html-tagged-template.js")
        const { TabGroupCompletionSource } = require("./completions/TabGroup")
        windowTabs(["Work", "Work", "#", "Home"], [1, 2, 3, 4], 1)
        const source = new TabGroupCompletionSource(document.body)
        await source.filter("tgroupclose ")
        expect(source.visibleCompletions()).toEqual([
            "tgroupclose Work",
            "tgroupclose Work",
            "tgroupclose Home",
        ])
        expect(
            source.options
                .slice(0, 2)
                .map(option => option.html.querySelector(".title").textContent),
        ).toEqual(["Work (ambiguous)", "Work (ambiguous)"])
    })

    test("typing # keeps the alternate selector even when titles are duplicates", async () => {
        require("./lib/DANGEROUS-html-tagged-template.js")
        const { TabGroupCompletionSource } = require("./completions/TabGroup")
        windowTabs(["Work", "Work", "Home"], [1, 2, 3], 1)
        const source = new TabGroupCompletionSource(document.body)
        await source.filter("tgroupclose #")
        expect(source.completion).toBeUndefined()
    })

    test("editing a visible tab prefix changes the numbering scope in both directions", async () => {
        require("./lib/DANGEROUS-html-tagged-template.js")
        const { BufferCompletionSource } = require("./completions/Tab")
        windowTabs(["A", "B"], [1, 1, 2, 2], 2)
        Object.assign(browser, {
            contextualIdentities: { query: jest.fn().mockResolvedValue([]) },
        })
        HTMLElement.prototype.scrollIntoView = jest.fn()
        const source = new BufferCompletionSource(document.body)
        for (const [prefix, ids] of [
            ["tab ", [12, 13]],
            ["tabclose ", [10, 11, 12, 13]],
            ["tab ", [12, 13]],
        ]) {
            await source.filter(prefix)
            expect(source.options.map(option => option.tabId)).toEqual(ids)
        }
    })
})
