type RepoMemory = { project: string; dbPath: string };

export function resolveRepoMemory(cwd: string): Promise<RepoMemory>;
export function requireRepoMemory(cwd: string): Promise<RepoMemory>;
