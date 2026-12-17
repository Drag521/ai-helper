# Local Model — Ollama Quick Start

The assistant needs a brain. The easiest zero-friction path is
**[Ollama](https://ollama.com)**: one binary, pulls quantized models,
serves an OpenAI-compatible endpoint at `127.0.0.1:11434`. Works on the
phone (Termux) and the VPS.

## 1. Install Ollama

**VPS (Debian/Ubuntu, 8 GB free tier — ideal):**

```bash
curl -fsSL https://ollama.com/install.sh | sh
systemctl enable --now ollama
```

**Phone (Termux, 4–6 GB free RAM):**

```bash
pkg install ollama      # or build from source if no Termux package
mkdir -p ~/.ollama
~/.ollama/ollama serve &
```

> Termux's Ollama build is CPU-only and slow for >3B models. On the phone,
> stick to **≤3B** (llama3.2:1b, qwen2.5:1.5b). The VPS handles **7B–14B**.

## 2. Pull a model

```bash
# Phone (small, fast):
ollama pull llama3.2:1b

# VPS (better, still fits in 8 GB):
ollama pull qwen2.5:7b-instruct-q4_K_M
```

## 3. Point the agent at it

On the same machine (phone or VPS) where the agent runs:

```bash
export AI_HELPER_MODEL_ENDPOINT=http://127.0.0.1:11434/v1
export AI_HELPER_MODEL_NAME=llama3.2:1b        # or qwen2.5:7b-instruct-q4_K_M
export AI_HELPER_PERSONA_DIR=$PWD/assistant/persona
export AI_HELPER_MEMORY_DIR=$PWD/assistant/memory
export AI_HELPER_MODEL_MAX_TOKENS=1024

node agent/ai-helper-agent.mjs --capabilities   # should now show caps.assistant
node agent/ai-helper-agent.mjs --hub http://127.0.0.1:13000 --name vps
```

Persist the env in `~/.ai-helper-agent.env` (source it from
`hub/start-all.sh` or the systemd unit) so it survives reboots.

## 4. Test the round-trip

With the hub running on `:13000`:

```bash
curl -s -X POST http://127.0.0.1:13000/api/tasks \
  -H "Content-Type: application/json" \
  -H "x-hub-token: $AI_HELPER_HUB_TOKEN" \
  -d '{"intent":"assistant_ask","params":{"question":"Summarize my current goals in 3 bullets."}}'

# Watch the task flip queued → success on the node
curl -s http://127.0.0.1:13000/api/nodes
```

The answer comes back shaped by `persona/core.md` (tone, honesty, compactness)
and `memory/log.md` (recent context). Edit those files and the next answer
changes — that's the "teach" loop.

## 5b. Free cloud alternative: OpenRouter (no hardware)

If you don't want to run a local model, the agent can call a **free cloud
model** instead — no Ollama, no GPU, no download. The recommended free model
is **`meta/muse-ember-1.1:free`** on [OpenRouter](https://openrouter.ai):

| Fact | Value |
|---|---|
| Provider | OpenRouter (single API key, OpenAI-compatible) |
| Model | `meta/muse-ember-1.1:free` (lightweight execution model, agent-tuned) |
| Context | 1,048,576 tokens (1M) |
| Cost | **$0** — free `:free` route |
| Free cap | **~20 requests/day** without a credit balance; ~500/day after a one-time $10 credit top-up (raises the cap, not a recurring charge) |
| Input types | text, images, PDFs, audio, video (multimodal) |
| Output | text |
| Best for | high-volume coding/agent subtasks, document processing, chat |

> **Why this model for *your* "heavy demands":** it's Meta's execution
> model — built for the exact pattern of "agent repeats steps all day."
> 1M context means it can hold your whole `assistant/memory/log.md` +
> `persona/goals.md` + a long task in one shot. Pair it with a bigger
> model (e.g. `meta/muse-wonder:free` or `meta/muse-spark:free` when
> available) for deep reasoning by changing `AI_HELPER_MODEL_NAME`.

### Setup (one env var, no install)

On the phone (or VPS) where the agent runs:

```bash
export AI_HELPER_OPENROUTER_KEY=<your free OpenRouter key>
# optional overrides:
export AI_HELPER_OPENROUTER_ENDPOINT=https://openrouter.ai/api/v1   # default
export AI_HELPER_MODEL_NAME=meta/muse-ember-1.1:free                # default when key set
export AI_HELPER_MODEL_MAX_TOKENS=1024

node agent/ai-helper-agent.mjs --capabilities
# caps.assistant.mode = "openrouter", cloud = true
```

Get the free key at [openrouter.ai/keys](https://openrouter.ai/keys) (sign
in with GitHub, click "Create Key," no card needed). **The key is read from
the environment only — it is never logged or written to disk.** Persist it
in `~/.ai-helper-agent.env` (chmod 600) and source it from
`hub/start-all.sh` or the systemd unit.

### Routing priority (what the agent picks)

1. `AI_HELPER_OPENROUTER_KEY` set → **free cloud** (OpenRouter, `muse-ember-1.1:free`)
2. else `AI_HELPER_MODEL_ENDPOINT` set → **local** (Ollama / llama-server / LM Studio)
3. else `AI_HELPER_MODEL_DIR` set → llama.cpp weights (not wired yet)

So on the phone you can have the **free cloud model as the default brain**
(always-on, 1M context, zero hardware) and fall back to a small local model
when offline. On the VPS you can run Ollama for private/local inference and
still have OpenRouter as the high-power option.

### Free-model fallback list (all OpenRouter `:free`, no card)

When `muse-ember-1.1` is rate-limited, swap `AI_HELPER_MODEL_NAME` to one of:

- `meta/muse-spark-open:free` — bigger, better reasoning
- `qwen/qwen2.5:free` — strong general chat
- `google/gemini-2.0-flash-001:free` — fast, multimodal
- `mistralai/mistral-small-3.1-24b:free` — good at code

All are OpenAI-compatible; only the model id changes.

## 6. Train (fine-tune on your own data)

`assistant/memory/log.md` *is* your training corpus. A weekly LoRA pass:

```bash
# On the VPS, with a GPU or enough CPU time:
git lfs pull   # if you keep adapters in LFS
# Point a fine-tune script at assistant/memory/log.md + assistant/persona/
# Output: a new adapter, served as "assistant-ft" in Ollama
ollama create assistant-ft -f Modelfin.txt   # or use axolotl/llama-factory
```

Swap `AI_HELPER_MODEL_NAME=assistant-ft` and the assistant now *predicts*
your requests from its own history. Start small (1 epoch on the last
month of log), grow as the log fills.

## 6. Love (ownership, privacy, deletion)

- No cloud. No telemetry. No API key. Everything in `assistant/` +
  `~/.ollama` is yours on your hardware.
- `rm -rf ~/.ollama` and the model is gone. `rm -rf assistant/` and the
  persona/memory is gone. The assistant *is* the files.
- The only network call the assistant makes is to `127.0.0.1:11434`
  (local) — never to a provider. Verify with `strace -e trace=network`
  if you want proof.
