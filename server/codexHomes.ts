// Which Codex homes this daemon's agents use.
import { accountHomes, type CliFamily, type HomeSource } from "./instanceHomes.js";

const CODEX: CliFamily = {
  provider: "codex",
  variable: "CODEX_HOME",
  settingKey: "codexHome",
  defaultDirectory: ".codex",
};

/** Every Codex home with history to count, the default first. */
export function codexAccountHomes(source: HomeSource) {
  return accountHomes(CODEX, source);
}

/**
 * The homes whose CLI sign-in an account operation may use, the default first. A home that only API
 * key accounts select is left out; its history is still in `codexAccountHomes`.
 */
export async function codexHomes(source: HomeSource): Promise<string[]> {
  return (await codexAccountHomes(source)).flatMap(({ dir, cliLogin }) => (cliLogin ? [dir] : []));
}
