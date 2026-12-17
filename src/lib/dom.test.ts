import {
    afterPageLoad,
    getElemsBySelector,
    getSelector,
    isTextEditable,
    setupFocusHandler,
} from "@src/lib/dom"

test("selector queries share shadow roots only within one hint invocation", () => {
    document.body.innerHTML = "<div></div>"
    const host = document.querySelector("div")
    const root = host.attachShadow({ mode: "closed" })
    root.innerHTML = "<a></a><button></button>"
    const get = jest.fn(() => root)
    Object.defineProperty(host, "openOrClosedShadowRoot", { get })

    const roots = new Map<Document, ShadowRoot[]>()
    expect(getElemsBySelector("a", [], roots)).toEqual([root.firstChild])
    expect(getElemsBySelector("button", [], roots)).toEqual([root.lastChild])
    expect(get).toHaveBeenCalledTimes(1)

    getElemsBySelector("a", [], new Map())
    expect(get).toHaveBeenCalledTimes(2)
})

test("getSelector handles numeric ancestor IDs", () => {
    document.body.innerHTML = '<div id="40796595"><textarea></textarea></div>'
    const textarea = document.querySelector("textarea")

    expect(document.querySelector(getSelector(textarea))).toBe(textarea)
})

test.each([
    ["<div id=x role=combobox>", true],
    ["<div role=listbox><span id=x>", true],
    ["<button id=x aria-haspopup=listbox>", true],
    ['<div id=x class="ui selection dropdown" tabindex=0>', true],
    ["<div id=x>", false],
    ["<button id=x aria-haspopup=menu>", false],
    ["<div role=combobox aria-disabled=true><input id=x>", false],
    ["<div role=listbox><div id=x role=option aria-disabled=true>", true],
    ['<div id=x role="menu combobox">', false],
    ['<div id=x class="ui selection dropdown disabled" tabindex=0>', false],
])("isTextEditable handles keyboard-select controls: %s", (html, expected) => {
    document.body.innerHTML = html
    expect(isTextEditable(document.querySelector("#x"))).toBe(expected)
})

test("setupFocusHandler reports focus leaving and returning to an editable element", async () => {
    jest.mocked(browser.tabs.query).mockResolvedValue([
        { id: 1 } as browser.tabs.Tab,
    ])
    jest.mocked(browser.runtime.sendMessage).mockResolvedValue([])
    document.body.innerHTML =
        '<textarea id="remembered"></textarea><button></button>'
    const listener = jest.fn()
    setupFocusHandler(document, listener)
    listener.mockClear()

    const textarea = document.querySelector("textarea")
    textarea.focus()
    textarea.blur()
    await new Promise(resolve => setTimeout(resolve))
    expect(listener).toHaveBeenCalledTimes(2)
    expect(browser.runtime.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
            args: expect.objectContaining({
                property: "lastInputSelector",
                value: '[id="remembered"]',
            }),
        }),
    )

    listener.mockClear()
    textarea.focus()
    document.querySelector("button").focus()
    await new Promise(resolve => setTimeout(resolve))
    expect(listener).toHaveBeenCalledTimes(2)
})

test("afterPageLoad leaves page initialization untouched", () => {
    jest.useFakeTimers()
    const readyState = jest
        .spyOn(document, "readyState", "get")
        .mockReturnValue("loading")
    const indicator = document.createElement("span")
    const pageSawIndicator = jest.fn()
    afterPageLoad(() => document.documentElement.appendChild(indicator))
    window.addEventListener(
        "load",
        () => pageSawIndicator(indicator.isConnected),
        { once: true },
    )

    window.dispatchEvent(new Event("load"))
    expect(pageSawIndicator).toHaveBeenCalledWith(false)
    jest.runOnlyPendingTimers()
    expect(indicator.parentElement).toBe(document.documentElement)

    indicator.remove()
    readyState.mockRestore()
    jest.useRealTimers()
})
