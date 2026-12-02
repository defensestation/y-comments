import {
  supportsSuggestions,
  type Suggestion,
  type Thread,
  type ThreadStore,
} from "@defensestation/y-comments-core";
import {
  BLOCK_SEPARATOR,
  LEAF_TEXT,
  findThreadRange,
} from "@defensestation/y-comments-prosemirror";
import type { Node as PMNode } from "prosemirror-model";
import type { EditorState, Transaction } from "prosemirror-state";
import { useCallback } from "react";
import { useCommentsOr, type AnyBlockNoteEditor, type CommentsContextValue } from "./context.js";

export interface SuggestionControls {
  /** The thread's suggested edit; undefined for a plain comment thread. */
  suggestion: Suggestion | undefined;
  /** Still waiting for a decision. */
  pending: boolean;
  /** The caller may accept it: allowed, and the editor can take the edit. */
  canAccept: boolean;
  /** The caller may reject it (an editor), or withdraw it (its author). */
  canReject: boolean;
  /**
   * The thread has been located in the document, so `blocked` is known and
   * accept can run. False for a moment after load: keep Accept disabled.
   */
  ready: boolean;
  /**
   * Why it cannot be applied as it stands, though it could be accepted:
   * the text it replaces has changed or gone. null when it applies cleanly.
   */
  blocked: string | null;
  /**
   * Records the acceptance in the store, then makes the edit in the editor.
   * Rejects, with a message for the user, when it cannot.
   */
  accept: () => Promise<void>;
  /** Records the rejection in the store. */
  reject: () => Promise<void>;
}

/**
 * Accepting and rejecting a thread's suggested edit, for any thread UI: the
 * host's own panel or ThreadBody. Call it inside a CommentsProvider, or pass
 * the provider's value (useComments) when the panel renders outside it.
 *
 * Accept asks the store first (it decides whether this user may edit the
 * document now), then replaces the highlighted text, through the editor, so
 * the edit is an ordinary, undoable change that syncs like any other.
 */
export function useSuggestion(thread: Thread, comments?: CommentsContextValue | null): SuggestionControls {
  const { editor, store, resolutions } = useCommentsOr(comments);
  const suggestion = thread.suggestion;
  const pending = suggestion?.state === "pending";
  const supported = supportsSuggestions(store);

  const canAccept =
    pending && supported && editor.isEditable && (store.auth.canAcceptSuggestion?.(thread) ?? false);
  const canReject = pending && supported && (store.auth.canRejectSuggestion?.(thread) ?? false);
  // Until its anchor is first resolved the thread has no highlight yet; that
  // is not a reason to report, it settles within a debounce tick.
  const ready = resolutions.has(thread.id);
  const blocked = canAccept && ready ? whyNotApplicable(editor, thread) : null;

  const accept = useCallback(async () => {
    if (!canAccept || !ready || !suggestion) {
      throw new Error("This suggestion can't be accepted.");
    }
    const target = applicableRange(editor, thread);
    await store.acceptSuggestion!({ threadId: thread.id });
    applyReplacement(editor, thread, target, suggestion.replacement);
  }, [canAccept, ready, suggestion, editor, store, thread]);

  const reject = useCallback(async () => {
    if (!canReject) {
      throw new Error("This suggestion can't be rejected.");
    }
    await store.rejectSuggestion!({ threadId: thread.id });
  }, [canReject, store, thread.id]);

  return { suggestion, pending, canAccept, canReject, ready, blocked, accept, reject };
}

/**
 * Whether a selection can be suggested on: text, within one block or across
 * several. Not across table cells or block-level atoms (images, embeds): a
 * plain-text replacement cannot rebuild those.
 */
export function canSuggestOn(state: EditorState, from: number, to: number): boolean {
  if (from >= to) {
    return false;
  }
  const $from = state.doc.resolve(from);
  const $to = state.doc.resolve(to);
  if (!$from.parent.isTextblock || !$to.parent.isTextblock) {
    return false;
  }
  if ($from.sameParent($to)) {
    return true;
  }
  let structural = false;
  state.doc.nodesBetween(from, to, (node: PMNode) => {
    if (structural) {
      return false;
    }
    if (node.type.spec.tableRole !== undefined || (node.isBlock && node.isAtom)) {
      structural = true;
    }
    return !structural;
  });
  return !structural;
}

/** Whether the store offers suggestions to this user at all. */
export function canSuggest(store: ThreadStore): boolean {
  return supportsSuggestions(store) && (store.auth.canSuggest?.() ?? store.auth.canCreateThread());
}

type Range = { from: number; to: number };

function textOf(state: EditorState, range: Range): string {
  return state.doc.textBetween(range.from, range.to, BLOCK_SEPARATOR, LEAF_TEXT);
}

function whyNotApplicable(editor: AnyBlockNoteEditor, thread: Thread): string | null {
  try {
    applicableRange(editor, thread);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** The range the suggestion replaces, if it still holds the text suggested on. */
function applicableRange(editor: AnyBlockNoteEditor, thread: Thread): Range {
  let state: EditorState;
  try {
    state = editor.prosemirrorState;
  } catch {
    throw new Error("The editor isn't ready yet.");
  }
  const range = findThreadRange(state, thread.id);
  if (!range) {
    throw new Error("The text this suggestion replaces can't be found any more.");
  }
  if (textOf(state, range) !== thread.anchor.quotedText) {
    throw new Error("The text has changed since this was suggested.");
  }
  return range;
}

/**
 * Makes the edit. By the time the store answers, the thread is resolved and
 * no longer highlighted, so the edit goes where the text was a moment ago,
 * after checking it is still there.
 */
function applyReplacement(
  editor: AnyBlockNoteEditor,
  thread: Thread,
  range: Range,
  replacement: string
): void {
  const view = editor.prosemirrorView;
  const state = view.state;
  const live = findThreadRange(state, thread.id) ?? range;
  if (live.to > state.doc.content.size || textOf(state, live) !== thread.anchor.quotedText) {
    throw new Error(
      "The suggestion was accepted, but the text changed meanwhile: make the edit by hand."
    );
  }
  view.dispatch(replaceText(state.tr, live, replacement).scrollIntoView());
}

/**
 * Puts `replacement` in place of `range`, one block per line: the first line
 * where the range starts, each further line in a block split off after it,
 * and what followed the range after the last line. A range across blocks
 * joins them first, as deleting across them does.
 */
export function replaceText(tr: Transaction, range: Range, replacement: string): Transaction {
  const [first, ...rest] = replacement.split("\n");
  if (first.length > 0) {
    tr.insertText(first, range.from, range.to);
  } else {
    tr.delete(range.from, range.to);
  }
  let pos = range.from + first.length;
  for (const line of rest) {
    const depth = splitBlock(tr, pos);
    pos += 2 * depth; // past the closing and opening tokens of each split level
    if (line.length > 0) {
      tr.insertText(line, pos);
      pos += line.length;
    }
  }
  return tr;
}

/**
 * Splits the block at `pos` at the shallowest depth the schema allows: the
 * paragraph alone in a plain document, the paragraph and its block
 * container in BlockNote. Returns the depth split.
 */
function splitBlock(tr: Transaction, pos: number): number {
  const maxDepth = tr.doc.resolve(pos).depth;
  for (let depth = 1; depth <= maxDepth; depth++) {
    try {
      tr.split(pos, depth);
      return depth;
    } catch {
      // the schema does not allow two of these here; split one level deeper
    }
  }
  throw new Error("The suggested text can't be split into paragraphs here.");
}
