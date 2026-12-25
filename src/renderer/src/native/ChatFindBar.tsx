import type { RefObject } from "react";
import { useT } from "../i18n";

interface ChatFindBarProps {
  open: boolean;
  query: string;
  totalMatches: number;
  activeIndex: number;
  inputRef: RefObject<HTMLInputElement | null>;
  onQueryChange: (value: string) => void;
  onNext: () => void;
  onPrev: () => void;
  onClose: () => void;
}

/** 会话消息区右上角的紧凑页内查找浮条（Ctrl+F）。 */
export function ChatFindBar({
  open,
  query,
  totalMatches,
  activeIndex,
  inputRef,
  onQueryChange,
  onNext,
  onPrev,
  onClose,
}: ChatFindBarProps) {
  const t = useT();
  if (!open) return null;

  const hasQuery = query.length > 0;
  const hasMatches = totalMatches > 0;
  const countLabel = hasMatches
    ? `${activeIndex + 1} / ${totalMatches}`
    : "0 / 0";

  return (
    <div className="native-find-bar" role="search">
      <input
        ref={inputRef}
        type="text"
        className="native-find-input"
        value={query}
        placeholder={t("chat.find.placeholder")}
        aria-label={t("chat.find.placeholder")}
        spellCheck={false}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
            return;
          }
          if (
            (e.key === "Enter" || e.key === "F3") &&
            !e.nativeEvent.isComposing
          ) {
            e.preventDefault();
            if (e.shiftKey) onPrev();
            else onNext();
          }
        }}
      />
      {hasQuery && (
        <span className={`native-find-count${hasMatches ? "" : " is-empty"}`}>
          {countLabel}
        </span>
      )}
      <span className="native-find-divider" aria-hidden="true" />
      <button
        type="button"
        className="native-find-btn"
        disabled={!hasMatches}
        onClick={onPrev}
        title={t("chat.find.previous")}
        aria-label={t("chat.find.previous")}
      >
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 10l4-4 4 4" />
        </svg>
      </button>
      <button
        type="button"
        className="native-find-btn"
        disabled={!hasMatches}
        onClick={onNext}
        title={t("chat.find.next")}
        aria-label={t("chat.find.next")}
      >
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 6l4 4 4-4" />
        </svg>
      </button>
      <button
        type="button"
        className="native-find-btn"
        onClick={onClose}
        title={t("chat.find.close")}
        aria-label={t("chat.find.close")}
      >
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      </button>
    </div>
  );
}
