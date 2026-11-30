import { expect, test, type FrameLocator, type Locator, type Page } from "@playwright/test";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const demoUrl = pathToFileURL(resolve("demo/index.html")).href;
const contentBundle = resolve("dist/chrome/content.js");
const uiFrameSelector = "#unclip-find-root iframe";

function unclipFrame(page: Page): FrameLocator {
  return page.frameLocator(uiFrameSelector);
}

function searchInput(page: Page): Locator {
  return unclipFrame(page).getByRole("searchbox", { name: "Search this page" });
}

function resultOutput(page: Page): Locator {
  return unclipFrame(page).locator("output");
}

function unclipButton(page: Page, name: string): Locator {
  return unclipFrame(page).getByRole("button", { name });
}

function findKeyPrevented(
  target: Locator,
  init: Pick<
    KeyboardEventInit,
    "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "isComposing"
  >,
): Promise<boolean> {
  return target.evaluate((element, options) => {
    const event = new KeyboardEvent("keydown", {
      key: "f",
      bubbles: true,
      cancelable: true,
      ...options,
    });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  }, init);
}

async function openUnclipFind(page: Page): Promise<void> {
  await page.goto(demoUrl);
  await page.addScriptTag({ path: contentBundle });
  await expect(page.locator("#unclip-find-root")).toHaveCount(1);
  await expect(searchInput(page)).toBeFocused();
}

async function search(page: Page, query: string): Promise<void> {
  await searchInput(page).fill(query);
}

test.beforeEach(async ({ page }) => {
  await openUnclipFind(page);
});

test("reveals and exactly marks ellipsized text without mutating the target", async ({ page }) => {
  const target = page.locator("#ellipsis .ellipsis");
  const originalStyle = await target.getAttribute("style");

  await search(page, "Diffusion");

  const reveal = page.getByRole("note");
  await expect(reveal).toBeVisible();
  await expect(reveal).toContainText("Introduction to Modern Diffusion Models");
  await expect(reveal.locator("mark")).toHaveText("Diffusion");
  await expect(target).toHaveText("Introduction to Modern Diffusion Models and Their Applications");
  expect(await target.getAttribute("style")).toBe(originalStyle);

  await unclipButton(page, "Restore page").click();
  await expect(reveal).toHaveCount(0);
  expect(await target.getAttribute("style")).toBe(originalStyle);
});

test("distinguishes a visible match inside a truncated element", async ({ page }) => {
  await search(page, "Botany");

  await expect(resultOutput(page)).toHaveText("1/1");
  await expect(page.getByRole("note")).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() =>
        "highlights" in CSS
          ? (CSS as typeof CSS & { highlights: Map<string, unknown> }).highlights.has(
              "unclip-find-current",
            )
          : true,
      ),
    )
    .toBe(true);
});

for (const [name, query] of [
  ["multiline line clamp", "tide pools"],
  ["fixed-height overflow", "Ferry Dock"],
  ["nested clipping", "Juniper Junction"],
  ["partially clipped word", "weatherproof"],
] as const) {
  test(`reveals ${name}`, async ({ page }) => {
    await search(page, query);
    await expect(page.getByRole("note")).toBeVisible();
    await expect(page.getByRole("note").locator("mark")).toHaveText(query);
  });
}

test("finds split inline phrases and Unicode with exact offsets", async ({ page }) => {
  await search(page, "silver birch");
  await expect(resultOutput(page)).toHaveText("1/1");

  await search(page, "café 🌍 東京");
  await expect(resultOutput(page)).toHaveText("1/1");
});

test("searches the shipment references as a regular expression only when enabled", async ({
  page,
}) => {
  const regex = unclipButton(page, "Use regular expression");
  const status = page.locator("#unclip-find-root").getByRole("status");
  const count = resultOutput(page);
  const input = searchInput(page);

  await expect(regex).toHaveAttribute("aria-pressed", "false");
  await input.fill(String.raw`PKG-\d{3}`);
  await expect(status).toHaveText("No matches");

  await regex.click();
  await expect(regex).toHaveAttribute("aria-pressed", "true");
  await expect(count).toHaveText("1/2");
  await input.press("Enter");
  await expect(count).toHaveText("2/2");
  await unclipButton(page, "Restore page").click();
  await expect(status).toContainText("Page restored");
  await expect(count).toHaveText("2/2");

  await regex.click();
  await expect(regex).toHaveAttribute("aria-pressed", "false");
  await expect(count).toHaveText("0/0");
  await expect(status).toHaveText("No matches");
});

