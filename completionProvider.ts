import * as vscode from 'vscode';
import { EmbeddingEngine, FunctionEmbedding } from './embeddingEngine';
import { ParsedFunction } from './functionParser';

/**
 * VS Code Completion Provider that suggests functions from the indexed GitHub repos.
 * Triggers as you type function names and provides inline code completions.
 */
export class OracleCompletionProvider implements vscode.CompletionItemProvider {
    private embeddings: FunctionEmbedding[] = [];
    private engine: EmbeddingEngine;
    private maxSuggestions: number;
    private threshold: number;
    private debounceTimer: NodeJS.Timeout | undefined;

    constructor(engine: EmbeddingEngine) {
        this.engine = engine;
        const config = vscode.workspace.getConfiguration('githubCodeOracle');
        this.maxSuggestions = config.get('maxSuggestions', 5);
        this.threshold = config.get('similarityThreshold', 0.65);
    }

    /**
     * Update the embeddings used for suggestions.
     */
    setEmbeddings(embeddings: FunctionEmbedding[]) {
        this.embeddings = embeddings;
    }

    /**
     * Called by VS Code when completions are requested.
     */
    async provideCompletionItems(
        document: vscode.TextDocument,
        position: vscode.Position,
        token: vscode.CancellationToken,
        context: vscode.CompletionContext
    ): Promise<vscode.CompletionItem[] | null> {
        if (this.embeddings.length === 0) { return null; }

        // Get the current word being typed
        const lineText = document.lineAt(position.line).text;
        const linePrefix = lineText.substring(0, position.character);

        // Extract the current identifier being typed
        const identifierMatch = linePrefix.match(/[\w.]*(\w{3,})$/);
        if (!identifierMatch) { return null; }

        const query = identifierMatch[1];
        if (query.length < 3) { return null; } // Need at least 3 chars

        try {
            const results = await this.engine.findSimilar(
                query,
                this.embeddings,
                this.maxSuggestions,
                this.threshold
            );

            if (results.length === 0) { return null; }

            return results.map((result, index) => {
                return this.createCompletionItem(result.function, result.score, index, query);
            });
        } catch {
            return null;
        }
    }

    /**
     * Creates a VS Code completion item from a matched function.
     */
    private createCompletionItem(
        func: ParsedFunction,
        score: number,
        sortIndex: number,
        query: string
    ): vscode.CompletionItem {
        // Use the function name as the label
        const item = new vscode.CompletionItem(
            func.name,
            vscode.CompletionItemKind.Function
        );

        // Sort order: prefix with index to maintain our ranking
        item.sortText = `0${sortIndex}`;

        // Filter text: match against what the user typed
        item.filterText = `${query} ${func.name}`;

        // The actual code to insert
        item.insertText = new vscode.SnippetString(this.buildInsertSnippet(func));

        // Rich detail panel
        item.detail = `⚡ ${func.repo}/${func.filePath} (${Math.round(score * 100)}% match)`;

        // Documentation with full function body
        const docs = new vscode.MarkdownString();
        docs.isTrusted = true;
        docs.supportHtml = true;

        docs.appendMarkdown(`### 🔮 GitHub Code Oracle\n\n`);
        docs.appendMarkdown(`**Source:** \`${func.repo}/${func.filePath}:${func.lineNumber}\`\n\n`);

        if (func.className) {
            docs.appendMarkdown(`**Class:** \`${func.className}\`\n\n`);
        }

        if (func.docstring) {
            docs.appendMarkdown(`**Documentation:**\n${func.docstring}\n\n`);
        }

        docs.appendMarkdown(`**Match Score:** ${Math.round(score * 100)}%\n\n`);
        docs.appendMarkdown(`---\n\n`);
        docs.appendCodeblock(func.body, func.language);

        item.documentation = docs;

        // Mark as from our extension
        item.label = {
            label: func.name,
            description: `📦 ${func.repo}`,
            detail: ` (${Math.round(score * 100)}%)`
        };

        return item;
    }

    /**
     * Builds a snippet string for the function insertion.
     * Includes the full function body with proper formatting.
     */
    private buildInsertSnippet(func: ParsedFunction): string {
        // For the insert, we provide the complete function body
        // User can TAB through parameters
        const body = func.body;

        // Try to create a callable snippet: functionName(${1:param1}, ${2:param2})
        if (func.params) {
            const params = func.params.split(',').map((p, i) => {
                const cleaned = p.trim().split(/[:\s=]/)[0].trim();
                return `\${${i + 1}:${cleaned}}`;
            });
            return `${func.name}(${params.join(', ')})`;
        }

        return `${func.name}()`;
    }

    /**
     * Resolve provides additional details for a completion item when selected.
     */
    async resolveCompletionItem(
        item: vscode.CompletionItem,
        token: vscode.CancellationToken
    ): Promise<vscode.CompletionItem> {
        return item;
    }
}

/**
 * Inline completion provider for ghost-text style suggestions.
 * Shows the full function body as ghost text as you type.
 */
export class OracleInlineCompletionProvider implements vscode.InlineCompletionItemProvider {
    private embeddings: FunctionEmbedding[] = [];
    private engine: EmbeddingEngine;
    private threshold: number;

    constructor(engine: EmbeddingEngine) {
        this.engine = engine;
        const config = vscode.workspace.getConfiguration('githubCodeOracle');
        this.threshold = config.get('similarityThreshold', 0.65);
    }

    setEmbeddings(embeddings: FunctionEmbedding[]) {
        this.embeddings = embeddings;
    }

    async provideInlineCompletionItems(
        document: vscode.TextDocument,
        position: vscode.Position,
        context: vscode.InlineCompletionContext,
        token: vscode.CancellationToken
    ): Promise<vscode.InlineCompletionItem[] | null> {
        if (this.embeddings.length === 0) { return null; }

        const lineText = document.lineAt(position.line).text;
        const linePrefix = lineText.substring(0, position.character);

        // Look for function-like patterns
        const match = linePrefix.match(/(?:function\s+|const\s+|let\s+|var\s+|def\s+|fn\s+|func\s+)?(\w{4,})\s*$/);
        if (!match) { return null; }

        const query = match[1];

        try {
            const results = await this.engine.findSimilar(
                query,
                this.embeddings,
                1,
                this.threshold + 0.1 // Higher threshold for inline
            );

            if (results.length === 0) { return null; }

            const func = results[0].function;

            // Build inline suggestion: show the function body
            const suggestion = this.buildInlineSuggestion(func, linePrefix);

            return [
                new vscode.InlineCompletionItem(
                    suggestion,
                    new vscode.Range(position, position)
                )
            ];
        } catch {
            return null;
        }
    }

    private buildInlineSuggestion(func: ParsedFunction, linePrefix: string): string {
        // If user is typing a function call, suggest the call with params
        if (func.params) {
            const paramNames = func.params.split(',').map(p => p.trim().split(/[:\s=]/)[0].trim());
            return `(${paramNames.join(', ')})`;
        }
        return '()';
    }
}
