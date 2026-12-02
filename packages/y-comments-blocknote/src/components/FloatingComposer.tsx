import { anchorFromRange } from "@defensestation/y-comments-prosemirror";
import {
  autoUpdate,
  flip,
  offset,
  shift,
  useFloating,
} from "@floating-ui/react";
import type { EditorView } from "prosemirror-view";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useComments } from "../context.js";
import { canSuggestOn } from "../suggestion.js";
import { OFFSCREEN_RECT } from "./floating-utils.js";

/**
 * Floating comment composer, positioned at the selection captured when
 * `openComposer()` was called (normally by CreateCommentButton).
 *
 * On submit: build a relative-position anchor from the selection, create the
 * thread in the store, select it. The document is never touched.
 *
 * Opened in "suggest" mode, it asks for the text to put in place of the
 * selection (prefilled with it) and an optional note, and opens the thread as
 * a suggested edit. An editor applies it later, from the thread.
 */
export function FloatingComposer() {
  const { editor, store, docId, composer, closeComposer, selectThread, maxReplacementLength } = useComments();
  const [text, setText] = useState("");
  const [replacement, setReplacement] = useState("");
  const [quoted, setQuoted] = useState("");
  const suggesting = composer?.mode === "suggest";
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const { refs, floatingStyles, isPositioned } = useFloating({
    open: composer !== null,
    placement: "bottom",
    strategy: "fixed",
    middleware: [offset(8), flip(), shift({ padding: 8 })],
    whileElementsMounted: autoUpdate,
  });

  // Anchor the popover to the selection's bounding box, recomputed live so
  // scrolling or reflow doesn't strand it (coordsAtPos is viewport-relative).
  useEffect(() => {
    if (composer === null) {
      return;
    }
    let view: EditorView;
    try {
      view = editor.prosemirrorView;
    } catch {
      return;
    }
    refs.setPositionReference({
      getBoundingClientRect: () => {
        try {
          const max = view.state.doc.content.size;
          const a = view.coordsAtPos(Math.min(composer.from, max));
          const b = view.coordsAtPos(Math.min(composer.to, max));
          const left = Math.min(a.left, b.left);
          const right = Math.max(a.right, b.right);
          const top = Math.min(a.top, b.top);
          const bottom = Math.max(a.bottom, b.bottom);
          return { x: left, y: top, left, right, top, bottom, width: right - left, height: bottom - top };
        } catch {
          return OFFSCREEN_RECT;
        }
      },
      contextElement: view.dom,
    });
  }, [composer, editor, refs]);

  useEffect(() => {
    setText("");
    setError(null);
    let selected = "";
    if (composer !== null) {
      try {
        selected = editor.prosemirrorState.doc.textBetween(composer.from, composer.to, "\n");
      } catch {
        // not mounted
      }
    }
    setQuoted(selected);
    setReplacement(selected);
  }, [composer, editor]);

  // The popover mounts with visibility:hidden until floating-ui positions
  // it, and hidden elements refuse focus — so autoFocus never fires. Focus
  // once positioned; the rAF also lets BlockNote's post-click editor
  // refocus settle first.
  useEffect(() => {
    if (composer === null || !isPositioned) {
      return;
    }
    const raf = requestAnimationFrame(() => textareaRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [composer, isPositioned]);

  // Dismiss on outside pointer-down or Escape.
  useEffect(() => {
    if (composer === null) {
      return;
    }
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        closeComposer();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeComposer();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [composer, closeComposer]);

  const submit = useCallback(() => {
    if (composer === null) {
      return;
    }
    const note = text.trim();
    if (suggesting ? replacement === quoted : note.length === 0) {
      return;
    }
    let anchor;
    try {
      const view = editor.prosemirrorView;
      if (suggesting && !canSuggestOn(view.state, composer.from, composer.to)) {
        setError("Select text to suggest an edit: not across table cells or images.");
        return;
      }
      anchor = anchorFromRange(view.state, composer.from, composer.to);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return;
    }
    // The root comment explains the suggestion; a short default if no note.
    const body = suggesting
      ? note || (replacement.length > 0 ? "Suggested an edit." : "Suggested deleting this text.")
      : note;
    setBusy(true);
    store
      .createThread({
        docId,
        anchor,
        body: { text: body },
        ...(suggesting && { suggestion: { replacement } }),
      })
      .then((thread) => {
        setBusy(false);
        closeComposer();
        selectThread(thread.id);
      })
      .catch((err) => {
        setBusy(false);
        setError(
          err instanceof Error
            ? `Couldn't save the ${suggesting ? "suggestion" : "comment"}: ${err.message}`
            : `Couldn't save the ${suggesting ? "suggestion" : "comment"} — check the connection and try again.`
        );
      });
  }, [composer, suggesting, text, replacement, quoted, editor, store, docId, closeComposer, selectThread]);

  const onSubmit = useCallback(
    (e: FormEvent) => {
      e.preventDefault();
      submit();
    },
    [submit]
  );

  // Enter posts the comment, Shift+Enter inserts a newline.
  const onTextareaKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        submit();
      }
    },
    [submit]
  );

  // Suggested text keeps Enter for new lines (one paragraph each); Ctrl or
  // Cmd+Enter submits from it.
  const onReplacementKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  if (composer === null) {
    return null;
  }

  return (
    <div
      ref={(node) => {
        containerRef.current = node;
        refs.setFloating(node);
      }}
      style={{ ...floatingStyles, visibility: isPositioned ? undefined : "hidden" }}
      className="y-comments-floating y-comments-floating-composer"
      data-y-comments-composer
    >
      <form className="y-comments-composer" onSubmit={onSubmit}>
        {suggesting && (
          <>
            <div className="y-comments-suggestion-label">Replace with</div>
            <textarea
              ref={textareaRef}
              className="y-comments-input"
              aria-label="Suggested text"
              placeholder="Leave empty to suggest deleting it"
              value={replacement}
              maxLength={maxReplacementLength}
              onChange={(e) => setReplacement(e.target.value)}
              onKeyDown={onReplacementKeyDown}
              rows={Math.min(8, Math.max(2, replacement.split("\n").length))}
            />
          </>
        )}
        <textarea
          ref={suggesting ? undefined : textareaRef}
          className="y-comments-input"
          aria-label={suggesting ? "Why (optional)" : "Comment"}
          placeholder={suggesting ? "Why? (optional)" : "Add a comment…"}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onTextareaKeyDown}
          rows={suggesting ? 1 : 2}
        />
        {error && (
          <div className="y-comments-error" role="alert">
            {error}
          </div>
        )}
        <div className="y-comments-composer-actions">
          <button type="button" className="y-comments-button" onClick={closeComposer}>
            Cancel
          </button>
          <button
            type="submit"
            className="y-comments-button y-comments-button-primary"
            disabled={(suggesting ? replacement === quoted : text.trim().length === 0) || busy}
          >
            {busy ? "Saving…" : suggesting ? "Suggest" : "Comment"}
          </button>
        </div>
      </form>
    </div>
  );
}
