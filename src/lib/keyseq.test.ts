import { testAll, testAllObject } from "@src/lib/test_utils"
import * as ks from "@src/lib/keyseq"
import { mapstrToKeyseq as mks } from "@src/lib/keyseq"

function mk(k, mod?: ks.KeyModifiers) {
    return new ks.MinimalKey(k, mod)
}

test("isTrustedKeyboardEvent rejects spoofed objects", () => {
    expect(
        ks.isTrustedKeyboardEvent({
            isTrusted: true,
            view: { KeyboardEvent: { [Symbol.hasInstance]: () => true } },
        }),
    ).toBe(false)
    expect(
        ks.isTrustedKeyboardEvent(
            new Proxy({}, { get: () => { throw new Error() } }),
        ),
    ).toBe(false)
})

{
    // {{{ parse and completions

    const keymap = new Map([
        [mks("<C-u>j"), "scrollline 10"],
        [mks("gg"), "scrolltop"],
        [mks("<SA-Escape>"), "rarelyusedcommand"],
        // Test shiftKey ignoring
        [mks(":"), "fillcmdline"],
        [mks("Av"), "whatever"],
        [mks("i<c-j>"), "testmods"],
        [mks("0"), "panleft"],
    ])
    // Keymap for negative tests
    const keymap2 = new Map([
        [mks("gg"), "scrolltop"],
        [mks("gof"), "foo"],
        [mks("o"), "bar"],
        [mks("<c-6>"), "tablast"],
        [mks("<c-5><c-5>"), "tablast"],
    ])
    const backslashKeymap = new Map([
        [mks("\\"), "fillcmdline bare"],
        [mks("<C-\\>"), "fillcmdline control"],
    ])

    // This one actually found a bug once!
    testAllObject(ks.parse, [
        [[[mk("g")], keymap], { keys: [mk("g")], isMatch: true }],
        [[[mk("g"), mk("g")], keymap], { value: "scrolltop", isMatch: true }],
        [
            [[mk("Escape", { shiftKey: true, altKey: true })], keymap],
            { value: "rarelyusedcommand", isMatch: true },
        ],
        [
            [[mk(":", { shiftKey: true })], keymap],

            { value: "fillcmdline", isMatch: true },
            ,
        ],
        [
            [
                [
                    mk("A", { shiftKey: true }),
                    mk("A", { shiftKey: true, keyup: true }),
                    mk("v"),
                ],
                keymap,
            ],
            { value: "whatever", isMatch: true },
        ],
        // Test bare modifiers
        [
            [mks("i<Control><c-j>"), keymap],
            { value: "testmods", isMatch: true },
        ],
        [
            [mks("i<C-Control><c-j>"), keymap],
            { value: "testmods", isMatch: true },
        ],

        // Test count behaviour
        // Zero isn't a prefix.
        [[mks("0g"), keymap2], { keys: mks("g"), isMatch: true }],
        [
            [mks("0gg"), keymap2],
            {
                value: "scrolltop",
                exstr: "scrolltop",
                isMatch: true,
                numericPrefix: undefined,
            },
        ],
        // If zero is a map, then it should still work
        [
            [mks("0"), keymap],
            {
                value: "panleft",
                exstr: "panleft",
                isMatch: true,
                numericPrefix: undefined,
            },
        ],

        // Do match numbers starting with a non-zero
        [
            [mks("2gg"), keymap2],
            {
                value: "scrolltop",
                exstr: "scrolltop 2",
                isMatch: true,
                numericPrefix: 2,
            },
        ],
        [
            [mks("20gg"), keymap2],
            {
                value: "scrolltop",
                exstr: "scrolltop 20",
                isMatch: true,
                numericPrefix: 20,
            },
        ],
        // If zero is a map, then you can still use zero in counts.
        // [[mks("20gg"), keymap], { value: "scrolltop", exstr: "scrolltop 20", isMatch: true, numericPrefix: 20 }],
        // This test ^ fails but it works in the browser. Probably worth debugging more.

        // Don't match function keys as counts.
        [
            [mks("<F2>gg"), keymap2],
            { value: "scrolltop", exstr: "scrolltop", isMatch: true },
        ],
        [
            [mks("<C-6>"), keymap2],
            { value: "tablast", exstr: "tablast", isMatch: true },
        ],
        [
            [mks("<C-5><C-5>"), keymap2],
            { value: "tablast", exstr: "tablast", isMatch: true },
        ],

        // Test prefix problems
        [[mks("g"), keymap2], { keys: mks("g"), isMatch: true }],
        [[mks("go"), keymap2], { keys: mks("go"), isMatch: true }],
        [[mks("gog"), keymap2], { keys: mks("g"), isMatch: true }],
        [[mks("gor"), keymap2], { keys: [], isMatch: false }],
        // If you somehow go beyond a valid keymap (keymap is changed in
        // between keypresses or something) then clear the key list.
        // keyup events must not match single-key bindings
        [[[mk("o", { keyup: true })], keymap2], { keys: [], isMatch: false }],
        // But keydown (plain) events should match
        [[[mk("o")], keymap2], { value: "bar", isMatch: true }],
        [[mks("goff"), keymap2], { keys: [], isMatch: false }],
        [[mks("xxxxx"), keymap2], { keys: [], isMatch: false }],

        // Space key should be bindable via <Space>
        [
            [[mk(" ")], new Map([[mks("<Space>"), "spacetest"]])],
            { value: "spacetest", isMatch: true },
        ],
        [
            [
                [mk(" ", { shiftKey: true })],
                new Map([
                    [mks("<Space>"), "plain"],
                    [mks("<S-Space>"), "shift"],
                ]),
            ],
            { value: "shift", isMatch: true },
        ],

        // A bare key binding must not match events with extra modifiers.
        [
            [[mk("\\", { ctrlKey: true })], backslashKeymap],
            { value: "fillcmdline control", isMatch: true },
        ],
        [
            [[mk("\\")], backslashKeymap],
            { value: "fillcmdline bare", isMatch: true },
        ],
    ])

    testAllObject(ks.completions, [
        [[[mk("g")], keymap], new Map([[mks("gg"), "scrolltop"]])],
        [[mks("<C-u>j"), keymap], new Map([[mks("<C-u>j"), "scrollline 10"]])],
        // -ve tests
        [[mks("x"), keymap], new Map()],
        [[mks("ggg"), keymap], new Map()],
        // Space key completions
        [
            [[mk(" ")], new Map([[mks("<Space>"), "spacetest"]])],
            new Map([[mks("<Space>"), "spacetest"]]),
        ],
    ])

    test("numeric prefixes can be disabled", () => {
        const map = new Map([[mks("qa"), "command"]])
        const response = ks.parse([mk("2")], map, false)
        expect(response).toMatchObject({ keys: [], isMatch: false })
        expect(ks.parse(mks("2qa"), map, false).exstr).toBe("command")
        const numericMap = new Map([[mks("2qa"), "numeric"]])
        expect(ks.parse(mks("2qa"), numericMap, false).exstr).toBe("numeric")
    })

    test("late keyups preserve compatible mappings", () => {
        const rollover = [mk("g"), mk("o"), mk("g", { keyup: true })]
        const ordinary = new Map([[mks("got"), "open"]])
        const pending = ks.parse(rollover, ordinary)
        expect(pending.keys).toEqual([rollover[0], rollover[2], rollover[1]])
        expect(ks.parse([...pending.keys, mk("t")], ordinary).value).toBe(
            "open",
        )
        expect(
            ks.parse(rollover, new Map([[mks("<D-g>ot"), "down"]])).isMatch,
        ).toBe(false)

        const withKeyup = new Map([
            [mks("got"), "open"],
            [mks("<U-g>"), "up"],
        ] as [ks.MinimalKey[], string][])
        expect(ks.parse(rollover, withKeyup).value).toBe("up")
        const counted = ks.parse([mk("2"), ...rollover], ordinary)
        expect(ks.parse([...counted.keys, mk("t")], ordinary).exstr).toBe(
            "open 2",
        )
        const repeated = [mk("g", { repeat: true }), rollover[1], rollover[2]]
        expect(ks.parse(repeated, ordinary).isMatch).toBe(false)
    })

    test("repeats do not abandon a compatible prefix", () => {
        const prefix = [mk("g"), mk("o")]
        const repeated = [...prefix, mk("o", { repeat: true })]
        const maps = new Map([
            [mks("got"), "quickmark"],
            [mks("o"), "open"],
            [mks("<C-o>"), "modified"],
        ])
        const parse = (keys: ks.MinimalKey[]) => ks.parse(keys, maps)
        const pending = parse(repeated)
        expect(pending.keys).toEqual(prefix)
        expect(parse([...pending.keys, mk("t")]).value).toBe("quickmark")
        expect(parse([mk("o", { repeat: true })]).value).toBe("open")
        expect(ks.parse(repeated, new Map([[mks("goo"), "goo"]])).value).toBe(
            "goo",
        )
        expect(
            parse([...prefix, mk("o", { ctrlKey: true, repeat: true })]).value,
        ).toBe("modified")
        const counted = parse([mk("2"), ...prefix, mk("2", { repeat: true })])
        expect(parse([...counted.keys, mk("t")]).exstr).toBe("quickmark 2")
    })
} // }}}

