import * as vscode from 'vscode';
import { GitHubClient } from './githubClient';
import { FunctionParser, ParsedFunction } from './functionParser';
import { EmbeddingEngine, FunctionEmbedding } from './embeddingEngine';
import { IndexStore } from './indexStore';
import { OracleCompletionProvider, OracleInlineCompletionProvider } from './completionProvider';
import { FunctionTreeProvider } from './treeView';

let completionProvider: OracleCompletionProvider;
let inlineProvider: OracleInlineCompletionProvider;
let embeddingEngine: EmbeddingEngine;
let indexStore: IndexStore;
let treeProvider: FunctionTreeProvider;
let statusBarItem: vscode.StatusBarItem;
let currentEmbeddings: FunctionEmbedding[] = [];

export function activate(context: vscode.ExtensionContext) {
    console.log('GitHub Code Oracle is activating...');

    // Initialize components
    const config = vscode.workspace.getConfiguration('githubCodeOracle');
    const provider = config.get<'openai' | 'local'>('embeddingProvider', 'local');
    const apiKey = config.get<string>('openaiApiKey', '');

    embeddingEngine = new EmbeddingEngine(provider, apiKey);
    indexStore = new IndexStore(context);
    treeProvider = new FunctionTreeProvider();

    completionProvider = new OracleCompletionProvider(embeddingEngine);
    inlineProvider = new OracleInlineCompletionProvider(embeddingEngine);

    // Status bar
    statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    statusBarItem.command = 'githubCodeOracle.showStatus';
    statusBarItem.text = '$(telescope) Oracle: Ready';
    statusBarItem.show();
    context.subscriptions.push(statusBarItem);

    // Register completion providers for all supported languages
    const supportedLanguages = [
        'javascript', 'typescript', 'javascriptreact', 'typescriptreact',
        'python', 'java', 'go', 'rust', 'csharp', 'ruby', 'php',
        'cpp', 'c', 'swift', 'kotlin'
    ];

    for (const lang of supportedLanguages) {
        context.subscriptions.push(
            vscode.languages.registerCompletionItemProvider(
                { language: lang },
                completionProvider,
                ...'.abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_'.split('')
            )
        );

        context.subscriptions.push(
            vscode.languages.registerInlineCompletionItemProvider(
                { language: lang },
                inlineProvider
            )
        );
    }

    // Register tree view
    vscode.window.createTreeView('githubCodeOracle.indexedFunctions', {
        treeDataProvider: treeProvider
    });

    // Register commands
    context.subscriptions.push(
        vscode.commands.registerCommand('githubCodeOracle.connectGitHub', () => connectGitHub(context)),
        vscode.commands.registerCommand('githubCodeOracle.indexRepos', () => indexRepos(context)),
        vscode.commands.registerCommand('githubCodeOracle.searchFunction', () => searchFunction()),
        vscode.commands.registerCommand('githubCodeOracle.clearIndex', () => clearIndex(context)),
        vscode.commands.registerCommand('githubCodeOracle.showStatus', () => showStatus()),
        vscode.commands.registerCommand('githubCodeOracle.setOpenAIKey', () => setOpenAIKey(context)),
        vscode.commands.registerCommand('githubCodeOracle.insertFunction', (func: ParsedFunction) => insertFunction(func))
    );

    // Auto-load last indexed user
    autoLoadIndex(context);

    // Watch for config changes
    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration(e => {
            if (e.affectsConfiguration('githubCodeOracle')) {
                onConfigChange(context);
            }
        })
    );

    console.log('GitHub Code Oracle activated!');
}

/**
 * Connect to a GitHub user: prompts for username and token, then indexes.
 */
async function connectGitHub(context: vscode.ExtensionContext) {
    const config = vscode.workspace.getConfiguration('githubCodeOracle');

    // Prompt for GitHub username
    let username = config.get<string>('targetUsername', '');
    username = await vscode.window.showInputBox({
        prompt: 'Enter the GitHub username to index',
        value: username,
        placeHolder: 'e.g., octocat'
    }) || '';

    if (!username) { return; }

    // Check for GitHub token
    let token = config.get<string>('githubToken', '');
    if (!token) {
        const action = await vscode.window.showWarningMessage(
            'No GitHub token configured. Without a token, you\'re limited to 60 API requests/hour. Add a token for higher limits.',
            'Add Token',
            'Continue Without Token'
        );

        if (action === 'Add Token') {
            token = await vscode.window.showInputBox({
                prompt: 'Enter your GitHub Personal Access Token',
                password: true,
                placeHolder: 'ghp_...'
            }) || '';

            if (token) {
                await config.update('githubToken', token, vscode.ConfigurationTarget.Global);
            }
        }
    }

    // Save username
    await config.update('targetUsername', username, vscode.ConfigurationTarget.Global);

    // Start indexing
    await indexRepos(context, username, token);
}

/**
 * Index all repos of a GitHub user: fetch code, parse functions, create embeddings.
 */
