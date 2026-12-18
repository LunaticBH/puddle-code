/**
 * The `client` key a search controller sends with each of its requests
 * (memory and history M11a): a newer search with the same key supersedes its
 * own older one on the host, and never another field's. 16 random bytes in
 * URL-safe base64 with no padding, 22 characters, within the route's 32.
 */
export function newClientKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
