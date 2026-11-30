const ERROR_BADGE_TIMEOUT_MS = 2_500;
const extensionApi =
  (globalThis as typeof globalThis & { browser?: typeof chrome }).browser ?? chrome;

async function clearBadge(tabId: number): Promise<void> {
  try {
    await extensionApi.action.setBadgeText({ tabId, text: "" });
  } catch {
    // The tab may have closed while the timeout was pending.
  }
}

async function reportInjectionFailure(tabId: number, message: string): Promise<void> {
  console.warn(`UnclipFind could not run: ${message}`);
  try {
    await extensionApi.action.setBadgeBackgroundColor({ tabId, color: "#b3261e" });
    await extensionApi.action.setBadgeText({ tabId, text: "!" });
    await extensionApi.action.setTitle({
      tabId,
      title: `UnclipFind cannot run on this page: ${message}`,
    });
    setTimeout(() => void clearBadge(tabId), ERROR_BADGE_TIMEOUT_MS);
  } catch {
    // A failed badge is non-fatal and should not obscure the useful console error.
  }
}

async function activate(tab: chrome.tabs.Tab): Promise<void> {
  const tabId = tab.id;
  if (tabId === undefined) return;

  try {
    // The tab URL can be absent on activation. The browser checks access at injection time.
    await extensionApi.scripting.executeScript({
      target: { tabId, allFrames: false },
      files: ["content.js"],
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const hint =
      message.includes("chrome://") || tab.url?.startsWith("chrome://")
        ? " Use the page’s own search field or Chrome’s Find menu."
        : "";
    await reportInjectionFailure(tabId, message + hint);
    return;
  }

  try {
    await extensionApi.action.setTitle({ tabId, title: "Open UnclipFind" });
    await clearBadge(tabId);
  } catch {
    // The tab may have closed after injection.
  }
}

extensionApi.action.onClicked.addListener((tab) => {
  void activate(tab);
});

extensionApi.commands.onCommand.addListener((command) => {
  if (command !== "open-search") return;

  void extensionApi.tabs
    .query({ active: true, currentWindow: true })
    .then(([tab]) => {
      if (tab) return activate(tab);
      return undefined;
    })
    .catch((error: unknown) => {
      console.warn("UnclipFind could not identify the active tab", error);
    });
});
