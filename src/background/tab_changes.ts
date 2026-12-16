let tabChanges: "priority" | "updated" | undefined
let sendingTabChanges: Promise<void>
export function messageTabChanges(command: string) {
    if (
        /^tab_(?:close|created|moved|activated|attached|detached)$/u.test(
            command,
        )
    ) {
        tabChanges = "priority"
    } else {
        tabChanges ??= "updated"
    }
    sendingTabChanges ||= new Promise<void>(resolve =>
        setTimeout(resolve, 0),
    ).then(async () => {
        while (tabChanges) {
            const changes = tabChanges
            tabChanges = undefined
            const tabs = await browser.tabs
                .query({ active: true })
                .catch(() => [])
            await Promise.all(
                tabs.map(tab =>
                    browser.tabs
                        .sendMessage(tab.id, {
                            type: "tab_changes",
                            command: changes,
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
