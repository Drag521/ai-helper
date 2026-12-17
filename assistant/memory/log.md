# Assistant Memory Log

> Append-only record of what the assistant has done and learned. Newest at
> the bottom. The agent's `assistant_ask` intent appends here automatically.
> Edit freely; the model re-reads the last ~20 KB on every session.

## [seed] 2026-12-16

- Assistant skeleton created: `assistant/persona/core.md` (values + rules),
  `assistant/persona/goals.md` (current priorities), `assistant/memory/`
  (this log), `assistant/skills/` (to be populated via `skill_manage`).
- Agent now advertises 5 assistant intents when a model is configured:
  `assistant_ask`, `assistant_status`, `assistant_summarize`,
  `assistant_plan`, `assistant_auditor`.
- Model hookup: set `AI_HELPER_MODEL_ENDPOINT` (Ollama / llama-server /
  LM Studio, OpenAI-compatible) and `AI_HELPER_MODEL_NAME`. Persona +
  memory are auto-injected from `assistant/` dirs.
- Next: pick the base model (phone ≤3B vs VPS ≤7B), start Ollama, wire
  the first `assistant_ask` round-trip, then add a watchtower watch that
  runs `assistant_auditor` weekly.
