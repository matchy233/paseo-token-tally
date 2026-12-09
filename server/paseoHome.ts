import * as NodePath from "node:path";

/** Plugin processes inherit the daemon's environment, `PASEO_HOME` included. */
export function paseoHome(environment: NodeJS.ProcessEnv, home: string): string {
  const configured = environment["PASEO_HOME"]?.trim();
  if (!configured) return NodePath.join(home, ".paseo");
  return configured.replace(/^~(?=$|[\\/])/, () => home);
}
