# Usage guide

## Pages and blocks

Create a page from the sidebar or **New page**. Edit its title and add text, headings, lists, tasks, images, files, and other blocks. Type `/` to insert or transform a block.

New pages start at full width. Use **Full width** in the page menu to change it for that page. The trail at the top follows the actual parent pages. Select an ancestor to open it, or use **…** to reach intermediate pages when space is limited.

Hover over a block and click its handle, or right-click the block, to open its actions. Drag the handle to reorder a block. To nest a block, drag it toward the indented area of a list item or into the body of an open toggle. Dropping it toward the indented area of a closed toggle opens the toggle. The move actions in the menu also let you reorder blocks, nest them under the previous item, or move them out of a parent.

Press Enter in a bulleted, numbered, task, or toggle item to continue the list. Enter on an empty item with no children leaves the list, and Shift+Enter adds a line break.

Use **Copy block** in the block menu to copy a block and its children. Paste into WayNoted to retain supported block structure and formatting. Other apps can paste HTML or plain text. **Copy image** puts the image itself on the clipboard for apps that accept images. A simple table also provides tab-separated values for spreadsheets. Blocks that cannot be copied faithfully, such as live views and local attachment records, are represented as readable text and trigger a notice.

In a simple table, select a range by dragging across cells or by holding Shift and clicking the last cell. Open a row or column handle inside the selection to delete the selected rows or columns. Use a column handle to sort whole rows **A–Z** or **Z–A** by that column. The header row stays at the top. Toggle a header from the first row or column handle. To combine a range of cells, select it and choose **Merge cells** in the formatting toolbar.

Pages can contain subpages, columns, and toggle lists. Internal links use `workspace://`. Open global search with **⌘K**; see [Keyboard shortcuts](KEYBOARD-SHORTCUTS.md) for other commands.

When pasting a URL, the menu offers the representations available for that link: mention, URL, bookmark, or embed. Previews and embedded content depend on the website and remote-content permissions.

Drag a tab by its title to the left or right side of another tab to reorder it. Pinned tabs keep their pinned status. Tabs in a group can move within that group, and dragging one outside it moves the entire group.

## Trash

Open **Trash** from the workspace menu or run **Open trash** in global search. Select a deleted item to open its preview. Use the search field to filter by title or location. Select and copy a passage, or use **Copy content** to copy the preview as plain text. Choose **Restore** to return the item to your workspace.

## Library

Open **Library** from the sidebar and search by title or content. Use the **Type** filter to narrow the results. A page with multiple types appears once in the library and can appear under each of its types. Open **Untyped** for regular pages and database rows that have no type. The library opens the original item in its existing location.

The sidebar lists your five most recent pages. Select **View all** to open the full recent history. When you create a page through **New page**, choose its type in the dialog or leave it **Untyped**. The **Type** menus in page creation, Library, and Quick Capture follow your theme. Open the menu with **Enter**, move with the arrow keys, and press **Enter** to choose or **Esc** to close it.

The sidebar’s **Workspace** contains **Types**, **Untyped**, and **Pages**. Use its **+** to create a page, a database, or a type. The collapsible **Pages** list shows where pages are stored. Use **+** beside a page or **Move page to** to put a page inside it. Type collections list matching pages across the workspace.

Below a page title, use **Link tag** to pick or create a tag page. Clicking a linked tag opens it and lists the pages that use it. Existing table tag columns still work as before.

## Databases and object types

A database organizes pages as rows with properties. Use column headers and view settings to configure properties, filters, sorting, grouping, text wrapping, and frozen columns. Formulas and rollups are calculated; relations connect database records.

In a database table, right-click a cell to copy it or select it for paste. Press **⌘V** or **Ctrl+V** to paste a spreadsheet range starting at that cell. Values go into the visible columns, and rows that go beyond the bottom create new records. To add records without changing any existing row, open **Paste as new rows** beside **New page** and paste into the field that opens. Spreadsheet data starts at the first visible column.

Use the column header menu to copy the values in the visible rows or select a destination column. A column copied from WayNoted and pasted into a selected column needs the same row count (up to 2,000). Matching rows keep their values paired even when sorted differently. Disjoint row sets use the displayed order. A paste can overwrite values, including with blank cells, and can be undone in one step.

WayNoted preserves compatible values within the same open window. Relations must point to the same source, and select options must exist at the destination. Locked or incompatible destinations reject a typed paste or an entire column. The clipboard also contains readable text for other apps, such as relation names rather than links. Copy again if the window has been reloaded.

Linked views display the same source with a different presentation. Editing their data changes the shared source. Open a row to edit its page in a resizable preview or as a full page.

Object types add fields and templates to pages without moving them into a database. A type collection gathers pages assigned to that type.

In **Edit type → Fields → Add field**, choose **Relation to type** and select the target type. For example, a Resource can have separate fields for People, Tags, and Projects. Each field can link multiple existing pages. Enter a new name in the picker to create a page with the target type and link it immediately. Database relations remain available as a separate field choice.

