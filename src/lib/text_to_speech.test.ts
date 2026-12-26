import { speechChunks } from "./text_to_speech"

test("split speech at words and paragraphs without breaking Unicode", () => {
    const line = "word ".repeat(100).trim()
    const word = "🌱".repeat(500)
    const text = [line, "more", word, "次"]
    expect(speechChunks(line + " more\n\n" + word + "次")).toEqual(text)
})
