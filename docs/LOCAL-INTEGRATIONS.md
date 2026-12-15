# Local integrations

## API and clients

Enable **Settings → Data → Local API for integrations** and use the URL displayed in the app. The port is persisted when possible; check the current address rather than hard-coding a port.

The API listens only on `127.0.0.1` and requires `Authorization: Bearer TOKEN`. Each client can have its own token and scopes, managed under **Agents and permissions**. Never put tokens in the repository or messages.

Writes require approval by default and may wait for a response in the app. The timeout is configurable; a lack of approval is not success. Clients can receive `APPROVAL_TIMEOUT`, `APPROVAL_REJECTED`, `SCOPE_REQUIRED`, a version conflict, or a lock error. Do not bypass these results by repeating a write without reading again.

## CLI

On macOS, the bundle includes `Desktop.app/Contents/Resources/bin/workspace`; Windows includes `<installation>\resources\bin\workspace.exe`. Both use the embedded Electron runtime and need no separate Node.js installation. Install the command on PATH from settings. On Windows this changes only the current user’s PATH; reopen the terminal afterward. It does not require administrator access or symlink privileges. In a checkout, use `npm run cli -- <command>`.

```bash
workspace help
workspace whoami
workspace search "Project"
workspace page get UUID
workspace page append UUID "Additional text"
workspace tasks today
workspace types list
workspace query "list from tasks where due < today"
```

The CLI discovers the connection in the local profile. Run `workspace whoami` to see the active API address. Explicit configuration supports `--url`, `--token`, `--data-dir`, and the `WORKSPACE_API_URL`, `WORKSPACE_API_TOKEN`, `WORKSPACE_DATA_DIR`, and `WORKSPACE_USER_DATA` environment variables. `--json` returns structured output; see `workspace help` for each operation's arguments.

Exit codes: `0` success, `1` usage/connection error, `2` API error, `3` rejected change, `4` approval timeout.

## MCP

Transport is stdio. Run the bundled CLI with `mcp`, or use `node electron/mcp-server.cjs` in a checkout. The direct server requires `WORKSPACE_API_URL` and `WORKSPACE_API_TOKEN`; the CLI can also discover the local connection.

Settings provides snippets with the actual paths for MCP clients and a setup command for Claude Code. Generic example for clients using `mcpServers`:

```json
{
  "mcpServers": {
    "workspace": {
      "command": "/absolute/path/to/Desktop.app/Contents/Resources/bin/workspace",
      "args": ["mcp"],
      "env": {
        "WORKSPACE_API_URL": "http://127.0.0.1:PORT",
        "WORKSPACE_API_TOKEN": "CLIENT_TOKEN"
      }
    }
  }
}
```

On Windows use the absolute `workspace.exe` path in `command`; JSON backslashes must be escaped, for example `C:\\Users\\User\\AppData\\Local\\Programs\\WorkspaceDesktop\\resources\\bin\\workspace.exe`. Settings generates the correct JSON and PowerShell commands automatically.

Use absolute paths and replace the placeholders. Restart or reload the client session after changing configuration.

Available tools:

- Pages and content: `search_pages`, `get_page`, `get_blocks`, `create_page`, `update_page`, `replace_blocks`, `append_to_page`.
- Whiteboards: `canvas_read`, `canvas_apply`, `canvas_delete`, `canvas_clear`, `canvas_reorganize`, `canvas_render`, `canvas_set_title`, `append_canvas_mermaid`.
- Row properties: `get_row_properties`, `update_row_properties`.
- Daily workflow: `list_tasks`, `add_task`, `get_daily_note`, `append_to_daily`.
- Queries and types: `run_query`, `list_types`.

Before replacing blocks, call `get_blocks` and send its `ETag`. Before editing row properties, call `get_row_properties` and send its `ETag` to `update_row_properties`. Prefer appending text when replacing the whole page is unnecessary.

Properties are identified by ID. Select/status values accept option names or IDs; relations use destination record IDs. Titles, attachments, and calculated values have specific restrictions. Use `canvas_read` to inspect a whiteboard. The general `get_blocks` tool returns its summary. For whiteboard content, choose `canvas_apply` or `append_canvas_mermaid`.

## HTTP

| Method | Path | Purpose |
|---|---|---|
| GET | `/v1/whoami` | Client identity and permissions |
| GET | `/v1/tools` | MCP tool catalog, including input schemas |
| GET | `/v1/pages`, `/v1/search?q=text` | List and search |
| GET | `/v1/pages/UUID` | Read a page |
| POST | `/v1/pages` | Create a page |
| PATCH | `/v1/pages/UUID` | Title, favorite, or trash state |
| GET / PUT | `/v1/pages/UUID/blocks` | Read / replace blocks |
| POST | `/v1/pages/UUID/append` | Append content |
| GET | `/v1/pages/UUID/canvas` | Read a page of scene objects |
| POST | `/v1/pages/UUID/canvas/apply` | Apply an atomic object batch |
| POST | `/v1/pages/UUID/canvas/delete` | Delete objects by ID |
| POST | `/v1/pages/UUID/canvas/clear` | Clear the scene |
| POST | `/v1/pages/UUID/canvas/reorganize` | Lay out the scene or a selection |
| POST | `/v1/pages/UUID/canvas/render` | Render the scene as PNG |
| POST | `/v1/pages/UUID/canvas/title` | Rename the whiteboard |
| POST | `/v1/pages/UUID/canvas/mermaid` | Import a Mermaid flowchart |
| GET / PATCH | `/v1/pages/UUID/properties` | Read / edit row properties |
| GET / POST | `/v1/tasks` | List / create tasks |
| GET | `/v1/daily/DATE` | Daily note (`YYYY-MM-DD` or `today`) |
| POST | `/v1/daily/DATE/append` | Append to a daily note |
| POST | `/v1/query` | Run a query |
| GET | `/v1/types`, `/v1/events?after=TIMESTAMP` | Types / activity |

