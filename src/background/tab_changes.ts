enum PendingChange {
    None,
    Update,
    Priority,
}
let tabChanges = PendingChange.None
let groupChanged = false
let sendingTabChanges: Promise<void>
export function messageTabChanges(command: string) {
    groupChanged ||= command === "tab_group_changed"
    if (tabChanges !== PendingChange.Priority) {
        tabChanges =
            /^tab_(?:close|created|moved|activated|attached|detached)$/u.test(command)
                ? PendingChange.Priority
                : PendingChange.Update
    }
    sendingTabChanges ||= new Promise<void>(resolve =>
        setTimeout(resolve, 0),
    ).then(async () => {
        while (tabChanges !== PendingChange.None) {
            const priority = tabChanges === PendingChange.Priority
            const refreshGroup = groupChanged
            groupChanged = false
            tabChanges = PendingChange.None
            const tabs = await browser.tabs
                .query({ active: true })
                .catch(() => [])
            await Promise.all(
                tabs.map(tab =>
                    browser.tabs
                        .sendMessage(tab.id, {
                            type: "tab_changes",
                            ...(refreshGroup && { groupChanged: true }),
                            command: priority ? "priority" : "updated",
                        })
                        .catch(() => undefined),
                ),
            )
        }
        sendingTabChanges = undefined
    })
}

export function listenForTabGroupChanges() {
    if (!browser.tabGroups) return
    const changed = () => messageTabChanges("tab_group_changed")
    browser.tabs.onUpdated.addListener(changed, { properties: ["groupId"] })
    browser.tabGroups.onCreated?.addListener(changed)
    browser.tabGroups.onUpdated?.addListener(changed)
    browser.tabGroups.onRemoved?.addListener(changed)
    browser.tabGroups.onMoved?.addListener(changed)
}
