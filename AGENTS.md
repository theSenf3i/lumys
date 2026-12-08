# AGENTS.md - Lumyns - Another World

## Knowledge Graph Workflow (Mandatory)

- Always check `graphify-out/graph.json` first (`def`, `callers`, `callees`, `graphify query`) before doing broad raw file searches across `src/`.
- After completing any stage or change in `src/`, run `/graphify C:\Users\arthu\.gemini\antigravity\scratch\lumyns-another-world\src --update --no-viz` so the knowledge graph stays synchronized for future sessions.
- Keep `graphify-out/` listed in `.gitignore` and never commit generated graph artifacts to GitHub.
