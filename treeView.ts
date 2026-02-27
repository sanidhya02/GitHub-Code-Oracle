import * as vscode from 'vscode';
import { FunctionEmbedding } from './embeddingEngine';

/**
 * Provides data for the sidebar tree view showing all indexed functions
 * grouped by repository.
 */
export class FunctionTreeProvider implements vscode.TreeDataProvider<FunctionTreeItem> {
    private _onDidChangeTreeData = new vscode.EventEmitter<FunctionTreeItem | undefined>();
    readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

    private embeddings: FunctionEmbedding[] = [];
    private username: string = '';

    setData(embeddings: FunctionEmbedding[], username: string) {
        this.embeddings = embeddings;
        this.username = username;
        this._onDidChangeTreeData.fire(undefined);
    }

    clear() {
        this.embeddings = [];
        this.username = '';
        this._onDidChangeTreeData.fire(undefined);
    }

    getTreeItem(element: FunctionTreeItem): vscode.TreeItem {
        return element;
    }

    getChildren(element?: FunctionTreeItem): FunctionTreeItem[] {
        if (!element) {
            // Root level: show repos
            if (this.embeddings.length === 0) {
                return [
                    new FunctionTreeItem(
                        'No functions indexed yet',
                        'Run "GitHub Code Oracle: Connect to GitHub User" to start',
                        vscode.TreeItemCollapsibleState.None,
                        'info'
                    )
                ];
            }

            const repos = new Map<string, FunctionEmbedding[]>();
            for (const e of this.embeddings) {
                const repo = e.function.repo;
                if (!repos.has(repo)) { repos.set(repo, []); }
                repos.get(repo)!.push(e);
            }

            const items: FunctionTreeItem[] = [];

            // Summary item
            items.push(new FunctionTreeItem(
                `📊 ${this.username}: ${this.embeddings.length} functions from ${repos.size} repos`,
                '',
                vscode.TreeItemCollapsibleState.None,
                'summary'
            ));

            // Repo items
            for (const [repoName, funcs] of repos) {
                const item = new FunctionTreeItem(
                    `📁 ${repoName}`,
                    `${funcs.length} functions`,
                    vscode.TreeItemCollapsibleState.Collapsed,
                    'repo',
                    repoName
                );
                items.push(item);
            }

            return items;
        }

        // Child level: show functions in a repo
        if (element.contextValue === 'repo' && element.repoName) {
            const repoFuncs = this.embeddings
                .filter(e => e.function.repo === element.repoName)
                .sort((a, b) => a.function.name.localeCompare(b.function.name));

            return repoFuncs.map(e => {
                const func = e.function;
                const icon = func.className ? '🔸' : '🔹';
                const label = func.className
                    ? `${icon} ${func.className}.${func.name}`
                    : `${icon} ${func.name}`;

                const item = new FunctionTreeItem(
                    label,
                    `${func.filePath}:${func.lineNumber}`,
                    vscode.TreeItemCollapsibleState.None,
                    'function'
                );

                item.tooltip = new vscode.MarkdownString();
                item.tooltip.appendCodeblock(func.body.substring(0, 500), func.language);

                item.command = {
                    command: 'githubCodeOracle.insertFunction',
                    title: 'Insert Function',
                    arguments: [func]
                };

                return item;
            });
        }

        return [];
    }
}

export class FunctionTreeItem extends vscode.TreeItem {
    repoName?: string;

    constructor(
        label: string,
        description: string,
        collapsibleState: vscode.TreeItemCollapsibleState,
        public readonly contextValue: string,
        repoName?: string
    ) {
        super(label, collapsibleState);
        this.description = description;
        this.repoName = repoName;
    }
}