test("shows an invalid regular expression and recovers when it is corrected", async ({ page }) => {
  const status = page.locator("#unclip-find-root").getByRole("status");
  await unclipButton(page, "Use regular expression").click();
  await search(page, "PKG-[");
  await expect(status).toContainText("Invalid regular expression");
  await expect(resultOutput(page)).toHaveText("0/0");

  await search(page, "Dif{2}usion");
  await expect(resultOutput(page)).toHaveText("1/1");
  await expect(page.getByRole("note").locator("mark")).toHaveText("Diffusion");
  await expect(status).toHaveText("");
});

test("reveals and restores a hidden middle span in a mixed-visibility phrase", async ({ page }) => {
  await page.evaluate(() => {
    const fixture = document.createElement("p");
    fixture.id = "mixed-visibility-inline-fixture";
    fixture.innerHTML =
      '<span>mixed-inline-start </span><span id="mixed-inline-middle" hidden>mixed-inline-middle </span><span>mixed-inline-end</span>';
    document.querySelector("main")?.prepend(fixture);
  });

  const middle = page.locator("#mixed-inline-middle");
  await search(page, "mixed-inline-start mixed-inline-middle mixed-inline-end");
  await expect(resultOutput(page)).toHaveText("0/0");

  await unclipButton(page, "Include hidden content").click();
  await expect(resultOutput(page)).toHaveText("1/1");
  await expect(middle).not.toHaveAttribute("hidden");
  await expect(middle).toBeVisible();
  await expect(page.getByRole("note")).toHaveCount(0);

  await unclipButton(page, "Restore page").click();
  await expect(middle).toHaveAttribute("hidden", "");
  await expect(middle).toBeHidden();
});

test("reveals nested safe hidden content inline and restores it on navigation, Restore, and close", async ({
  page,
}) => {
  await page.evaluate(() => {
    const style = document.createElement("style");
    style.textContent = ".safe-hidden-body { display: none; }";
    document.head.append(style);

    const fixture = document.createElement("section");
    fixture.id = "safe-hidden-navigation-fixture";
    fixture.innerHTML = `
      <details id="safe-hidden-first">
        <summary>First safe disclosure</summary>
        <div id="safe-hidden-first-body" class="safe-hidden-body">
          first safe-inline-navigation-needle
        </div>
      </details>
      <details id="safe-hidden-second">
        <summary>Second safe disclosure</summary>
        <div id="safe-hidden-second-body" class="safe-hidden-body">
          second safe-inline-navigation-needle
        </div>
      </details>
    `;
    document.querySelector("main")?.prepend(fixture);
  });

  const output = resultOutput(page);
  const firstDetails = page.locator("#safe-hidden-first");
  const firstBody = page.locator("#safe-hidden-first-body");
  const secondDetails = page.locator("#safe-hidden-second");
  const secondBody = page.locator("#safe-hidden-second-body");

  await expect(firstBody).not.toHaveAttribute("style");
  await expect(secondBody).not.toHaveAttribute("style");
  await search(page, "safe-inline-navigation-needle");
  await expect(output).toHaveText("0/0");

  await unclipButton(page, "Include hidden content").click();
  await expect(output).toHaveText("1/2");
  await expect(firstDetails).toHaveAttribute("open", "");
  await expect(firstBody).toBeVisible();
  await expect(secondDetails).not.toHaveAttribute("open", "");
  await expect(secondBody).toBeHidden();
  await expect(page.getByRole("note")).toHaveCount(0);

  await unclipButton(page, "Next match (Enter)").click();
  await expect(output).toHaveText("2/2");
  await expect(firstDetails).not.toHaveAttribute("open", "");
  await expect(firstBody).toBeHidden();
  await expect(firstBody).not.toHaveAttribute("style");
  await expect(secondDetails).toHaveAttribute("open", "");
  await expect(secondBody).toBeVisible();

  await unclipButton(page, "Restore page").click();
  await expect(output).toHaveText("2/2");
  await expect(secondDetails).not.toHaveAttribute("open", "");
  await expect(secondBody).toBeHidden();
  await expect(secondBody).not.toHaveAttribute("style");
  await expect(page.getByRole("note")).toHaveCount(0);

  await unclipButton(page, "Next match (Enter)").click();
  await expect(output).toHaveText("1/2");
  await expect(firstDetails).toHaveAttribute("open", "");
  await expect(firstBody).toBeVisible();

  await unclipButton(page, "Close UnclipFind (Escape)").click();
  await expect(page.locator("#unclip-find-root")).toHaveCount(0);
  await expect(firstDetails).not.toHaveAttribute("open", "");
  await expect(firstBody).toBeHidden();
  await expect(firstBody).not.toHaveAttribute("style");
  await expect(page.getByRole("note")).toHaveCount(0);
});

