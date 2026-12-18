/**
 * A request's query string from its values, for the past-chat requests (the
 * archive's and the search's). Every value that is not `undefined` is written,
 * so a caller leaves a field out by passing `undefined`, never `null`.
 */
export function search(values: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}
