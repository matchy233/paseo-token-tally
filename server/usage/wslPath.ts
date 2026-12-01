/** The Windows path a WSL drive mount (`/mnt/<drive>/...`) stands for; any other path is unchanged. */
export function windowsPathOfWsl(path: string): string {
  const mount = /^\/mnt\/([a-zA-Z])(?:\/(.*))?$/.exec(path);
  if (mount === null) return path;
  const [, drive = "", rest = ""] = mount;
  return `${drive.toUpperCase()}:\\${rest.replaceAll("/", "\\")}`;
}