test("reveals an unambiguous aria-controls disclosure without activating its control", async ({
  page,
}) => {
  await page.evaluate(() => {
    const fixture = document.createElement("section");
    fixture.id = "safe-aria-disclosure-fixture";
    fixture.innerHTML = `
      <button
        id="safe-aria-owner"
        type="button"
        aria-expanded="false"
        aria-controls="safe-aria-region"
      >Safe disclosure owner</button>
      <div id="safe-aria-region" hidden>
        <p id="safe-aria-target">aria-owned-inline-needle</p>
      </div>
    `;
    const owner = fixture.querySelector<HTMLElement>("#safe-aria-owner");
    if (owner) {
      owner.dataset.activations = "0";
      owner.addEventListener("click", () => {
        owner.dataset.activations = String(Number(owner.dataset.activations ?? "0") + 1);
      });
    }
    document.querySelector("main")?.prepend(fixture);
  });

  const output = resultOutput(page);
  const owner = page.locator("#safe-aria-owner");
  const region = page.locator("#safe-aria-region");
  const target = page.locator("#safe-aria-target");

  await search(page, "aria-owned-inline-needle");
  await expect(output).toHaveText("0/0");
  await unclipButton(page, "Include hidden content").click();

  await expect(output).toHaveText("1/1");
  await expect(owner).toHaveAttribute("aria-expanded", "true");
  await expect(owner).toHaveAttribute("data-activations", "0");
  await expect(region).not.toHaveAttribute("hidden", "");
  await expect(target).toBeVisible();
  await expect(page.getByRole("note")).toHaveCount(0);

  await unclipButton(page, "Restore page").click();
  await expect(owner).toHaveAttribute("aria-expanded", "false");
  await expect(owner).toHaveAttribute("data-activations", "0");
  await expect(region).toHaveAttribute("hidden", "");
  await expect(target).toBeHidden();
});

test("reveals CSS-only aria disclosures and rolls back when CSS keeps the panel collapsed", async ({
  page,
}) => {
  await page.evaluate(() => {
    const style = document.createElement("style");
    style.textContent = `
      #css-safe-panel {
        max-height: 10rem;
      }
      #css-safe-owner[aria-expanded="false"] + #css-safe-panel {
        max-height: 0;
        overflow: hidden;
      }
      #css-stubborn-panel {
        max-height: 0;
        overflow: hidden;
      }
    `;
    document.head.append(style);

    const fixture = document.createElement("section");
    fixture.id = "css-only-disclosure-fixture";
    fixture.innerHTML = `
      <button
        id="css-safe-owner"
        type="button"
        aria-expanded="false"
        aria-controls="css-safe-panel"
      >CSS-only safe disclosure</button>
      <div id="css-safe-panel"><p>css-only-safe-disclosure-needle</p></div>

      <button
        id="css-stubborn-owner"
        type="button"
        aria-expanded="false"
        aria-controls="css-stubborn-panel"
      >CSS-only application disclosure</button>
      <div id="css-stubborn-panel"><p>css-only-stubborn-disclosure-needle</p></div>
    `;

    for (const owner of fixture.querySelectorAll<HTMLElement>("button")) {
      owner.dataset.activations = "0";
      owner.addEventListener("click", () => {
        owner.dataset.activations = String(Number(owner.dataset.activations ?? "0") + 1);
      });
    }
    document.querySelector("main")?.prepend(fixture);
  });

  const output = resultOutput(page);
  const safeOwner = page.locator("#css-safe-owner");
  const safePanel = page.locator("#css-safe-panel");
  const stubbornOwner = page.locator("#css-stubborn-owner");
  const stubbornPanel = page.locator("#css-stubborn-panel");

  await search(page, "css-only-safe-disclosure-needle");
  await expect(output).toHaveText("0/0");
  await unclipButton(page, "Include hidden content").click();

  await expect(output).toHaveText("1/1");
  await expect(safeOwner).toHaveAttribute("aria-expanded", "true");
  await expect(safeOwner).toHaveAttribute("data-activations", "0");
  await expect(safePanel).toBeVisible();
  await expect(safePanel).not.toHaveAttribute("style");
  await expect(page.getByRole("note")).toHaveCount(0);

  await unclipButton(page, "Restore page").click();
  await expect(safeOwner).toHaveAttribute("aria-expanded", "false");
  await expect(safePanel).toBeHidden();
  await expect(safePanel).not.toHaveAttribute("style");

  await search(page, "css-only-stubborn-disclosure-needle");
  await expect(output).toHaveText("1/1");
  await expect(page.getByRole("note")).toBeVisible();
  await expect(page.getByRole("note").locator("mark")).toHaveText(
    "css-only-stubborn-disclosure-needle",
  );
  await expect(stubbornOwner).toHaveAttribute("aria-expanded", "false");
  await expect(stubbornOwner).toHaveAttribute("data-activations", "0");
  await expect(stubbornPanel).toBeHidden();
  await expect(stubbornPanel).not.toHaveAttribute("style");
});

