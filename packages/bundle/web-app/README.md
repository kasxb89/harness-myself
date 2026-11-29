---
description: "The browser GUI for dsh: interactive chat, model and settings management, and session history, for users running the dsh web surface."
kind: "package-bundle"
---

# @deepseek-ai/dsh-web-app

English | [中文](README.zh.md)

Desktop analytics follows the [product collection policy](../../client/product-analytics/README.md), including its live application setting. Web usage is excluded.

Desktop analytics schedules partial batches every 30 seconds, with a 15-second exporter timeout and a 20-second processor timeout. Shutdown allows 2 seconds to drain, then cancels pending requests and retry waits so telemetry does not keep the Host alive. Pending events may be lost on exit.

## Summary

Run `dsh --profile web` for browser chat, model and settings management, and session history, with the same model access, tools, and safety defaults as other dsh surfaces. Startup prints a tokenized URL and normally opens the default browser; SSH sessions and `--no-open` require manual opening. You can change the port, allow extra authorities, bind one concrete local IP, and serve HTTPS from a certificate you supply; wildcard addresses are rejected. Remote access uses an advertised HTTP(S) URL behind a prefix-stripping proxy, listener TLS, or plain HTTP on a non-loopback bind. Use the headless profile for one-shot command-line tasks.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Start the GUI, open your browser, and start talking to the agent. The flags fine-tune the invocation.

### Starting the Web GUI

```sh
dsh --profile web
dsh --profile web --no-open --port 8080
```

After startup you see a `dsh web:` line whose root URL carries a fresh process token. Unless `--no-open` or an SSH session suppresses it, the default browser opens that URL, receives a signed cookie, and redirects to the same directory without the token. You know it worked when the page loads and you can chat with the agent. Two failures to expect: if the frontend is not built, startup stops with a build hint (`pnpm run build` in a checkout); if the browser cannot be opened, a credential-free diagnostic prints to stderr while the server keeps running — open the printed startup URL yourself.

The product uses phone sign-in in the **Balance** panel and connects to `https://8.133.202.230/harness`. Its bundle disables the official DeepSeek account panel, official model adapters, and automatic API-key onboarding. The `yunshu-local` OpenAI-compatible provider uses `https://8.133.202.230/harness/v1`, selects `deepseek-v4-flash` by default, and names `YUNSHU_RELAY_TOKEN` in its profile. Its model requests obtain the relay key from the current backend-bound phone session; a stored or environment key cannot substitute for product sign-in. The legacy account-platform and Bridge roots remain unset.

Fresh Desktop conversations default to **Full access** (`danger-full-access`, approval `never`); the Web profile keeps its workspace default. An explicit `DSH_PERMISSION_MODE`, saved permission default, or later profile patch takes precedence. Existing conversations retain their logged permissions, and legacy restored conversations without permission facts retain the prior enforcement defaults. The [Desktop upgrade guide](../../../docs/upgrade-guide/v0.2.1-alpha.2/desktop-full-access-default/guide.md) describes selecting a lower default.

