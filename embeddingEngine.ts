import * as https from 'https';
import { ParsedFunction } from './functionParser';

export interface FunctionEmbedding {
    /** The parsed function metadata */
    function: ParsedFunction;
    /** The embedding vector */
    vector: number[];
}

/**
 * Manages embeddings for function search.
 * Supports two modes:
 *   - "openai": Uses OpenAI's text-embedding-3-small model
 *   - "local": Uses a built-in TF-IDF + character n-gram approach (no API needed)
 */
export class EmbeddingEngine {
    private provider: 'openai' | 'local';
    private apiKey: string;
    private vocabulary: Map<string, number> = new Map();
    private idfScores: Map<string, number> = new Map();
    private vocabBuilt = false;

    constructor(provider: 'openai' | 'local' = 'local', apiKey: string = '') {
        this.provider = provider;
        this.apiKey = apiKey;
    }

    /**
     * Generate embeddings for a batch of functions.
     */
    async embedFunctions(
        functions: ParsedFunction[],
        onProgress?: (done: number, total: number) => void
    ): Promise<FunctionEmbedding[]> {
        if (this.provider === 'openai' && this.apiKey) {
            return this.embedWithOpenAI(functions, onProgress);
        }
        return this.embedWithLocal(functions, onProgress);
    }

    /**
     * Generate embedding for a single query string.
     */
    async embedQuery(query: string): Promise<number[]> {
        if (this.provider === 'openai' && this.apiKey) {
            return this.getOpenAIEmbedding(query);
        }
        return this.getLocalEmbedding(query);
    }

    /**
     * Compute cosine similarity between two vectors.
     */
    cosineSimilarity(a: number[], b: number[]): number {
        if (a.length !== b.length) { return 0; }

        let dotProduct = 0;
        let normA = 0;
        let normB = 0;

        for (let i = 0; i < a.length; i++) {
            dotProduct += a[i] * b[i];
            normA += a[i] * a[i];
            normB += b[i] * b[i];
        }

        const denominator = Math.sqrt(normA) * Math.sqrt(normB);
        if (denominator === 0) { return 0; }

        return dotProduct / denominator;
    }

    /**
     * Find the top-k most similar functions to a query.
     */
    async findSimilar(
        query: string,
        embeddings: FunctionEmbedding[],
        topK: number = 5,
        threshold: number = 0.3
    ): Promise<Array<{ function: ParsedFunction; score: number }>> {
        const queryVector = await this.embedQuery(query);

        const scored = embeddings.map(e => ({
            function: e.function,
            score: this.cosineSimilarity(queryVector, e.vector)
        }));

        // Also do fuzzy name matching and boost scores
        const queryLower = query.toLowerCase();
        const queryWords = this.tokenize(query);

        for (const item of scored) {
            const nameLower = item.function.name.toLowerCase();
            const nameWords = this.tokenize(item.function.name);

            // Exact substring match bonus
            if (nameLower.includes(queryLower) || queryLower.includes(nameLower)) {
                item.score += 0.3;
            }

            // Word overlap bonus
            const commonWords = queryWords.filter(w => nameWords.includes(w));
            if (commonWords.length > 0) {
                item.score += 0.15 * (commonWords.length / Math.max(queryWords.length, nameWords.length));
            }

            // Edit distance bonus for short names
            if (query.length > 3 && item.function.name.length > 3) {
                const editSim = 1 - (this.levenshtein(queryLower, nameLower) / Math.max(queryLower.length, nameLower.length));
                if (editSim > 0.6) {
                    item.score += editSim * 0.2;
                }
            }
        }

        return scored
            .filter(s => s.score >= threshold)
            .sort((a, b) => b.score - a.score)
            .slice(0, topK);
    }

    // ─── OpenAI Embedding ───────────────────────────────────────────────

