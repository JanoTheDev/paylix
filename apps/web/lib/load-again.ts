/**
 * Fetches a part of a page, and again when the connection drops, as it does when a
 * phone changes networks. React keeps the first failure and the whole page is lost.
 */
export async function loadAgain<T>(load: () => Promise<T>): Promise<T> {
  for (const wait of [300, 1000, 3000]) {
    try {
      return await load();
    } catch {
      await new Promise((done) => setTimeout(done, wait));
    }
  }
  return load();
}
