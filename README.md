# Protocol Designer

A Node.js web app for visually designing **REST APIs**, **JSON-RPC 2.0** services and **WebSocket** protocols, exporting them as standard specs and committing them to GitHub.

| Protocol  | Editor                                                                      | Exported spec |
| --------- | --------------------------------------------------------------------------- | ------------- |
| REST      | Endpoints (method, path, parameters, request body, responses), auth scheme | OpenAPI 3.1   |
| JSON-RPC  | Methods (params, result, error codes), notifications, param structure      | OpenRPC 1.3   |
| WebSocket | Channels with client → server / server → client messages and replies       | AsyncAPI 3.0  |

Every protocol type shares:

- **Schema editor** – a nested field tree (object / array / primitives / model references) with format, enum, example and nullable options, plus *From JSON example* to infer a schema from a sample payload.
- **Models** – reusable schemas; renaming a model updates every reference.
- **Live preview & validation** – the generated spec, README and design file update as you type, and problems (missing path params, unknown models, duplicate names, reserved JSON-RPC codes, …) are listed. Commits are blocked while errors remain.
- **Item list** – endpoints are grouped by their first tag and JSON-RPC methods by namespace (`account.*`, `transfer.*`); groups collapse, ↑/↓ moves the selection, and the ☰ button switches to a flat list where items can be reordered. The list and the preview panel can be resized by dragging their edge (double-click resets); widths are remembered per browser.

## Languages

The web UI is available in **Korean (default)** and **English**; pick the language in the top bar. The choice is remembered per browser.

- UI strings live in `client/src/locales/ko.js` and `en.js` (same keys; `npm test` fails when a key, placeholder or translation is missing).
- Validation issues, version-diff details and WebSocket frame descriptions are produced on the server with a message **code + params** (catalog in `shared/messages.js`); the UI renders them in the selected language, while the REST API and MCP keep returning English text.
- Generated artifacts (OpenAPI / OpenRPC / AsyncAPI, README.md, design.json) and user-entered content such as names, descriptions and release notes are not translated. RFC 6455 field names (FIN, opcode, MASK, …) stay as in the standard.

To add a language, copy `en.js` to `<code>.js`, translate it, add the `MESSAGES.<code>` block in `shared/messages.js`, and register it in `LANGUAGES` / `DICTS` in `client/src/i18n-core.js`.

## WebSocket packets (byte / bit level)

The **Packets** tab of a WebSocket protocol shows what each channel puts on the wire:

- **Sequence diagram** – the HTTP/1.1 Upgrade request and `101 Switching Protocols` response, every message frame in order (client → server in blue, server → client in orange) with its exact size and reply links, and the closing frame.
- **Frame layout (bits)** – the RFC 6455 header as 32-bit rows: FIN, RSV1-3, opcode, MASK, payload length, 16/64-bit extended length, masking key and payload, each with its value and meaning.
- **Bytes** – a hex dump coloured by segment (header, extended length, masking key, payload) with offsets and ASCII; masked client payloads can be shown unmasked.
- **Field map** – the byte range of every JSON field in the payload; hovering a field, a header field or a byte highlights it everywhere.

Payloads are generated deterministically from the schemas (examples, enums, formats) and wrapped in the protocol's **envelope**: typed `{"type": "<message>", "data": {...}}` (default), flat `{"type": "<message>", ...fields}`, or none. The envelope is part of the design, validated, documented in the generated README and reported as a breaking change in diffs. Masking keys are derived from the message name so the bytes are stable; real clients pick a random key per frame.

## Versions, git tags and diffs

Every protocol carries a semantic version. **Release…** freezes the saved design as an immutable snapshot (`1.4.0`, `2.0.0-beta.1`, …); versions must increase.

- **Git tags** – a release can be committed to GitHub and tagged in one step with an annotated tag `<protocol-folder>/v<version>` (format configurable in GitHub settings, e.g. `{name}@{version}`). An untagged version can be tagged later with **Tag on GitHub**; that commit is built on top of the branch *without moving it*, so tagging an old version never rewinds `main`. If GitHub fails during a release, the version is kept locally and can be tagged later.
- **View** any version's generated spec, README and design, and **Restore into editor** to start from it.
- **Compare** two versions, or a version with the current working copy:
  - *Changes* – semantic differences per endpoint / method / channel / message / model / field, colour-coded green (added), red (removed) and amber (changed), with **breaking** changes flagged (removals, type changes, new required inputs, weakened outputs).
  - *File diff* – unified, line-numbered diff of every generated file.
  - The **suggested bump** (major for breaking changes, minor for additions, patch otherwise) pre-fills the next release, and release notes can be drafted from the changes.

Tagged versions can't be deleted; deleting a protocol removes its version history (tags on GitHub stay).

## GitHub integration