    private async embedWithOpenAI(
        functions: ParsedFunction[],
        onProgress?: (done: number, total: number) => void
    ): Promise<FunctionEmbedding[]> {
        const results: FunctionEmbedding[] = [];
        const batchSize = 20; // OpenAI allows batch embedding

        for (let i = 0; i < functions.length; i += batchSize) {
            const batch = functions.slice(i, i + batchSize);
            const texts = batch.map(f => f.semanticText.substring(0, 8000));

            try {
                const vectors = await this.getOpenAIEmbeddingBatch(texts);
                for (let j = 0; j < batch.length; j++) {
                    results.push({
                        function: batch[j],
                        vector: vectors[j]
                    });
                }
            } catch (error) {
                // Fall back to local for failed batches
                for (const func of batch) {
                    results.push({
                        function: func,
                        vector: this.getLocalEmbedding(func.semanticText)
                    });
                }
            }

            onProgress?.(Math.min(i + batchSize, functions.length), functions.length);
        }

        return results;
    }

    private async getOpenAIEmbedding(text: string): Promise<number[]> {
        const vectors = await this.getOpenAIEmbeddingBatch([text]);
        return vectors[0];
    }

    private async getOpenAIEmbeddingBatch(texts: string[]): Promise<number[][]> {
        return new Promise((resolve, reject) => {
            const body = JSON.stringify({
                model: 'text-embedding-3-small',
                input: texts
            });

            const options: https.RequestOptions = {
                hostname: 'api.openai.com',
                path: '/v1/embeddings',
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${this.apiKey}`,
                    'Content-Length': Buffer.byteLength(body)
                }
            };

            const req = https.request(options, (res) => {
                let data = '';
                res.on('data', (chunk) => { data += chunk; });
                res.on('end', () => {
                    try {
                        const parsed = JSON.parse(data);
                        if (parsed.error) {
                            reject(new Error(parsed.error.message));
                            return;
                        }
                        const vectors = parsed.data
                            .sort((a: any, b: any) => a.index - b.index)
                            .map((d: any) => d.embedding);
                        resolve(vectors);
                    } catch {
                        reject(new Error(`Failed to parse OpenAI response`));
                    }
                });
            });

            req.on('error', reject);
            req.write(body);
            req.end();
        });
    }

    // ─── Local TF-IDF + N-gram Embedding ────────────────────────────────

    private embedWithLocal(
        functions: ParsedFunction[],
        onProgress?: (done: number, total: number) => void
    ): Promise<FunctionEmbedding[]> {
        // Build vocabulary from all functions
        if (!this.vocabBuilt) {
            this.buildVocabulary(functions.map(f => f.semanticText));
        }

        const results: FunctionEmbedding[] = [];
        for (let i = 0; i < functions.length; i++) {
            results.push({
                function: functions[i],
                vector: this.getLocalEmbedding(functions[i].semanticText)
            });
            onProgress?.(i + 1, functions.length);
        }

        return Promise.resolve(results);
    }

    /**
     * Builds a TF-IDF vocabulary from all documents.
     */
    private buildVocabulary(documents: string[]) {
        const docFreq = new Map<string, number>();
        const allTokens = new Set<string>();

        for (const doc of documents) {
            const tokens = new Set(this.tokenizeForEmbedding(doc));
            for (const token of tokens) {
                docFreq.set(token, (docFreq.get(token) || 0) + 1);
                allTokens.add(token);
            }
        }

        // Build vocabulary: select top tokens by document frequency
        const maxVocab = 2048;
        const sortedTokens = Array.from(allTokens)
            .map(t => ({ token: t, df: docFreq.get(t) || 0 }))
            .filter(t => t.df >= 1) // Must appear in at least 1 doc
            .sort((a, b) => b.df - a.df)
            .slice(0, maxVocab);

        this.vocabulary.clear();
        this.idfScores.clear();

        sortedTokens.forEach((t, idx) => {
            this.vocabulary.set(t.token, idx);
            this.idfScores.set(t.token, Math.log((documents.length + 1) / (t.df + 1)) + 1);
        });

        this.vocabBuilt = true;
    }

    /**
     * Creates a TF-IDF vector for a given text.
     */
    private getLocalEmbedding(text: string): number[] {
        const vectorSize = Math.max(this.vocabulary.size, 256);
        const vector = new Array(vectorSize).fill(0);
        const tokens = this.tokenizeForEmbedding(text);

        // Count term frequencies
        const tf = new Map<string, number>();
        for (const token of tokens) {
            tf.set(token, (tf.get(token) || 0) + 1);
        }

        // Build TF-IDF vector
        for (const [token, count] of tf) {
            const idx = this.vocabulary.get(token);
            if (idx !== undefined) {
                const idf = this.idfScores.get(token) || 1;
                vector[idx] = (count / tokens.length) * idf;
            } else {
                // Hash unknown tokens to a position (allows matching novel queries)
                const hashIdx = this.hashString(token) % vectorSize;
                vector[hashIdx] += 0.1;
            }
        }

        // Add character n-gram features (helps with typos and similar names)
        const ngrams = this.characterNgrams(text, 3);
        for (const ng of ngrams) {
            const hashIdx = this.hashString(ng) % vectorSize;
            vector[hashIdx] += 0.05;
        }

        // L2 normalize
        const norm = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0));
        if (norm > 0) {
            for (let i = 0; i < vector.length; i++) {
                vector[i] /= norm;
            }
        }

        return vector;
    }

    /**
     * Tokenizes text for embedding: splits camelCase, snake_case, and normal words.
     */
    private tokenizeForEmbedding(text: string): string[] {
        return text
            .replace(/([a-z])([A-Z])/g, '$1 $2') // camelCase split
            .replace(/[_\-./\\:;,(){}[\]<>'"!@#$%^&*+=|~`?]/g, ' ') // symbols to spaces
            .toLowerCase()
            .split(/\s+/)
            .filter(t => t.length >= 2);
    }

    /**
     * Tokenizes a function name for word-level comparison.
     */
    private tokenize(name: string): string[] {
        return name
            .replace(/([a-z])([A-Z])/g, '$1 $2')
            .replace(/_/g, ' ')
            .toLowerCase()
            .split(/\s+/)
            .filter(t => t.length >= 2);
    }

    /**
     * Generate character n-grams for fuzzy matching.
     */
    private characterNgrams(text: string, n: number): string[] {
        const cleaned = text.toLowerCase().replace(/[^a-z0-9]/g, '');
        const ngrams: string[] = [];
        for (let i = 0; i <= cleaned.length - n; i++) {
            ngrams.push(cleaned.substring(i, i + n));
        }
        return ngrams;
    }

    /**
     * Simple string hash function for distributing unknown tokens.
     */
    private hashString(str: string): number {
        let hash = 0;
        for (let i = 0; i < str.length; i++) {
            const char = str.charCodeAt(i);
            hash = ((hash << 5) - hash) + char;
            hash |= 0; // Convert to 32-bit integer
        }
        return Math.abs(hash);
    }

    /**
     * Levenshtein edit distance for fuzzy name matching.
     */
    private levenshtein(a: string, b: string): number {
        const matrix: number[][] = [];

        for (let i = 0; i <= a.length; i++) {
            matrix[i] = [i];
        }
        for (let j = 0; j <= b.length; j++) {
            matrix[0][j] = j;
        }

        for (let i = 1; i <= a.length; i++) {
            for (let j = 1; j <= b.length; j++) {
                const cost = a[i - 1] === b[j - 1] ? 0 : 1;
                matrix[i][j] = Math.min(
                    matrix[i - 1][j] + 1,
                    matrix[i][j - 1] + 1,
                    matrix[i - 1][j - 1] + cost
                );
            }
        }

        return matrix[a.length][b.length];
    }
}
