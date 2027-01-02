import { testAll, testAllObject } from "@src/lib/test_utils"
import { canonicaliseMapstr } from "@src/lib/keyseq"
import { default_config } from "@src/lib/config"
import * as tri_config from "@src/lib/config"
import { zip } from "@src/lib/itertools"

const tri = { config: tri_config }
const { getURL, get } = tri.config

const config = new default_config()
// todo: test subconfigs and platform_defaults
const nmaps = Object.keys(config.nmaps)

test("findrc displays the automatically selected RC path", () => {
    expect(config.exaliases).toHaveProperty(
        "findrc",
        "js tri.native.getrcpath().then(tri.excmds.fillcmdline_notrail)",
    )
})

test.each([
    ["next", "Nächste Seite"],
    ["next", "Neuere Beiträge"],
    ["next", "Weiter"],
    ["next", "Suivantes"],
    ["next", "Successivi"],
    ["next", "Seguente"],
    ["next", "Siguientes"],
    ["next", "Próxima"],
    ["prev", "Vorherige Seite"],
    ["prev", "Ältere Beiträge"],
    ["prev", "Zurück"],
    ["prev", "Précédentes"],
    ["prev", "Precedenti"],
    ["prev", "Indietro"],
    ["prev", "Anteriores"],
    ["prev", "Atrás"],
] as const)("default %s-page pattern matches %s", (direction, text) => {
    const opposite = direction === "next" ? "prev" : "next"
    expect(text).toMatch(
        new RegExp(
            (config.followpagepatterns[direction] as string[]).join("|"),
            "i",
        ),
    )
    expect(text).not.toMatch(
        new RegExp(
            (config.followpagepatterns[opposite] as string[]).join("|"),
            "i",
        ),
    )
})

// Test that all of the default maps use the canonical representation (otherwise they won't work correctly, because Tridactyl expects the maps in the config to be canonical; which now that I write it, that does seem like an obvious foot-gun for if we ever change the canonicalisation algorithm).
//
// But, hey, at least with this test we are more likely to notice if that happens and either not change the canonicalisation algorithm or introduce a migration.
for (let mode of Object.keys(config).filter(x => x.match(/maps$/))) {
    const mapstrings = Object.keys(config[mode])
    testAll(canonicaliseMapstr, zip(mapstrings, mapstrings))
}

test("getURL in keymap and config", () => {
    const nmaps = getURL("https://web.whatsapp.com/", ["nmaps"])
    expect(nmaps.f).toBe("hint -c [tabindex]:not(.two)>div,a")

    const google = "https://www.google.com/"
    expect(getURL(google, ["followpagepatterns", "prev"])).toEqual(["Previous"])
})

test("getURL in keymap and config in mock mode", () => {
    mockUrl("https://web.whatsapp.com/", () => {
        const nmaps = get("nmaps")
        expect(nmaps.f).toBe("hint -c [tabindex]:not(.two)>div,a")
    })
    mockUrl("https://www.google.com/", () => {
        expect(get("followpagepatterns", "prev")).toEqual(["Previous"])
    })
})

test("getURL merges all matching subconfigs", () => {
    const { USERCONFIG } = tri.config
    const subconfigs = USERCONFIG.subconfigs
    const u = "github\\.com/"
    USERCONFIG.subconfigs = {}
    try {
        tri.config.setURL(u, "nmaps", "a", "fillcmdline first")
        tri.config.setURL(
            u + "[^/]+/[^/]+/issues/",
            "nmaps",
            "b",
            "fillcmdline second",
        )
        tri.config.setURL(
            u + "tridactyl/tridactyl/issues/",
            "nmaps",
            "c",
            "fillcmdline third",
        )
        expect(
            getURL("https://github.com/tridactyl/tridactyl/issues/", ["nmaps"]),
        ).toEqual({
            a: "fillcmdline first",
            b: "fillcmdline second",
            c: "fillcmdline third",
        })
    } finally {
        if (subconfigs === undefined) delete USERCONFIG.subconfigs
        else USERCONFIG.subconfigs = subconfigs
    }
})

test("merge deep should keep null", () => {
    const a = {}
    const b = { n: null }
    const c = tri.config.mergeDeep({}, { n: null })
    expect(c).toEqual({ n: null })
})

test("null removes default arrays", async () => {
    await tri.config.set("followpagepatterns", "next", null)
    expect(get("followpagepatterns", "next")).toEqual([])
    await tri.config.unset("followpagepatterns")
})

test("get in default inherit keymap", () => {
    expect(config["vmaps"]["🕷🕷INHERITS🕷🕷"]).toBe("nmaps")
    expect("gt" in config["vmaps"]).toBe(false)
    expect(config["nmaps"].gt).toBeTruthy()

    const vmapsAfterInherit = get("vmaps")
    const nmaps = get("nmaps")
    expect(vmapsAfterInherit.gt).toBe(nmaps.gt)
})

