import * as vscode from 'vscode';
import * as https from 'https';

export interface GitHubRepo {
    name: string;
    full_name: string;
    default_branch: string;
    language: string | null;
    size: number;
    fork: boolean;
}

export interface GitHubFile {
    path: string;
    type: string;
    sha: string;
    size: number;
    download_url: string | null;
}

export interface FileContent {
    path: string;
    content: string;
    repo: string;
    language: string;
}

/**
 * GitHub API client that fetches repositories and source code files
 * for a given GitHub user.
 */
export class GitHubClient {
    private token: string;
    private baseUrl = 'https://api.github.com';

    constructor(token: string) {
        this.token = token;
    }

    /**
     * Makes an authenticated GET request to the GitHub API.
     */
    private async request<T>(path: string): Promise<T> {
        return new Promise((resolve, reject) => {
            const url = new URL(path, this.baseUrl);
            const options: https.RequestOptions = {
                hostname: url.hostname,
                path: url.pathname + url.search,
                method: 'GET',
                headers: {
                    'User-Agent': 'GitHub-Code-Oracle-VSCode',
                    'Accept': 'application/vnd.github.v3+json',
                    ...(this.token ? { 'Authorization': `token ${this.token}` } : {})
                }
            };

            const req = https.request(options, (res) => {
                let data = '';
                res.on('data', (chunk) => { data += chunk; });
                res.on('end', () => {
                    if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
                        try {
                            resolve(JSON.parse(data));
                        } catch {
                            reject(new Error(`Failed to parse response: ${data.substring(0, 200)}`));
                        }
                    } else if (res.statusCode === 403) {
                        reject(new Error('GitHub API rate limit exceeded or token lacks permissions. Check your token.'));
                    } else if (res.statusCode === 404) {
                        reject(new Error(`Not found: ${path}`));
                    } else {
                        reject(new Error(`GitHub API error ${res.statusCode}: ${data.substring(0, 200)}`));
                    }
                });
            });

            req.on('error', reject);
            req.end();
        });
    }

    /**
     * Fetches raw file content from GitHub.
     */
    private async fetchRawContent(url: string): Promise<string> {
        return new Promise((resolve, reject) => {
            const parsedUrl = new URL(url);
            const options: https.RequestOptions = {
                hostname: parsedUrl.hostname,
                path: parsedUrl.pathname + parsedUrl.search,
                method: 'GET',
                headers: {
                    'User-Agent': 'GitHub-Code-Oracle-VSCode',
                    ...(this.token ? { 'Authorization': `token ${this.token}` } : {})
                }
            };

            const req = https.request(options, (res) => {
                // Handle redirects
                if (res.statusCode === 301 || res.statusCode === 302) {
                    const redirectUrl = res.headers.location;
                    if (redirectUrl) {
                        this.fetchRawContent(redirectUrl).then(resolve).catch(reject);
                        return;
                    }
                }

                let data = '';
                res.on('data', (chunk) => { data += chunk; });
                res.on('end', () => {
                    if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
                        resolve(data);
                    } else {
                        reject(new Error(`Failed to fetch content: ${res.statusCode}`));
                    }
                });
            });

            req.on('error', reject);
            req.end();
        });
    }

    /**
     * Lists all public repos for a GitHub user.
     */
    async listRepos(username: string, maxRepos: number = 20): Promise<GitHubRepo[]> {
        const allRepos: GitHubRepo[] = [];
        let page = 1;
        const perPage = 30;

        while (allRepos.length < maxRepos) {
            const repos = await this.request<GitHubRepo[]>(
                `/users/${username}/repos?per_page=${perPage}&page=${page}&sort=updated&type=owner`
            );

            if (repos.length === 0) { break; }

            // Filter out forks, keep source repos
            const sourceRepos = repos.filter(r => !r.fork);
            allRepos.push(...sourceRepos);
            page++;

            if (repos.length < perPage) { break; }
        }

        return allRepos.slice(0, maxRepos);
    }

    /**
     * Fetches the file tree of a repository using the Git Trees API (recursive).
     */
    async getRepoTree(owner: string, repo: string, branch: string): Promise<GitHubFile[]> {
        try {
            const tree = await this.request<{ tree: GitHubFile[] }>(
                `/repos/${owner}/${repo}/git/trees/${branch}?recursive=1`
            );
            return tree.tree.filter(f => f.type === 'blob');
        } catch {
            return [];
        }
    }

    /**
     * Fetches the content of a specific file from a repo.
     */
    async getFileContent(owner: string, repo: string, path: string): Promise<string> {
        const response = await this.request<{ content: string; encoding: string; download_url: string }>(
            `/repos/${owner}/${repo}/contents/${path}`
        );

        if (response.encoding === 'base64') {
            return Buffer.from(response.content, 'base64').toString('utf-8');
        }

        // Fallback to raw download
        if (response.download_url) {
            return this.fetchRawContent(response.download_url);
        }

        return response.content;
    }

    /**
     * Fetches all code files from all repos of a user, filtered by extension.
     * Returns parsed file contents with metadata.
     */
    async fetchAllCode(
        username: string,
        maxRepos: number,
        extensions: string[],
        progress?: vscode.Progress<{ message?: string; increment?: number }>
    ): Promise<FileContent[]> {
        const files: FileContent[] = [];

        progress?.report({ message: 'Fetching repository list...' });
        const repos = await this.listRepos(username, maxRepos);
        const totalRepos = repos.length;

        for (let i = 0; i < repos.length; i++) {
            const repo = repos[i];
            progress?.report({
                message: `Scanning ${repo.name} (${i + 1}/${totalRepos})...`,
                increment: (1 / totalRepos) * 50
            });

            try {
                const tree = await this.getRepoTree(username, repo.name, repo.default_branch);
                const codeFiles = tree.filter(f => {
                    const ext = '.' + f.path.split('.').pop()?.toLowerCase();
                    return extensions.includes(ext) && f.size < 500000; // Skip files > 500KB
                });

                // Limit files per repo to avoid rate limiting
                const filesToFetch = codeFiles.slice(0, 50);

                for (const file of filesToFetch) {
                    try {
                        const content = await this.getFileContent(username, repo.name, file.path);
                        const lang = this.detectLanguage(file.path);
                        files.push({
                            path: file.path,
                            content,
                            repo: repo.name,
                            language: lang
                        });
                    } catch {
                        // Skip files that can't be fetched (binary, too large, etc.)
                        continue;
                    }
                }

                // Small delay to be nice to GitHub's API
                await this.delay(100);
            } catch {
                continue;
            }
        }

        return files;
    }

    private detectLanguage(filePath: string): string {
        const ext = filePath.split('.').pop()?.toLowerCase() || '';
        const langMap: Record<string, string> = {
            'js': 'javascript', 'jsx': 'javascript',
            'ts': 'typescript', 'tsx': 'typescript',
            'py': 'python', 'java': 'java',
            'go': 'go', 'rs': 'rust',
            'cpp': 'cpp', 'c': 'c', 'h': 'c',
            'cs': 'csharp', 'rb': 'ruby',
            'php': 'php', 'swift': 'swift', 'kt': 'kotlin'
        };
        return langMap[ext] || ext;
    }

    private delay(ms: number): Promise<void> {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}
