import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ComposerSelect } from "../ComposerSelect";

const groups = [
  { options: [{ value: "auto", label: "自动" }] },
  { label: "千问", options: [{ value: "qwen", label: "千问 Flash" }] },
  { label: "DeepSeek", options: [
    { value: "unavailable", label: "暂不可用", disabled: true },
    { value: "ds", label: "DS Flash" },
  ] },
];

it("supports grouped, keyboard-driven selection and skips disabled models", () => {
  const onChange = vi.fn();
  render(<ComposerSelect label="模型" className="model-select" value="qwen" groups={groups} onChange={onChange} />);
  const trigger = screen.getByRole("combobox", { name: "模型" });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  expect(screen.getByRole("group", { name: "千问" })).toBeVisible();
  expect(screen.getByRole("option", { name: "千问 Flash" })).toHaveAttribute("aria-selected", "true");
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const target = screen.getByRole("option", { name: "DS Flash" });
  expect(trigger).toHaveAttribute("aria-activedescendant", target.id);
  fireEvent.keyDown(trigger, { key: "Enter" });
  expect(onChange).toHaveBeenCalledOnce();
  expect(onChange).toHaveBeenCalledWith("ds");
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
});

it("dismisses on Escape and outside interaction without changing the selection", () => {
  const onChange = vi.fn();
  render(<ComposerSelect label="模型" className="model-select" value="auto" groups={groups} onChange={onChange} />);
  const trigger = screen.getByRole("combobox", { name: "模型" });
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  fireEvent.keyDown(trigger, { key: "Escape" });
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(trigger);
  fireEvent.pointerDown(document.body);
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  expect(onChange).not.toHaveBeenCalled();
});
