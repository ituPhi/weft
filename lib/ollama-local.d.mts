export function localOllama(
  endpoint: string,
  name: string,
  purpose: "inference" | "embedding",
): {
  installedDigest(): Promise<string>;
  verify(expected?: string): Promise<string>;
  requireUnchanged(digest: string): Promise<void>;
  matchesModel(value: unknown): boolean;
  chat(body: object): Promise<unknown>;
  embed(input: string[]): Promise<unknown>;
};
