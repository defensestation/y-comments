export {
  CommentsProvider,
  useComments,
  createCommentsExtension,
  MAX_REPLACEMENT_LENGTH,
  type ComposerMode,
  type ComposerState,
  type CommentsProviderProps,
  type CommentsContextValue,
  type AnyBlockNoteEditor,
} from "./context.js";
export { CreateCommentButton, CreateSuggestionButton } from "./components/CreateCommentButton.js";
export {
  useSuggestion,
  canSuggest,
  canSuggestOn,
  type SuggestionControls,
} from "./suggestion.js";
export { FloatingComposer } from "./components/FloatingComposer.js";
export { FloatingThread } from "./components/FloatingThread.js";
export { ThreadsSidebar, type ThreadsSidebarProps, type ThreadsFilter } from "./components/ThreadsSidebar.js";
export { ThreadBody, SuggestionView, type ThreadBodyProps } from "./components/ThreadBody.js";

// Re-exports so hosts only need this package for common flows.
export {
  DefaultThreadStoreAuth,
  AllowAllThreadStoreAuth,
  InMemoryThreadStore,
  RestThreadStore,
  PushThreadStore,
  OptimisticThreadStore,
  type PushTransport,
  type Anchor,
  type Comment,
  type CommentBody,
  type Resolution,
  type Suggestion,
  type SuggestionState,
  type CreateThreadInput,
  supportsSuggestions,
  type Thread,
  type ThreadStore,
  type ThreadStoreAuth,
  type User,
  type ResolveUsersFn,
} from "@defensestation/y-comments-core";
export {
  anchorFromSelection,
  anchorFromRange,
  yCommentsPlugin,
  yCommentsPluginKey,
  findThreadRange,
} from "@defensestation/y-comments-prosemirror";
