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

## 5. Train (fine-tune on your own data)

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