test("keeps unsafe and ambiguously owned hidden UI closed and uses contextual overlays", async ({
  page,
}) => {
  await page.evaluate(() => {
    const fixture = document.createElement("section");
    fixture.id = "unsafe-hidden-ui-fixture";
    fixture.innerHTML = `
      <div id="unsafe-application-menu" role="menu" hidden>
        <div role="menuitem">unsafe-application-menu-needle</div>
      </div>

      <button
        id="ambiguous-owner-first"
        type="button"
        aria-expanded="false"
        aria-controls="ambiguous-owned-region"
      >First owner</button>
      <button
        id="ambiguous-owner-second"
        type="button"
        aria-expanded="false"
        aria-controls="ambiguous-owned-region"
      >Second owner</button>
      <div id="ambiguous-owned-region" hidden>ambiguous-owner-needle</div>

      <details id="named-details-open-peer" name="unclip-native-group" open>
        <summary>Already open peer</summary>
        <p>Peer content stays open.</p>
      </details>
      <details id="named-details-hidden-target" name="unclip-native-group">
        <summary>Closed grouped disclosure</summary>
        <p>named-details-group-needle</p>
      </details>
    `;

    for (const owner of fixture.querySelectorAll<HTMLElement>(
      "#ambiguous-owner-first, #ambiguous-owner-second",
    )) {
      owner.dataset.activations = "0";
      owner.addEventListener("click", () => {
        owner.dataset.activations = String(Number(owner.dataset.activations ?? "0") + 1);
      });
    }
    document.querySelector("main")?.prepend(fixture);
  });

  const output = resultOutput(page);
  const overlay = page.getByRole("note");
  const expectOverlayFor = async (query: string): Promise<void> => {
    await search(page, query);
    await expect(output).toHaveText("1/1");
    await expect(overlay).toBeVisible();
    await expect(overlay.locator("mark")).toHaveText(query);
  };

  await search(page, "Delete this itinerary");
  await expect(output).toHaveText("0/0");
  await unclipButton(page, "Include hidden content").click();
  await expect(output).toHaveText("1/1");
  await expect(overlay.locator("mark")).toHaveText("Delete this itinerary");
  await expect(page.locator("#closed-dialog dialog")).not.toHaveAttribute("open", "");

  await expectOverlayFor("unsafe-application-menu-needle");
  await expect(page.locator("#unsafe-application-menu")).toHaveAttribute("hidden", "");
  await expect(page.locator("#unsafe-application-menu")).toBeHidden();

  await expectOverlayFor("ambiguous-owner-needle");
  await expect(page.locator("#ambiguous-owned-region")).toHaveAttribute("hidden", "");
  for (const ownerId of ["#ambiguous-owner-first", "#ambiguous-owner-second"]) {
    await expect(page.locator(ownerId)).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(ownerId)).toHaveAttribute("data-activations", "0");
  }

  await expectOverlayFor("named-details-group-needle");
  await expect(page.locator("#named-details-open-peer")).toHaveAttribute("open", "");
  await expect(page.locator("#named-details-hidden-target")).not.toHaveAttribute("open", "");
});

test("preserves an inline hidden reveal across passive refresh and keeps newer site styles", async ({
  page,
}) => {
  await page.evaluate(() => {
    const style = document.createElement("style");
    style.textContent = ".passive-hidden-body { display: none; }";
    document.head.append(style);

    const fixture = document.createElement("section");
    fixture.id = "passive-hidden-refresh-fixture";
    fixture.innerHTML = `
      <details id="passive-hidden-details">
        <summary>Passively refreshed disclosure</summary>
        <div id="passive-hidden-target" class="passive-hidden-body">
          first passive-hidden-refresh-needle
        </div>
      </details>
    `;
    document.querySelector("main")?.prepend(fixture);
  });

  const output = resultOutput(page);
  const details = page.locator("#passive-hidden-details");
  const target = page.locator("#passive-hidden-target");

  await search(page, "passive-hidden-refresh-needle");
  await expect(output).toHaveText("0/0");
  await unclipButton(page, "Include hidden content").click();
  await expect(output).toHaveText("1/1");
  await expect(details).toHaveAttribute("open", "");
  await expect(target).toBeVisible();

  await page.evaluate(() => {
    const second = document.createElement("p");
    second.id = "passive-hidden-second";
    second.textContent = "second passive-hidden-refresh-needle";
    document.querySelector("#passive-hidden-refresh-fixture")?.append(second);
  });

  await expect(output).toHaveText("1/2");
  await expect(details).toHaveAttribute("open", "");
  await expect(target).toBeVisible();
  await expect(page.getByRole("note")).toHaveCount(0);

  await page.evaluate(() => {
    const target = document.querySelector<HTMLElement>("#passive-hidden-target");
    if (target) target.style.display = "grid";

    const third = document.createElement("p");
    third.id = "passive-hidden-third";
    third.textContent = "third passive-hidden-refresh-needle";
    document.querySelector("#passive-hidden-refresh-fixture")?.append(third);
  });

  await expect(output).toHaveText("1/3");
  await expect(details).toHaveAttribute("open", "");
  await expect(target).toHaveCSS("display", "grid");

  await details.locator("summary").click();
  await expect(page.getByRole("note").locator("mark")).toHaveText("passive-hidden-refresh-needle");
  await expect(details).not.toHaveAttribute("open");
  await unclipButton(page, "Restore page").click();
  await expect(details).not.toHaveAttribute("open", "");
  await expect(target).toHaveCSS("display", "grid");
  expect(await target.evaluate((element) => element.style.display)).toBe("grid");
  await expect(output).toHaveText("1/3");
});