async function indexRepos(context: vscode.ExtensionContext, username?: string, token?: string) {
    const config = vscode.workspace.getConfiguration('githubCodeOracle');
    username = username || config.get<string>('targetUsername', '');
    token = token || config.get<string>('githubToken', '');

    if (!username) {
        vscode.window.showErrorMessage('No GitHub username configured. Run "Connect to GitHub User" first.');
        return;
    }

    const maxRepos = config.get<number>('maxRepos', 20);
    const extensions = config.get<string[]>('fileExtensions', ['.js', '.ts', '.py', '.java', '.go']);
    const provider = config.get<'openai' | 'local'>('embeddingProvider', 'local');
    const apiKey = config.get<string>('openaiApiKey', '');

    // Re-initialize engine with current settings
    embeddingEngine = new EmbeddingEngine(provider, apiKey);

    const client = new GitHubClient(token || '');
    const parser = new FunctionParser();

    await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: `🔮 GitHub Code Oracle: Indexing ${username}`,
        cancellable: true
    }, async (progress, cancelToken) => {
        try {
            // Step 1: Fetch code from GitHub
            progress.report({ message: 'Fetching repositories...', increment: 0 });
            statusBarItem.text = '$(sync~spin) Oracle: Fetching...';

            const files = await client.fetchAllCode(username!, maxRepos, extensions, progress);
            if (cancelToken.isCancellationRequested) { return; }

            progress.report({ message: `Found ${files.length} files. Parsing functions...`, increment: 50 });

            // Step 2: Parse functions from all files
            const allFunctions: ParsedFunction[] = [];
            for (const file of files) {
                try {
                    const functions = parser.parseFile(file.content, file.path, file.repo, file.language);
                    allFunctions.push(...functions);
                } catch {
                    continue;
                }
            }

            if (allFunctions.length === 0) {
                vscode.window.showWarningMessage(`No functions found in ${username}'s repositories.`);
                statusBarItem.text = '$(telescope) Oracle: No functions';
                return;
            }

            progress.report({ message: `Found ${allFunctions.length} functions. Creating embeddings...`, increment: 70 });
            statusBarItem.text = '$(sync~spin) Oracle: Embedding...';

            if (cancelToken.isCancellationRequested) { return; }

            // Step 3: Create embeddings
            currentEmbeddings = await embeddingEngine.embedFunctions(
                allFunctions,
                (done, total) => {
                    progress.report({
                        message: `Embedding functions (${done}/${total})...`,
                        increment: (done / total) * 20
                    });
                }
            );

            // Step 4: Update providers
            completionProvider.setEmbeddings(currentEmbeddings);
            inlineProvider.setEmbeddings(currentEmbeddings);
            treeProvider.setData(currentEmbeddings, username!);

            // Step 5: Persist to disk
            progress.report({ message: 'Saving index...', increment: 95 });
            await indexStore.save(username!, currentEmbeddings, provider);

            const repos = [...new Set(allFunctions.map(f => f.repo))];
            statusBarItem.text = `$(telescope) Oracle: ${allFunctions.length} functions`;

            vscode.window.showInformationMessage(
                `🔮 Indexed ${allFunctions.length} functions from ${repos.length} repos of ${username}. Start typing to get suggestions!`
            );

        } catch (error: any) {
            statusBarItem.text = '$(error) Oracle: Error';
            vscode.window.showErrorMessage(`Failed to index: ${error.message}`);
        }
    });
}

/**
 * Interactive function search with quick pick.
 */
async function searchFunction() {
    if (currentEmbeddings.length === 0) {
        vscode.window.showWarningMessage('No functions indexed. Run "Connect to GitHub User" first.');
        return;
    }

    const query = await vscode.window.showInputBox({
        prompt: 'Search for a function (use natural names like "fetchAccounts", "getUserData")',
        placeHolder: 'e.g., fetchAccounts, handleLogin, parseResponse'
    });

    if (!query) { return; }

    const config = vscode.workspace.getConfiguration('githubCodeOracle');
    const threshold = config.get<number>('similarityThreshold', 0.65);
    const maxResults = config.get<number>('maxSuggestions', 5);

    const results = await embeddingEngine.findSimilar(query, currentEmbeddings, maxResults, threshold - 0.2);

    if (results.length === 0) {
        vscode.window.showInformationMessage(`No matching functions found for "${query}".`);
        return;
    }

    const items = results.map(r => ({
        label: `$(symbol-function) ${r.function.name}`,
        description: `${r.function.repo}/${r.function.filePath}:${r.function.lineNumber}`,
        detail: `Match: ${Math.round(r.score * 100)}% | ${r.function.language} | ${r.function.className ? `Class: ${r.function.className}` : 'Top-level'}`,
        function: r.function
    }));

    const selected = await vscode.window.showQuickPick(items, {
        placeHolder: `Found ${results.length} matching functions`,
        matchOnDescription: true,
        matchOnDetail: true
    });

    if (selected) {
        // Show the function in a preview document
        const doc = await vscode.workspace.openTextDocument({
            content: `// Source: ${selected.function.repo}/${selected.function.filePath}:${selected.function.lineNumber}\n// Language: ${selected.function.language}\n\n${selected.function.body}`,
            language: selected.function.language
        });
        await vscode.window.showTextDocument(doc, { preview: true });
    }
}

