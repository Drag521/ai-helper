# Assistant

This directory is the *brain* of your personal AI assistant. The
**model** (the "cortex") is a local LLM you train; this directory is
the **persona + memory + skills** you write. Together they make a
specific *you-shape* assistant that runs on your hardware.

## Layout

```
assistant/
├── persona/              ← who the assistant is (read by the agent every session)
│   ├── core.md           ← values, traits, operating rules, tone
│   └── goals.md         ← current project goals and priorities (your to-do list)
├── memory/               ← what the assistant has learned
│   └── log.md           ← dated append-only notes ("on 2026-12-16 user asked X, I did Y")
└── skills/               ← reusable task playbooks
    └── <name>/SKILL.md  ← one folder per skill (created via skill_manage)
```

## How it works

1. **Persona files** are read by the agent (`agent/ai-helper-agent.mjs`)
   at session start and injected into the model's system prompt.
   Edit `persona/core.md` or `persona/goals.md` and the assistant's
   behavior changes on the next task.

2. **Memory** is append-only. The assistant writes dated notes to
   `memory/log.md` after every task it completes. Over time this file
   becomes a record of everything it has done for you.

3. **Skills** are folders with a `SKILL.md` (YAML frontmatter +
   instructions). The agent discovers them via `skill_view` and loads
   them when a task matches. You can add new skills with
   `skill_manage` or hand-write the folder.

## Training the model

The model lives outside this directory, in a path set by the
`AI_HELPER_MODEL_DIR` env var (defaults to `~/ai-helper/assistant/models`
if unset). Typical workflow:

1. **Pick a base model.** For on-device (Termux), a small quantized
   model (Qwen2.5-1.5B-Instruct, Llama-3.2-1B, Phi-3.5) via llama.cpp
   works. For the VPS (8 GB RAM), you can run larger
   (Qwen2.5-7B-Instruct-Q4) on CPU or a small GPU.

2. **Fine-tune on your data.** Point at the `memory/` folder —
   the append-only log *is* your training corpus of what you actually
   ask for. LoRA adapters are cheap (a few hundred MB on the VPS).

3. **Serve it.** `llama.cpp` or `ollama` exposes an OpenAI-compatible
   endpoint on `127.0.0.1:11434`. The agent can talk to it over HTTP.

4. **Retrain weekly.** A `watchtower` watch that runs a fine-tune
   nightly and swaps in the new adapter if eval scores improve.

## The "teach, train, love" loop

- **Teach:** edit `persona/` files to change what the assistant
  believes.
- **Train:** fine-tune the model on `memory/log.md` to make it
  *predict* your requests better.
- **Love:** it is yours. It has no cloud, no telemetry, no API key.
  It runs on your phone, in your repo, on your VPS. Delete it any
  time by deleting the directory.
