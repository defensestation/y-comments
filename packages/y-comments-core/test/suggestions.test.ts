import { describe, expect, it } from "vitest";
import { InMemoryThreadStore } from "../src/memory-store.js";
import { OptimisticThreadStore } from "../src/optimistic-store.js";
import { PushThreadStore } from "../src/push-store.js";
import { DefaultThreadStoreAuth, supportsSuggestions, type ThreadStore } from "../src/store.js";
import type { Anchor, Thread } from "../src/types.js";

const anchor: Anchor = {
  relFrom: new Uint8Array([1]),
  relTo: new Uint8Array([2]),
  quotedText: "brown fox",
  prefix: "The quick ",
  suffix: " jumps",
};

describe("suggested edits", () => {
  it("opens pending, then accept records the decision and resolves the thread", async () => {
    const store = new InMemoryThreadStore({ userId: "alice" });
    const thread = await store.createThread({
      docId: "doc1",
      anchor,
      body: { text: "tighter" },
      suggestion: { replacement: "red fox" },
    });
    expect(thread.suggestion).toEqual({ replacement: "red fox", state: "pending" });
    expect(thread.resolved).toBe(false);

    await store.acceptSuggestion({ threadId: thread.id });
    const [after] = await store.getThreads("doc1");
    expect(after.suggestion).toEqual({ replacement: "red fox", state: "accepted" });
    expect(after.resolved).toBe(true);
    expect(after.resolvedBy).toBe("alice");

    // decided once
    await expect(store.rejectSuggestion({ threadId: thread.id })).rejects.toThrow(/no pending suggestion/);
  });

  it("keeps plain threads plain, and an empty replacement suggests deleting", async () => {
    const store = new InMemoryThreadStore({ userId: "alice" });
    const plain = await store.createThread({ docId: "doc1", anchor, body: { text: "hi" } });
    expect(plain.suggestion).toBeUndefined();
    await expect(store.acceptSuggestion({ threadId: plain.id })).rejects.toThrow();

    const deletion = await store.createThread({
      docId: "doc1",
      anchor,
      body: { text: "drop it" },
      suggestion: { replacement: "" },
    });
    expect(deletion.suggestion).toEqual({ replacement: "", state: "pending" });
  });

  it("is passed through the push and optimistic wrappers, optimistically", async () => {
    const base = new InMemoryThreadStore({ userId: "alice" });
    const pushed = new PushThreadStore(base, () => () => {});
    const store = new OptimisticThreadStore(pushed, { userId: "alice" });
    expect(supportsSuggestions(store)).toBe(true);

    const emissions: Thread[][] = [];
    const unsubscribe = store.subscribe("doc1", (threads) => emissions.push(threads));
    const thread = await store.createThread({
      docId: "doc1",
      anchor,
      body: { text: "why" },
      suggestion: { replacement: "red fox" },
    });

    const decided = store.rejectSuggestion!({ threadId: thread.id });
    // the overlay shows the decision before the base answers
    const optimistic = emissions.at(-1)!.find((t) => t.id === thread.id)!;
    expect(optimistic.suggestion?.state).toBe("rejected");
    expect(optimistic.resolved).toBe(true);
    await decided;
    expect((await base.getThreads("doc1"))[0].suggestion?.state).toBe("rejected");
    unsubscribe();
  });

  it("reports stores without suggestion support", () => {
    const store = new InMemoryThreadStore({ userId: "alice" });
    expect(supportsSuggestions(store)).toBe(true);
    // a store written before suggested edits has neither method
    expect(supportsSuggestions({ auth: store.auth } as unknown as ThreadStore)).toBe(false);
  });

  it("DefaultThreadStoreAuth: editors accept; editors or the author reject", () => {
    const pending = (author: string): Thread => ({
      id: "t",
      docId: "d",
      anchor,
      comments: [{ id: "c", userId: author, body: { text: "x" }, createdAt: "", reactions: [] }],
      resolved: false,
      createdAt: "",
      suggestion: { replacement: "y", state: "pending" },
    });
    const editor = new DefaultThreadStoreAuth("ed", "editor");
    const commenter = new DefaultThreadStoreAuth("bob", "commenter");

    expect(editor.canAcceptSuggestion(pending("bob"))).toBe(true);
    expect(editor.canRejectSuggestion(pending("bob"))).toBe(true);
    expect(commenter.canAcceptSuggestion(pending("bob"))).toBe(false);
    expect(commenter.canRejectSuggestion(pending("bob"))).toBe(true); // withdraw own
    expect(commenter.canRejectSuggestion(pending("carol"))).toBe(false);

    const decided = { ...pending("bob"), suggestion: { replacement: "y", state: "accepted" as const } };
    expect(editor.canAcceptSuggestion(decided)).toBe(false);
    expect(editor.canRejectSuggestion(decided)).toBe(false);
  });
});
