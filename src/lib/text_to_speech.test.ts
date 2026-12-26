import { speechChunks } from "./text_to_speech"

test("split speech at words and paragraphs without breaking Unicode", () => {
    const line = "word ".repeat(16).trim()
    const word = "🌱".repeat(80)
    const text = [line, "more.", "next", word, "次"]
    expect(speechChunks(line + " more. next\n\n" + word + "次")).toEqual(text)
})