test("keymap unbind default", () => {
    expect(config["exmaps"]["<Space>"]).toBe(
        tri.config.DEFAULTS.exmaps["<Space>"],
    )
    tri.config.set("exmaps", "<Space>", null)
    expect(tri.config.USERCONFIG.exmaps["<Space>"]).toBeNull()
    expect(tri.config.DEFAULTS.exmaps).toBeTruthy()

    const exmaps = get("exmaps")
    expect(exmaps["<Space>"]).toBeUndefined()
})

test("null removes and exports a default autocmd", async () => {
    const event = "DocLoad"
    const url = "^https://github.com/tridactyl/tridactyl/issues/new$"

    expect(get("autocmds", event)[url]).toBe("issue")
    await tri.config.set("autocmds", event, url, null)

    expect(tri.config.USERCONFIG.autocmds[event][url]).toBeNull()
    expect(get("autocmds", event)[url]).toBeUndefined()
    expect(tri.config.parseConfig()).toContain(`autocmddelete ${event} ${url}`)
})

test("get in modified inherit keymap", () => {
    expect(config["vmaps"]["🕷🕷INHERITS🕷🕷"]).toBe("nmaps")
    expect("q" in config["vmaps"]).toBe(true)
    expect("q" in config["nmaps"]).toBe(false)

    tri.config.set("vmaps", "q", null)
    expect(tri.config.USERCONFIG.vmaps.q).toBeNull()

    const vmapsAfterInherit = get("vmaps")
    expect(vmapsAfterInherit.q).toBeUndefined()
})

test("mergeDeep should not pollute arguments", () => {
    const o1 = { n: { a: 1 } }
    const o2 = { n: { b: 2 } }
    const o3 = tri.config.mergeDeep(o1, o2)
    expect({ o1, o2, o3 }).toEqual({
        o1: { n: { a: 1 } },
        o2: { n: { b: 2 } },
        o3: { n: { a: 1, b: 2 } },
    })
})

function mockUrl(u, fn) {
    const tri0 = window.tri
    window.tri = { contentLocation: { href: u } }
    fn()
    window.tri = tri0
}

test("merge object when default undefined", () => {
    const u = "youtube"
    const m = "mycustommaps"
    const cmd = "js alert(`j`)"
    const cmdk = "js alert(`k`)"
    expect(tri.config.DEFAULTS[m]).toBeUndefined()

    tri.config.set(m, "J", cmd)
    expect(tri.config.USERCONFIG[m]).toEqual({ J: cmd })
    expect(tri.config.DEFAULTS[m]).toBeUndefined()

    expect(tri.config.getDynamic(m)).toEqual({ J: cmd })
    expect(tri.config.getDynamic(m, "J")).toBe(cmd)

    tri.config.setURL(u, m, "K", cmdk)

    // what we fix is how the get() function merges user and site config
    // so we have to mock url for the get() instead of calling getURL
    mockUrl(u, () => {
        expect(tri.config.getDynamic(m)).toEqual({ J: cmd, K: cmdk })
        expect(tri.config.getDynamic(m, "J")).toBe(cmd)
        expect(tri.config.getDynamic(m, "K")).toBe(cmdk)
    })
})

test("merge object when user config undefined", () => {
    const u = "youtube"
    const obj = "followpagepatterns"
    const val = ["go-next"]
    const prev = tri.config.get(obj, "prev")
    const orig = tri.config.get(obj, "next")
    expect(tri.config.DEFAULTS[obj]["next"]).toEqual(orig)
    expect(tri.config.USERCONFIG[obj]).toBeUndefined()

    tri.config.setURL(u, obj, "next", val)
    expect(tri.config.get(obj, "next")).toEqual(orig)
    expect(tri.config.DEFAULTS[obj].next).toEqual(orig)
    expect(tri.config.USERCONFIG[obj]).toBeUndefined()

    mockUrl(u, () => {
        expect(tri.config.get(obj, "next")).toEqual(val)
        expect(tri.config.get(obj)).toEqual({ next: val, prev: prev })
    })

    expect(tri.config.USERCONFIG.subconfigs[u][obj]).toEqual({ next: val })
    expect(tri.config.parseConfig()).toContain(
        `seturl ${u} ${obj}.next ${JSON.stringify(val)}`,
    )
})

test("config-only clear preserves custom themes and persisted state", async () => {
    const state = { cmdHistory: ["echo retained"] }
    const customthemes = { issue5490: "body{color:red}" }
    await browser.storage.local.set({ state })
    await tri.config.set("editorcmd", "issue-5472")
    await tri.config.set("configversion", "2.0")
    await tri.config.set("customthemes", customthemes)

    await tri.config.clear("config")

    expect(tri.config.get("editorcmd")).toBe("auto")
    expect(tri.config.get("configversion")).toBe("2.0")
    expect(tri.config.get("customthemes")).toEqual(customthemes)
    expect(await browser.storage.local.get()).toEqual({ state })
})
