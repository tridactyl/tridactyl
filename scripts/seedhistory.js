// Populate only the disposable seed profile. web-ext launches a separate browser.
const { Driver, Options, ServiceBuilder } = require("selenium-webdriver/firefox")
const { readFileSync } = require("fs")

function progress(done, total, start) {
    if (!process.stderr.isTTY) return
    const fraction = done / total
    const bar = "#".repeat(Math.floor(20 * fraction)).padEnd(20, "-")
    const seconds = Math.ceil((performance.now() - start) * (total - done) / done / 1000)
    const eta = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
    process.stderr.clearLine(0)
    process.stderr.write(`\r[${bar}] ${Math.floor(100 * fraction)}% ${done}/${total} URLs  ETA ${eta}`)
    if (done === total) process.stderr.write("\n")
}

async function seed(binary, profile, size) {
    const pages = JSON.parse(readFileSync(0, "utf8"))
    const options = new Options()
        .setBinary(binary)
        .addArguments("-headless", "-profile", profile)
        .setPreference("places.history.expiration.max_pages", size + 100000)
    const service = new ServiceBuilder(process.env.GECKODRIVER)
        .addArguments("--allow-system-access")
        .build()
    const driver = await Driver.createSession(options, service)
    try {
        await driver.setContext("chrome")
        await driver.manage().setTimeouts({ script: 180000 })
        const epoch = Date.now() - 60000
        const start = performance.now()
        for (let i = 0; i < size; i += 1000) {
            const batch = pages.slice(i, i + 1000)
            await driver.executeScript(async (batch, now, first) => {
                const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs")
                const history = PlacesUtils.history
                if (first) await history.clear()
                await history.insertMany(batch.map(([url, title, ages]) => ({
                    url, title,
                    visits: ages.map(age => ({ date: new Date(now - age), transition: history.TRANSITIONS.LINK })),
                })))
            }, batch, epoch, i === 0)
            progress(i + batch.length, size, start)
        }
        console.error("Calculating Firefox frecency scores…")
        await driver.executeScript(async () => {
            const service = Components.classes["@mozilla.org/places/frecency-recalculator;1"]
            await service.getService().wrappedJSObject.recalculateAnyOutdatedFrecencies()
        })
    } finally {
        await driver.quit()
    }
}

seed(process.argv[2], process.argv[3], Number(process.argv[4])).catch(error => {
    console.error(error)
    process.exitCode = 1
})