A **Query** block gathers pages and tasks by criteria. See [Live queries](QUERIES.md) for syntax and limitations.

## Daily workflow

A daily note holds content for a date. **Tasks** collects checklist items and dated records; **Productivity** includes activity and spaced review. The sidebar calendar helps navigate dates. Quick capture, macOS Calendar, and Reminders integrations are configurable and require system permissions.

In Quick Capture, use **Type** to classify the new note, or leave it as **No type**. The note is saved to the chosen destination in either case.

## Canvas and files

The canvas arranges notes, shapes, connectors, images, and page or database cards on a freeform surface. Page cards remain linked to their original content. Export a canvas as PNG, SVG, or PDF.

- **Format text.** Select a text box, note, or shape to change its font, size, alignment, emphasis, and text color in the inspector. Text boxes can also have a background color. Use the opacity slider to fade the whole object.
- **Organize with sections.** Draw a section around your content or use **Create section** in the inspector to frame a selection. Double-click the section header to rename it. Drag the header or border to move the section together with its unlocked contents.
- **Build a mind map.** Choose **Mind map** or press **M**, then click the canvas and name the central topic. Select any topic and use a **+** handle to add a connected branch in that direction. To add a branch to the right, press **Alt/Option+Enter**. You can also start with the expandable mind map template.

PDFs support highlights, notes, and drawing. OCR and dictation use local OS capabilities when available. Windows requires installed OCR/speech language support; see [Distribution](DISTRIBUTION.md#windows-native-features).

## Templates

Page, database-row, object-type, and daily-note templates support variables:

| Variable | Purpose |
|---|---|
| `{{date}}`, `{{time}}` | Local date and time |
| `{{date:YYYY-MM-DD}}` | Date in a chosen format |
| `{{date+7d}}`, `{{date-1m}}` | Relative date: days, weeks, months, or years |
| `{{title}}`, `{{user}}` | Page title and configured user name |
| `{{weekday}}`, `{{week}}`, `{{month}}`, `{{year}}` | Date components |
| `{{yesterday}}`, `{{tomorrow}}` | Adjacent dates; links to daily notes in daily-note templates |
| `{{cursor}}` | Initial cursor position |
| `{{ask:Text\|default}}` | Prompt for a value when applying the template |
| `{{prop:Name}}` | Row property, when available in the current context |
| `{{agenda}}`, `{{tasks}}`, `{{query:name}}` | Contextual blocks when used alone in a paragraph |

Portuguese aliases are also supported. Unknown variables remain as text. Automatic creation uses prompt defaults without opening a dialog.

## Import, export, and backup

Import Markdown/CSV or HTML packages, Markdown folders, ENEX, CSV, or notes from the macOS Notes app. Review the preview before importing: calculated fields and external features may become static values or references.

Markdown, HTML, PDF, and CSV exports serve different purposes. Use a workspace backup for full recovery. Exports and portable backups may contain readable text; see [Security](SECURITY.md).

## Appearance and accessibility

The interface supports English and Brazilian Portuguese, light/dark themes, keyboard focus, and system contrast, motion, and transparency preferences. New installations start in English. Change the language in **Settings → My account**, and customize app shortcuts in **Settings → Shortcuts**.

Accessibility coverage is partial. Real VoiceOver validation is still needed: check Tab navigation, dialog opening and dismissal, focus restoration, search, tables, and the editor in both languages. DOM tests do not replace this check.

For AI or agents, see [AI](AI.md) and [Local integrations](LOCAL-INTEGRATIONS.md).

## About

**Settings → About** shows the running version. A verified macOS package also shows the date and time it was built in Brasília time and the short Git hash of the base checkout. When the source matches Git, the description is the latest relevant commit subject. If the build includes local changes, About labels their description as unavailable and separately shows the latest commit subject from the base. The app marks the date or description as unavailable when either cannot be verified. The macOS application menu shows the same details.

### Rebuild and restart from a local checkout

On Apple Silicon, when opened by the project launcher, use **View → Rebuild and restart WayNoted…** to build the files already in that checkout. The build runs in a separate folder while the current app stays open. WayNoted saves the open windows and quick note before starting the new bundle with the same profile. A failed build or save leaves the current app open. Check the local build log shown in the error for details.

The `WayNoted.command` shortcut opens the local checkout or brings its existing window forward. The separate `waynoted-build` executable fetches GitHub's `main` and builds it in a separate checkout. It starts the verified bundle after any existing instance using the same profile closes. Save and quit that instance when prompted so the new version can open. Your branch and local files stay in place.

This option requires Node.js 24+, installed project dependencies and the Xcode Command Line Tools. If the checkout is in Documents, macOS can also require granting WayNoted access to that folder in System Settings. The in-app menu does not fetch updates from Git. The previous app bundle is kept. If the new bundle cannot confirm startup, inspect the log before opening an older bundle, since older versions may not understand data migrated by newer versions.
