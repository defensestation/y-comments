import { DefaultThreadStoreAuth, InMemoryThreadStore, type Thread } from "@defensestation/y-comments-core";
import { anchorFromRange, yCommentsPluginKey } from "@defensestation/y-comments-prosemirror";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  CommentsProvider,
  FloatingComposer,
  ThreadsSidebar,
  useComments,
  type CommentsContextValue,
} from "../src/index.js";
import { createCollabEditor, rangeOf, selectText, testResolveUsers, type TestEditorHandle } from "./helpers.js";

let handle: TestEditorHandle;
let ctx: CommentsContextValue;

function CaptureContext() {
  ctx = useComments();
  return null;
}

afterEach(() => {
  cleanup();
  handle?.destroy();
});

/** An in-memory store whose auth is the given role's default. */
function storeAs(userId: string, role: "editor" | "commenter") {
  const store = new InMemoryThreadStore({ userId });
  Object.defineProperty(store, "auth", { value: new DefaultThreadStoreAuth(userId, role) });
  return store;
}

async function suggest(store: InMemoryThreadStore, text: string, replacement: string): Promise<Thread> {
  const { from, to } = rangeOf(handle.editor.prosemirrorView, text);
  const anchor = anchorFromRange(handle.editor.prosemirrorState, from, to);
  return store.createThread({ docId: "doc1", anchor, body: { text: "why" }, suggestion: { replacement } });
}

/** Clicks Accept once it is enabled; the card re-renders as its anchor resolves. */
async function clickAccept() {
  await waitFor(() =>
    expect((screen.getByRole("button", { name: "Accept" }) as HTMLButtonElement).disabled).toBe(false)
  );
  await userEvent.setup().click(screen.getByRole("button", { name: "Accept" }));
}

function paragraphText(): string {
  return handle.editor.prosemirrorState.doc.textContent;
}

async function mount(store: InMemoryThreadStore) {
  render(
    <CommentsProvider editor={handle.editor} store={store} docId="doc1" resolveUsers={testResolveUsers}>
      <CaptureContext />
      <FloatingComposer />
      <ThreadsSidebar />
    </CommentsProvider>
  );
  await waitFor(() => expect(yCommentsPluginKey.getState(handle.editor.prosemirrorState)).toBeDefined());
}

describe("suggested edits", () => {
  it("suggests from the composer without touching the document", async () => {
    handle = await createCollabEditor(["the quick brown fox"]);
    const store = storeAs("bob", "commenter");
    await mount(store);
    const updates: Uint8Array[] = [];
    handle.ydoc.on("update", (u: Uint8Array) => updates.push(u));

    selectText(handle.editor, "brown");
    ctx.openComposer("suggest");
    const replacement = (await screen.findByLabelText("Suggested text")) as HTMLTextAreaElement;
    expect(replacement.value).toBe("brown");

    const user = userEvent.setup();
    await user.clear(replacement);
    await user.type(replacement, "red");
    await user.click(screen.getByRole("button", { name: "Suggest" }));

    await waitFor(async () => {
      const [thread] = await store.getThreads("doc1");
      expect(thread.suggestion).toEqual({ replacement: "red", state: "pending" });
      expect(thread.anchor.quotedText).toBe("brown");
      expect(thread.comments[0].body.text).toBe("Suggested an edit.");
    });
    expect(updates).toHaveLength(0);
    expect(paragraphText()).toBe("the quick brown fox");
  });

  it("accept replaces the text in the editor and records the decision", async () => {
    handle = await createCollabEditor(["the quick brown fox"]);
    const store = storeAs("ed", "editor");
    await mount(store);
    await suggest(store, "brown", "red");

    await clickAccept();

    await waitFor(() => expect(paragraphText()).toBe("the quick red fox"));
    const [thread] = await store.getThreads("doc1");
    expect(thread.suggestion?.state).toBe("accepted");
    expect(thread.resolved).toBe(true);
  });

  it("an empty replacement deletes the text on accept", async () => {
    handle = await createCollabEditor(["the quick brown fox"]);
    const store = storeAs("ed", "editor");
    await mount(store);
    await suggest(store, "quick ", "");

    await clickAccept();
    await waitFor(() => expect(paragraphText()).toBe("the brown fox"));
  });

  it("blocks accepting once the suggested-on text has changed", async () => {
    handle = await createCollabEditor(["the quick brown fox"]);
    const store = storeAs("ed", "editor");
    await mount(store);
    await suggest(store, "brown", "red");
    await screen.findByRole("button", { name: "Accept" });

    // someone edits inside the suggested range
    const view = handle.editor.prosemirrorView;
    const { from } = rangeOf(view, "brown");
    view.dispatch(view.state.tr.insertText("X", from + 2));

    await waitFor(() =>
      expect(screen.getByText("The text has changed since this was suggested.")).toBeDefined()
    );
    expect((screen.getByRole("button", { name: "Accept" }) as HTMLButtonElement).disabled).toBe(true);
    expect((await store.getThreads("doc1"))[0].suggestion?.state).toBe("pending");
  });

  it("commenters cannot accept, but may withdraw their own suggestion", async () => {
    handle = await createCollabEditor(["the quick brown fox"]);
    const store = storeAs("bob", "commenter");
    await mount(store);
    await suggest(store, "brown", "red");

    const withdraw = await screen.findByRole("button", { name: "Withdraw" });
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    await userEvent.setup().click(withdraw);

    await waitFor(async () => expect((await store.getThreads("doc1"))[0].suggestion?.state).toBe("rejected"));
    expect(paragraphText()).toBe("the quick brown fox");
  });
});
