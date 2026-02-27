import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { FunctionEmbedding } from './embeddingEngine';

export interface IndexMetadata {
    username: string;
    indexedAt: string;
    totalFunctions: number;
    totalRepos: number;
    repos: string[];
    provider: string;
}

export interface StoredIndex {
    metadata: IndexMetadata;
    embeddings: FunctionEmbedding[];
}

/**
 * Handles persistent storage of the function index to the VS Code global storage.
 * This allows the index to survive extension restarts.
 */
export class IndexStore {
    private storagePath: string;

    constructor(context: vscode.ExtensionContext) {
        this.storagePath = path.join(context.globalStorageUri.fsPath, 'index');
        // Ensure directory exists
        if (!fs.existsSync(this.storagePath)) {
            fs.mkdirSync(this.storagePath, { recursive: true });
        }
    }

    /**
     * Save the entire index to disk.
     */
    async save(username: string, embeddings: FunctionEmbedding[], provider: string): Promise<void> {
        const repos = [...new Set(embeddings.map(e => e.function.repo))];
        const metadata: IndexMetadata = {
            username,
            indexedAt: new Date().toISOString(),
            totalFunctions: embeddings.length,
            totalRepos: repos.length,
            repos,
            provider
        };

        const stored: StoredIndex = { metadata, embeddings };
        const filePath = this.getIndexPath(username);

        // Write to a temp file first, then rename (atomic write)
        const tmpPath = filePath + '.tmp';
        fs.writeFileSync(tmpPath, JSON.stringify(stored));
        fs.renameSync(tmpPath, filePath);
    }

    /**
     * Load a stored index from disk.
     */
    async load(username: string): Promise<StoredIndex | null> {
        const filePath = this.getIndexPath(username);
        if (!fs.existsSync(filePath)) {
            return null;
        }

        try {
            const data = fs.readFileSync(filePath, 'utf-8');
            return JSON.parse(data) as StoredIndex;
        } catch {
            return null;
        }
    }

    /**
     * Check if an index exists for a user.
     */
    exists(username: string): boolean {
        return fs.existsSync(this.getIndexPath(username));
    }

    /**
     * Delete a stored index.
     */
    async delete(username: string): Promise<void> {
        const filePath = this.getIndexPath(username);
        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
        }
    }

    /**
     * List all indexed users.
     */
    listUsers(): string[] {
        if (!fs.existsSync(this.storagePath)) { return []; }
        return fs.readdirSync(this.storagePath)
            .filter(f => f.endsWith('.json'))
            .map(f => f.replace('.json', ''));
    }

    /**
     * Get metadata for a stored index without loading all embeddings.
     */
    async getMetadata(username: string): Promise<IndexMetadata | null> {
        const stored = await this.load(username);
        return stored?.metadata || null;
    }

    private getIndexPath(username: string): string {
        return path.join(this.storagePath, `${username.toLowerCase()}.json`);
    }
}
