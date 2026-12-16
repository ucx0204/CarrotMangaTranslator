import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");

describe("workspace chrome CSS", () => {
  const shellCss = fs.readFileSync(
    path.join(ROOT, "src/renderer/src/styles/shell-workspace.css"),
    "utf8",
  );
  const stageCss = fs.readFileSync(
    path.join(ROOT, "src/renderer/src/styles/stage-overlay.css"),
    "utf8",
  );
  const foundationsCss =
    fs.readFileSync(
      path.join(ROOT, "src/renderer/src/styles/palette.css"),
      "utf8",
    ) +
    fs.readFileSync(
      path.join(ROOT, "src/renderer/src/styles/foundations.css"),
      "utf8",
    );
  const panelsCss = fs.readFileSync(
    path.join(ROOT, "src/renderer/src/styles/panels.css"),
    "utf8",
  );

  it("lets visible editor tabs fill the row and keeps long page actions intact", () => {
    const tabs = rule(panelsCss, ".editor-panel-tabs {");
    expect(tabs).toContain("grid-auto-flow: column");
    expect(tabs).toContain("grid-auto-columns: minmax(0, 1fr)");
    expect(tabs).not.toContain("grid-template-columns");
    expect(
      rule(panelsCss, ".current-page-actions button > span:last-child"),
    ).toContain("white-space: normal");
  });

  it("fits all eight tools above the SFX launcher at 200% zoom", () => {
    const compact = foundationsCss.slice(
      foundationsCss.indexOf("@media (max-height: 520px)"),
    );
    expect(rule(compact, ".stage-toolbar:not(.collapsed) {")).toContain(
      "--stage-tool-height: clamp(24px, calc((100vh - 148px) / 8), 34px)",
    );
    expect(
      rule(compact, ".stage-toolbar:not(.collapsed) .stage-toolbar-control,"),
    ).toContain("height: var(--stage-tool-height)");
    expect(rule(compact, ".stage-toolbar-flyout {")).toContain("bottom: 0");
  });

  it("locks fitted pages instead of creating an invisible scroll area", () => {
    expect(rule(shellCss, ".workspace.is-fit-scroll-locked")).toContain(
      "overflow: hidden",
    );
    expect(rule(stageCss, ".workspace-canvas-viewport")).not.toContain(
      "padding-right",
    );
    expect(stageCss).not.toContain("192px");
  });

  it("keeps the fit-mode icon visible through hover and focus states", () => {
    const interactiveRule = rule(
      shellCss,
      ".workspace-fit-select [data-ui-select-trigger]:hover,",
    );
    expect(interactiveRule).toContain("background: transparent");
    expect(interactiveRule).toContain("box-shadow: none");
    const fitTooltip = rule(
      shellCss,
      ".workspace-fit-picker.control-tooltip-bottom .control-tooltip-bubble",
    );
    expect(fitTooltip).toContain("right: 0");
    expect(fitTooltip).toContain("left: auto");
  });

  it("opens zoom controls as a horizontal flyout on the left", () => {
    const controls = rule(shellCss, ".workspace-view-controls");
    expect(controls).toContain("right: calc(100% + 8px)");
    expect(controls).toContain("flex-direction: row");
    expect(controls).toContain("width: max-content");
    expect(
      rule(
        shellCss,
        ".workspace-view-dock.open .workspace-view-reveal > .control-tooltip-bubble",
      ),
    ).toContain("display: none");
  });

  it("collapses sidebar contents while retaining both panel headers", () => {
    const collapsedPanels = rule(shellCss, ".library-panel.collapsed,");
    expect(collapsedPanels).toContain("flex: 0 0 auto");
    expect(collapsedPanels).not.toContain("display: none");
    expect(rule(shellCss, ".library-panel-content[hidden],")).toContain(
      "display: none",
    );
  });

  it("uses framed quick rails with subtle semantic group separators", () => {
    const frame = rule(shellCss, ".right-quick-controls-frame");
    expect(frame).toContain("border: 1px solid var(--border-soft)");
    expect(frame).toContain("border-radius: var(--r-md)");
    expect(
      rule(
        shellCss,
        ".right-quick-controls-frame:not(.collapsed) > .right-quick-rail-toggle::before",
      ),
    ).toContain("background: var(--canvas-rail-divider)");
    expect(foundationsCss).toContain(
      "--canvas-rail-divider: rgb(from var(--palette-neutral-400) r g b / 64%)",
    );
    expect(
      rule(
        foundationsCss,
        ".stage-toolbar-section + .stage-toolbar-section::before",
      ),
    ).toContain("background: var(--canvas-rail-divider)");
  });

  it("keeps the canvas in the first viewport with contextual rail tracks", () => {
    const shell = rule(shellCss, ".app-shell");
    expect(shell).toMatch(
      /grid-template-columns:\s*var\(--app-sidebar-track\)\s+minmax\(0, 1fr\)\s+var\(\s*--app-right-rail-track\s*\)/u,
    );
    expect(shell).toContain("transition: grid-template-columns 240ms");
    expect(rule(shellCss, ".app-shell:has(> .right-rail.is-hidden)")).toContain(
      "--app-right-rail-track: 0px",
    );
    expect(shellCss).toContain("width: var(--app-right-rail-width)");
    expect(shellCss).toContain("transform: translateX(0)");
    expect(rule(shellCss, ".right-rail.is-hidden {")).toContain(
      "transform: translateX(28px)",
    );
    expect(shellCss).toContain("--app-sidebar-track: 52px");
    expect(shellCss).toContain("--app-right-rail-track: 52px");
    expect(shellCss).toContain("@media (max-width: 1119px)");
    expect(shellCss).toContain("justify-self: end");
    expect(shellCss).not.toContain("min-height: 640px");
    expect(shellCss).not.toContain("height: auto");
    const rightToolbar = rule(shellCss, ".right-quick-rail");
    expect(shellCss).toContain("--quick-rail-inset: 10px");
    expect(shellCss).toContain("--quick-rail-width: 42px");
    expect(rightToolbar).toContain("inset: 0 var(--quick-rail-inset) 0 auto");
    expect(rightToolbar).toContain("width: var(--quick-rail-width)");
    expect(rightToolbar).toContain("position: absolute");
  });

  it("keeps docked rail groups flat on their owning rail surface", () => {
    const dockedGroups = rule(shellCss, ".sidebar > .library-panel,");
    expect(dockedGroups).toContain("border: 0");
    expect(dockedGroups).toContain("background: transparent");
    expect(dockedGroups).toContain("box-shadow: none");

    const dividedGroups = rule(
      shellCss,
      ':is(.right-rail, .right-rail > [role="tabpanel"]) > .page-block-list-panel,',
    );
    expect(dividedGroups).toContain(
      "border-top: 1px solid var(--surface-border)",
    );
    expect(shellCss).not.toContain("background: #0c0d10");
    expect(rule(shellCss, ".app-shell")).toContain(
      "background: var(--surface-app-shell)",
    );
    expect(rule(shellCss, ".workspace {")).toContain(
      "background: var(--surface-workspace)",
    );
  });

  it("gives detached editor windows one internal scroll owner", () => {
    const panelWindow = rule(panelsCss, ".panel-window {");
    expect(panelWindow).toContain("grid-template-rows: minmax(0, 1fr)");
    expect(panelWindow).toContain("overflow: hidden");
    expect(rule(panelsCss, ".panel-window > .editor-panel")).toContain(
      "height: 100%",
    );
    expect(shellCss).toContain("body:has(.app-shell)");
    expect(shellCss).not.toMatch(
      /@media \(max-width: 1180px\)\s*\{\s*body\s*\{/u,
    );
  });

  it("keeps the docked editor body as the only right-rail scroll owner", () => {
    const dockedRail = rule(shellCss, ".right-rail {\n  box-sizing");
    expect(dockedRail).toContain("overflow: hidden");
    expect(dockedRail).not.toContain("overflow-y: auto");

    const dockedEditor = rule(
      shellCss,
      ':is(.right-rail, .right-rail > [role="tabpanel"]) > .editor-panel,\n:is(.right-rail, .right-rail > [role="tabpanel"]) > .page-block-list-panel {',
    );
    expect(dockedEditor).toContain("flex: 1 1 0");
    expect(dockedEditor).toContain("min-height: 0");
    expect(dockedEditor).toContain("max-height: none");

    const editorBody = rule(panelsCss, ".editor-panel-body");
    expect(editorBody).toContain("overflow-x: hidden");
    expect(editorBody).toContain("overflow-y: auto");
  });
});

function rule(css: string, selector: string): string {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`Missing CSS selector: ${selector}`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  if (open < 0 || close < 0) {
    throw new Error(`Invalid CSS declaration block: ${selector}`);
  }
  return css.slice(open + 1, close);
}
