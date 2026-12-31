import {
    listenForTabGroupChanges,
    messageTabChanges,
} from "@src/background/tab_changes"
test("tab change bursts are delivered in order without overlap", async () => {
    jest.useFakeTimers()
    let finishSending
    const query = jest.mocked(browser.tabs.query)
    const send = jest.mocked(browser.tabs.sendMessage)
    query.mockResolvedValue([{ id: 1 }, { id: 2 }] as browser.tabs.Tab[])
    const firstSend = new Promise<void>(resolve => (finishSending = resolve))
    send.mockReturnValueOnce(firstSend).mockResolvedValue(undefined)
    const waitForSends = async (count: number) => {
        for (let i = 0; i < 10 && send.mock.calls.length < count; i++)
            await Promise.resolve()
    }
    messageTabChanges("tab_group_changed")
    for (let id = 0; id < 1500; id++) messageTabChanges("tab_created")
    messageTabChanges("tab_group_changed")
    jest.runOnlyPendingTimers()
    await waitForSends(2)
    expect(query).toHaveBeenCalledWith({ active: true })
    expect(send.mock.calls.slice(0, 2)).toEqual(
        [1, 2].map(id => [id, { type: "tab_changes", command: "priority", groupChanged: true }]),
    )
    messageTabChanges("tab_updated")
    expect(send).toHaveBeenCalledTimes(2)
    finishSending()
    await waitForSends(4)
    expect(send.mock.calls.slice(2)).toEqual(
        [1, 2].map(id => [id, { type: "tab_changes", command: "updated" }]),
    )
    jest.useRealTimers()
})

test("membership-only changes refresh visible completions", async () => {
    jest.useFakeTimers()
    const original = browser.tabGroups
    try {
        Object.assign(browser, { tabGroups: {} })
        const updated = jest.mocked(browser.tabs.onUpdated.addListener)
        updated.mockClear()
        const send = jest.mocked(browser.tabs.sendMessage)
        send.mockClear()
        jest.mocked(browser.tabs.query).mockResolvedValue([
            { id: 10 },
        ] as browser.tabs.Tab[])
        listenForTabGroupChanges()
        const [notify, filter] = updated.mock.calls[0]
        expect(filter.properties).toContain("groupId")
        const change: browser.tabs._OnUpdatedChangeInfo & { groupId: number } =
            { groupId: 7 }
        notify(11, change, { id: 11, groupId: 7 } as browser.tabs.Tab)
        await jest.runAllTimersAsync()
        expect(send).toHaveBeenCalledWith(10, {
            type: "tab_changes",
            command: "updated",
            groupChanged: true,
        })
    } finally {
        Object.assign(browser, { tabGroups: original })
        jest.useRealTimers()
    }
})
