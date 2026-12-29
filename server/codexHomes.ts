// Which Codex homes this daemon's agents use.
import {
  type AccountHome,
  type CliFamily,
  discoverAccountHomes,
  type HomeSource,
} from "./instanceHomes.js";

const CODEX: CliFamily = {
  provider: "codex",
  variable: "CODEX_HOME",
  settingKey: "codexHome",
  defaultDirectory: ".codex",
};

/** Every Codex home with history to count, the default first. */
export async function codexAccountHomes(source: HomeSource) {
  return (await discoverCodexHomes(source)).homes;
}

export function discoverCodexHomes(source: HomeSource) {
  return discoverAccountHomes(CODEX, source);
}

const signInDirectories = (homes: readonly AccountHome[]) =>
  homes.flatMap(({ dir, cliLogin }) => (cliLogin ? [dir] : []));

/**
 * The homes whose CLI sign-in an account operation may use, the default first. A home that only API
 * key accounts select is left out; its history is still in `codexAccountHomes`.
 */
export async function codexHomes(source: HomeSource): Promise<string[]> {
  return signInDirectories(await codexAccountHomes(source));
}

/**
 * `codexHomes` for a reset-credit redemption, which is only safe when one sign-in matches the email:
 * throws rather than return a list that may miss a second one.
 */
export async function codexRedemptionHomes(source: HomeSource): Promise<string[]> {
  const { homes, complete } = await discoverCodexHomes(source);
  if (!complete) {
    throw new Error(
      "Could not list every Codex sign-in on this host. Check that the Paseo and ZeroSub account settings can be read, then try again.",
    );
  }
  return signInDirectories(homes);
}
