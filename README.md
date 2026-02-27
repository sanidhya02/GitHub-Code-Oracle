# 🔮 GitHub Code Oracle

**AI-powered autocomplete from any GitHub user's repositories.**

GitHub Code Oracle connects to a person's GitHub account, fetches all their code, extracts every function/method, creates semantic embeddings, and then provides intelligent autocomplete suggestions as you type in VS Code.

**Example:** If the target user has a function called `callAccountsApi()`, and you type `fetchAccounts` — the extension suggests `callAccountsApi` with its full implementation, because it *semantically understands* the functions are related.

---

## ✨ Features

| Feature | Description |
|---------|-------------|
| 🔗 **GitHub Integration** | Connects to any public GitHub user and fetches their repositories |
| 🧠 **Semantic Search** | Understands that `fetchAccounts` ≈ `callAccountsApi` using AI embeddings |
| ⚡ **IntelliSense Integration** | Suggestions appear directly in VS Code's autocomplete dropdown |
| 👻 **Ghost Text** | Inline completion shows function bodies as ghost text |
| 📁 **Multi-Language** | Supports JS, TS, Python, Java, Go, Rust, C#, Ruby, PHP, C/C++, Swift, Kotlin |
| 💾 **Persistent Index** | Index is saved to disk — survives restarts, no re-indexing needed |
| 🔍 **Interactive Search** | Quick-pick search to browse all indexed functions |
| 🌲 **Sidebar Panel** | Tree view showing all indexed functions organized by repository |
| 🔀 **Two Embedding Modes** | Local TF-IDF (free, no API key) or OpenAI embeddings (higher quality) |

---

## 🚀 Quick Start

### 1. Install the Extension

```bash
# Clone this repo
git clone <repo-url>
cd github-code-oracle

# Install dependencies
npm install

# Compile
npm run compile

# Option A: Open in VS Code and press F5 to launch Extension Development Host
code .

# Option B: Package as VSIX
npx vsce package
# Then install: code --install-extension github-code-oracle-1.0.0.vsix
```

### 2. Connect to a GitHub User

1. Press `Ctrl+Shift+P` (or `Cmd+Shift+P` on Mac)
2. Run: **"GitHub Code Oracle: Connect to GitHub User"**
3. Enter the GitHub username (e.g., `octocat`)
4. Optionally add a GitHub Personal Access Token for higher rate limits

### 3. Start Typing!

The extension will index all functions and start providing suggestions. Type any function name and watch the magic happen.

---

## 📋 Setup Details

### GitHub Personal Access Token (Recommended)

Without a token, you're limited to 60 GitHub API requests/hour. With a token: 5,000/hour.

1. Go to https://github.com/settings/tokens
2. Click **"Generate new token (classic)"**
3. Select scope: `public_repo` (for public repos only)
4. Copy the token
5. In VS Code, run: **"GitHub Code Oracle: Connect to GitHub User"** and paste when prompted

### OpenAI Embeddings (Optional, Higher Quality)

By default, the extension uses a local TF-IDF approach (no API key needed). For better semantic understanding:

1. Get an API key from https://platform.openai.com/api-keys
2. Run: **"GitHub Code Oracle: Set OpenAI API Key"**
3. The extension switches to OpenAI's `text-embedding-3-small` model
4. Re-index to regenerate embeddings with OpenAI

---

## ⚙️ Configuration

| Setting | Default | Description |
|---------|---------|-------------|
| `githubCodeOracle.githubToken` | `""` | GitHub Personal Access Token |
| `githubCodeOracle.openaiApiKey` | `""` | OpenAI API Key |
| `githubCodeOracle.targetUsername` | `""` | GitHub username to index |
| `githubCodeOracle.maxRepos` | `20` | Max repositories to index |
| `githubCodeOracle.similarityThreshold` | `0.65` | Min similarity score (0-1) for suggestions |
| `githubCodeOracle.maxSuggestions` | `5` | Max autocomplete suggestions shown |
| `githubCodeOracle.fileExtensions` | `[".js", ".ts", ...]` | File types to scan |
| `githubCodeOracle.embeddingProvider` | `"local"` | `"local"` (free) or `"openai"` |

---

## 🎯 How It Works

