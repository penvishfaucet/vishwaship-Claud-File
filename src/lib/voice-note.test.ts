import { describe, expect, it, vi } from "vitest";
import { checkFileClient, fileLabel, isVoiceNote, voiceFileName } from "./support";
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => null, schema: {} }));
vi.mock("@/server/storage", () => ({}));
vi.mock("@/server/support/tickets", () => ({ TicketError: class extends Error {}, DuplicateTicketError: class extends Error {} }));
const { byteRange } = await import("@/server/support/http");

describe("voice messages", () => {
  it("carry their length in the file name and are shown by it", () => {
    expect(voiceFileName(72, "audio/mp4")).toBe("voice-message-1m12s.m4a");
    const f = { name: voiceFileName(5, "audio/webm"), kind: "audio" };
    expect(isVoiceNote(f)).toBe(true);
    expect(fileLabel(f)).toBe("Voice message 0:05");
    expect(checkFileClient(new File(["x"], f.name))).toBeNull();
    expect(isVoiceNote({ name: "song.mp3", kind: "audio" })).toBe(false);
    expect(fileLabel({ name: "voice-message-0m05s.webm", kind: "video" })).toBe("voice-message-0m05s.webm");
  });
  it("are served in parts when the player asks", () => {
    expect(byteRange("bytes=0-1", 100)).toEqual({ from: 0, to: 1 });
    expect(byteRange("bytes=90-", 100)).toEqual({ from: 90, to: 99 });
    expect(byteRange("bytes=-10", 100)).toEqual({ from: 90, to: 99 });
    expect(byteRange("bytes=0-999", 100)).toEqual({ from: 0, to: 99 });
    for (const h of [null, "bytes=-", "bytes=200-", "items=0-1"]) expect(byteRange(h, 100)).toBeNull();
  });
});
