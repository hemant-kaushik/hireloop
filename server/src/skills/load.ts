// 045: skill files live in .claude/skills/<name>/ so you can also run them by hand in Claude Code.
// The server sends the same text: SKILL.md without its frontmatter, or another file of the skill as is.

import { readFileSync } from "node:fs";
import path from "node:path";
import { ROOT_DIR } from "../config.js";

export const SKILLS_DIR = path.join(ROOT_DIR, ".claude", "skills");
const cache = new Map<string, string>();

/** A skill's instructions. Throws (at import time for the prompts that use it) if the file is missing. */
export function loadSkill(name: string, file = "SKILL.md"): string {
  const key = `${name}/${file}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const p = path.join(SKILLS_DIR, name, file);
  let text: string;
  try {
    text = readFileSync(p, "utf8");
  } catch {
    throw new Error(`Skill file missing: ${path.relative(ROOT_DIR, p)}`);
  }
  const body = text.replace(/\r\n/g, "\n").replace(/^---\n[\s\S]*?\n---\n/, "").trim();
  if (!body) throw new Error(`Skill file is empty: ${path.relative(ROOT_DIR, p)}`);
  cache.set(key, body);
  return body;
}
