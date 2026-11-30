# @kaabist/n8n-nodes-kaabist

n8n nodes for [Kaabist](https://kaab.ist), the web automation API whose programs keep working when
sites change. Run a program from a workflow, answer the 2FA code a login asks for, download the
files a run stored, and start workflows on job, schedule and program events.

[Installation](#installation) · [Credentials](#credentials) · [Kaabist node](#kaabist-node) ·
[Kaabist Trigger](#kaabist-trigger) · [Example: a login with a one-time code](#example-a-login-with-a-one-time-code) ·
[Compatibility](#compatibility) · [Resources](#resources)

## Installation

In n8n, open **Settings → Community Nodes → Install** and enter `@kaabist/n8n-nodes-kaabist`. See
n8n's [community node installation guide](https://docs.n8n.io/integrations/community-nodes/installation/)
for self-hosted instances.

## Credentials

Create an API key in the Kaabist panel under **Settings → API keys** and add a **Kaabist API**
credential in n8n with it.

| Field | Value |
|---|---|
| API Key | `sk_live_…`, or `sk_test_…` to run jobs in test mode |
| Base URL | `https://api.kaab.ist/v1` (change only for a staging or self-hosted API) |

A key with the `run` scope covers the Kaabist node. The **Kaabist Trigger** registers a webhook
endpoint, which needs a key with the `admin` scope. Use a separate credential for it if your
workflow keys are `run` keys.

## Kaabist node

| Resource | Operation | What it does |
|---|---|---|
| Job | **Run** | Runs a program (by name, with a version or alias such as `production`) or reads one URL with an extract schema. Waits for the result by default. |
| Job | Estimate | The credits a run would cost, without running it. |
| Job | Get / Get Many | One job, or jobs filtered by status, program, tag and date. |
| Job | Wait | Waits until a job started elsewhere finishes or parks. |
| Job | Provide Input | Gives a parked job the value it asks for, such as a one-time code, then waits again. |
| Job | Resume | Continues a job that needs attention: continue, skip the step, retry from a checkpoint, apply a proposed fix, or abort. |
| Job | Cancel / Delete | Cancels a job, or deletes a finished one. |
| Job | Download Artifact | A file the job stored (a downloaded report, a PDF) as n8n binary data. |
| Job | Get Screenshot | A screenshot of the page the job saw, as binary data. |
| Program | Get / Get Many | Your organisation's programs. |
| Proposal | Get / Get Many / Approve / Reject | The fixes Kaabist proposes when a site changed under a program. |

**Inputs.** With **Map Each Input**, the node reads the inputs the chosen program version declares
and shows one field for each; secret inputs are marked. **Using JSON** takes an object instead,
which suits expressions and AI agents.

**Waiting.** Run, Wait, Provide Input and Resume long-poll the job (one request a minute while it
runs) until it finishes or parks, up to the timeout you set (300 s by default). The output is:

- the extracted data, when the job succeeded and **Output** is *Extracted Data* (a list becomes one
  item per row);
- the whole job otherwise. A parked job carries `status: "awaiting_input"` with an `input_request`,
  or `status: "needs_attention"` with an `attention`, so the next nodes can decide who answers.

A failed job fails the node unless **Error on Failed Job** is off. A job still queued or running at
the timeout fails the node with its last state; raise the timeout or pick it up later with the Wait
operation or the trigger.

**Retries.** Every run sends an `Idempotency-Key` built from the execution, the node and the item,
so n8n's *Retry On Fail* never starts a second, billed job for the same item.

**AI agents.** The node can be used as a tool by n8n's AI Agent.

## Kaabist Trigger

Starts the workflow on the events you choose: a job succeeded, failed, was canceled, waits for
input or needs attention; a schedule found changed data or keeps failing; a program drifted; a fix
was proposed; a session expired; credits are low.

Activating the workflow registers a webhook endpoint in Kaabist; deactivating it deletes the
endpoint. Every delivery's `Kaab-Signature` is verified against the endpoint's secret before the
workflow runs, and a forged or stale delivery is refused with `401`.

| Option | Default | |
|---|---|---|
| Fetch Job | on | For job events, fetches the whole job so its data and input request reach the workflow. |
| Program | every program | Only events of this program. |
| Key Mode | both | Events of jobs run with live keys, test keys, or both. |

## Example: a login with a one-time code

1. **Kaabist** · Job · Run — the program logs in to a portal and parks with
   `status: "awaiting_input"` when the portal sends an SMS code.
2. **If** `{{ $json.status }}` is `awaiting_input`:
   - **Telegram** (or Slack, email) asks a person for the code and waits for the reply.
   - **Kaabist** · Job · Provide Input with Job ID `{{ $('Kaabist').item.json.id }}` and the reply
     as the value. The node waits for the job to finish.
3. **Google Sheets** appends the extracted rows.

## Compatibility

Built and tested against n8n 2.x (`n8n-workflow` 2.49) and Node.js 22 and 24. It has no runtime
dependencies.

## Resources

- [Kaabist n8n guide](https://docs.kaab.ist/guides/n8n)
- [Kaabist API reference](https://docs.kaab.ist/reference/api)
- [n8n community nodes](https://docs.n8n.io/integrations/community-nodes/)

## Development

```bash
npm install
npm run lint
npm run typecheck
npm test
npm run build
npm run dev   # n8n with this package on http://localhost:5678
```

Releases are published from GitHub Actions with npm provenance (`.github/workflows/publish.yml`):
run `npm run release` locally to bump the version, tag and push.

## License

[MIT](LICENSE.md)