// {{{ mapstr ->  keysequence

testAll(ks.bracketexprToKey, [
    ["<C-a><CR>", [mk("a", { ctrlKey: true }), "<CR>"]],
    ["<M-<>", [mk("<", { metaKey: true }), ""]],
    ["<M-<>Foo", [mk("<", { metaKey: true }), "Foo"]],
    ["<M-a>b", [mk("a", { metaKey: true }), "b"]],
    ["<S-Escape>b", [mk("Escape", { shiftKey: true }), "b"]],
    ["<Tab>b", [mk("Tab"), "b"]],
    ["<Space>b", [mk(" "), "b"]],
    ["<>b", [mk("<"), ">b"]],
    ["<tag >", [mk("<"), "tag >"]],
])

testAllObject(ks.mapstrMapToKeyMap, [
    [
        new Map([
            ["j", "scrollline 10"],
            ["gg", "scrolltop"],
        ]),
        new Map([
            [[mk("j")], "scrollline 10"],
            [
                [mk("g"), mk("g", { keyup: true, optional: true }), mk("g")],
                "scrolltop",
            ],
        ]),
    ],
    [
        new Map([
            ["<C-u>j", "scrollline 10"],
            ["gg", "scrolltop"],
        ]),
        new Map([
            [
                [
                    mk("u", { ctrlKey: true }),
                    mk("u", { ctrlKey: true, keyup: true, optional: true }),
                    mk("j"),
                ],
                "scrollline 10",
            ],
            [
                [mk("g"), mk("g", { keyup: true, optional: true }), mk("g")],
                "scrolltop",
            ],
        ]),
    ],
])

