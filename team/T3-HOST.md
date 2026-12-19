# Run RKV in T3 Code

The [execution plan](PLAN.md) records the current per-thread permissions and project roles. The starter below still uses supervised defaults. Do not run a second host for the same work.

Use a dedicated, unprivileged account on the Mac or Linux host that runs Hermes. Use a reviewed RKV checkout with a valid Git commit, Git, Node 24 and npx. Keep the host free of customer data and deployment keys. Worktrees share the same operating-system account. T3 is for supervised assignments. The hosted coding schedule owns the draft integration branch. Leave `board.cjs enqueue` and competing issue or schedule triggers off for the same tasks.

## Start in one command

From a new directory on a trusted host with GitHub CLI access to the repository, use this once. If you already have the reviewed checkout, run only the last command in it.

```sh
gh repo clone rkv-consulting/RKV-Ontology RKV-Team -- --branch codex/rkv-phase2-team
cd RKV-Team
node team/t3-host.cjs start
```

On first launch this creates private settings with Supervised mode, Workflows disabled, built-in Claude and Codex, and a local Hermes ACP provider if the dependency check succeeds. It preserves existing settings and refuses to start a profile that lacks the supervised default or has Workflows enabled. The launcher verifies the project's thread list, including on restart. A provider being present does not establish a working session.

This checks Git, T3, Claude Code, Codex and Hermes ACP availability. It launches a matching [T3 0.1.16](https://github.com/pingdotgg/t3code/releases/tag/v0.1.16) binary or downloads that exact [npm package](https://www.npmjs.com/package/t3?activeTab=versions) through npx. It uses a private T3 home at `~/.rkv-t3`, binds the foreground process to loopback only, then tries to add this repository. It does not submit prompts, install a daemon, sign in, start a cron job or forward API keys from the shell. The host account's own saved CLI logins and tools may still be accessible. Use `node team/t3-host.cjs doctor` for availability checks alone. A missing provider can be configured after launch.

Open [127.0.0.1:3773](http://127.0.0.1:3773) on that host. If working from a Mac against a VPS, run the following on the Mac in a second terminal, substituting your existing SSH login. Leave both terminals open. No public port is needed.

```sh
ssh -N -L 127.0.0.1:3773:127.0.0.1:3773 USER@HOST
```

If prompted for pairing, use the local T3 prompt or run `T3CODE_HOME="$HOME/.rkv-t3" npx --yes t3@0.1.16 auth pairing create` on the host. Keep the result private. Confirm the RKV project points to your intended checkout. If automatic registration failed, add the printed folder manually. If the port is occupied, inspect the existing service before retrying. Stop the foreground server with Ctrl+C.

## Connect the workers

Skip adding a provider if it is already present. A successful `hermes acp --check` confirms the adapter imports. Verify a new session separately. Hermes 1.0.7 on Linux needs a private Unix control socket for its gateway. If the host refuses that socket, use the trusted VPS or Mac. Keep the gateway private.

1. In **Settings > Providers**, set up [Claude Code](https://t3.codes/docs/providers-claude) and [Codex](https://t3.codes/docs/providers-codex). Follow their official sign-in pages. If a program is missing from the host's PATH, select its absolute binary path or follow T3's provider setup. Verify each account and set its spending limits before starting work.
2. Run `hermes acp --check` on the same host. If it fails, see [Hermes ACP installation](https://hermesagent.com/docs/user-guide/features/acp) and configure the provider in your dedicated Hermes account. In T3, choose **Add provider > Show more > Local ACP command**. Set the executable to the result of `command -v hermes` and enter `acp` as a separate argument. For an existing named RKV profile, first run `hermes -p rkv-qa acp --check` and supply three argument rows, `-p`, `rkv-qa`, `acp`. Inspect inherited Hermes tools and remove unrelated integrations from the project profile.
3. Choose **Supervised**. In three separate threads ask each worker to report the current Git commit and project name without changing files. Compare all three answers to `git rev-parse HEAD`, check `git status --short`, then deny a test edit. Confirm the working tree stayed unchanged. Use a separate worktree for each writer. Review exact patches, combine the approved local commits, run `node --test` on the combined code and retain the tested commit ID.
4. Optional ChatGPT access requires [T3 Connect](https://t3.codes/docs/remote-access) and an eligible account. In T3 open **Settings > Sharing & access**, approve new devices individually, enable T3 Connect and choose **Use T3 Code in another app (MCP)** from the command palette. In [ChatGPT Plugins](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) select **+ > Add custom MCP server**. Use T3's HTTPS `/mcp` endpoint, OAuth and read-only access first. Test by listing the RKV threads. Never paste a token, login URL or pairing code into a task. GitHub draft PRs remain available if this connection is unavailable.

## Optional background service

After the supervised exercise, stop the foreground process. Only on a dedicated host with no competing T3 background service, install the [official CLI](https://t3.codes/docs/install) at the same version if necessary. Inspect the version before reusing the data directory. The following commands opt in to a persistent user service.

```sh
export T3CODE_HOME="$HOME/.rkv-t3"
t3 --version
t3 service install
t3 service status
t3 status
```

Confirm the service is using the intended home and loopback address. On Linux, user systemd services need lingering to survive logout. On macOS, keep the account logged in and awake. Test another sign-in and a restart before relying on it. Use `t3 service uninstall` under the same account and T3 home to remove that service. Do not run the foreground launcher alongside it.

The service keeps T3 available. Recurring work needs a separately approved scheduler. For [T3 Workflows](https://t3.codes/docs/workflows), start one manual, reviewed workflow with concurrency one before enabling any trigger. Keep approval required before publishing or deploying. If an independent recurring job already owns RKV changes, do not schedule those same changes in T3.

References — [T3 CLI](https://t3.codes/docs/cli), [T3 background service](https://t3.codes/docs/background-service), [ACP providers](https://t3.codes/docs/providers-acp), [outside agents](https://t3.codes/docs/outside-agents).