```
┌─────────────────────────────────────────────────────────────┐
│                    GitHub Code Oracle                         │
├─────────────────────────────────────────────────────────────┤
│                                                               │
│  1. FETCH          2. PARSE           3. EMBED                │
│  ┌──────────┐     ┌──────────┐      ┌──────────┐            │
│  │ GitHub   │────>│ Function │─────>│ Embedding│            │
│  │ API      │     │ Parser   │      │ Engine   │            │
│  └──────────┘     └──────────┘      └──────────┘            │
│       │                │                  │                   │
│  Fetches repos    Extracts all      Creates vector           │
│  and source       functions with    representations          │
│  files            metadata          (TF-IDF or OpenAI)       │
│                                                               │
│  4. STORE          5. MATCH          6. SUGGEST               │
│  ┌──────────┐     ┌──────────┐      ┌──────────┐            │
│  │ Index    │────>│ Cosine   │─────>│ VS Code  │            │
│  │ Store    │     │ Similarity│      │ Complete │            │
│  └──────────┘     └──────────┘      └──────────┘            │
│       │                │                  │                   │
│  Persists to      Compares your     Shows ranked             │
│  disk for         typing against    suggestions in           │
│  fast reload      all functions     IntelliSense             │
│                                                               │
└─────────────────────────────────────────────────────────────┘
```

### Semantic Matching Examples

| You Type | Matches | Why |
|----------|---------|-----|
| `fetchAccounts` | `callAccountsApi` | Both relate to accounts + API fetching |
| `getUserData` | `fetchUserProfile` | Both deal with retrieving user information |
| `handleLogin` | `authenticateUser` | Both are about authentication/login |
| `parseJSON` | `deserializeResponse` | Both convert data formats |
| `sendEmail` | `dispatchNotification` | Both send communications |
| `validateForm` | `checkInputFields` | Both validate user input |

---

## 🛠️ Commands

| Command | Description |
|---------|-------------|
| `GitHub Code Oracle: Connect to GitHub User` | Set username + token and start indexing |
| `GitHub Code Oracle: Index Repositories` | Re-index the current user's repos |
| `GitHub Code Oracle: Search Functions` | Interactive search with quick pick |
| `GitHub Code Oracle: Clear Index` | Delete the stored index |
| `GitHub Code Oracle: Show Status` | Display current index statistics |
| `GitHub Code Oracle: Set OpenAI API Key` | Configure OpenAI for better embeddings |

---

## 🏗️ Architecture

```
src/
├── extension.ts          # Main entry point, command registration, lifecycle
├── githubClient.ts       # GitHub API client (repos, trees, file contents)
├── functionParser.ts     # Multi-language function extraction (15+ languages)
├── embeddingEngine.ts    # Dual-mode embeddings (local TF-IDF / OpenAI)
├── completionProvider.ts # VS Code IntelliSense + inline completion
├── indexStore.ts         # Persistent storage for function index
└── treeView.ts           # Sidebar tree view for browsing functions
```

---

## 🔒 Privacy & Security

- **Your code stays local.** The extension only *reads* from GitHub; it never uploads your local code anywhere.
- **GitHub tokens** are stored in VS Code's settings (you can use secrets API for more security).
- **OpenAI API** (if enabled) only receives function names and descriptions for embedding — not your local code.
- **The index** is stored locally on your machine in VS Code's global storage directory.

---

## 📝 Development

```bash
# Watch mode for development
npm run watch

# Press F5 in VS Code to launch Extension Development Host

# Package for distribution
npx vsce package
```

---

## 🤝 Use Cases

1. **Team Collaboration:** Index a teammate's repos to discover and reuse their utility functions
2. **Open Source Exploration:** Index popular libraries to get contextual suggestions
3. **Code Review:** Quickly find similar implementations across repositories
4. **Learning:** Discover how others implement common patterns
5. **Migration:** When rewriting functions, find the original implementations by intent

---

## ⚠️ Limitations

- Only indexes **public repositories** (unless token has private repo access)
- GitHub API rate limits apply (60/hr without token, 5000/hr with token)
- Large repos (>50 files) are sampled to stay within limits
- Binary files and files >500KB are skipped
- Local embedding quality is lower than OpenAI for semantic matching (but works great for name-based matching)
