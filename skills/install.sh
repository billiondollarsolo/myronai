#!/usr/bin/env bash
# MyronAI Agent Skill installer.
# Detects installed AI agent tools and copies the skill into each one's directory.
#
# Usage:
#   curl -fsSL https://myronai.dev/install-skill | sh           # install everywhere
#   curl -fsSL https://myronai.dev/install-skill | sh -s -- --target claude  # one tool
#   ./install.sh --target cursor                                 # local install
#
# The skill is the same SKILL.md; only the install directory differs per tool.
set -euo pipefail

SKILL_NAME="myronai"
SKILL_DIR="$(cd "$(dirname "$0")" && pwd)/${SKILL_NAME}"

# Agent tool directories (global/user-level). Each tool reads only its own dir.
declare -a TARGETS=(
  "claude|Claude Code|~/.claude/skills"
  "codex|OpenAI Codex|~/.codex/skills"
  "cursor|Cursor|~/.cursor/skills"
  "opencode|OpenCode|~/.opencode/skills"
  "copilot|GitHub Copilot|~/.copilot/skills"
  "agents|ZCode / local agents|~/.agents/skills"
  "goose|Goose|~/.goose/skills"
)

# Parse --target flag
TARGET_FILTER=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --target) TARGET_FILTER="$2"; shift 2 ;;
    *) shift ;;
  esac
done

if [[ ! -f "${SKILL_DIR}/SKILL.md" ]]; then
  echo "Error: SKILL.md not found at ${SKILL_DIR}/SKILL.md"
  echo "If you ran this via curl, the skill files weren't included."
  echo "Clone the repo and run ./skills/install.sh instead, or copy SKILL.md manually."
  exit 1
fi

INSTALLED=0
echo "MyronAI Agent Skill Installer"
echo "============================="
echo ""

for entry in "${TARGETS[@]}"; do
  IFS='|' read -r id label dir <<< "$entry"
  expanded_dir="${dir/#\~/$HOME}"

  # Apply --target filter
  if [[ -n "$TARGET_FILTER" && "$id" != "$TARGET_FILTER" ]]; then
    continue
  fi

  # Check if the tool's config dir exists (heuristic: is the tool installed?)
  parent="$(dirname "$expanded_dir")"
  if [[ ! -d "$parent" ]]; then
    echo "  ⊘ ${label} — not detected (no ${parent})"
    continue
  fi

  # Create skills dir + copy
  mkdir -p "$expanded_dir"
  cp -R "${SKILL_DIR}" "${expanded_dir}/${SKILL_NAME}"
  echo "  ✓ ${label} — installed to ${expanded_dir}/${SKILL_NAME}/"
  INSTALLED=$((INSTALLED + 1))
done

echo ""
if [[ $INSTALLED -eq 0 ]]; then
  echo "No agent tools detected. Install at least one (Claude Code, Codex, Cursor, etc.)"
  echo "or copy SKILL.md manually to your tool's skills directory."
  echo ""
  echo "Skill source: ${SKILL_DIR}/SKILL.md"
  exit 1
fi

echo "✓ MyronAI skill installed into ${INSTALLED} tool(s)."
echo ""
echo "Next steps:"
echo "  1. Onboard an inbox:  curl -s -X POST \$MYRONAI_API_URL/v1/onboard -H 'content-type: application/json' -d '{}'"
echo "  2. Set MYRONAI_API_KEY and MYRONAI_API_URL from the response."
echo "  3. Ask your agent to send an email or read a verification code."