testAllObject(ks.mapstrToKeyseq, [
    [
        "Some string",
        [
            {
                key: "S",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "S",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "o",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "o",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "m",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "m",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "e",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "e",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: " ",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: " ",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "s",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "s",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "t",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "t",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "r",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "r",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "i",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "i",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "n",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "n",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "g",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
        ],
    ],
    [
        "hi<c-u>t<A-Enter>here",
        [
            {
                key: "h",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "h",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "i",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "i",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "u",
                altKey: false,
                ctrlKey: true,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "u",
                altKey: false,
                ctrlKey: true,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "t",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "t",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "Enter",
                altKey: true,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "Enter",
                altKey: true,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "h",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "h",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "e",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "e",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "r",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "r",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "e",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
        ],
    ],
    [
        "wat's up <s-Escape>",
        [
            {
                key: "w",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "w",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "a",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "a",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "t",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "t",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "'",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "'",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "s",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "s",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: " ",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: " ",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "u",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "u",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "p",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: "p",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: " ",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: false,
                keydown: false,
                optional: false,
            },
            {
                key: " ",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: false,
                keyup: true,
                keydown: false,
                optional: true,
            },
            {
                key: "Escape",
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                shiftKey: true,
                keyup: false,
                keydown: false,
                optional: false,
            },
        ],
    ],
    ["wat's up <s-Escape>", mks("wat's up <s-Escape>")],

    // <Space> should produce a minimal key with key=" "
    ["<Space>", [mk(" ")]],
])

// Check order of modifiers doesn't matter
// Check aliases
testAllObject(mks, [
    ["<SAC-cr>", mks("<ASC-return>")],
    ["<ACM-lt>", mks("<CAM-<>")],
])

testAll(ks.mapstrMatchesKey, [
    [["/", mk("/")], true],
    [["<C-,>", mk(",", { ctrlKey: true })], true],
    [["<C-,>", mk(",")], false],
    [["gg", mk("g")], false],
])

// {{{ canonicaliseMapstr

testAll(ks.canonicaliseMapstr, [
    // Explicit direction modifiers must be preserved
    ["<D-j>", "<D-j>"],
    ["<U-j>", "<U-j>"],
    // Regular keys stay the same
    ["j", "j"],
    ["<C-a>", "<C-a>"],
])

testAll((k: string) => ks.parseMapstr(k).hasExplicitDirection, [
    ["<DC-4>", true],
    ["<UC-4>", true],
    ["gg", false],
])

testAll(ks.findShadowingMapstr, [
    [["gg", ["g"]], "g"],
    [["g", ["gg"]], undefined],
    [["v", ["v"]], undefined],
    [["<C-v>", ["v"]], undefined],
    [["<D-v>", ["v"]], "v"],
])

testAll(ks.formatKeysForModeIndicator, [
    [[[mk("g"), mk("g", { keyup: true })], ["gg"]], "g"],
    [[[mk("v")], ["<D-v>j"]], "<D-v>"],
    [[[mk("v", { ctrlKey: true })], ["<CD-v>j"]], "<CD-v>"],
    [[[mk("v", { keyup: true })], ["<U-v>j"]], "<U-v>"],
    [
        [[mk("v"), mk("v", { keyup: true })], ["v<U-v>j"]],
        "<D-v><U-v>",
    ],
])

// }}}

test("keyups match their keydown if a modifier is released first", () => {
    const parse = (map: string, events: [string, KeyboardEventInit][]) =>
        ks.parse(
            events.map(([type, init]) =>
                ks.minimalKeyFromKeyboardEvent(
                    new KeyboardEvent(type, init) as ks.TrustedKeyboardEvent,
                ),
            ),
            new Map([[mks(map), "command"]]),
        ).value

    // ; is Shift+, on a German layout
    expect(
        parse(";s", [
            ["keydown", { key: ";", code: "Comma", shiftKey: true }],
            ["keyup", { key: ",", code: "Comma" }],
            ["keydown", { key: "s", code: "KeyS" }],
        ]),
    ).toBe("command")
    expect(
        parse("<C-o>y", [
            ["keydown", { key: "o", code: "KeyO", ctrlKey: true }],
            ["keyup", { key: "o", code: "KeyO" }],
            ["keydown", { key: "y", code: "KeyY" }],
        ]),
    ).toBe("command")
})
