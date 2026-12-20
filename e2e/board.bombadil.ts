import { always, eventually, next, now } from "@antithesishq/bombadil";
import { CharSet } from "@antithesishq/bombadil/actions";
import { actions, extract, registerCustomAction, weighted } from "@antithesishq/bombadil/browser";
import { clicks } from "@antithesishq/bombadil/browser/defaults/actions";
export {
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "@antithesishq/bombadil/browser/defaults";

// Keep the generator on the paths a collector uses. Let the browser resolve
// actual hit targets, including the native popovers and the modal editor.
const controls = clicks.filter((action) => {
  if (typeof action === "string" || !("Click" in action)) return false;
  const { tag, accessibleName, textContent, inputType } = action.Click.fingerprint;
  if (tag === "input") return inputType === "checkbox" || inputType === "search";
  if (tag !== "button") return false;
  return /^(Continue with Pocket ID|Board|List|Filters|Themes|New memory|Cancel|Clear all|Clear filters|Show all memories|Show \d+ memor(?:y|ies))$/.test(
    accessibleName ?? textContent ?? "",
  );
});

const requestedCapture = extract(
  ({ lastAction }) =>
    !!lastAction &&
    typeof lastAction !== "string" &&
    "Click" in lastAction &&
    lastAction.Click.fingerprint.accessibleName === "New memory",
);
const editing = extract(
  ({ document }) =>
    document.activeElement?.matches("textarea:enabled, input[type=search]") ?? false,
);
const workspace = extract(({ document, window }) => {
  const dock = document.querySelector('[aria-label="Browse and capture"]');
  if (!dock) return null;
  const pressed = dock.querySelectorAll("button[aria-pressed=true]");
  const list = document.querySelector('section[aria-label="Memory list"]');
  const filter = document.querySelector('[aria-label="Filter memories"]');
  const themes = document.querySelector('[aria-label="Filter by theme"]');
  const titles = (selector: string) =>
    Array.from(themes?.querySelectorAll(selector) ?? [], (el) => el.textContent.trim()).sort();
  const selected = titles("label:has(:checked) span:first-of-type");
  const query = document.querySelector<HTMLInputElement>("input[type=search]")?.value.trim();
  // The Filters menu also lists every selected theme. Extra checks mean
  // there is a card type, tag or topic narrowing the union.
  const onlyThemes =
    !query &&
    selected.length > 0 &&
    filter?.querySelectorAll(":checked").length === selected.length;
  const draft = document.querySelector<HTMLTextAreaElement>("dialog[open] textarea");
  const save = document.querySelector<HTMLButtonElement>("dialog[open] button[type=submit]");
  const status = document.querySelector("main h1 + [role=status]")?.textContent?.trim() ?? "";
  const count = Number.parseInt(status, 10);
  const total = Number.parseInt(status.split(" of ").at(-1)!, 10);
  const buttons = Array.from(dock.querySelectorAll("button")).filter(
    (b) => !b.closest("[popover]"),
  );
  const fits =
    buttons.length === 5 &&
    buttons.every((button) => {
      const r = button.getBoundingClientRect();
      return (
        r.left >= 0 &&
        r.right <= window.innerWidth &&
        r.top >= 0 &&
        r.bottom <= window.innerHeight &&
        r.width >= 44 &&
        r.height >= 44
      );
    });
  return {
    view: list ? "List" : "Board",
    pressed: Array.from(pressed, (b) => b.textContent.trim()).join(),
    fits,
    count,
    total,
    rows: list?.querySelectorAll("ol > li").length ?? null,
    filters: !!filter?.matches(":popover-open"),
    themes: !!themes?.matches(":popover-open"),
    searching: !!query,
    choices: titles("label span:first-of-type"),
    selected,
    themedRows:
      onlyThemes && list
        ? Array.from(list.querySelectorAll("summary strong"), (el) => el.textContent.trim()).sort()
        : null,
    // Theme choices and the first card snapshot arrive independently.
    onlyThemes: total >= 4 && onlyThemes,
    capture: !!draft,
    blank: !draft?.value.trim(),
    canSave: !!save && !save.disabled,
    busy: !!draft?.disabled,
    saveError: !!draft?.closest("dialog")?.querySelector("[role=alert]"),
  };
});

const typing = (...samples: string[]) => ({
  TypeText: { text: { CharSet: CharSet.fromLiterals(...samples) } },
});

// Keep the acknowledgement and history traversal in one browser action.
// Bombadil can otherwise pause between Back and the browser's popstate event.
const saveDraft = registerCustomAction("saveDraft", async (document, window) => {
  const editor = document.querySelector<HTMLDialogElement>("dialog[open]");
  const save = editor?.querySelector<HTMLButtonElement>("button[type=submit]:enabled");
  if (!editor || !save) throw new Error("Save is unavailable");
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error("Save did not close the editor")), 5000);
    editor.addEventListener(
      "close",
      () => {
        window.clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    save.click();
  });
});

