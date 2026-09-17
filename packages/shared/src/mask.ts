export function maskUsername(username: string | null | undefined): string | null {
  if (!username) return null;
  return username.length <= 1 ? `${username}***` : `${username[0]}***`;
}