Block replacement and property updates require `If-Match` with the previous `ETag`. There is no permanent-deletion endpoint. See `electron/local-api.cjs` and the `local-api*` and `mcp-server` tests for the detailed contract.

### Draw on a whiteboard

Call `create_page` with `{"title":"Architecture","kind":"whiteboard"}`. The app uses the page title in the whiteboard header. Rename it with `canvas_set_title` or `update_page`. Text tools return `CANVAS_TEXT_UNSUPPORTED` for a whiteboard. Use `add_text` or `add_note` in `canvas_apply` for visible content.

Call `canvas_read(pageId)` and pass its `etag` into the next write. The result includes `objects` with native types, geometry, and `parentSection`, plus `total` and `nextOffset`. For the next page, pass `offset: nextOffset` and the same `etag`. The default page size is 100 and the maximum is 200. Attachment bytes and freehand samples stay in the app. HTTP returns the ETag in both the body and the `ETag` header.

This example shows the arguments for `canvas_apply`. REST uses the same JSON body, with `pageId` in the URL. Use the ETag returned by your read, including its quote characters.

```json
{
  "pageId": "WHITEBOARD_UUID",
  "etag": "\"ETAG_FROM_CANVAS_READ\"",
  "layout": "layered",
  "direction": "LR",
  "ops": [
    { "op": "add_section", "ref": "input", "title": "Inputs", "contains": ["draft"] },
    { "op": "add_shape", "ref": "draft", "shape": "rounded", "text": "Draft", "color": "blue" },
    { "op": "add_note", "ref": "review", "text": "Review" },
    { "op": "add_connector", "ref": "flow", "from": "draft", "to": "review", "route": "elbow", "color": "green" }
  ]
}
```

Each add operation has a local `ref`. The response returns `refs` (local name to object ID), `bounds` for the new items, and the updated `etag`. Connectors can use references to earlier operations or existing object IDs. Section `contains` can include objects created later in the batch. `update` takes an `id` and editable fields, `move` takes `id`, `dx` and `dy`, and `delete` takes an `id`. Use `canvas_delete` to delete a list of `ids` or `canvas_clear` to clear the board. The app requests one approval per write unless that client can write automatically. Failed batches leave the scene intact. Read again after a `409 CANVAS_CONFLICT`.

Use `layout: "layered"` or `"grid"` for automatic placement, or `"none"` to keep coordinates. For existing content, `canvas_reorganize` accepts an optional list of `ids`. For new content, `place` can be `"below"`, `"right"`, `{"at":{"x":300,"y":400}}`, or `"replace"`. For replacement, reuse the prior `groupId` and send the current ETag. This batch identifier appears as `agentBatchId` in scene reads.

### Import Mermaid or render PNG

`append_canvas_mermaid` accepts `flowchart` and `graph`, with `TB`, `TD`, `BT`, `LR`, or `RL`. It supports subgraphs and their directions, common node shapes and labeled arrows, and palette colors from `classDef`, `class` and `style`. Hex colors map to the closest whiteboard palette color. The source limit is 30,000 characters, 300 nodes and 900 edges. The scene limit is 5,000 objects. The tool returns `refs` for Mermaid node and section IDs, plus `objectIds`, `appended`, `bounds` and the new `etag`. For `layout: "none"`, send a `coordinates` map from node ID to `{x,y}`. Appends can omit the ETag. Replacement requires it.

`canvas_render` takes `region: "fit"` or a rectangle `{x,y,w,h}` in scene coordinates and an optional `scale`. It renders a PNG from the stored scene using the app's SVG renderer. The MCP returns an image and metadata. REST returns the same metadata and the base64 image in `data`. The response includes the actual pixel dimensions and scene bounds. The output shrinks to fit the image size limit.

## Webhooks

Receivers must use `http://127.0.0.1:PORT/path`. The app sends POST events with `X-Workspace-Event` and `X-Workspace-Signature`. Validate the raw body's HMAC-SHA256 using the webhook secret; signatures start with `sha256=`.

Failed deliveries are retried with increasing delays. Deduplicate by event ID: a delivery can repeat after an interruption. Secrets and delivery logs stay local.

## Web clipper and native features

In **Settings → Data → Agents → Web clipper**, select **Prepare extension folder**. In Chrome, open `chrome://extensions`, switch on Developer mode, and select the prepared folder with **Load unpacked**. The packaged app refreshes a previously prepared folder when it opens. You can also prepare it again manually. Reload the extension from its Chrome card to apply an update. The app uses a stable location so that Chrome can keep the same extension and pairing.

The clipper uses separate pairing and can only create clips; it does not receive general access to notes. See [Web Clipper](../clipper/README.md) for pairing and capturing pages.

Apple Calendar, Reminders, Notes import, and Apple embeddings remain macOS-only. Internal tasks, calendar views, and daily notes work on both platforms. OCR uses the OS engine on macOS and Windows. Windows needs an installed OCR language. Native dictation uses offline OS speech recognition and requires an installed recognizer for the selected language and microphone permission. Availability depends on the Windows image and language; the app reports unavailable recognizers instead of uploading audio. Windows Hello requires a configured compatible device/account. Configure native features in the app and Windows/macOS settings.

Internal links use `workspace://page/UUID`, with `#block=ID` or `#view=ID` where applicable. Routes also exist for home, tasks, graph, productivity, types, daily notes, search, new pages, and quick capture. See `electron/deep-links.cjs` and `electron/quick-capture-core.cjs` for route contracts.

See [Security](SECURITY.md) for privacy and page-protection policies.
