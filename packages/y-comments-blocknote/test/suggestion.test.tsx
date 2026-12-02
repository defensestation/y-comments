import {
  DefaultThreadStoreAuth,
  InMemoryThreadStore,
  OptimisticThreadStore,
  PushThreadStore,
  type Thread,
} from "@defensestation/y-comments-core";
import { anchorFromRange, yCommentsPluginKey } from "@defensestation/y-comments-prosemirror";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  CommentsProvider,
  FloatingComposer,
  canSuggestOn,
  createCommentsExtension,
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

/**
 * What clicking `element` in the editor does, minus the browser's
 * hit-testing jsdom lacks: the editor's click handlers see it as the target.
 */
function clickOn(element: HTMLElement) {
  const view = handle.editor.prosemirrorView;
  const event = new MouseEvent("click", { bubbles: true });
  Object.defineProperty(event, "target", { value: element });
  view.someProp("handleClick", (handler) => handler(view, view.posAtDOM(element, 0), event));
}

function blockTexts(): string[] {
  const texts: string[] = [];
  handle.editor.prosemirrorState.doc.descendants((node) => {
    if (node.isTextblock) {
      texts.push(node.textContent);
      return false;
    }
    return true;
  });
  return texts.filter((text) => text.length > 0);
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

  it("Enter adds lines to the suggested text; each line becomes a paragraph", async () => {
    handle = await createCollabEditor(["the quick brown fox", "jumps over"]);
    const store = storeAs("ed", "editor");
    await mount(store);

    selectText(handle.editor, "brown");
    ctx.openComposer("suggest");
    const replacement = (await screen.findByLabelText("Suggested text")) as HTMLTextAreaElement;
    const user = userEvent.setup();
    await user.clear(replacement);
    await user.type(replacement, "red{Enter}and the lazy");
    // Enter added a line instead of submitting
    expect(replacement.value).toBe("red\nand the lazy");
    expect(await store.getThreads("doc1")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Suggest" }));
    await waitFor(async () => expect((await store.getThreads("doc1"))[0]?.suggestion?.replacement).toBe("red\nand the lazy"));

    await clickAccept();
    await waitFor(() =>
      expect(blockTexts()).toEqual(["the quick red", "and the lazy fox", "jumps over"])
    );
    const ids = handle.editor.document.map((block) => block.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("suggests across paragraphs, and accepting joins them into the replacement", async () => {
    handle = await createCollabEditor(["first paragraph", "second paragraph"]);
    const store = storeAs("ed", "editor");
    await mount(store);

    const view = handle.editor.prosemirrorView;
    const from = rangeOf(view, "paragraph").from; // in the first block
    const to = rangeOf(view, "second").to;
    expect(canSuggestOn(view.state, from, to)).toBe(true);
    const anchor = anchorFromRange(view.state, from, to);
    expect(anchor.quotedText).toBe("paragraph\nsecond");
    await store.createThread({ docId: "doc1", anchor, body: { text: "merge" }, suggestion: { replacement: "and" } });

    await clickAccept();
    await waitFor(() => expect(blockTexts()).toEqual(["first and paragraph"]));
  });

  it("shows a pending suggestion's text after the text it replaces, display only", async () => {
    handle = await createCollabEditor(["the quick brown fox"]);
    const store = storeAs("ed", "editor");
    await mount(store);
    const thread = await suggest(store, "brown", "red");

    const insert = await waitFor(() => {
      const element = document.querySelector<HTMLElement>(".y-comments-suggestion-insert");
      expect(element).not.toBeNull();
      return element!;
    });
    expect(insert.textContent).toBe("red");
    const struck = document.querySelector(".y-comments-suggestion");
    expect(struck?.textContent).toBe("brown");
    // drawn beside the text, never written into it
    expect(paragraphText()).toBe("the quick brown fox");

    clickOn(insert);
    await waitFor(() => expect(ctx.selectedThreadId).toBe(thread.id));
  });

  it("keeps following the plugin when BlockNote replaces the editor view", async () => {
    const store = storeAs("ed", "editor");
    handle = await createCollabEditor(["the quick brown fox"], [createCommentsExtension({ store })]);
    await mount(store);
    await suggest(store, "brown", "red");
    await waitFor(() => expect(ctx.resolutions.size).toBe(1));

    // what turning editable after mounting does: a new view on the same editor
    const old = handle.editor.prosemirrorView;
    const element = document.createElement("div");
    document.body.appendChild(element);
    handle.editor.unmount();
    handle.editor.mount(element);
    expect(handle.editor.prosemirrorView).not.toBe(old);

    const [thread] = await store.getThreads("doc1");
    const highlight = await waitFor(() => {
      const found = element.querySelector<HTMLElement>(`[data-thread-id="${thread.id}"]`);
      expect(found).not.toBeNull();
      return found!;
    });
    clickOn(highlight);
    await waitFor(() => expect(ctx.selectedThreadId).toBe(thread.id));
    await waitFor(() => expect(screen.getByRole("button", { name: "Accept" })).toBeDefined());
  });

  it("a refused accept leaves the suggestion where it was, with the refusal shown", async () => {
    handle = await createCollabEditor(["the quick brown fox"]);
    const base = storeAs("ed", "editor");
    base.acceptSuggestion = async () => {
      throw new Error("permission denied");
    };
    // as hosts wire it: optimistic and push wrappers around their store
    const store = new OptimisticThreadStore(new PushThreadStore(base, () => () => {}), { userId: "ed" });
    render(
      <CommentsProvider editor={handle.editor} store={store} docId="doc1" resolveUsers={testResolveUsers}>
        <CaptureContext />
        <ThreadsSidebar />
      </CommentsProvider>
    );
    await waitFor(() => expect(yCommentsPluginKey.getState(handle.editor.prosemirrorState)).toBeDefined());
    const { from, to } = rangeOf(handle.editor.prosemirrorView, "brown");
    const anchor = anchorFromRange(handle.editor.prosemirrorState, from, to);
    await store.createThread({ docId: "doc1", anchor, body: { text: "why" }, suggestion: { replacement: "red" } });

    await clickAccept();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("permission denied"));
    expect(ctx.threads[0].suggestion?.state).toBe("pending");
    expect(ctx.threads[0].resolved).toBe(false);
    expect(screen.getByRole("button", { name: "Accept" })).toBeDefined();
    expect(paragraphText()).toBe("the quick brown fox");
  });
});