/**
 * Insert a function's code at the cursor position.
 */
async function insertFunction(func: ParsedFunction) {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
        // Open in new document
        const doc = await vscode.workspace.openTextDocument({
            content: func.body,
            language: func.language
        });
        await vscode.window.showTextDocument(doc);
        return;
    }

    await editor.edit(editBuilder => {
        editBuilder.insert(editor.selection.active, func.body);
    });
}

/**
 * Clear the index for the current user.
 */
async function clearIndex(context: vscode.ExtensionContext) {
    const config = vscode.workspace.getConfiguration('githubCodeOracle');
    const username = config.get<string>('targetUsername', '');

    if (username) {
        await indexStore.delete(username);
    }

    currentEmbeddings = [];
    completionProvider.setEmbeddings([]);
    inlineProvider.setEmbeddings([]);
    treeProvider.clear();
    statusBarItem.text = '$(telescope) Oracle: Ready';

    vscode.window.showInformationMessage('Index cleared.');
}

/**
 * Show current index status.
 */
async function showStatus() {
    const config = vscode.workspace.getConfiguration('githubCodeOracle');
    const username = config.get<string>('targetUsername', '');

    if (currentEmbeddings.length === 0) {
        vscode.window.showInformationMessage(
            '🔮 GitHub Code Oracle\n\nNo functions indexed. Run "Connect to GitHub User" to start.',
            'Connect Now'
        ).then(action => {
            if (action === 'Connect Now') {
                vscode.commands.executeCommand('githubCodeOracle.connectGitHub');
            }
        });
        return;
    }

    const repos = [...new Set(currentEmbeddings.map(e => e.function.repo))];
    const languages = [...new Set(currentEmbeddings.map(e => e.function.language))];
    const provider = config.get<string>('embeddingProvider', 'local');

    const message = [
        `🔮 GitHub Code Oracle Status`,
        ``,
        `User: ${username}`,
        `Functions indexed: ${currentEmbeddings.length}`,
        `Repositories: ${repos.length} (${repos.join(', ')})`,
        `Languages: ${languages.join(', ')}`,
        `Embedding: ${provider}`,
    ].join('\n');

    const doc = await vscode.workspace.openTextDocument({
        content: message,
        language: 'markdown'
    });
    await vscode.window.showTextDocument(doc, { preview: true });
}

/**
 * Set OpenAI API key.
 */
async function setOpenAIKey(context: vscode.ExtensionContext) {
    const key = await vscode.window.showInputBox({
        prompt: 'Enter your OpenAI API Key (for better semantic matching)',
        password: true,
        placeHolder: 'sk-...'
    });

    if (key) {
        const config = vscode.workspace.getConfiguration('githubCodeOracle');
        await config.update('openaiApiKey', key, vscode.ConfigurationTarget.Global);
        await config.update('embeddingProvider', 'openai', vscode.ConfigurationTarget.Global);
        embeddingEngine = new EmbeddingEngine('openai', key);
        vscode.window.showInformationMessage('OpenAI key set! Re-index to use OpenAI embeddings.');
    }
}

/**
 * Auto-load the last indexed user on startup.
 */
async function autoLoadIndex(context: vscode.ExtensionContext) {
    const config = vscode.workspace.getConfiguration('githubCodeOracle');
    const username = config.get<string>('targetUsername', '');
    const provider = config.get<'openai' | 'local'>('embeddingProvider', 'local');

    if (username && indexStore.exists(username)) {
        try {
            const stored = await indexStore.load(username);
            if (stored) {
                currentEmbeddings = stored.embeddings;

                // Re-initialize engine
                const apiKey = config.get<string>('openaiApiKey', '');
                embeddingEngine = new EmbeddingEngine(provider, apiKey);

                completionProvider = new OracleCompletionProvider(embeddingEngine);
                inlineProvider = new OracleInlineCompletionProvider(embeddingEngine);

                completionProvider.setEmbeddings(currentEmbeddings);
                inlineProvider.setEmbeddings(currentEmbeddings);
                treeProvider.setData(currentEmbeddings, username);

                statusBarItem.text = `$(telescope) Oracle: ${currentEmbeddings.length} functions`;
                console.log(`Auto-loaded ${currentEmbeddings.length} functions for ${username}`);
            }
        } catch (error) {
            console.error('Failed to auto-load index:', error);
        }
    }
}

/**
 * Handle configuration changes.
 */
function onConfigChange(context: vscode.ExtensionContext) {
    const config = vscode.workspace.getConfiguration('githubCodeOracle');
    const provider = config.get<'openai' | 'local'>('embeddingProvider', 'local');
    const apiKey = config.get<string>('openaiApiKey', '');

    embeddingEngine = new EmbeddingEngine(provider, apiKey);
}

export function deactivate() {
    console.log('GitHub Code Oracle deactivated.');
}
