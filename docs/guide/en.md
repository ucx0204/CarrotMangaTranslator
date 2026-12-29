# Feature guide

[Back to the first-page guide](../../README.en.md)

<details>
<summary>Contents</summary>

- [Languages and AI](#setup)
- [Importing and the library](#import)
- [Translate, resume, and retranslate](#translate)
- [Finding your way around](#workspace)
- [Editing dialogue and lettering](#edit)
- [Reusing fonts, styles, and blocks](#styles)
- [Removing text and retouching](#erase)
- [Sound effects: review before processing](#sfx)
- [Redacting images before transmission](#redaction)
- [Consistent names, voices, and story memory](#context)
- [Change text and formatting in bulk](#batch)
- [Reading and reviewing dialogue](#review)
- [Export images and PSD](#export)
- [Automatically saving results](#autosave)
- [Sharing, backup, and privacy](#data)
- [Shortcuts and command search](#shortcuts)
- [When something goes wrong](#troubleshooting)

</details>

<a id="setup"></a>

## Languages and AI

Set the **interface language** in **Settings → General** and the **source/translation languages** separately in **Settings → Translation**.

| Method          | Prepare                                               | Check after selecting                                                                      |
| --------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| **Local Gemma** | Model storage and RAM/VRAM                            | Choose a preset and how to run Gemma on your device. Try a small preset first.             |
| **Codex**       | Sign in with ChatGPT                                  | The app downloads the required CLI on first use. Select a model available to your account. |
| **Claude Code** | Sign in with a Claude subscription or Console account | The app downloads the CLI on first use and reuses it later.                                |
| **API**         | Base URL, model ID, and key if required               | OpenAI compatibility and image input support. Compatible local servers also work.          |

Under **AI models**, choose the translation method, OCR, text removal, lettering and research settings separately.

| AI models        | Controls                                                                                                                                                        |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Translation**  | Languages, Gemma/Codex/Claude Code/API, generation limits                                                                                                       |
| **OCR**          | HayaiOCR/PaddleOCR and supported devices. Compare on the same page if detection or reading is poor.                                                             |
| **Images**       | **Ideogram 4.6 / Qwen Image 2.1 / Flux / LaMa / AOT** text removal options, Codex image model and reasoning effort, Ideogram lettering version, image redaction |
| **Web research** | Accounts/keys, search-result analysis model, usage limits                                                                                                       |
| **Hardware**     | GPU for display, GPU for local AI and recommended settings. Restart the app after changing the display GPU and saving.                                          |

<details>
<summary>Advanced settings</summary>

- **Gemma:** choose a Hugging Face model or local files. The memory values shown for each preset are estimates. Long pages, context size and other apps also affect memory use. Choose how to run Gemma on your device. If memory runs low, try a smaller preset and a shorter context.
- **API:** set Temperature, top_p, top_k, reasoning_effort, extra JSON, and custom headers only if your server supports them. Adjust request intervals, retries, and keys to the service's limits. Do not share screens showing keys.
- **Generation limits:** Maximum output tokens control response length. The work details limit controls how much reference material is included. Larger values do not automatically improve translation.
- **Readiness:** save settings, then run **Check/update → Test text recognition and translation**. Update checking opens the releases page.

</details>

Open **Settings → AI models → Downloaded models** to check each file’s purpose and size. Select files, then choose **Delete selected → Delete permanently**. Shared files and files in use are protected. To remove the current model, switch models and save your settings first. Your library, originals and exports stay intact.

If previews take a long time to load, select **Settings → General → Page selection → Hide thumbnails** and save. Choose pages by number and file name when translating, erasing text or exporting. The editor sidebar still shows previews.

<a id="import"></a>

## Importing and the library

The hierarchy is **Work → Chapter → Page → Block**. A work holds shared terms and characters; chapters hold pages; pages hold originals, translation blocks, and retouched images. A block is a piece of dialogue, narration, or a sound effect.

Use **Add source**, check the preview order and exclusions, then create a work or add a chapter to an existing work. Use **Add multiple chapters** for several episodes at once. You can also drag files or folders into the app.

| Source                             | How to import                                                       |
| ---------------------------------- | ------------------------------------------------------------------- |
| PNG, JPEG, WebP                    | Select images or an image folder                                    |
| ZIP, CBZ, RAR, CBR                 | Select an archive and review its images                             |
| PDF                                | Import pages as images                                              |
| Folder/archive containing chapters | Use multiple-chapter import and check chapter grouping/order        |
| Web page                           | Load its image list, filter by size, and select the images you need |
| `.mgtshare`                        | **Import work** restores an editing project. [Sharing](#data)       |

Search the library for works/chapters and use the page list to check order and processing status. Review any rejected corrupt or unsupported files. If a website's login or access restrictions prevent import, use files you have prepared yourself.

<a id="translate"></a>

## Translate, resume, and retranslate

Open a chapter and choose **Standard translation** or press `T`. Select chapters/pages within the work; **Untranslated only** narrows the selection to remaining work.

In **Workflow view**, the **전체 처리** preset runs detection, OCR, translation, formatting, text removal, layout, and review. For a new translation from corrected source text, choose **번역만**. The options below describe **Classic view**.

| Option                               | What it does                                                                                                             |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| **Quick single pass**                | Translates each page once using brief recent context.                                                                    |
| **Remember earlier pages**           | Use scenes, names, and terms from prior pages. Under **What to remember**, choose Detailed, Balanced or Essentials only. |
| **Auto-create blocks**               | Detects text regions again.                                                                                              |
| **Keep existing blocks**             | Keeps regions and formatting while replacing text. Pages without blocks get new ones.                                    |
| **Natural line breaks**              | Inserts breaks into the translation to suit the block. Check before enabling if you want to keep manual breaks.          |
| **AI font sizing**                   | Estimates the original text size.                                                                                        |
| **Automatic font matching**          | Applies a suitable **Korean font** to each block. This is separate from sizing.                                          |
| **Translate only / Remove original** | Stops after translation or continues with text removal.                                                                  |
| **Fit to balloon**                   | Fits translated text inside balloons after removal.                                                                      |
| **Erase with Codex**                 | Uses Codex image processing where available. Check [Image settings](#setup) too.                                         |

Save a useful combination as the default for future translations. `Shift+T` resumes remaining pages. Check progress and errors in task status, then select unfinished pages instead of unnecessarily repeating completed work.

**Retranslation can replace manual edits and existing results, and is not part of workspace undo history.** Preserve edits with [Export work](#data) first. A page being processed is protected from editing; other unlocked pages remain editable. Commands affecting the entire chapter depend on that chapter's activity state.

<a id="workspace"></a>

## Finding your way around

The left side holds the **library and pages**, the center shows the **manuscript**, and the right side holds **page blocks and the selected block editor**. Collapse panels to make room. Select text on the page or an item in the block list to edit it.

| Action             | How                                                                                |
| ------------------ | ---------------------------------------------------------------------------------- |
| Change page        | Thumbnails, `PageUp` / `PageDown`                                                  |
| Pan                | Drag with the hand tool, `H` or `3`                                                |
| Zoom               | `Ctrl+wheel` or zoom controls; fit page/width/height and actual size are available |
| Compare original   | Toggle with `O`                                                                    |
| Show translation   | `V` toggles blocks; `Shift+B` toggles editing backgrounds/borders                  |
| Add a block        | Draw a region with `W` or `2`                                                      |
| Select/move/resize | Selection tool `S` or `1`; drag the block or handles                               |
| Multiple blocks    | Multi-select or `Ctrl+A` for the current page                                      |
| Reading order      | List up/down buttons, `Ctrl+Alt+↑/↓`, or coordinate sorting                        |

Selection highlights and editing borders are separate from the exported artwork. Check lettering both zoomed in and at full-page scale.

<a id="edit"></a>

## Editing dialogue and lettering

### Text: check OCR before rewriting

Select a block and compare source and translation in the **Text** tab. Correct misread names, numbers, or punctuation before translating the required region again. Role, speaker, review status, and notes also help later batch editing and review.

To translate several regions on one page, drag the first region, choose text output, turn off source erasure and click **Select more regions**. Drag the remaining regions and translate them together. You can undo the added blocks in one step or choose **Retry failed regions** to request only the missing translations.

Select part of a translation to apply bold, italic, font, size, color, opacity, background, outline, or glow to those characters. Without a selection, check whether formatting applies to newly typed text. **Code** view exposes the formatting representation. **Reset all formatting** removes inline formatting from the sentence.

### Layout: fit the balloon

| Adjustment                               | Purpose                                                                                                                       |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Position, size, rotation                 | Move and resize the block. Reset rotation with `Ctrl+Shift+T`.                                                                |
| Horizontal/vertical, alignment, wrapping | Match the page and balloon. Distinguish explicit line breaks from automatic wrapping.                                         |
| Balloon fit                              | Use the balloon's interior. Edit its shape with a polygon or grow/shrink brushes; removing the fit returns to the OCR region. |
| Curve, perspective, warp                 | Fit curved or angled dialogue/SFX using on-page handles and previews.                                                         |

### Format: appearance and spacing

The **Format** tab controls font, size, bold, italic, alignment, color, outlines, glow, line spacing, character spacing, width, and opacity. If a few characters look different, inspect their inline formatting too.

Use **Batch apply** to copy selected formatting groups to a selection, page, or chapter. Check the groups so that copying a color does not also replace sizes.

<a id="styles"></a>

## Reusing fonts, styles, and blocks

| Feature            | Stores                             | Where to use it                                                                                       |
| ------------------ | ---------------------------------- | ----------------------------------------------------------------------------------------------------- |
| **Default format** | Defaults for new blocks            | Settings → Default format. Apply separately to change existing blocks.                                |
| **Style presets**  | Chosen formatting groups           | Create from current style, name it, choose groups, pin to quick styles. Assign `Alt+1`–`Alt+0` slots. |
| **Block library**  | Reusable text and block formatting | Block menu → Save to library. Search names/source/translation and insert into the current page.       |
| **Font manager**   | Registered fonts and display order | Register TTF/OTF, favorite, hide, reorder, and choose a default font.                                 |

For Japanese-to-Korean translation, open **Installed fonts → + Add TTF/OTF font** in the font manager. Go **Back**, check **Auto-match** beside the font and select **Save**. Hidden fonts are excluded. Only fonts you added can be deleted from **Installed fonts**, and deletion takes effect immediately.

Rename/group presets or overwrite them from the current style. Saved library blocks can also be edited. On another computer, register missing fonts or choose replacements. Automatic font matching runs during translation; it does not create reusable style presets.

Save generated sound effects to the **block library**, including their image, mask, and font weight, for reuse on other pages. Copy selected text/image blocks between pages, chapters, and works with `Ctrl+C` / `Ctrl+V`.

<a id="erase"></a>

## Removing text and retouching

Work through **automatic removal → leftover cleanup → original comparison**. Automatic removal uses source-text block regions to reconstruct the background. Mark text you want to keep as **Exclude from automatic erase** in the block menu.

Open **Settings → AI models → Images** to set up text removal and lettering separately.

- Under **Default erasure**, choose **Ideogram 4.6** to select a version for removing text.
- Under **Ideogram lettering**, choose the version for SFX and the editor, then click **Save**. You can also use Qwen for removal and Ideogram for lettering.

Each Ideogram **Version (VRAM)** setting defaults to **Q4(12GB)**. You can choose **Q4(8GB)** or **Q8(16GB)** independently for each task. The VRAM figures are estimates. **Q4(8GB)** is available on supported devices and may use more system memory and run more slowly. Ideogram uses NVIDIA CUDA or Radeon Vulkan on Windows, or Metal on Apple silicon with macOS 26 or later.

| Tool                                  | Action                                                                                  |
| ------------------------------------- | --------------------------------------------------------------------------------------- |
| **Automatic erase**, `I`              | Apply the text removal model to selected pages. You can also fit the balloons afterward |
| **Mask**, `J`                         | Paint a removal region and apply it to reconstruct the background                       |
| **Brush**, `B`                        | Paint the chosen color; useful for small marks on flat backgrounds                      |
| **Rectangle**, `R`; **Ellipse**, `E`  | Cover a dragged shape with the chosen color                                             |
| **Eraser**, `X`; **Rectangle eraser** | Restore **original-image pixels** in the region; these do not erase a removal mask      |
| **Color picker**, `P`                 | Sample a paint color from the page                                                      |

With the brush, rectangle, or ellipse, **`Alt+left-click` samples color**. `Alt+right-drag` adjusts the radius in drawing tools. Hold `Shift` while dragging a brush stroke to constrain it to a straight line. `Space` applies the mask when the active tool state allows it.

Rectangle, ellipse, and rectangle-restore tools use a fixed black/white outlined crosshair visible on light and dark art. Undo a mistaken stroke; use an eraser when you need original pixels back.

<a id="sfx"></a>

## Sound effects: review before processing

You can generate sound effects as images while keeping dialogue editable as text.

Open **SFX → Run SFX translation** at the bottom left of the page to review HayaiOCR candidates. If a page is missing, turn on **Show all pages**. Drag on an empty area to add a missing sound effect or cover title. Click a box to select it. Click it again to switch between **Included** and **Excluded**. Use **Zoom to selected region** and the arrow keys to move the box or a handle one pixel at a time on the original page.

1. Check the source text, region and inclusion status on each selected page.
2. Choose **Text** for editable blocks. For images, choose **SFX image**, then **Codex** or **Ideogram 4.6**. Ideogram uses the lettering version saved in settings.
3. Turn on **Erase original** if needed and start translation. For image output, review the wording and regions on every page in **Review sound effect translations**, then click **Confirm all and generate**.
4. With **Erase original** on, Ideogram lettering starts after the removal model has processed all selected pages. Leave it off to keep the background intact.
5. Compare the result with the original and adjust the position and size of the lettering.

**Translate this region** keeps the original. In **Text** mode, turn on **Erase original** and select **Default** to use your chosen removal model for a batch. **Erase original** and **Automatic font matching** are off by default. **Save as defaults for next translation** remembers both choices. **Reset** brings back deleted or excluded candidates and keeps edits and translations.

To correct a misreading, select one box and click **Enter text**. Fill in **Source text** and **Translation**, then click **Save text**. This keeps the background intact. Close the review, select the block and open **Formatting**. Click **Erase source text** beside **Source text** to erase just that region.

If Ideogram cannot generate lettering for a region, the translation stays editable in a regular font. Choose **SFX → Resume images** to retry unfinished work using the saved translations and regions. To adjust an individual block, open **Ideogram lettering** in the editor.

If a sound effect overlaps a redaction, the app saves the translation and pauses image processing for that page. Other pages continue. Adjust the [redaction](#redaction), then choose **Resume images**.

### Korean lettering for dialogue, sound effects and covers

1. Select one or more blocks with a Korean translation on the same page. Open **Ideogram lettering** in the editor. It uses the translation you entered and leaves the background and erasure settings unchanged.
2. The editor starts with your saved lettering version. Choose a different **Version (VRAM)** for this session if needed. Click **Generate lettering** to preview the generated image and a guide based on the original colors and strokes. For just the guide, select **Generation method → Guide only**, then click **Create guides**.
3. Use **Zoom to block** to check syllables, punctuation and any remaining source text. Check placement in **Full page**. Switching **Preview image** leaves your choices unchanged. If strokes look hollow or a result is missing, inspect the guide or use **Retry with a new seed**.
4. Under **Lettering for this block**, choose **Guide**, **Generated** or **Keep current** for each block. If you chose one replacement, click **Apply 1 selected**. Use **Stop** during generation or **Cancel** to discard a preview.

**Font size** uses pixels on the original page. Apply style presets before generating. Preview zoom only changes the view. Both results fit the block's display area. Resize the block and regenerate to change the fit. Under **Guide typeface**, choose **Current style** or **Nanum Myeongjo Bold**. Both preserve the block's formatting.

Applied lettering is saved to the block as a transparent image and exported as an image layer in PSD. Editing the source or translation brings back editable text. If the page changes during review, close the window and reselect the blocks.

<a id="redaction"></a>

## Redacting images before transmission

Enable it in **Settings → Image → Outgoing image redaction**. In supported AI image workflows, it masks the **copy being sent**, rather than painting the original file.

Use page/chapter/work **Prepare redaction** commands to inspect and adjust regions. Review automatic detections yourself. Do not cover text you need translated or generated; adjust overlaps first. Redaction and source-text removal serve different purposes.

Enabling image redaction does not automatically remove OCR text or work context from translation requests. Check the selected engine and [privacy policy](../privacy-policy.md) to understand what is sent.

<a id="context"></a>

## Consistent names, voices, and story memory

Open **Terms/Memory** from the right-side tools to maintain shared information across a work's chapters.

| Tab                   | What to record                                                 | Example manuscript                                   |
| --------------------- | -------------------------------------------------------------- | ---------------------------------------------------- |
| **Glossary**          | Source/target spelling, aliases, category, note, enabled state | `侍従長 → 시종장` (head attendant)                   |
| **Characters**        | Names, aliases, speaking style, character notes                | Seraphina gives cruel orders in calm, polite speech  |
| **Translation rules** | Honorifics, SFX handling, default tone                         | Preserve honorifics; translate SFX                   |
| **Story memory**      | Page summaries and visual context                              | Her execution orders over cold tea silence the court |

Enter information manually or review an **AI Terms/Memory** analysis. You can also refine information accumulated during translation. Consolidate duplicate names/aliases and save.

<details>
<summary>Web research, proposal review, and context budget</summary>

**Web research** supplements context after you confirm the work title, engine, and scope. The research title is separate from the library title. Codex research and Tavily search followed by LLM analysis have different account/key requirements and limits; check **Settings → Web research** first.

Compare proposed terms, characters, and rules with sources and existing entries, then apply only what you need. Search results may be wrong or refer to another work. For an original demo story without external references, enter the context yourself.

Watch the context budget as the guide grows and prioritize useful information. If saving reports a conflict, inspect the other changes and reopen the latest version before applying yours. **Reset all terms/memory** deletes the work's glossary, characters, and story memory for every chapter; it is not a routine cleanup tool.

</details>

<a id="batch"></a>

## Change text and formatting in bulk

Open **Batch text editing** with `Ctrl+H`: **scope → conditions → actions → before/after preview → apply**. Test on the current page before expanding to the chapter.

Filter by source/translation, role, speaker, review status, and other fields. Distinguish **all conditions** from **any condition**. **All balloons** targets every block in the selected scope. Arrange replacements, formatting/field changes, and inline emphasis in execution order.

### Example: change only Seraphina's register

1. Match **speaker = Seraphina** and translation containing `처형했습니다`, requiring both.
2. Replace `처형했습니다` with the more formal `처형하였습니다`.
3. Bold only the newly inserted `처형하였습니다`.
4. Confirm that the attendant's dialogue stays unchanged, then apply.

Speaker conditions require correctly assigned speakers. IDs differ between works; do not copy the demo ID blindly.

<details>
<summary>Other uses and saved rules</summary>

- **Ellipses/spaces:** use the starter rule to replace `...` with `…` and collapse repeated spaces.
- **SFX styling:** target the sound-effect role to change weight, size, or outlines.
- **Review flags:** find empty translations or specific wording and update review status/notes.
- **Regular expressions:** use when literal matching is insufficient; check case sensitivity and replace-all settings.
- **Exclude results:** remove exceptions even when they match. Inspect on-page before/after previews and the included count.
- **Reuse:** save named rules as YAML. Sequences run multiple rules in order; each step's output feeds the next.
- **Conflicts:** blocks changed since preview are skipped instead of overwritten. Rebuild the preview from current data. The latest batch edit can be undone.

</details>

<a id="review"></a>

## Reading and reviewing dialogue

Press `G` for **Gather text**. Choose **Translation + source**, **Translation only** or **Source only**. Search the chapter and click a page heading to return to the manuscript. Select blocks to apply only the formatting fields you change.

| Exchange format        | Matching method                               | Keep in mind                                                                       |
| ---------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------- |
| Copy / TXT export      | Currently displayed text                      | Choose whether to include page headings                                            |
| TXT import             | Line order from a **translation-only** export | Reordering can break correspondence; check warnings and counts                     |
| CSV / TSV review sheet | `block_id`                                    | Updates translation, review status, and notes; leaves OCR unchanged. Preserve IDs. |

For spreadsheet review, review sheets preserve correspondence more reliably. Keep the original export and inspect unknown-ID, duplicate, or missing-entry warnings before importing changes.

<a id="export"></a>

## Export images and PSD

Choose chapters/pages in **Export results** or `Ctrl+E`. If preflight lists untranslated, failed, or incomplete postprocessing pages, return to them before exporting.

| Output                                | Options and purpose                                                                                                                                                                                |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Source format / PNG / JPEG / WebP** | Renders finished images. Choose JPEG/WebP quality and whether to preserve source filenames/subfolders.                                                                                             |
| **Without text**                      | Saves the cleaned background without translated lettering; requires a removal result.                                                                                                              |
| **Layered PSD**                       | Separates original, cleaned background, and block lettering. Supported text stays editable; complex vertical, curved, perspective, or inline-styled text may be rasterized to preserve appearance. |

Under **Save location**, choose **New folder named with the date and time** or **Save directly to selected folder**. For name collisions, check **replace / skip / cancel**. Image export differs from

<a id="autosave"></a>

## Automatically saving results

Manage work/chapter connections and output formats in **Settings → Automatic result saving**. Use it to keep an external results folder updated as you edit. Check the linked destination and status; retry failed or pending items through the status controls.

In the result folder, `result` holds finished images, `originals` recoverable sources, `inpainted` cleaned images, and `mask` removed regions. This is separate from saving the app's editing data. Check destinations before disabling or changing connections, and do not treat these folders as disposable caches.

<a id="data"></a>

## Sharing, backup, and privacy

Use **Export work** to save selected works/chapters as `.mgtshare`. On another computer, **Import work** can create a work or add/replace chapters in an existing one. Check the final chapter list and order before applying.

| Included in work files                                                                        | Prepare separately                                                                                                    |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Manuscript images, blocks, reading order, formatting, inpainting results, and other work data | App settings, ChatGPT login/API keys, AI/OCR models and runtimes, logs. Also check required fonts on the destination. |

To preserve the whole environment, close the app and **back up the data folder**. `library` contains originals and editing data, not disposable cache. Distinguish it from settings, fonts, logs, and model caches; retain sources and outputs. The macOS default is `~/Library/Application Support/manga-gemma-translator`.

Remote engines may receive required images, text, and context. Logs may contain paths or manuscript excerpts; review them before sharing. Error reports are not uploaded automatically. [Privacy policy](../privacy-policy.md) · [Security policy](../../SECURITY.md)

<a id="shortcuts"></a>

## Shortcuts and command search

Use **`Ctrl+K` to search commands** and **`?` for shortcut help**. Customize bindings, inspect conflicts, or restore defaults in **Settings → Shortcuts**. On macOS, `Cmd` also works for the `Ctrl` combinations below. Some tool shortcuts are suppressed while typing.

| Action                                        | Default keys                                                |
| --------------------------------------------- | ----------------------------------------------------------- |
| Settings / command palette / help             | `Ctrl+,` / `Ctrl+K` / `?`                                   |
| Standard translation / resume remaining       | `T` / `Shift+T`                                             |
| Text view / batch edit / export               | `G` / `Ctrl+H` / `Ctrl+E`                                   |
| Previous/next page                            | `PageUp` / `PageDown` (`A` / `D` and arrows also available) |
| Select / add block / pan                      | `S` or `1` / `W` or `2` / `H` or `3`                        |
| Original / translation / editing borders      | `O` / `V` / `Shift+B`                                       |
| Automatic removal / mask / brush              | `I` / `J` / `B`                                             |
| Rectangle / ellipse / restore eraser / picker | `R` / `E` / `X` / `P`                                       |
| Zoom / reset zoom                             | `Ctrl+wheel` / `Ctrl+0`                                     |
| Undo / redo                                   | `Ctrl+Z` / `Ctrl+Shift+Z`                                   |
| Select all blocks / duplicate / delete        | `Ctrl+A` / `Ctrl+D` / `Delete`                              |
| Previous/next block                           | `Ctrl+Shift+Tab` / `Ctrl+Tab`                               |
| Move reading order / coordinate sort          | `Ctrl+Alt+↑/↓` / `Ctrl+Shift+R`                             |
| Style slots 1–10                              | `Alt+1`–`Alt+0`                                             |

<a id="troubleshooting"></a>

## When something goes wrong

| Symptom                       | First checks                                                                                             |
| ----------------------------- | -------------------------------------------------------------------------------------------------------- |
| Translation will not start    | Pages → Languages and translation method → Sign-in, key or model → Test text recognition and translation |
| First run is slow             | Download/verification progress; compare one representative page after preparation                        |
| OOM or GPU errors             | Try a smaller Gemma preset, recommended device settings, CPU OCR, and a lighter removal model separately |
| OCR merges/splits incorrectly | Source language; compare HayaiOCR/PaddleOCR. Keep existing blocks when retranslating corrected regions.  |
| Inconsistent names/voices     | Check the glossary, characters and **Remember earlier pages**. Batch edit existing lines by speaker.     |
| Text overflows or is tiny     | Region, direction, wrapping, size, width; also check inline formatting and balloon fit                   |
| Removal damages artwork       | Undo/restore originals, exclude blocks or reduce masks, compare another model                            |
| SFX image work is held        | Fix redaction overlap and resume image work                                                              |
| Save or batch conflicts       | Reopen current data, compare changes, and reapply without overwriting other edits                        |
| Codex connection fails        | In-app login/model list; bundled-server errors in logs                                                   |
| API 401/403/404               | Key, URL, model, image support; remove unsupported advanced parameters                                   |
| Export font differs           | Missing/registered fonts and PSD rasterization cases                                                     |

If reproducible, review **Settings → Error report**, then [file an issue](https://github.com/ucx0204/CarrotMangaTranslator/issues) with app version, OS, engine, steps, and expected/actual results. Check keys, private paths, and manuscript content before sharing.

---

[CONTRIBUTING](../../CONTRIBUTING.md) · [Architecture](../architecture.md) · [UI](../ui-design-rules.md) · [Security](../../SECURITY.md)

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/). [Code signing policy](../../CODE_SIGNING_POLICY.md)
