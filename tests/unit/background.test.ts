import { afterEach, beforeEach, expect, it, vi } from "vitest";

type TestTab = Pick<chrome.tabs.Tab, "id" | "url">;

const onClicked = vi.fn<(listener: (tab: TestTab) => void) => void>();
const onCommand = vi.fn<(listener: (command: string, tab?: TestTab) => void) => void>();
const query = vi.fn<() => Promise<TestTab[]>>();
const executeScript = vi.fn<() => Promise<unknown[]>>();
const setTitle = vi.fn();
const setBadgeText = vi.fn();

beforeEach(async () => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  executeScript.mockResolvedValue([]);
  vi.stubGlobal("chrome", {
    action: {
      onClicked: { addListener: onClicked },
      setBadgeBackgroundColor: vi.fn(),
      setBadgeText,
      setTitle,
    },
    commands: { onCommand: { addListener: onCommand } },
    scripting: { executeScript },
    tabs: { query },
  });
  vi.resetModules();
  await vi.importActual("../../src/background/index");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("opens the toolbar search when the clicked tab has no URL", async () => {
  const [click] = onClicked.mock.calls[0]!;
  click({ id: 17 });
  await vi.advanceTimersByTimeAsync(0);

  expect(executeScript).toHaveBeenCalledWith({
    target: { tabId: 17, allFrames: false },
    files: ["content.js"],
  });
  expect(setTitle).toHaveBeenCalledWith({ tabId: 17, title: "Open UnclipFind" });
});

it("opens the shortcut search when the active tab has an empty URL", async () => {
  query.mockResolvedValue([{ id: 23, url: "" }]);
  const [command] = onCommand.mock.calls[0]!;
  command("open-search");
  await vi.advanceTimersByTimeAsync(0);

  expect(executeScript).toHaveBeenCalledWith({
    target: { tabId: 23, allFrames: false },
    files: ["content.js"],
  });
});

it("shows the browser's access error on the tab when injection fails", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const reason = "Cannot access a chrome:// URL";
  executeScript.mockRejectedValueOnce(new Error(reason));
  const [click] = onClicked.mock.calls[0]!;
  click({ id: 41 });
  await vi.advanceTimersByTimeAsync(0);

  expect(setBadgeText).toHaveBeenCalledWith({ tabId: 41, text: "!" });
  expect(setTitle).toHaveBeenCalledWith({ tabId: 41, title: expect.stringContaining(reason) });
  expect(setTitle).toHaveBeenCalledWith({
    tabId: 41,
    title: expect.stringContaining("page’s own search field"),
  });
});
