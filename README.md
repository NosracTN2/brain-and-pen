# Brain & Pen — Lumiverse Spindle extension

A cheap model thinks, your favorite model writes.

1. You send a message. Lumiverse builds the prompt with your preset, lore, persona and history like normal.
2. **Brain**: your planner connection (e.g. DeepSeek) reads that exact prompt and writes a short plan: situation, continuity facts, 3–6 beats, tone, things to avoid.
3. **Pen**: the plan is slipped into the prompt as a private note, and your active connection (e.g. Gemini) writes the reply with its own thinking turned down to minimal.

The savings come from the writer's **output**: thinking tokens are billed as output, so a 4k-token think+write turns into ~1k of just writing. Input goes up slightly (the plan is a few hundred tokens), but the planner is very cheap.

## Setup
1. Install (Extensions → Import Local with this folder at `data/extensions/brain_and_pen/repo/`, or from GitHub).
2. Grant permissions: **interceptor**, **generation**, **generation_parameters**.
3. Open the **Brain & Pen** drawer tab → pick your planner connection → flip it on.
4. Chat as normal with Gemini as your active connection. The drawer tab shows the latest plan, how long planning took and the planner's token use. The plan also appears in Prompt Breakdown as "Brain & Pen plan".

## Options
- **Planner thinking**: inherit / off / low / high.
- **What the planner reads**: full prompt, or trimmed to the last N chat messages.
- **Writer thinking**: leave / none / minimal / low. Works for OpenRouter and direct Google connections. Gemini's floor is "minimal".
- **Where the plan goes**: Auto (default) keeps the plan at the very end of the prompt so prompt caching keeps working; you can force a system note or appending to your last message.
- Skips Continue / Impersonate by default, never runs on dry runs, quiet generations, or when the planner is also the active connection.
- Editable planner prompt and writer note.

If the planner fails or times out (2-minute limit), the reply is written without a plan, so you're never stuck.