Open **GitHub settings**, connect an account and choose a repository (owner, repo, branch, base folder). There are two ways to connect:

- **Sign in with GitHub (OAuth 2.0)** – recommended. One-time setup: [register an OAuth app](https://github.com/settings/applications/new) with the *Authorization callback URL* `http://127.0.0.1:4000/api/github/oauth/callback` (the dialog shows the exact URL; `http://localhost:5180/…` for `npm run dev`), then enter its client ID and a client secret in the dialog or set `GITHUB_OAUTH_CLIENT_ID` / `GITHUB_OAUTH_CLIENT_SECRET`. **Sign in with GitHub** sends you to GitHub's consent screen (scope `repo`) and back; afterwards the repositories you can push to are offered in a list.
  - Authorization code flow with a one-time `state` (10 minutes) and PKCE (S256); the code is exchanged on the server and the client secret never reaches the browser.
  - A GitHub App's client ID and secret work too: its expiring user tokens are refreshed automatically with the refresh token.
  - **Sign out** forgets the token and revokes the app's grant on GitHub.
  - Behind a reverse proxy, set `PUBLIC_URL` so the callback URL matches the registered one.
- **Access token** – paste a fine-grained personal access token with *Contents: read and write* on the repository (or set `GITHUB_TOKEN`).

Then:

- **Commit…** writes one folder per protocol in a single commit:

  ```
  <base folder>/<protocol-name>/
    openapi.yaml | openrpc.json | asyncapi.yaml
    README.md       # human-readable docs
    design.json     # the editable design, used for round-tripping
  ```

  A missing branch is created from the default branch, and empty repositories are supported. A protocol keeps its folder after the first commit, even if it is renamed.
- **Repository README.md** – the first commit to an empty repository (or one without a README) also writes a root `README.md` stating that the repository was generated by Protocol Designer, with an overview table of every protocol in the repository, a section per protocol (servers, auth, endpoints / methods / channels and messages, models, latest release tag, links to the files), the folder layout and how to edit the designs. Every later commit or release that changes a design adds a **What's new** entry on top (versions, added / removed / changed / breaking counts and the most important changes); the last 30 entries are kept.
  - Written in the **language selected in the web UI** (Korean or English); MCP commits use the language last used in the UI, or `language` on `github_commit` / `release_version`.
  - With `ANTHROPIC_API_KEY` set (in `.env`), **Claude** (`claude-opus-5-5` through the Anthropic API) writes the overview, a summary per protocol and a summary of each change, from the designs only; tables and change lists are always generated directly from the designs. Without a key, or if the API call fails, the README is written without those summaries, and the commit dialog says so.
  - A README that Protocol Designer did not write is never touched. Tagging an old version leaves the README as it is.
- **Pull…** imports `design.json` files from the repository, so the repo can serve as the source of truth across machines.

Tokens, refresh tokens and the OAuth client secret are stored on the server (MongoDB) and never sent back to the browser or MCP clients. `GITHUB_TOKEN` in the environment is used as a fallback. GitHub Enterprise works by changing the API URL (the OAuth app is then registered on that server).

## Running

Requirements: Node.js 22+ and MongoDB (defaults to `mongodb://localhost:27017`, e.g. the local `mongodb` docker container).

The quickest way is `run.sh`, which installs dependencies, makes sure the `mongodb` docker container is running, rebuilds the web client when its sources changed and starts the server in the background:

```bash
./run.sh            # start  → web UI http://127.0.0.1:4000, MCP http://127.0.0.1:4000/mcp
./run.sh stop       # stop (the shared MongoDB container keeps running)
./run.sh restart
./run.sh status
./run.sh logs       # follow .run/server.log
```

Or run the steps yourself:

```bash
npm install
cp .env.example .env      # optional

# development: API on :4000, Vite dev server with hot reload on :5180
npm run dev               # open http://localhost:5180

# production: build the client and serve everything from :4000
npm run build
npm start                 # open http://127.0.0.1:4000

npm run mcp               # MCP server over stdio (see below)
```

| Variable      | Default                     | Purpose                                     |
| ------------- | --------------------------- | ------------------------------------------- |
| `MONGODB_URI` | `mongodb://localhost:27017` | MongoDB connection                          |
| `MONGODB_DB`  | `protocol_designer`         | Database name                               |
| `PORT`        | `4000`                      | API / app port                              |
| `HOST`        | `127.0.0.1`                 | Bind address (loopback because of the token) |
| `CLIENT_PORT` | `5180`                      | Vite dev server port                        |
| `GITHUB_TOKEN`| –                           | Fallback token when none is saved           |
| `GITHUB_OAUTH_CLIENT_ID` / `GITHUB_OAUTH_CLIENT_SECRET` | – | OAuth app for *Sign in with GitHub* |
| `PUBLIC_URL`  | request host                | Origin used for the OAuth callback URL      |
| `ANTHROPIC_API_KEY` | – | Claude writes the summaries in the repository README |
| `ANTHROPIC_MODEL` | `claude-opus-5-5` | Model for those summaries |
| `README_AI`   | –                           | `off` writes the README without Claude      |

## MCP server

Every function of the app is also available to AI assistants through the [Model Context Protocol](https://modelcontextprotocol.io). Both transports share the same database, so changes made over MCP appear in the open web UI within a few seconds (a protocol with unsaved edits is never overwritten; saving it asks whether to reload).

**stdio** (Claude Code, Claude Desktop, …) – register it once per machine; the server finds `.env` next to the project, whatever directory the client starts it from:

```bash
# Claude Code, available when working in this directory
claude mcp add --scope local protocol-designer -- node "$PWD/server/mcp-stdio.js"
```

Other clients:

```json
{
  "mcpServers": {
    "protocol-designer": {
      "command": "node",
      "args": ["/absolute/path/to/protocol/server/mcp-stdio.js"]
    }
  }
}
```

**Streamable HTTP** – while the app runs (`npm start` / `npm run dev`), the endpoint is `http://127.0.0.1:4000/mcp` (stateless; requests with a non-local `Host` header are rejected to prevent DNS rebinding):

```bash
claude mcp add --transport http protocol-designer http://127.0.0.1:4000/mcp
```

Payload schemas are exchanged as **plain JSON Schema** (`{"$ref": "#/components/schemas/Order"}` or just `"Order"` to reference a model). `upsert_*` tools create or update an item by its natural key and keep fields you omit; every change returns the protocol's validation issues.

| Area | Tools |
| --- | --- |
| Protocols | `list_protocols`, `get_protocol`, `create_protocol`, `update_protocol_info`, `replace_protocol_spec`, `duplicate_protocol`, `delete_protocol`, `import_design`, `validate_protocol`, `export_protocol` |
| Settings | `set_servers`, `set_rest_auth`, `set_jsonrpc_param_structure` |
| Models | `upsert_model`, `rename_model` (updates references), `delete_model` (guarded while referenced) |
| REST | `upsert_endpoint` (method + path), `delete_endpoint` |
| JSON-RPC | `upsert_method`, `delete_method` |
| WebSocket | `upsert_channel`, `delete_channel`, `upsert_message` (renames follow replies), `delete_message`, `set_wire_format` (envelope), `describe_ws_packets` (connection sequence, RFC 6455 header bit fields, hex bytes and byte offsets of payload fields) |
| GitHub | `github_get_settings` (shows who is signed in), `github_update_settings`, `github_test_connection`, `github_list_repos`, `github_list_branches`, `github_commit`, `github_list_remote`, `github_pull` |
| Versions | `list_versions`, `get_version`, `release_version` (explicit version or patch/minor/major bump, optional commit + git tag), `tag_version`, `diff_versions` (semantic changes, breaking flags, suggested bump, optional unified file diffs), `delete_version` |
| Utility | `infer_schema` (JSON Schema from a sample value) |

It also exposes every generated file as a resource (`protocol://{id}/{file}`, e.g. `…/openapi.yaml`) and a `design_protocol` prompt.

## Tests

```bash
npm test
```

Covers the spec generators, the validator, the GitHub client (against an in-memory fake of the GitHub API), the HTTP API and every MCP tool (in-memory, stdio and HTTP transports) end to end against MongoDB, using throwaway databases that are dropped afterwards.

## Project layout

```
server/
  index.js            entry point (web app + MCP over HTTP at /mcp)
  mcp-stdio.js        MCP server over stdio
  app.js              Express app, error handling, static client
  service.js          application operations shared by the HTTP API and MCP
  mcp/                MCP tools, resources, prompt; JSON Schema conversion
  store.js            MongoDB persistence (optimistic concurrency via `revision`)
  model.js            protocol types, templates, input sanitizing
  validator.js        design validation
  versioning.js       semver, semantic diff (breaking changes), file diffs
  github.js           GitHub REST client (Git Data API commits) and OAuth 2.0 sign-in
  generators/         OpenAPI, OpenRPC, AsyncAPI, Markdown, JSON Schema, repository README
  readme-writer.js    README summaries written by Claude (Anthropic API)
  routes/             /api/protocols, /api/export, /api/github
shared/
  messages.js         message catalog (en/ko) for validation issues, diffs, frame fields
  wire.js             WebSocket wire format: sample payloads, envelopes, RFC 6455 frames, handshake
client/src/
  i18n.jsx, i18n-core.js  language provider, t(), translation of server messages
  locales/            ko.js (default) and en.js UI strings
  App.jsx             layout, selection, save / commit / pull flows
  components/         protocol editors, schema editor, preview, dialogs
test/                 node:test suites
```
