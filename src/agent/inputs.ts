import type { Config } from "../config.ts";
import { reportProblems } from "../log.ts";
import { loadInstructions } from "../skills/skills.ts";
import { loadPrompts } from "./prompts.ts";

export async function loadInputs(config: Config) {
  const [loaded, instructions] = await Promise.all([
    loadPrompts(config.promptsDir),
    loadInstructions(config.skillsDir, config.country),
  ]);
  return { ...loaded, instructions };
}

export type Inputs = Awaited<ReturnType<typeof loadInputs>>;

export function reportInputProblems({ problems, instructions }: Inputs) {
  reportProblems("prompts.problems", problems);
  reportProblems("skills.problems", instructions.problems);
}
