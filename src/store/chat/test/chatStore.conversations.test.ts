import { expect, it } from "vitest";
import { useChatStore } from "../chatStore";

it("renaming to the current title keeps the conversation state unchanged", () => {
  const id = useChatStore.getState().createConversation({ title: "Untouched" });
  const previousConversation = useChatStore.getState().conversations[id];
  const previousListItem = useChatStore
    .getState()
    .conversationList.find((item) => item.id === id);

  useChatStore.getState().renameConversation(id, "  Untouched  ");

  expect(useChatStore.getState().conversations[id]).toBe(previousConversation);
  expect(useChatStore.getState().conversationList.find((item) => item.id === id)).toBe(
    previousListItem,
  );
});

it("renaming an unchanged title with surrounding whitespace keeps state unchanged", () => {
  const id = useChatStore
    .getState()
    .createConversation({ title: "  Preserved whitespace  " });
  const previousConversation = useChatStore.getState().conversations[id];

  useChatStore
    .getState()
    .renameConversation(id, "  Preserved whitespace  ");

  expect(useChatStore.getState().conversations[id]).toBe(previousConversation);
});