test("treats rendered visibility overrides and ARIA-only hiding as visible text", async ({
  page,
}) => {
  await page.evaluate(() => {
    const fixture = document.createElement("section");
    fixture.id = "visible-hidden-semantics-fixture";
    fixture.innerHTML = `
      <div id="visibility-hidden-parent" style="visibility: hidden">
        <span id="visibility-visible-target" style="visibility: visible">
          explicit-visibility-override-needle
        </span>
      </div>
      <p id="aria-hidden-visible-target" aria-hidden="true">aria-only-visible-needle</p>
    `;
    document.querySelector("main")?.prepend(fixture);
  });

  await search(page, "explicit-visibility-override-needle");
  await expect(resultOutput(page)).toHaveText("1/1");
  await expect(page.locator("#visibility-visible-target")).toBeVisible();
  await expect(page.getByRole("note")).toHaveCount(0);

  await search(page, "aria-only-visible-needle");
  await expect(resultOutput(page)).toHaveText("1/1");
  await expect(page.locator("#aria-hidden-visible-target")).toBeVisible();
  await expect(page.locator("#aria-hidden-visible-target")).toHaveAttribute("aria-hidden", "true");
  await expect(page.getByRole("note")).toHaveCount(0);
});

test("restores the page's CSS and hidden attributes after inline reveals", async ({ page }) => {
  await page.evaluate(() => {
    const host = document.createElement("div");
    document.querySelector("main")?.prepend(host);
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>
        #grid { display: grid }
        #grid[hidden] { display: none }
        #vis { visibility: hidden }
        #content { content-visibility: hidden }
      </style>
      <div id="grid" hidden>grid-layout-needle</div>
      <div id="vis">css-visibility-needle</div>
      <div id="content">content-vis-needle</div>
      <div id="until" hidden="until-found">until-found-needle</div>
    `;
  });
  await unclipButton(page, "Include hidden content").click();
  for (const [id, query, property, restored] of [
    ["grid", "grid-layout-needle", "display", "none"],
    ["vis", "css-visibility-needle", "visibility", "hidden"],
    ["content", "content-vis-needle", "content-visibility", "hidden"],
    ["until", "until-found-needle", "hidden", "until-found"],
  ] as const) {
    const target = page.locator("#" + id);
    await search(page, query);
    await expect(resultOutput(page)).toHaveText("1/1");
    if (property === "display") await expect(target).toHaveCSS("display", "grid");
    else if (property === "hidden") await expect(target).not.toHaveAttribute("hidden");
    else await expect(target).toHaveCSS(property, "visible");
    await expect(page.getByRole("note")).toHaveCount(0);
    await unclipButton(page, "Restore page").click();
    if (property === "hidden") await expect(target).toHaveAttribute("hidden", restored);
    else await expect(target).toHaveCSS(property, restored);
    await expect(target).not.toHaveAttribute("style");
  }
});

test("restores a revealed disclosure if the page turns it into a sensitive form", async ({
  page,
}) => {
  await page.evaluate(() => {
    const root = document.createElement("div").attachShadow({ mode: "open" });
    root.innerHTML =
      "<details><summary>Account</summary><p>reactive-disclosure-needle</p></details>";
    document.body.prepend(root.host);
  });
  await unclipButton(page, "Include hidden content").click();
  await search(page, "reactive-disclosure-needle");
  const details = page.locator("details").filter({ hasText: "reactive-disclosure-needle" });
  await expect(details).toHaveAttribute("open");
  await details.evaluate((element) => {
    const password = element.ownerDocument.createElement("input");
    password.type = "password";
    element.append(password);
  });
  await expect(details).not.toHaveAttribute("open");
  await expect(page.getByRole("note").locator("mark")).toHaveText("reactive-disclosure-needle");
});

test("rolls back opening a disclosure when its match is still clipped", async ({ page }) => {
  await page.evaluate(() => {
    const section = document.createElement("section");
    section.style.cssText = "height: 0; overflow: clip";
    section.innerHTML = "<details><summary>More</summary><p>still-clipped-needle</p></details>";
    document.body.prepend(section);
  });
  await unclipButton(page, "Include hidden content").click();
  await search(page, "still-clipped-needle");
  await expect(page.getByRole("note").locator("mark")).toHaveText("still-clipped-needle");
  await expect(
    page.locator("details").filter({ hasText: "still-clipped-needle" }),
  ).not.toHaveAttribute("open");
});

test("traverses open shadow roots and refreshes stale dynamic results", async ({ page }) => {
  await search(page, "18 °C");
  await expect(resultOutput(page)).toHaveText("1/1");

  await search(page, "Harbor ferry");
  await expect(resultOutput(page)).toHaveText("1/1");
  await page.locator("#replace-dynamic").click();
  await expect(page.locator("#dynamic-target")).toContainText("Harbor ferry departs at 09:40");
  await expect(resultOutput(page)).toHaveText("1/1");
});

test("preserves an independent website style change during a search", async ({ page }) => {
  const target = page.locator("#site-owned-style");
  await search(page, "Salt Marsh");
  await expect(page.getByRole("note")).toBeVisible();

  await page.locator("#change-site-style").click();
  await expect(target).toHaveCSS("width", "700px");
  await expect(page.getByRole("note")).toHaveCount(0);

  await unclipButton(page, "Restore page").click();
  await expect(target).toHaveCSS("width", "700px");
});

test("scrolls to offscreen text without treating it as CSS-clipped", async ({ page }) => {
  await search(page, "survey marker");

  await expect(resultOutput(page)).toHaveText("1/1");
  await expect(page.getByRole("note")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
});

test("advances to a deep clipped title beneath overflow roots without scrolling the title itself", async ({
  page,
}) => {
  await page.evaluate(() => {
    document.documentElement.style.overflowX = "hidden";

    const fixture = document.createElement("section");
    fixture.id = "youtube-top-lock-fixture";
    fixture.style.cssText = [
      "height: 2400px",
      "margin: 0",
      "padding: 0",
      "overflow-x: hidden",
      "overflow-y: visible",
    ].join(";");
    fixture.innerHTML = `
      <p id="youtube-top-lock-first">A visible yt-top-lock-needle near the top.</p>
      <div aria-hidden="true" style="height: 1750px"></div>
      <div
        id="youtube-top-lock-title"
        style="width: 230px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
      >A long video title whose hidden suffix contains yt-top-lock-needle</div>
    `;
    document.querySelector("main")?.prepend(fixture);
  });

  const output = resultOutput(page);
  const deepTitle = page.locator("#youtube-top-lock-title");
  await search(page, "yt-top-lock-needle");
  await expect(output).toHaveText("1/2");
  await expect(deepTitle).not.toBeInViewport();

  const titleScrollBefore = await deepTitle.evaluate((element) => element.scrollLeft);
  await unclipButton(page, "Next match (Enter)").click();

  await expect(output).toHaveText("2/2");
  await expect(page.getByRole("note")).toContainText("long video title");
  await expect(deepTitle).toBeInViewport();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(1_000);
  expect(await deepTitle.evaluate((element) => element.scrollLeft)).toBe(titleScrollBefore);
});

test("scrolls a smooth nested overflow panel vertically without shifting its ellipsized title", async ({
  page,
}) => {
  await page.evaluate(() => {
    const fixture = document.createElement("section");
    fixture.id = "nested-smooth-panel-fixture";
    fixture.style.cssText = [
      "width: 380px",
      "height: 180px",
      "margin: 0",
      "padding: 0",
      "overflow: auto",
      "scroll-behavior: smooth",
    ].join(";");
    fixture.innerHTML = `
      <div aria-hidden="true" style="height: 850px"></div>
      <div
        id="nested-smooth-panel-title"
        style="width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
      >A long nested title ending with nested-smooth-panel-needle</div>
      <div aria-hidden="true" style="height: 100px"></div>
    `;
    document.querySelector("main")?.prepend(fixture);
  });

  const panel = page.locator("#nested-smooth-panel-fixture");
  const title = page.locator("#nested-smooth-panel-title");
  const initialOffsets = await page.evaluate(() => {
    const panelElement = document.querySelector<HTMLElement>("#nested-smooth-panel-fixture");
    const titleElement = document.querySelector<HTMLElement>("#nested-smooth-panel-title");
    return {
      panelLeft: panelElement?.scrollLeft ?? -1,
      titleLeft: titleElement?.scrollLeft ?? -1,
    };
  });

  await search(page, "nested-smooth-panel-needle");

  await expect(resultOutput(page)).toHaveText("1/1");
  await expect(page.getByRole("note")).toContainText("nested-smooth-panel-needle");
  await expect.poll(() => panel.evaluate((element) => element.scrollTop)).toBeGreaterThan(500);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const panelElement = document.querySelector("#nested-smooth-panel-fixture");
        const titleElement = document.querySelector("#nested-smooth-panel-title");
        if (!panelElement || !titleElement) return false;
        const panelRect = panelElement.getBoundingClientRect();
        const titleRect = titleElement.getBoundingClientRect();
        return titleRect.top >= panelRect.top && titleRect.bottom <= panelRect.bottom;
      }),
    )
    .toBe(true);
  expect(await panel.evaluate((element) => element.scrollLeft)).toBe(initialOffsets.panelLeft);
  expect(await title.evaluate((element) => element.scrollLeft)).toBe(initialOffsets.titleLeft);
});

test("refreshes after a mutation while preserving the selected match and scroll position", async ({
  page,
}) => {
  await page.evaluate(() => {
    const fixture = document.createElement("section");
    fixture.id = "mutation-selection-fixture";
    fixture.style.cssText = "margin: 0; padding: 0";
    fixture.innerHTML = `
      <div id="mutation-first-row">
        <div style="width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
          first-card-title with mutation-identity-needle in its hidden suffix
        </div>
      </div>
      <div aria-hidden="true" style="height: 1650px"></div>
      <div id="mutation-selected-row">
        <div
          id="mutation-selected-title"
          style="width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
        >selected-card-title with mutation-identity-needle in its hidden suffix</div>
      </div>
    `;
    document.querySelector("main")?.prepend(fixture);
  });

  const output = resultOutput(page);
  const selectedTitle = page.locator("#mutation-selected-title");
  await search(page, "mutation-identity-needle");
  await expect(output).toHaveText("1/2");

  await unclipButton(page, "Next match (Enter)").click();
  await expect(output).toHaveText("2/2");
  await expect(page.getByRole("note")).toContainText("selected-card-title");
  await expect(selectedTitle).toBeInViewport();
  const scrollBeforeMutation = await page.evaluate(() => window.scrollY);

  await page.evaluate(() => {
    const insertedRow = document.createElement("div");
    insertedRow.id = "mutation-inserted-row";
    insertedRow.innerHTML = `
      <div style="width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
        inserted-card-title with mutation-identity-needle in its hidden suffix
      </div>
    `;
    document.querySelector("#mutation-selected-row")?.before(insertedRow);
  });

  await expect(output).toHaveText("3/3");
  await expect(page.getByRole("note")).toContainText("selected-card-title");
  await expect(selectedTitle).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThanOrEqual(
    scrollBeforeMutation - 50,
  );

  await page.evaluate(() => window.scrollTo(0, 400));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThanOrEqual(390);
  await expect(selectedTitle).not.toBeInViewport();
  const manualScrollPosition = await page.evaluate(() => window.scrollY);

  await page.evaluate(() => {
    const appendedRow = document.createElement("div");
    appendedRow.id = "mutation-appended-row";
    appendedRow.innerHTML = `
      <div style="width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
        appended-card-title with mutation-identity-needle in its hidden suffix
      </div>
    `;
    document.querySelector("#mutation-selected-row")?.after(appendedRow);
  });

  await expect(output).toHaveText("3/4");
  await expect(page.getByRole("note")).toContainText("selected-card-title");
  await expect(selectedTitle).not.toBeInViewport();
  await expect
    .poll(async () => Math.abs((await page.evaluate(() => window.scrollY)) - manualScrollPosition))
    .toBeLessThanOrEqual(20);
});

test("scrolls the exact visible range into view when its tall element already intersects the viewport", async ({
  page,
}) => {
  await page.evaluate(() => {
    const fixture = document.createElement("section");
    fixture.id = "tall-visible-range-fixture";
    fixture.style.cssText = [
      "height: 1800px",
      "margin: 0",
      "padding: 0",
      "display: flex",
      "align-items: flex-end",
      "overflow: visible",
    ].join(";");
    fixture.textContent = "tall-visible-range-needle";
    document.querySelector("main")?.prepend(fixture);
  });

  await search(page, "tall-visible-range-needle");
  await expect(resultOutput(page)).toHaveText("1/1");
  await expect(page.getByRole("note")).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const fixture = document.querySelector("#tall-visible-range-fixture");
        const text = fixture?.firstChild;
        if (!(text instanceof Text)) return false;
        const range = document.createRange();
        range.selectNodeContents(text);
        const rect = range.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= window.innerHeight;
      }),
    )
    .toBe(true);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
});

test("isolates search keystrokes from page shortcuts while preserving navigation and page scrolling", async ({
  page,
}) => {
  await page.evaluate(() => {
    const fixture = document.createElement("section");
    fixture.id = "iframe-keyboard-isolation-fixture";
    fixture.style.cssText = "height: 1800px; margin: 0; padding: 0";
    fixture.innerHTML = `
      <p id="iframe-keyboard-first">first rick keyboard isolation match</p>
      <div aria-hidden="true" style="height: 1350px"></div>
      <p id="iframe-keyboard-second">second rick keyboard isolation match</p>
    `;
    document.querySelector("main")?.prepend(fixture);

    const parentKeys: string[] = [];
    const testWindow = window as typeof window & {
      __unclipFindParentKeys?: string[];
    };
    testWindow.__unclipFindParentKeys = parentKeys;

    for (const capture of [true, false]) {
      const phase = capture ? "capture" : "bubble";
      for (const type of ["keydown", "keyup"] as const) {
        document.addEventListener(
          type,
          (event) => parentKeys.push(`${phase}:${type}:${event.key}`),
          capture,
        );
      }
    }
  });

  const input = searchInput(page);
  const output = resultOutput(page);
  await input.pressSequentially("rick", { delay: 20 });

  await expect(input).toHaveValue("rick");
  await expect(output).toHaveText("1/2");
  await input.press("Enter");
  await expect(output).toHaveText("2/2");
  await expect(page.locator("#iframe-keyboard-second")).toBeInViewport();

  const leakedKeys = await page.evaluate(() => {
    const testWindow = window as typeof window & {
      __unclipFindParentKeys?: string[];
    };
    return testWindow.__unclipFindParentKeys ?? [];
  });
  expect(leakedKeys).toEqual([]);

  const scrollBeforeWheel = await page.evaluate(() => window.scrollY);
  expect(scrollBeforeWheel).toBeGreaterThan(300);
  await page.mouse.move(20, 400);
  await page.mouse.wheel(0, -250);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThan(scrollBeforeWheel - 50);
});

test("Ctrl+F and Cmd+F select the current query from the page and the search bar", async ({
  page,
}) => {
  const pageButton = page.locator("#replace-dynamic");
  const input = searchInput(page);
  for (const modifier of ["Control", "Meta"]) {
    for (const target of [pageButton, input]) {
      await input.fill("old query");
      await input.press("End");
      await target.press(modifier + "+f");
      await expect(input).toBeFocused();
      await page.keyboard.insertText("replacement");
      await expect(input).toHaveValue("replacement");
      expect(
        await findKeyPrevented(target, {
          ctrlKey: modifier === "Control",
          metaKey: modifier === "Meta",
        }),
      ).toBe(true);
    }
  }
});

test("leaves other shortcuts alone and releases Find when closed", async ({ page }) => {
  const pageButton = page.locator("#replace-dynamic");
  for (const target of [pageButton, searchInput(page)]) {
    for (const chord of [
      {},
      { ctrlKey: true, metaKey: true },
      { ctrlKey: true, shiftKey: true },
      { metaKey: true, altKey: true },
      { key: "g", ctrlKey: true },
      { ctrlKey: true, isComposing: true },
    ]) {
      expect(await findKeyPrevented(target, chord)).toBe(false);
    }
  }

  await unclipButton(page, "Close UnclipFind (Escape)").click();
  await expect(page.locator("#unclip-find-root")).toHaveCount(0);
  expect(await findKeyPrevented(pageButton, { ctrlKey: true })).toBe(false);
  expect(await findKeyPrevented(pageButton, { metaKey: true })).toBe(false);
});

test("supports keyboard navigation, case sensitivity, cleanup, and repeated sessions", async ({
  page,
}) => {
  const input = searchInput(page);
  await input.fill("PKG-");
  await expect(resultOutput(page)).toHaveText(/1\/\d+/u);
  await input.press("Enter");
  await expect(resultOutput(page)).toHaveText(/2\/\d+/u);
  await input.press("Shift+Enter");
  await expect(resultOutput(page)).toHaveText(/1\/\d+/u);

  await input.fill("diffusion");
  await expect(resultOutput(page)).toHaveText("1/1");

  await unclipButton(page, "Match case").click();
  await expect(resultOutput(page)).toHaveText("0/0");
  await unclipButton(page, "Match case").click();
  await expect(resultOutput(page)).toHaveText("1/1");
  await input.press("Enter");
  await expect(page.getByRole("note")).toBeVisible();

  await input.press("Escape");
  await expect(page.locator("#unclip-find-root")).toHaveCount(0);
  await expect(page.getByRole("note")).toHaveCount(0);

  await page.addScriptTag({ path: contentBundle });
  await expect(page.locator("#unclip-find-root")).toHaveCount(1);
  await page.addScriptTag({ path: contentBundle });
  await expect(page.locator("#unclip-find-root")).toHaveCount(0);

  await page.addScriptTag({ path: contentBundle });
  await expect(page.locator("#unclip-find-root")).toHaveCount(1);
  await expect(searchInput(page)).toBeFocused();
});
