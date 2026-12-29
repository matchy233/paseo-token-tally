// Which Claude config directories this daemon's agents use.
import {
  accountHomes,
  type CliFamily,
  type HomeSource,
  type ProviderConfigClient,
} from "./instanceHomes.js";

export type { ProviderConfigClient };

const CLAUDE: CliFamily = {
  provider: "claude",
  variable: "CLAUDE_CONFIG_DIR",
  settingKey: "configDir",
  defaultDirectory: ".claude",
};

/** Every Claude config directory with history to count, the default first. */
export async function claudeHistoryHomes(source: HomeSource): Promise<string[]> {
  return (await accountHomes(CLAUDE, source)).map(({ dir }) => dir);
}

/**
 * The directories whose CLI sign-in an account operation may use, the default first. A directory
 * that only API key or token accounts select is left out.
 */
export async function claudeHomes(source: HomeSource): Promise<string[]> {
  return (await accountHomes(CLAUDE, source)).flatMap(({ dir, cliLogin }) =>
    cliLogin ? [dir] : [],
  );
}
