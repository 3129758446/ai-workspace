import { create } from "zustand";

// Preview text only. Completed and stopped messages live in the conversation store.
export const useStreamingMessages = create<Record<string, string>>(() => ({}));

export function clearStreamingMessage(messageId: string) {
  useStreamingMessages.setState((state) => {
    if (!Object.hasOwn(state, messageId)) return state;
    const next = { ...state };
    delete next[messageId];
    return next;
  }, true);
}