export const explore = weighted([
  [12, controls],
  [12, actions(() => [saveDraft()]).when(() => !!workspace.current?.canSave)],
  [
    12,
    actions(() => [typing("Evening tide", "A ferry ride 🌊")]).when(
      () => editing.current && !!workspace.current?.capture && workspace.current.blank,
    ),
  ],
  [8, actions(() => [typing("ferry", " ", "海🌊"), { PressKey: { code: 8 } }]).when(editing)],
  // The disabled editor is waiting for a receipt or a history traversal.
  // Exercise Escape during a pending save in the scripted browser test.
  [
    2,
    actions(() => [{ PressKey: { code: 27 } }]).when(
      () => !!workspace.current && !workspace.current.busy,
    ),
  ],
  [
    1,
    actions(() => [
      { SetViewport: { width: 320, height: 568 } },
      { SetViewport: { width: 390, height: 844 } },
      { SetViewport: { width: 1280, height: 800 } },
    ]).when(() => !!workspace.current),
  ],
  [1, "Wait"],
]);

export const boardLoads = eventually(() => {
  const board = workspace.current;
  return !!board && board.choices.length === 2 && board.total >= 4;
}).within(15, "seconds");
export const selectedView = always(
  () => !workspace.current || workspace.current.pressed === workspace.current.view,
);
export const dockFits = always(() => workspace.current?.fits !== false);
export const listCount = always(() => {
  const board = workspace.current;
  return !board || board.rows === null || board.rows === board.count;
});
export const captureOpens = always(
  now(() => requestedCapture.current).implies(
    eventually(() => !!workspace.current?.capture).within(2, "seconds"),
  ),
);
export const noEmptySave = always(() => !workspace.current?.blank || !workspace.current.canSave);
export const noSaveError = always(() => !workspace.current?.saveError);
export const editorCloses = always(
  now(() => !!workspace.current?.busy).implies(
    eventually(() => !workspace.current?.capture).within(5, "seconds"),
  ),
);
// The generator can add memories but never archives or deletes them.
export const publishedMemoriesStay = always(() => {
  const total = workspace.current?.total ?? 0;
  return next(() => (workspace.current?.total ?? 0) >= total);
});
export const activeThemesOnly = always(() => {
  const board = workspace.current;
  return !board?.choices.length || board.choices.join() === "After dark,On the water";
});
export const themeUnion = always(() => {
  const board = workspace.current;
  if (!board?.onlyThemes) return true;
  // The ferry belongs to both themes and must appear exactly once.
  const expected = ["Lantern ferry"];
  if (board.selected.includes("After dark")) expected.push("Night market");
  if (board.selected.includes("On the water")) expected.push("Pocket tide map");
  return (
    board.count === expected.length &&
    (board.themedRows === null || board.themedRows.join() === expected.join())
  );
});