The product's Chat area hides the Trajectory and marketplace Video Views through [Conversation's `hiddenViews` configuration](../../client/ui-conversation/README.md#shell-and-standard-props). The separate AI Creation video page and the video plugin's Host capabilities remain available.

The product manages skins through **Settings → Skin Market**. Dream Skin is not distributed with the product. The core [theme service](../../client/ui-theme/README.md) retains basic color and font settings.

The default product agent introduces itself as the **Yunshu assistant (云枢助手)**, including in IM conversations. IM connection messages, mirrored replies, and new bot display names use Yunshu branding. iMessage recognizes both the current reply marker and the old DSH marker to prevent echoed replies from starting another turn. Existing bot names and custom agent personas remain unchanged; npm identity, commands, configuration names, and third-party attribution retain their upstream values.

The [Artifacts page](../../client/ui-artifacts/README.md) combines retained output directories and currently registered local workspace files in one library. New media defaults to the active Harness home's `plugin-data/credits/media` directory; changing the directory preserves earlier files and roots. The trusted [artifact storage service](../../deliverables/artifacts-index/README.md) publishes new output without changing the conversation workspace. Workspace registration does not change the output preference; unregistering it revokes that source's access. Native file actions, when available, run on the serving Host.

The sidebar [Skill store](../../client/ui-skillhub/README.md) searches SkillHub community skills and installs selected skills into the product. Installed skills become available to existing conversations without changing another application's skill directories.

The plugin and skin markets route GitHub metadata and preview downloads through the product's restricted HTTPS prefix, `https://8.216.52.27/github-relay/`, followed by the complete original HTTPS URL. GitHub plugin installation uses the [plugin manager](../../boot/plugin-manager/README.md)'s scoped HTTPS CONNECT route at `https://8.216.52.27:8443`. Catalog entries and pinned installation coordinates retain their canonical values. SkillHub's official CLI and community API use their own providers. These download settings do not change the product's model or payment address.

Skin screenshots wait for the generated-media manifest and enter the download queue only when visible. The skin market's `previewConcurrency` (integer 1–6, default 2) and `previewIntervalMs` (integer 0–5000, default 1000) settings bound concurrent loads and space request starts; `previewTimeoutMs` (integer 1000–60000, default 15000) bounds manifest and individual image waits. Both catalog and state responses expose the same validated policy. A failed or cancelled manifest refresh preserves working previews; the first timed-out manifest permits the catalog's existing image candidates. A failed image is labelled separately from a missing screenshot, and **Retry screenshots** retries failed previews on demand. Full gallery images are not preloaded. Canonical GitHub attachment URLs can still fail when the restricted relay rejects their redirect; this UI change does not broaden the relay allowlist.

This Yunshu product composition is private and is included in the Desktop runtime through local workspace tarballs. It is not part of the upstream public npm release family; its explicitly configured native computer driver remains an experimental integration.

For a broad creation request, the agent uses the [question card](../../client/ui-user-questions/README.md) to clarify only missing creative requirements. For example, “make a website” can ask about purpose, style, and main content; “make a 40-second video” keeps the stated duration and asks only about missing subject or style. Valid saved media preferences and single supported values do not need confirmation. One short batch offers choices and custom answers, then the agent continues within the requested scope. Asking only to review the guidance or postponing creation still applies after answering. Specific requests and delegated choices proceed directly. Product replies, progress, tool summaries and user-visible creation plans default to Simplified Chinese unless the user explicitly requests another output language; protocol keys and tags retain their spelling. This guidance applies to the standard, PTC, and Cordis presets; a complete custom persona such as minimal intentionally replaces it and does not provide the question tool.

Chat image and video selection follows explicit human requirements, saved personal preferences for the request, then backend defaults. Sufficient briefs proceed with omitted static fields for the credits Host to resolve. Before asking about a model or static parameter, the agent reads the relevant model directory and uses the explicitly named model or effective default with its selected parameters. Choices must form complete supported specifications; a single valid choice is used directly. Unsupported explicit or saved choices require a supported alternative or a human-approved model change, never a silent substitution. Unavailable defaults fail before generation. Existing projects retain their original model and non-H3 quotation confirmation. Media defaults are independent of the selected chat reasoning model.

Self-contained image requests and single supported video clips use the matching native tool directly. Explicit human or applicable AGENTS.md planning requirements take precedence. Stories, linked shots or assets, and existing-plan revisions retain a structured plan; required fields and request-based video attempt limits follow the [credits host rules](../../host/credits-index/README.md). Story projects describe characters, reference assets and ordered shots with camera direction, action, dialogue and subtitle requirements. Shot generation links to explicit plan and shot identifiers; character or scene reference images use an asset identifier instead. Planned assets keep an empty source until a real file exists, and video projects can prepare character reference images before their shots. Revisions read the complete current plan before updating its original identifier, preserving unrelated content and execution associations. Required checks end in delivery once the result meets the brief; unchanged successful checks are not repeated, and extra paid versions are not generated for comparison. The [credits host](../../host/credits-index/README.md) owns plan validation and generation results. Reference reconstruction uses the selected model's supported inputs; saved files do not establish verified speech, lip-sync or subtitle timing.

Ordinary new Office files use the available structured creation tools when they cover the complete request, with user and AGENTS.md environment requirements taking precedence. The current system guidance applies on later turns as well as new chats; it does not rewrite earlier skill messages. Custom authoring, existing-file edits and required layout review still load the necessary skills. Finished drafts batch their required checks, avoid repeated structural checks already performed by the creation tool, and revise concrete problems before delivery.

**Settings → Models** retains provider configuration and credential references. Saved model selections override the composition default, and existing credentials remain stored.

### Configuration

`--host` and `--port` configure the listener; `--tls-cert` and `--tls-key` make it serve HTTPS; `--public-url` names the advertised public HTTP(S) root the GUI is reached at behind a prefix-stripping proxy, and `--trusted-host` adds further accepted authorities. All are described under [Listening, trust, and public deployments](#public-deployments), and the `tls` field those flags set is documented with the [carrier's config](../../../docs/subsystems/web-server.md#config):

| Field | Default | Meaning |
|---|---|---|
| `openBrowser` | `true` | Open the default browser after startup; SSH launches suppress it |
| `printUrl` | `true` | Print the `dsh web:` URL line at startup |
| `surfaceContext` | `true` | Give the agent GUI-orientation context and expose `DSH_WEB_URL` to its shell commands |
| `publicUrl` | Unset | Advertised HTTP(S) application root; otherwise announce the bind-address URL |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-web-app) lists this runtime plugin's accepted fields and their JSDoc. The shipped composition inserts the `schedule` service row and the `ui-schedule` task page row, while the clock reading and the four reminder tools belong to the `standard`, `cordis`, and `ptc` presets. The `tool-subagent` and `tool-subagent-fork` rows in those presets deny the four tools, so a delegated child's scope never lists them.

<a id="public-deployments"></a>
### Listening, trust, and public deployments

By default the GUI listens on loopback and accepts connections from this machine only. Only `--host` changes the listener: it accepts one concrete local IPv4 or IPv6 address, never a wildcard. A non-loopback listener without TLS serves plain HTTP and warns at startup, even when an HTTPS `--public-url` fronts it. The Host/Origin fence accepts the bind IP itself; other non-loopback authorities require `--trusted-host`, so a remote browser reaches the GUI behind a prefix-stripping proxy or through a port-forwarding client that presents a trusted hostname. The launch-token exchange and signed session cookie authenticate every API method and WebSocket stream.

Pass `--tls-cert` and `--tls-key` together to serve HTTPS from the listener instead of plain HTTP. Each names a file resolved against the process working directory: the certificate file holds the full chain and the key file an unencrypted PEM private key. The flags are one setting — supplying only one is a usage error, and supplying neither keeps the plain-HTTP default. Startup fails when a file is missing, unreadable, empty, or not a valid certificate-and-key pair; it never falls back to HTTP. Nothing re-reads the material while the listener runs, so serving a different certificate needs a listener reload or a process restart. DSH issues, renews, and watches nothing: there is no ACME client, no self-signed fallback, and no redirect listener. The browser applies its own trust store and host-name matching, so a certificate the browser does not trust, or one whose subject alternative names miss the authority you open, fails before the page loads. The default port stays 3080, and `--tls-cert`/`--tls-key` do not follow `--public-url`: the listener's certificate covers the authority browsers dial. TLS changes nothing about authority: Connection still authenticates every request and still checks Host/Origin, and the session cookie it mints is `Secure` whenever the receiving listener serves HTTPS.

A container can bind its Pod address and advertise the ingress that fronts it:

```sh
dsh --profile web --no-open --host "$(hostname -i | awk '{print $1}')" --public-url https://app.example/ --trusted-host app.example
```

`hostname -i` may list several addresses; `--host` takes one, so the command selects the first. A zone ID such as `fe80::1%eth0` cannot appear in a URL, so the advertised root drops a redundant loopback zone while a non-loopback zone requires an explicit `--public-url`.

Without `--public-url`, mapped IPv6 loopback binds such as `::ffff:127.0.0.1` advertise their IPv4 form, `127.0.0.1`, so the browser recognizes a local, trustworthy origin. The listener keeps the configured bind address. A dotted-quad IPv6 tail names the address's own low 32 bits, exactly as `listen` reads it, so `::0.0.0.1` is IPv6 loopback and advertises `[::1]`, while `::127.0.0.1` is a non-loopback address, not IPv4 loopback.

`--public-url` advertises the HTTP(S) root browsers use — the printed and opened startup URL, `DSH_WEB_URL`, and the web-surface orientation. Advertisement grants no trust: the browser-visible authority must also be named with `--trusted-host`. The flag configures no listener, routing, or cookie scope, because the proxy owns the external leg: [Publish the Web UI behind a reverse proxy](../../../docs/user/guide/public-deployments.md) lists what such a deployment must provide.

Neither the advertised URL nor the browser-trust fence protects the port itself, so restrict the port to the trusted proxy or network.

The printed URL contains a process credential; share it only with intended users. `printUrl: false` suppresses the line with or without `--public-url`, and the credential never appears in the model context or in `DSH_WEB_URL`.

### Running over SSH

When you launch `dsh --profile web` over SSH, the URL line still prints but the browser is not opened for you: the SSH client or editor owns the local forwarding address. Without an advertised root the printed URL names the remote host's bind-address endpoint — loopback for a loopback bind — which you reach through your forwarding address. With `--public-url` the printed URL is the authenticated advertised root; the browser handoff stays suppressed, because opening a browser on the remote host cannot reach your screen.

### Per-session agent setup

Each browser session selects a shipped preset (`standard` by default). The Agent presets settings page changes the default for later sessions and displays the selected composition. Creator's plugin-management tool is enabled only when the Host provides an editable profile.

The eighteen [digital employee presets](presets/industry.patch.yml) specialize the selected session for a business role without changing its model, account or workspace. Each keeps Standard tools, installed skills and native image/video workflows. Choosing a role makes no model or media request. New bundle declarations appear after an upgrade without rewriting an existing profile, its default or earlier sessions. Roles describe duties and deliverables; they grant no external business-system access or professional certification.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The bundle applies the patch files in `dsh.bundle.patch` order: `cordis.patch.yml` carries the host rows and registry, the four original preset files retain their inspectable child lists, and `industry.patch.yml` adds the digital employees. Employees load a package-owned Include subtree through `standard-agent-tools`; its [generated tools](presets/standard-tools.yml) equal Standard's child list without its persona. Regenerate it from a checkout with `node packages/bundle/web-app/scripts/generate-standard-tools.mjs`; `--check` verifies the asset without writing. The storage stack and projection cache come from `dsh-base`; the web overlay's workspace and message-feedback rows consume that shared `storageDomain` service. The patch restates the surface-specific values the base deliberately omits, inserts the web-only host rows and browser roster, then moves the agent plane behind presets. The glue plugin owns dist serving, the advertised application URL, the plain-HTTP exposure warning, prompt sections, the bash variable, and the readiness announcements. The `office-to-pdf` row mounts one lazy [Office conversion provider](../../document/office-to-pdf/README.md) for Host consumers, including Desktop compositions using this bundle. The conversion service's Remote methods authorize preview reads, while Document Preview owns the Office viewer and Client cache.

### Patch semantics

The bundled marketplace Hosts import only after `webStartup` accepts the Web arguments; help and usage errors leave their group pending, while accepted invocations activate the same child ids.

A patch replaces the targeted row's whole `config`, so each web row restates every key it owns: the persona prefix template, the `DSH_TOOLS_MODE` PTC mode opt-in, and the `session-query-sqlite` values on the base rows, then `insert` adds the web host rows, transport, and browser roster. The `webserver`, `web-runtime`, and `connection` rows inject the `webStartup` provider and read their invocation values directly; Connection composes its accepted authorities from `ctx.webStartup.trustedHosts`, and the Host/Origin fence accepts the listener's bind IP independently of that list. The per-agent tool rows the base mounts process-wide are disabled here and the preset roster takes over; the reasoning for each host-plane versus preset-plane decision is inline in the patch.

### Advertised application URL

Startup display and browser handoff receive the advertised root with its launch token; the web-surface prompt and `DSH_WEB_URL` receive it clean. The root itself is defined under [Listening, trust, and public deployments](#public-deployments).

### Readiness

The URL line and browser handoff are readiness signals: supervisors RPC as soon as they observe the line, and a browser requests the page as soon as it opens, so both run only after the Loader tree settles, the required-startup audit passes, and Connection authentication is available — or immediately in a hand-built tree without a Loader. Client combo JavaScript and source maps remain unmaterialized at this point. Optional plugin failures do not suppress readiness; a required startup failure or a tree disposed mid-boot announces nothing.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The `web-app` glue plugin: dist resolution, advertised application URL, prompt sections, bash variable, URL line, browser handoff |
| [`src/public-url.ts`](src/public-url.ts) | Advertised-root validation and trailing-slash normalization; a leaf module for local imports, not package API |
| [`src/startup.ts`](src/startup.ts) | The `web-startup` provider: `--host`, `--port`, `--tls-cert`, `--tls-key`, `--public-url`, `--trusted-host`, `--no-open`, `--help` |
| [`cordis.patch.yml`](cordis.patch.yml) | The web patch: restated base values, web host rows, browser roster, preset registry |
| [`presets/`](presets) | Original preset declarations, eighteen digital employees and their generated Standard tool list |
| [`tests/web-app.spec.ts`](tests/web-app.spec.ts) | Dist index anchoring, advertised-URL publication and warnings, prompt sections, readiness publication |
| [`tests/startup.spec.ts`](tests/startup.spec.ts) | Command-line parsing over a real Loader tree |
| [`tests/public-url.spec.ts`](tests/public-url.spec.ts) | Advertised-root parsing and normalization |
| [`tests/browser-open.spec.ts`](tests/browser-open.spec.ts) | Default-browser handoff after the page is reachable |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when you want to go deeper into the shared core, the browser reload pipeline, or the built frontend.

- [Bundle package map](../README.md) — the surfaces built on the same core.
- [dsh-base](../base/README.md) — the shared core the GUI runs on.
- [dsh-client-hmr](../../client/hmr/README.md) — how client-plugin changes reload during development.
- [frontend-static](../../host/frontend-static/README.md) — how the built frontend is served.
- [Generated configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-web-app) — every accepted config field and its source declaration.

-----

<a id="model-experience"></a>
## Model Experience

### Harness-source and Web-surface context

#### What the model sees

When `surfaceContext` is true, the `harness:source` section identifies the on-disk Harness implementation without claiming it is the working directory, and the `app:web-surface` global section (first-party order 10100, after reusable instructions) orients the model to the GUI: the advertised application URL (defined under Listening, trust, and public deployments above), the "this page" referent, the update contract (the reload receiver is always on; no-refresh reloads additionally need the `pnpm run dev:web` watcher), and the instruction not to start replacement servers. `DSH_WEB_URL` additionally appears in the managed bash environment with its description, resolved per invocation from the live server. When it is false, neither section nor the variable is registered. The same Web section tells the agent to use `ask_user_question` for a short batch of missing creation preferences, omit known requirements, accept delegated choices, and continue after the answer. It also requires real job progress and a saved final path before presenting generated or edited videos. The shipped creation-capable presets provide the question tool; the [question UI](../../client/ui-user-questions/README.md) owns rendering and answer submission.

#### Token effect

One source line and two prompt paragraphs per session plus two managed-environment variable lines; constant per process. Question arguments and submitted answers add ordinary tool-call history; waiting for an answer adds no tokens. An employee session adds only its selected role and shared policy, not all eighteen roles; it keeps tool guidance and runtime context.

#### KV Cache effect

Source and Web sections follow first-party reusable instructions. Different checkout paths or application URLs leave that preceding prefix unchanged when tools and configuration match; provider cache reuse is not guaranteed. Changing an employee persona changes that session's prompt; it does not promise cache reuse or lower model charges.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits tell you what to expect in unusual setups — a source checkout, SSH sessions, or strict networks. They are current package constraints, not a general browser comparison or a task backlog.

- **The frontend must be built** — a source checkout needs `pnpm run build` first; startup stops with a build hint when the dist is missing, and there is no source-serving fallback.
- **TLS is opt-in and unmanaged** — the listener serves HTTPS only when `--tls-cert` and `--tls-key` name a full chain and its unencrypted key; DSH never obtains, renews, or watches certificates, and a changed file needs a listener reload or a process restart. The browser must trust that certificate, its names must cover the authority you open, and the certificate is independent of `--public-url`.
- **Without TLS the external leg is plain HTTP** — protect it with a TLS-terminating proxy, and do not send the launch URL over a network you do not trust.
- **Only the handoff start is observable** — the GUI reports that the browser was asked to open, not that it actually opened; a later browser exit is never reported, and the printed URL is your manual fallback.
- **SSH sessions keep the URL but skip the browser handoff** — without an advertised root the printed URL names the remote host's bind-address endpoint (loopback for a loopback bind); the SSH client or editor must expose and open the local forwarded address.
- **`BROWSER` overrides only come from the environment** — a discovered `.env` cannot set `BROWSER`; only an inherited value can choose the executable for the automatic handoff.
- **Binding all network interfaces is not supported** — a wildcard `--host`, including the IPv4-mapped forms Linux reads as IPv4 any, is rejected at startup for safety; bind one concrete IPv4 or IPv6 address of a local interface instead.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

The Web composition includes the account Remote controller and Account settings section.
